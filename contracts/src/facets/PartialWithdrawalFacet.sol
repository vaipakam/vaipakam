// src/facets/PartialWithdrawalFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibRefinanceRequest} from "../libraries/LibRefinanceRequest.sol";
import {LibLiveOrder} from "../libraries/LibLiveOrder.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibPriceRead} from "../libraries/LibPriceRead.sol";
import {LibEntitlement} from "../libraries/LibEntitlement.sol";
import {LibVaultOutflow} from "../libraries/LibVaultOutflow.sol";
import {OutflowReason} from "../vault/VaultOutflowTypes.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibAuth} from "../libraries/LibAuth.sol";
import {LibLoanOnTime} from "../libraries/LibLoanOnTime.sol";
import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {LibProtectedAccount} from "../libraries/LibProtectedAccount.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibConsolidation} from "../libraries/LibConsolidation.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {LibNumeraireValue} from "../libraries/LibNumeraireValue.sol";
import {LibRiskMath} from "../libraries/LibRiskMath.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {IBasketHealth} from "../interfaces/IBasketHealth.sol";
import {IBasketLienHost} from "../interfaces/IBasketLienHost.sol";
import {BasketFacet} from "./BasketFacet.sol";
import {OracleFacet} from "./OracleFacet.sol";
import {VaultFactoryFacet} from "./VaultFactoryFacet.sol";
import {CollateralLienFacet} from "./CollateralLienFacet.sol";

/**
 * @title PartialWithdrawalFacet
 * @author Vaipakam Developer Team
 * @notice This facet allows borrowers to withdraw partial collateral from active loans if post-withdrawal Health Factor remains above threshold and LTV below max.
 * @dev Part of Diamond Standard (EIP-2535). Uses shared LibVaipakam storage.
 *      Calculates max withdrawable to maintain min HF (e.g., 150%) and max LTV (e.g., per asset loanInitMaxLtvBps).
 *      Enhanced: Integrated HF validation post-withdrawal (>= min HF) alongside LTV check.
 *      Disallows for illiquid assets ($0 value per specs).
 *      Custom errors, events, ReentrancyGuard. Cross-facet calls for oracle/risk/vault.
 *      Callable only by borrower. Updates loan.collateralAmount.
 *      Expand for Phase 2 (e.g., multi-collateral, governance-configurable threshold).
 */
contract PartialWithdrawalFacet is DiamondReentrancyGuard, DiamondPausable, IVaipakamErrors {
    using SafeERC20 for IERC20;

    /// @notice Emitted when partial collateral is withdrawn.
    /// @param loanId The loan ID.
    /// @param borrower The borrower's address.
    /// @param amount The withdrawn collateral amount.
    /// @param newCollateralAmount The post-withdrawal `loan.collateralAmount`
    ///        (carries the state, not just the `amount` delta — mirrors
    ///        `AddCollateralFacet.CollateralAdded.newCollateralAmount` so
    ///        an indexer can `UPDATE loans SET collateral_amount = ?`
    ///        directly without a read-back or unsafe string arithmetic).
    /// @param newHf The post-withdrawal Health Factor (scaled to 1e18).
    /// @param newLtv The post-withdrawal LTV (in bps).
    /// @custom:event-category state-change/loan-mutation
    event PartialCollateralWithdrawn(
        uint256 indexed loanId,
        address indexed borrower,
        uint256 amount,
        uint256 newCollateralAmount,
        uint256 newHf,
        uint256 newLtv
    );

    /// @notice #4537 — the holder released `amount` of `asset` from leg
    ///         `legIndex` of a basket loan into their vault, free to use.
    ///         The movement itself, with what arrived, is the outflow host's
    ///         `VaultOutflow` (reason `PARTIAL_WITHDRAWAL`).
    /// @param borrower The holder: whose vault received it.
    /// @param vaultOwner Whose vault held it (normally the holder's own; the
    ///        amount then only becomes free there).
    /// @param newLegAmount The leg's amount after the release.
    /// @param newHf The loan's Health Factor after it (1e18).
    /// @param powerValue What the legs left can borrow (1e18 numeraire).
    /// @param debtValue The debt now (1e18 numeraire), at or below that.
    /// @custom:event-category state-change/loan-mutation
    event BasketCollateralWithdrawn(
        uint256 indexed loanId,
        address indexed borrower,
        address indexed asset,
        uint256 legIndex,
        uint256 amount,
        uint256 newLegAmount,
        uint256 newHf,
        uint256 powerValue,
        uint256 debtValue,
        address vaultOwner
    );

    // Facet-specific errors (shared errors inherited from IVaipakamErrors)
    error AmountTooHigh();
    /// @notice #951 (Codex #959 round-5) — a live lender-sale listing pins the
    ///         position's terms for a pending buyer, but the buyer's accept binds
    ///         only the linked loan id + principal, not its live collateral. A
    ///         collateral withdrawal while the listing is open would let the buyer
    ///         pay full principal for a now-under-collateralised loan. Block it;
    ///         the seller cancels the listing to change collateral.
    error SaleListingActive();

    /**
     * @notice Allows borrower to withdraw partial collateral from an active loan.
     * @dev Checks liquidity (must be liquid), simulates post-HF >= min and post-LTV <= max, releases the
     *      amount into the borrower token holder's vault as free balance (#3710), updates loan.collateralAmount.
     *      Moving it to a wallet is the holder's own vault withdrawal.
     *      Reverts if illiquid, low HF, or high LTV post-withdrawal, and
     *      AssetPaused while the loan's principal or collateral asset is
     *      paused (#3887). Refused while the loan is late
     *      ({LibLoanOnTime}): past its due date, or with an interest payment
     *      past its date and short.
     *      Emits PartialCollateralWithdrawn.
     * @param loanId The active loan ID.
     * @param amount The collateral amount to withdraw (must <= max withdrawable).
     */
    function partialWithdrawCollateral(
        uint256 loanId,
        uint256 amount
    ) external nonReentrant whenNotPaused {
        // #921 item 2 (sanctions sweep) — Tier-1 gate. This is a DISCRETIONARY
        // value-out: the borrower pulls excess collateral out of the protocol
        // (loan stays Active), not a close-out that must complete to make an
        // honest counterparty whole. Blocking a flagged caller strands no honest
        // party — the collateral simply stays backing the loan — so screen the
        // caller (the current borrower-position holder who receives the funds),
        // mirroring the EarlyWithdrawal Tier-1 entry. A wallet clean at loan-init
        // but flagged afterward still holds the borrower NFT, so this is the only
        // point that catches it before `vaultWithdrawERC20` pays them out.
        LibVaipakam._assertNotSanctioned(msg.sender);
        // T-090 v1.1 (#389) §5.8 — partial withdraws reduce
        // `loan.collateralAmount` mid-auction; same baseline-drift
        // problem as `addCollateral`. Block while live.
        LibLiveOrder.makeWay(loanId, LibLiveOrder.OrderEnd.CollateralWithdrawn, msg.sender);
        // #2407 — refused while a live refinance request targets the loan.
        LibRefinanceRequest.assertNone(loanId);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        // #951 (Codex #959 round-5) — freeze collateral while a lender-sale
        // listing is live for this loan, so a pending buyer can't be handed a
        // position whose collateral was silently drained after listing. Mirrors
        // the live-intent freeze above. The seller cancels the listing first.
        if (s.loanToSaleOfferId[loanId] != 0) revert SaleListingActive();
        // #594 — consolidate a transferred borrower position into the current
        // holder's vault FIRST, so the collateral lives in their vault and the
        // rest of this flow operates on an ordinary (non-pinned) loan rather
        // than the keep-in-original-vault special case the comment below
        // describes. Skip-not-block (Tier-2): a sanctioned/excluded holder
        // leaves the collateral in the original vault and this op proceeds under
        // its own gating, unchanged.
        LibConsolidation.consolidateToHolder(
            loanId, false, LibConsolidation.Ctx.Tier2CloseOut
        );
        // #569 Codex #572 round-10 P1 — authorize the CURRENT borrower-
        // position NFT holder, not the stored `loan.borrower`. The
        // collateral physically lives in `loan.borrower`'s vault for the
        // life of the loan (never migrated on a position transfer), and a
        // top-up funded by a transferee lands there too. Gating on
        // `loan.borrower == msg.sender` let a borrower who had SOLD their
        // position still pass the HF/LTV checks, decrement the lien, and
        // withdraw collateral (including the transferee's top-up) out of
        // that vault. Requiring the NFT owner — and releasing into their vault —
        // aligns the authority with the entitlement. Common case
        // (`msg.sender == loan.borrower == NFT owner`) is unchanged.
        LibAuth.requireBorrowerNftOwner(loan);
        // A locked account's position gives up no collateral: what leaves the
        // loan is free balance, and lowering the loan's cover is the kind of
        // step a lock exists to stop.
        LibProtectedAccount.requireNotLocked(LibPositionNFT.ownerOf(loan.borrowerTokenId));
        if (loan.status != LibVaipakam.LoanStatus.Active) revert LoanNotActive();
        // While a loan is late, none of its collateral leaves it this way.
        LibLoanOnTime.requireOnTime(loan);
        if (amount == 0 || amount > LibLoanCollateral.amount(loan))
            revert AmountTooHigh();
        // #3887 — the amount that may leave is sized from the loan's two
        // readings, so it is refused while either asset is paused (a paused
        // asset's reading may be the very thing that is wrong).
        LibFacet.requireLoanAssetsNotPaused(loan);

        // Check liquidity: Must be liquid
        _requireLiquid(LibLoanCollateral.asset(loan));

        // Simulate post-withdrawal HF and LTV using a single oracle/decimals load
        uint256 tempCollateral = LibLoanCollateral.amount(loan) - amount;
        ValuationContext memory ctx = _loadValuationContext(loan);
        uint256 collateralUsd = _collateralValue(ctx, tempCollateral);

        uint256 simulatedHf = _hfFromContext(ctx, collateralUsd);
        // #394 Lever A (Codex #647 P1) — this loan's ADMISSION floor snapshot,
        // not the live knob: a later retune must not loosen an open position.
        if (simulatedHf < LibVaipakam.effectiveLoanMinHealthFactor(loan.minHealthFactorAtInit))
            revert HealthFactorTooLow();

        uint256 simulatedLtv = _ltvFromContext(ctx, collateralUsd);
        // #394 Lever A (Codex #647 round-3 P1) — enforce THIS loan's snapshotted
        // admission init-LTV cap (tier buffer included), not just the live
        // per-asset cap, so a depth-tiered loan can't shed its tier buffer.
        uint256 loanInitMaxLtvBps = LibVaipakam.effectiveLoanInitLtvCapBps(
            loan.initLtvCapBpsAtInit,
            LibVaipakam.assetInitLtvCeilingBps(LibLoanCollateral.asset(loan))
        );
        if (simulatedLtv > loanInitMaxLtvBps) revert LTVExceeded();

        // #569 §4.2 (2026-06-13) — decrement the collateral lien by the
        // withdrawn slice BEFORE the guarded vault withdraw. The loan
        // stays Active with reduced collateral, so this is a
        // slice-decrement (not a release). Without it the chokepoint
        // guard sees the full lien and reverts this risk-approved
        // excess-collateral withdrawal. Revert-safe: a downstream
        // withdraw failure rolls back the decrement.
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(
                CollateralLienFacet.decrementCollateralLien.selector,
                loanId,
                amount
            ),
            bytes4(0)
        );

        // #569 round-10 P1 — withdraw from the STORED `loan.borrower`'s
        // vault (where the collateral physically sits and the lien is
        // keyed). #3710 (owner decision 2026-11-19) — the released collateral
        // lands in the borrower token holder's VAULT as free balance, read
        // from the token by the outflow policy, never chosen here. The side
        // was consolidated above, so the holder normally owns that vault and
        // nothing moves: only the lien drops and the amount becomes its own.
        // Reaching a wallet is the holder's own vault withdrawal, under
        // protected mode's delay and lock.
        LibVaultOutflow.toPositionHolder(
            loan.borrower,
            LibVaultOutflow.ERC20,
            LibLoanCollateral.asset(loan),
            0,
            amount,
            loanId,
            loan.borrowerTokenId,
            OutflowReason.PARTIAL_WITHDRAWAL
        );

        // #3710 — the one collateral writer: it marks the loan (cooldown,
        // state number, metadata refresh).
        LibLoanCollateral.reduce(loan, amount);

        emit PartialCollateralWithdrawn(
            loanId,
            msg.sender,
            amount,
            LibLoanCollateral.amount(loan),
            simulatedHf,
            simulatedLtv
        );
    }

    /**
     * @notice Releases `amount` of `asset`, one of basket loan `loanId`'s
     *         collateral assets, into the borrower position holder's vault.
     * @dev    {partialWithdrawCollateral} for a loan that holds several
     *         assets, with the same caller and the same freezes. The whole
     *         loan is read again at the legs that would be left: every one of
     *         them must be liquid and priced now, none paused, the health
     *         factor must stay at or above the loan's opening minimum, and
     *         what the legs can borrow (their opening limits, the weakest-leg
     *         share in force) must still cover the debt.
     *         {BasketFacet.maxBasketWithdrawable} gives the most it allows.
     * @param loanId The active basket loan.
     * @param asset  The leg to release from.
     * @param amount How much to release.
     */
    function withdrawBasketCollateral(uint256 loanId, address asset, uint256 amount)
        external
        nonReentrant
        whenNotPaused
    {
        LibVaipakam._assertNotSanctioned(msg.sender);
        LibLiveOrder.makeWay(loanId, LibLiveOrder.OrderEnd.CollateralWithdrawn, msg.sender);
        LibRefinanceRequest.assertNone(loanId);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        uint256 index = LibLoanCollateral.requireLeg(loan, asset);
        if (s.loanToSaleOfferId[loanId] != 0) revert SaleListingActive();
        LibConsolidation.consolidateToHolder(loanId, false, LibConsolidation.Ctx.Tier2CloseOut);
        LibAuth.requireBorrowerNftOwner(loan);
        // A locked account's position gives up no collateral: what leaves the
        // loan is free balance, and lowering the loan's cover is the kind of
        // step a lock exists to stop.
        LibProtectedAccount.requireNotLocked(LibPositionNFT.ownerOf(loan.borrowerTokenId));
        if (loan.status != LibVaipakam.LoanStatus.Active) revert LoanNotActive();
        // While a loan is late, none of its collateral leaves it this way.
        LibLoanOnTime.requireOnTime(loan);

        LibVaipakam.BasketLeg[] memory legs = LibLoanCollateral.basketLegs(loanId);
        if (amount == 0 || amount > legs[index].amount) revert AmountTooHigh();
        LibFacet.requireLoanAssetsNotPaused(loan);
        uint256[] memory left = new uint256[](legs.length);
        for (uint256 i; i < legs.length; ++i) {
            if (legs[i].amount != 0) _requireLiquid(legs[i].asset);
            left[i] = i == index ? legs[i].amount - amount : legs[i].amount;
        }
        (uint256 newHf,,) = IBasketHealth(address(this)).basketHealthFactorOf(
            loanId, left, _calculateCurrentBorrowBalance(loan)
        );
        if (newHf < LibVaipakam.effectiveLoanMinHealthFactor(loan.minHealthFactorAtInit)) revert HealthFactorTooLow();
        (uint256 powerValue, uint256 debtValue) = BasketFacet(address(this)).basketBorrowingPowerOf(loanId, left);
        if (powerValue < debtValue) revert LTVExceeded();

        // The lien falls first, so the outflow finds the amount free.
        LibFacet.crossFacetCall(
            abi.encodeCall(IBasketLienHost.decrementBasketLegLien, (loanId, index, amount)), bytes4(0)
        );
        LibVaultOutflow.toPositionHolder(
            loan.borrower,
            LibVaultOutflow.ERC20,
            asset,
            0,
            amount,
            loanId,
            loan.borrowerTokenId,
            OutflowReason.PARTIAL_WITHDRAWAL
        );
        LibLoanCollateral.reduceLeg(loan, index, amount);
        emit BasketCollateralWithdrawn(
            loanId, msg.sender, asset, index, amount, left[index], newHf, powerValue, debtValue, loan.borrower
        );
    }

    /// @dev Refuse collateral `asset` that is not liquid now, or whose
    ///      liquidity cannot be read.
    function _requireLiquid(address asset) private view {
        (bool ok, bytes memory ret) =
            LibPriceRead.trySelfRead(abi.encodeWithSelector(OracleFacet.checkLiquidity.selector, asset));
        if (!ok || abi.decode(ret, (LibVaipakam.LiquidityStatus)) != LibVaipakam.LiquidityStatus.Liquid) {
            revert IlliquidAsset();
        }
    }

    /**
     * @notice View function to calculate the maximum withdrawable collateral amount.
     * @dev Simulates withdrawals to find max amount where HF >= min and LTV <= loanInitMaxLtvBps.
     *      Binary search for efficiency (gas-optimized).
     *      Returns 0 for illiquid assets, and while the loan's principal or
     *      collateral asset is paused (#3887) or the loan is late
     *      ({LibLoanOnTime}).
     * @param loanId The loan ID.
     * @return maxAmount The maximum withdrawable collateral amount.
     */
    function calculateMaxWithdrawable(
        uint256 loanId
    ) external view returns (uint256 maxAmount) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];

        // Quick checks
        if (
            loan.status != LibVaipakam.LoanStatus.Active ||
            LibLoanCollateral.amount(loan) == 0
        ) return 0;
        // #3887 — nothing may be withdrawn while either asset is paused.
        if (LibFacet.isLoanAssetPaused(loan)) return 0;
        // Nor while the loan is late.
        if (!LibLoanOnTime.isOnTime(loan)) return 0;
        // Nor while the holder's account is locked or recovered.
        if (LibProtectedAccount.positionLocked(loan.borrowerTokenId)) return 0;

        // Illiquid: 0
        (bool success, bytes memory result) = LibPriceRead.trySelfRead(
            abi.encodeWithSelector(
                OracleFacet.checkLiquidity.selector,
                LibLoanCollateral.asset(loan)
            )
        );
        if (
            !success ||
            abi.decode(result, (LibVaipakam.LiquidityStatus)) !=
            LibVaipakam.LiquidityStatus.Liquid
        ) return 0;

        // Hoist everything invariant across iterations out of the binary
        // search. Previously each iteration called _simulateHF + _simulateLTV,
        // which each re-ran 2 × getAssetPrice + 2 × decimals() — ~60 loop
        // iterations × 8 staticcalls = 480 duplicated cross-facet calls.
        ValuationContext memory ctx = _loadValuationContext(loan);
        // #394 Lever A (Codex #647 round-3 P1) — bound by THIS loan's
        // snapshotted admission init-LTV cap (the tier buffer for a depth-tiered
        // loan), not the looser live per-asset cap.
        uint256 loanInitMaxLtvBps = LibVaipakam.effectiveLoanInitLtvCapBps(
            loan.initLtvCapBpsAtInit,
            LibVaipakam.assetInitLtvCeilingBps(LibLoanCollateral.asset(loan))
        );

        uint256 low = 0;
        uint256 high = LibLoanCollateral.amount(loan);
        while (low < high) {
            uint256 mid = (low + high + 1) / 2; // Ceiling
            uint256 tempCollateral = LibLoanCollateral.amount(loan) - mid;
            uint256 collateralUsd = _collateralValue(ctx, tempCollateral);

            uint256 simHf = _hfFromContext(ctx, collateralUsd);
            uint256 simLtv = _ltvFromContext(ctx, collateralUsd);

            // #394 Lever A (Codex #647 P1) — this loan's snapshotted admission
            // floor (immutable post-admission), not the live knob.
            if (simHf >= LibVaipakam.effectiveLoanMinHealthFactor(loan.minHealthFactorAtInit) && simLtv <= loanInitMaxLtvBps) {
                low = mid;
            } else {
                high = mid - 1;
            }
        }
        return low;
    }

    /// @dev Snapshot of all loan- and oracle-derived values needed to price
    ///      a simulated withdrawal. Fetched once per call in
    ///      partialWithdrawCollateral / calculateMaxWithdrawable and then
    ///      reused for every HF / LTV evaluation. Values are 1e18-scaled
    ///      numeraire figures on the same rule `RiskFacet` uses
    ///      ({LibNumeraireValue}, #2419): the debt rounded up here, each
    ///      simulated collateral amount rounded down in {_collateralValue}.
    struct ValuationContext {
        uint256 borrowValueUsd;
        uint256 collateralPrice;
        uint8 collateralFeedDecimals;
        uint8 collateralTokenDecimals;
        uint256 liqThresholdBps;
    }

    /// @dev Build a ValuationContext for `loan` — two price reads and two
    ///      `decimals()` reads, exactly once.
    function _loadValuationContext(
        LibVaipakam.Loan storage loan
    ) internal view returns (ValuationContext memory ctx) {
        uint256 currentBorrowBalance = _calculateCurrentBorrowBalance(loan);

        (uint256 borrowPrice, uint8 borrowFeedDecimals) = OracleFacet(address(this))
            .getAssetPrice(loan.principalAsset);
        ctx.borrowValueUsd = LibNumeraireValue.toValue(
            currentBorrowBalance,
            borrowPrice,
            borrowFeedDecimals,
            LibNumeraireValue.tokenDecimals(loan.principalAsset),
            true
        );

        (uint256 collateralPrice, uint8 collateralFeedDecimals) = OracleFacet(address(this))
            .getAssetPrice(LibLoanCollateral.asset(loan));
        ctx.collateralPrice = collateralPrice;
        ctx.collateralFeedDecimals = collateralFeedDecimals;
        ctx.collateralTokenDecimals = LibNumeraireValue.tokenDecimals(LibLoanCollateral.asset(loan));

        // PR2 of internal-match work (2026-05-14): per-asset
        // `liqThresholdBps` was retired in favour of per-tier values
        // snapshotted onto the loan at `initiateLoan`. Read the
        // snapshot so partial-withdrawal HF/LTV simulation matches
        // what `RiskFacet.calculateHealthFactor` would compute for
        // this loan today.
        ctx.liqThresholdBps = uint256(loan.liquidationLtvBpsAtInit);
    }

    /// @dev Value of a simulated remaining collateral amount, rounded down.
    function _collateralValue(
        ValuationContext memory ctx,
        uint256 collateralAmount
    ) internal pure returns (uint256) {
        return LibNumeraireValue.toValue(
            collateralAmount,
            ctx.collateralPrice,
            ctx.collateralFeedDecimals,
            ctx.collateralTokenDecimals,
            false
        );
    }

    function _hfFromContext(
        ValuationContext memory ctx,
        uint256 collateralValueUsd
    ) internal pure returns (uint256) {
        // The runtime rule itself, so the simulation can never disagree with
        // `RiskFacet.calculateHealthFactor` (#2419).
        return LibRiskMath.healthFactor(collateralValueUsd, ctx.liqThresholdBps, ctx.borrowValueUsd);
    }

    function _ltvFromContext(
        ValuationContext memory ctx,
        uint256 collateralValueUsd
    ) internal pure returns (uint256) {
        if (collateralValueUsd == 0) return type(uint256).max;
        // The runtime rule, at full precision, as `RiskFacet.calculateLTV` (#2419).
        return LibRiskMath.ltvBps(ctx.borrowValueUsd, collateralValueUsd);
    }

    // `_simulateHF` + `_simulateLTV` (previously here) removed in #148
    // Phase 5 — the mutating path now folds both into a single
    // `_loadValuationContext` + `_hfFromContext` / `_ltvFromContext`
    // call, with the per-iteration loop body inline. See the comment at
    // ~line 161 ("search. Previously each iteration called _simulateHF
    // + _simulateLTV") for the refactor history.

    // Internal helper for current borrow balance with accrued interest
    function _calculateCurrentBorrowBalance(
        LibVaipakam.Loan storage loan
    ) internal view returns (uint256) {
        // #3169 — the same debt RiskFacet values: per-second accrual, net of
        // the periodic credit.
        return LibEntitlement.currentBorrowBalanceOf(loan);
    }
}
