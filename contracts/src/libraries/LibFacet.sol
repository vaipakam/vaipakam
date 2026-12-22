// src/libraries/LibFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ITreasuryParkHost} from "../interfaces/ITreasuryParkHost.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {LibVaipakam} from "./LibVaipakam.sol";
import {LibLoanCollateral} from "./LibLoanCollateral.sol";
import {LibLenderSide} from "./LibLenderSide.sol";
import {LibRevert} from "./LibRevert.sol";
import {LibDelivery} from "./LibDelivery.sol";
import {LibVaultArrival} from "./LibVaultArrival.sol";
import {LibProtectedAccount} from "./LibProtectedAccount.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {VaultFactoryFacet} from "../facets/VaultFactoryFacet.sol";
import {LibNumeraireValueRead} from "./LibNumeraireValueRead.sol";
import {ITreasuryFeeHost} from "../interfaces/ITreasuryFeeHost.sol";
import {LibFeeFloor} from "./LibFeeFloor.sol";

/// @title LibFacet
/// @notice Shared facet-level helpers previously duplicated across
///         PrecloseFacet and EarlyWithdrawalFacet. Consolidating them here
///         reduces bytecode and keeps treasury / vault / cross-facet-call
///         behavior in lockstep between the two settlement paths.
library LibFacet {
    using SafeERC20 for IERC20;

    /// @dev Reserve-pause guard. Reverts AssetPaused(asset)
    ///      iff governance has paused this asset through
    ///      {AdminFacet.pauseAsset}. `address(0)` is treated as "no
    ///      asset on this leg" and is always allowed — call sites MUST
    ///      still pass the sentinel through so future invariant-checks
    ///      (e.g. requiring a non-zero address on liquid legs) can be
    ///      added in one place. Exit paths (repay / liquidate / claim /
    ///      withdraw) intentionally do not call this helper; only
    ///      creation paths do.
    function requireAssetNotPaused(address asset) internal view {
        if (isAssetPaused(asset)) revert IVaipakamErrors.AssetPaused(asset);
    }

    /// @dev The predicate {requireAssetNotPaused} enforces: true iff `asset` is
    ///      a real asset governance has paused. Read on its own by the sale-exit
    ///      verdict (#1841) so the view and the creation paths share one rule.
    function isAssetPaused(address asset) internal view returns (bool) {
        return asset != address(0) && LibVaipakam.storageSlot().assetPaused[asset];
    }

    /// @dev #3887 — the per-asset pause on an OPEN loan: reverts
    ///      AssetPaused(asset) when either of the loan's two assets (its
    ///      principal asset or its collateral asset) is paused. The rule it
    ///      serves: while an asset is paused, a step that lets backing leave
    ///      an open loan, or that opens debt or a new term on it, is refused,
    ///      because a paused asset's reading may be wrong (a price read high
    ///      on the collateral side and a price read low on the debt side both
    ///      overstate the backing). A step that adds backing or pays debt
    ///      down stays open, and so does every close-out (repay, default,
    ///      liquidation, claim), which never call this.
    function requireLoanAssetsNotPaused(LibVaipakam.Loan storage loan) internal view {
        requireAssetNotPaused(loan.principalAsset);
        if (LibLoanCollateral.isBasket(loan)) {
            LibVaipakam.BasketLeg[] memory legs = LibLoanCollateral.basketLegs(loan.id);
            for (uint256 i; i < legs.length; ++i) requireAssetNotPaused(legs[i].asset);
        } else {
            requireAssetNotPaused(LibLoanCollateral.asset(loan));
        }
    }

    /// @dev The predicate {requireLoanAssetsNotPaused} enforces, for views.
    function isLoanAssetPaused(LibVaipakam.Loan storage loan) internal view returns (bool) {
        if (isAssetPaused(loan.principalAsset)) return true;
        if (!LibLoanCollateral.isBasket(loan)) return isAssetPaused(LibLoanCollateral.asset(loan));
        LibVaipakam.BasketLeg[] memory legs = LibLoanCollateral.basketLegs(loan.id);
        for (uint256 i; i < legs.length; ++i) {
            if (isAssetPaused(legs[i].asset)) return true;
        }
        return false;
    }

    /// @dev Moves `amount` of `asset` the Diamond holds (a treasury share of
    ///      proceeds) to the configured treasury and records the accrual of
    ///      what ARRIVED. Uses {recordTreasuryAccrual} so `treasuryBalances`
    ///      only grows when the funds stay at the Diamond (the current vault
    ///      code names the Diamond as the treasury, #3569). When treasury is
    ///      external, the tokens physically leave the Diamond and no IOU
    ///      should remain.
    ///      No-op on zero.
    ///
    ///      #2440 — hosted on TreasuryFeeFacet (`collectFeeFromDiamond`),
    ///      which measures the push and refuses one that cost the Diamond more
    ///      than `amount`. Every Diamond-held treasury share goes through here;
    ///      a hand-written `safeTransfer(treasury, x)` + accrual of `x` books a
    ///      fee that may not have arrived. Where the Diamond is the treasury
    ///      the host moves nothing and accrues all of `amount` (#2623).
    /// @return accrued What the treasury received and was credited with.
    function transferToTreasury(address asset, uint256 amount) internal returns (uint256 accrued) {
        return transferToTreasury(asset, amount, LibFeeFloor.other());
    }

    /// @dev #3649 stage 3 — {transferToTreasury} for a fee that feeds the
    ///      reserve: `basis` names it (built with {LibFeeFloor.initiation},
    ///      {LibFeeFloor.interest} or {LibFeeFloor.extension}). The host
    ///      splits what arrived between the treasury and the reserve
    ///      ({LibFeeFloor}).
    function transferToTreasury(
        address asset,
        uint256 amount,
        ITreasuryFeeHost.FeeBasis memory basis
    ) internal returns (uint256 accrued) {
        if (amount == 0) return 0;
        return abi.decode(
            crossFacetCallReturn(
                abi.encodeWithSelector(
                    ITreasuryFeeHost.collectFeeFromDiamond.selector,
                    asset,
                    amount,
                    basis
                ),
                IVaipakamErrors.TreasuryTransferFailed.selector
            ),
            (uint256)
        );
    }

    /// @dev Canonical treasury-accrual sink. Use at every fee site — whether
    ///      the caller pushes via `safeTransfer(treasury, x)`,
    ///      `safeTransferFrom(payer, treasury, x)`, or routes through an
    ///      vault's `vaultWithdrawERC20(..., treasury, x)`. This keeps the
    ///      `treasuryBalances` invariant self-consistent with
    ///      `TreasuryFacet.claimTreasuryFees` (treasuryBalances = unclaimed
    ///      IOU held at the Diamond) and funnels the analytics log via
    ///      {accrueTreasuryFee} so MetricsFacet windows stay truthful.
    ///
    ///      Rule: `treasuryBalances[asset]` only increases when the fee
    ///      went to the Diamond itself (`to == address(this)`). `to` is the
    ///      treasury the fee was actually sent to (#3569): the current vault
    ///      code's for a fee the Diamond moves, and the paying vault's own
    ///      code's for a vault fee, so a vault pinned to code naming another
    ///      treasury is never counted as held here. External-treasury fees
    ///      leave nothing at the Diamond to sweep. No-op on zero.
    function recordTreasuryAccrual(address asset, uint256 amount, address to) internal {
        if (amount == 0) return;
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (to == address(this)) {
            s.treasuryBalances[asset] += amount;
        }
        // AnalyticalGettersDesign §3.2 / D5 — per-asset day-bucket
        // running total. dayIndex resets every UTC midnight; the
        // ring-buffer mapping is unbounded but only the last
        // {1..365} entries per asset are read by `getRevenueStats`.
        s.treasuryAccrualByDay[asset][block.timestamp / 1 days] += amount;
        accrueTreasuryFee(asset, amount);
    }

    /// @dev Records a timestamped, numeraire-priced fee accrual against the
    ///      analytics log only. Internal to {recordTreasuryAccrual} and
    ///      {transferToTreasury}; callers that need the full "move + record"
    ///      behaviour should use one of those instead. The value is the
    ///      shared rule's (#2419), 1e18-scaled and rounded down, read
    ///      best-effort: when the rule cannot value the asset (no or
    ///      untrusted price, unreadable decimals) the event is logged with
    ///      `numeraireValue == 0`, but the asset-denominated fee is still
    ///      captured in `treasuryBalances[asset]` when treasury is the
    ///      Diamond. The log is analytics and never blocks the settlement it
    ///      records: an event value above the field's width is stored at the
    ///      field's maximum, and the cumulative total stops at the uint256
    ///      maximum instead of overflowing. No-op on zero amount.
    function accrueTreasuryFee(address asset, uint256 amount) private {
        if (amount == 0) return;
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 numeraireValue = LibNumeraireValueRead.valueOrZero(asset, amount);
        // casting to 'uint192' is safe because the comparison takes every
        // value that does not fit
        // forge-lint: disable-next-line(unsafe-typecast)
        uint192 logged = numeraireValue > type(uint192).max ? type(uint192).max : uint192(numeraireValue);
        s.feeLedger.push(
            LibVaipakam.FeeEvent({
                timestamp: uint64(block.timestamp),
                numeraireValue: logged
            })
        );
        uint256 cumulative = s.feeLedgerTotal;
        s.feeLedgerTotal = numeraireValue > type(uint256).max - cumulative
            ? type(uint256).max
            : cumulative + numeraireValue;
    }

    /// @dev Resolves (and lazily deploys) the per-user vault proxy.
    ///      Wraps the diamond's own `getOrCreateUserVault` selector so
    ///      failure data is bubbled via LibRevert.
    function getOrCreateVault(address user) internal returns (address) {
        (bool success, bytes memory data) = address(this).call(
            abi.encodeWithSelector(
                VaultFactoryFacet.getOrCreateUserVault.selector,
                user
            )
        );
        LibRevert.bubbleOnFailureTyped(
            success,
            data,
            IVaipakamErrors.VaultResolutionFailed.selector
        );
        return abi.decode(data, (address));
    }

    /// @dev Invokes another facet via the diamond's own address.  On
    ///      failure, re-raises the inner revert verbatim; otherwise falls
    ///      back to the caller-supplied typed error selector.
    function crossFacetCall(bytes memory data, bytes4 fallbackSelector) internal {
        (bool success, bytes memory ret) = address(this).call(data);
        LibRevert.bubbleOnFailureTyped(success, ret, fallbackSelector);
    }

    /// @dev #3539 — pulls an offer's or a loan's NFT leg from `owner` into
    ///      `owner`'s vault through the vault's own deposit routes,
    ///      {VaultFactoryFacet.vaultDepositERC721} / {vaultDepositERC1155}.
    ///      Those measure the arrival (the vault owns the ERC-721; the vault's
    ///      ERC-1155 balance rose by exactly `quantity`) before recording it,
    ///      so a caller never books an NFT its vault does not hold. One route
    ///      for every NFT deposit, as {VaultFactoryFacet.vaultDepositERC20} is
    ///      for ERC-20s. `kind` must be ERC721 or ERC1155; the callers branch
    ///      on that before calling.
    function depositNftToVault(
        LibVaipakam.AssetType kind,
        address asset,
        address owner,
        uint256 tokenId,
        uint256 quantity
    ) internal {
        crossFacetCall(
            kind == LibVaipakam.AssetType.ERC721
                ? abi.encodeWithSelector(VaultFactoryFacet.vaultDepositERC721.selector, owner, owner, asset, tokenId)
                : abi.encodeWithSelector(
                    VaultFactoryFacet.vaultDepositERC1155.selector, owner, owner, asset, tokenId, quantity
                ),
            IVaipakamErrors.VaultDepositFailed.selector
        );
    }

    /// @dev Mutating variant of {crossFacetCall} that returns the raw
    ///      return-data buffer for the caller to ABI-decode.
    function crossFacetCallReturn(
        bytes memory data,
        bytes4 fallbackSelector
    ) internal returns (bytes memory) {
        (bool success, bytes memory ret) = address(this).call(data);
        LibRevert.bubbleOnFailureTyped(success, ret, fallbackSelector);
        return ret;
    }



    /// @dev #3629 — credits `amount` of `asset`, held by the Diamond, to
    ///      `owner`'s OWN vault as free balance (created if `owner` has none),
    ///      measured: the tracked and depository holdings rise by what arrived,
    ///      and that figure is returned. The one route for a sale's proceeds to the selling
    ///      lender (owner decision 2026-11-15: no loan step pays a wallet; the
    ///      seller withdraws through the vault outflow policy, where a
    ///      protected account's delay applies). `owner` has already passed the
    ///      sale's sanctions gate, so the vault resolution needs no exemption.
    function creditOwnVault(address asset, address owner, uint256 amount)
        internal
        returns (uint256 credited)
    {
        if (amount == 0) return 0;
        credited = LibDelivery.pushMeasured(asset, getOrCreateVault(owner), amount);
        // The one writer for a payment credited to a vault: the tracked
        // holding and the depository holding rise together, so the owner's
        // depository withdraw can take it.
        LibProtectedAccount.creditPayment(owner, asset, 0, amount, credited);
    }

    /// @dev Deposits `amount` of `asset` into the new lender's vault and
    ///      records it in `heldForLender`. No-op on zero.
    function depositForNewLender(
        address asset,
        address newLender,
        uint256 amount,
        uint256 loanId
    ) internal {
        if (amount == 0) return;
        address vault = getOrCreateVault(newLender);
        // #2440 — outcome 1 of {LibDelivery}: this funds the new lender's held
        // claim inside a voluntary sale, so it is refused unless the vault
        // received all of `amount`, and the claim names `amount`. The
        // arrival also ticks the tracked holding (#597: the claim's later
        // withdrawal decrements it, #2624: one helper books every push).
        LibVaultArrival.heldExact(newLender, vault, asset, amount);
        // #3760 — through the one lender-side writer. A sale never runs while
        // an advance is open (the lock), so the store takes all of it.
        LibLenderSide.addHeld(LibVaipakam.storageSlot(), loanId, asset, amount);
    }

    /// @dev T-037 — `safeTransferFrom`-based variant of
    ///      {transferToTreasury}: pulls `amount` directly from `payer` to
    ///      the configured treasury, skipping the Diamond as an
    ///      atomic-transit intermediary. Requires `payer` to have
    ///      previously approved the Diamond to spend `amount` of `asset`.
    ///      Records the accrual via {recordTreasuryAccrual} the same way
    ///      the Diamond-resident variant does, so `treasuryBalances` stays
    ///      self-consistent on Diamond-as-treasury deployments. No-op on
    ///      zero. The pull and the accrual run in
    ///      `TreasuryFeeFacet.collectFeeFromPayer` (#2440).
    function transferFromPayerToTreasury(
        address payer,
        address asset,
        uint256 amount
    ) internal {
        transferFromPayerToTreasury(payer, asset, amount, LibFeeFloor.other());
    }

    /// @dev #3649 stage 3 — {transferFromPayerToTreasury} for a fee that
    ///      feeds the reserve (see the four-argument {transferToTreasury}).
    function transferFromPayerToTreasury(
        address payer,
        address asset,
        uint256 amount,
        ITreasuryFeeHost.FeeBasis memory basis
    ) internal {
        if (amount == 0) return;
        // #1281-011 / #2440 — hosted on TreasuryFeeFacet, which refuses the pull
        // unless the treasury received all of it, so the accrual never records
        // a fee that did not arrive. `payer` approved the Diamond for this
        // move upstream (every caller is a Diamond facet that gated it, e.g.
        // repayLoan / precloseDirect), and the recipient is the admin-set
        // treasury.
        crossFacetCall(
            abi.encodeWithSelector(
                ITreasuryFeeHost.collectFeeFromPayer.selector,
                payer,
                asset,
                amount,
                basis
            ),
            IVaipakamErrors.TreasuryTransferFailed.selector
        );
    }

    /// @dev #2440 — draw a fee from `user`'s vault into the treasury and
    ///      accrue what the treasury received, which is returned. Hosted on
    ///      `TreasuryFeeFacet.collectFeeFromVault`; never refuses a short
    ///      delivery (the treasury bears a token's own transfer charge, since
    ///      no party is booked as paid by this leg). Returns 0 without a call
    ///      when `amount` is zero.
    function vaultFeeToTreasury(
        address user,
        address asset,
        uint256 amount
    ) internal returns (uint256) {
        return vaultFeeToTreasury(user, asset, amount, LibFeeFloor.other());
    }

    /// @dev #3649 stage 3 — {vaultFeeToTreasury} for a fee that feeds the
    ///      reserve (see the four-argument {transferToTreasury}).
    function vaultFeeToTreasury(
        address user,
        address asset,
        uint256 amount,
        ITreasuryFeeHost.FeeBasis memory basis
    ) internal returns (uint256) {
        if (amount == 0) return 0;
        return abi.decode(
            crossFacetCallReturn(
                abi.encodeWithSelector(
                    ITreasuryFeeHost.collectFeeFromVault.selector,
                    user,
                    asset,
                    amount,
                    basis
                ),
                IVaipakamErrors.TreasuryTransferFailed.selector
            ),
            (uint256)
        );
    }

    /// @dev T-037 — `safeTransferFrom`-based variant of
    ///      {depositForNewLender}: pulls `amount` directly from `payer`
    ///      into the new lender's vault, skipping the Diamond. Same
    ///      `heldForLender` accounting as the Diamond-resident variant.
    ///      No-op on zero.
    ///
    ///      Routed through the cross-payer chokepoint so the
    ///      protocolTrackedVaultBalance counter ticks under
    ///      `newLender` (the vault owner). Replaces the prior direct
    ///      `safeTransferFrom`.
    function depositFromPayerForLender(
        address asset,
        address payer,
        address newLender,
        uint256 amount,
        uint256 loanId
    ) internal {
        if (amount == 0) return;
        crossFacetCall(
            abi.encodeWithSelector(
                VaultFactoryFacet.vaultDepositERC20From.selector,
                payer,
                newLender,
                asset,
                amount
            ),
            IVaipakamErrors.VaultDepositFailed.selector
        );
        LibLenderSide.addHeld(LibVaipakam.storageSlot(), loanId, asset, amount);
    }

    /// @dev #3669 — a forced or terminal settlement's treasury share, through
    ///      `TreasuryParkFacet.treasuryShareOrPark`: moved to the treasury
    ///      through `TreasuryFeeFacet`, or, when the token refuses the move,
    ///      left in `owner`'s own vault under a lien for the treasury, so a
    ///      frozen treasury never stops the close-out. `source` is 0 for
    ///      `owner`'s wallet, 1 for `owner`'s vault, 2 for proceeds of
    ///      `owner`'s the Diamond holds. Returns what reached the treasury
    ///      now (0 when parked). Every settlement and open-loan payment uses
    ///      it (#3396 treasury-legs ruling); the plain helpers above remain
    ///      for the treasury's own operations.
    function treasuryShareOrPark(uint8 source, address owner, address asset, uint256 amount)
        internal
        returns (uint256 accrued)
    {
        return treasuryShareOrPark(source, owner, asset, amount, LibFeeFloor.other());
    }

    /// @dev #3649 stage 3 — {treasuryShareOrPark} for a share that feeds the
    ///      reserve (see the four-argument {transferToTreasury}). A parked
    ///      share keeps its floor, so its release splits as the settlement
    ///      would have.
    function treasuryShareOrPark(
        uint8 source,
        address owner,
        address asset,
        uint256 amount,
        ITreasuryFeeHost.FeeBasis memory basis
    ) internal returns (uint256 accrued) {
        if (amount == 0) return 0;
        (accrued, ) = abi.decode(
            crossFacetCallReturn(
                abi.encodeCall(ITreasuryParkHost.treasuryShareOrPark, (source, owner, asset, amount, basis)),
                IVaipakamErrors.TreasuryTransferFailed.selector
            ),
            (uint256, bool)
        );
    }

    /// @dev Staticcall variant for read-only cross-facet reads (e.g. HF/LTV).
    function crossFacetStaticCall(
        bytes memory data,
        bytes4 fallbackSelector
    ) internal view returns (bytes memory) {
        (bool success, bytes memory ret) = address(this).staticcall(data);
        LibRevert.bubbleOnFailureTyped(success, ret, fallbackSelector);
        return ret;
    }
}
