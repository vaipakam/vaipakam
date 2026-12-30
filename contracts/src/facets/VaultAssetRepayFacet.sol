// src/facets/VaultAssetRepayFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLiveOrder} from "../libraries/LibLiveOrder.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibOwnSpend} from "../libraries/LibOwnSpend.sol";
import {LibVaultOutflow} from "../libraries/LibVaultOutflow.sol";
import {LibRepaymentPayer} from "../libraries/LibRepaymentPayer.sol";
import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibSwap} from "../libraries/LibSwap.sol";
import {LibFallback} from "../libraries/LibFallback.sol";
import {LibTiming} from "../libraries/LibTiming.sol";
import {LibVaultArrival} from "../libraries/LibVaultArrival.sol";
import {LibTreasury} from "../libraries/LibTreasury.sol";
import {LibHolderStepGuard} from "../libraries/LibHolderStepGuard.sol";
import {LibPausable} from "../libraries/LibPausable.sol";
import {LibReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {LibRepayWindow} from "../libraries/LibRepayWindow.sol";
import {OutflowReason} from "../vault/VaultOutflowTypes.sol";
import {ITreasuryFeeHost} from "../interfaces/ITreasuryFeeHost.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {SettlementLegFacet} from "./SettlementLegFacet.sol";
import {TreasuryParkFacet} from "./TreasuryParkFacet.sol";
import {RepayFacet} from "./RepayFacet.sol";
import {RepayPeriodicFacet} from "./RepayPeriodicFacet.sol";
import {VaultOutflowFacet} from "./VaultOutflowFacet.sol";
import {OracleFacet} from "./OracleFacet.sol";

/**
 * @title VaultAssetRepayFacet
 * @author Vaipakam Developer Team
 * @notice #4210 — repay a loan, in full or in part, by selling a token held
 *         free in the holder's own vault (not the loan's lending asset)
 *         through the platform's swap routes, in one step
 *         ({repayWithVaultAsset}). What the sale brings pays the ordinary
 *         repayment; what it leaves over stays in the holder's vault, in the
 *         lending asset, as their own balance. No platform fee on the sale.
 * @dev    Design: `/mnt/project-files/cash-out/designs/4210-repay-with-vault-asset-design.md`,
 *         ruled (option C with ten amendments) by the design thread on
 *         2026-12-08. The step runs in three parts, each under the Diamond's
 *         reentrancy guard, with the guard released between them only for
 *         the ordinary repayment, which takes it itself:
 *
 *         1. The sale. Who may (the borrower side's holder, from the vault
 *            that holds the loan's collateral; never a flagged holder);
 *            what may be sold (the holder's own free balance, {LibOwnSpend},
 *            and on a protected account its Ready balance); the floor (the
 *            higher of the holder's least and the price guard's value less
 *            the swap-to-repay cap, or, unpriced, the holder's least with
 *            their consent); the sale leaves the vault as a holder sale
 *            (`OutflowReason.HOLDER_SALE`), so the one holder-step guard
 *            waits the withdrawal delay and refuses under a lock; it spends
 *            exactly `sellAmount` (`LibSwap.swapWithFailover`, so nothing is
 *            left unsold); and what arrived is measured on the Diamond.
 *         2. The repayment. The holder and the sale source are bound
 *            ({LibRepaymentPayer.FROM_SALE}) and `RepayFacet.repayLoan` /
 *            `repayPartial` runs its one body (amounts, splits, checks and
 *            events, the holder named as payer), handing the legs back here
 *            ({payRepaymentFromSale}, {payPartialFromSale}), which pay them
 *            from this step's proceeds only: a transient budget, refused
 *            above it (`SaleProceedsShort`).
 *         3. The leftover. Pushed to the holder's vault, measured, and
 *            credited as their own balance (never Ready). The step then
 *            checks the Diamond holds exactly what it held before the sale
 *            in both assets (plus any treasury share it keeps as its own
 *            treasury), so it spent no other balance and left no residue.
 *
 *         The holder's own act only: no standing instruction, exit
 *         instruction or keeper runs it. Refused while the platform is
 *         paused or either asset is paused: a paused asset is never traded.
 *         Repayment from a wallet, or from the vault in the lending asset,
 *         stays as it is, and stays open to a flagged holder.
 *
 *         Refreshed together with RepayFacet (which dispatches the legs
 *         here for the sale source) and the leg hosts it reaches
 *         (SettlementLegFacet, TreasuryParkFacet).
 */
contract VaultAssetRepayFacet is IVaipakamErrors {
    // ─── Types ───────────────────────────────────────────────────────

    /// @notice What the holder asks for.
    /// @param loanId         The loan.
    /// @param payAsset       The token to sell from the holder's vault.
    /// @param sellAmount     Exactly how much of it to sell.
    /// @param minOut         The holder's least acceptable output, in the
    ///                       lending asset.
    /// @param full           Repay in full (true) or a part (false).
    /// @param partialAmount  The principal a part repayment retires; ignored
    ///                       for a full one.
    /// @param acceptUnpriced The holder agrees to sell where either asset has
    ///                       no price; then only `minOut` bounds the sale.
    /// @param validUntil     The holder's deadline (a sale is price-exposed).
    struct SaleRepay {
        uint256 loanId;
        address payAsset;
        uint256 sellAmount;
        uint256 minOut;
        bool full;
        uint256 partialAmount;
        bool acceptUnpriced;
        uint64 validUntil;
    }

    /// @notice What {previewRepayWithVaultAsset} finds now.
    /// @param refusal        The first error the step would raise, ABI-encoded,
    ///                       or empty. Sale-outcome refusals (the floor, short
    ///                       proceeds) depend on the routes and are not here.
    /// @param priced         Both assets have a price now.
    /// @param expectedOut    The price guard's value of what is sold, in the
    ///                       lending asset (zero when unpriced).
    /// @param floor          The least the sale would accept, with `minOut`.
    /// @param floorSource    {FLOOR_ORACLE} or {FLOOR_HOLDER}.
    /// @param needed         What the repayment needs now (a snapshot: a
    ///                       loan accrues, so leave a small margin).
    /// @param expectedLeftover `expectedOut` less `needed`, or zero.
    /// @param ownBalance     What the holder may sell of `payAsset` now.
    /// @param holderStepCode The holder-step guard's code, zero when open.
    /// @param opensAt        When the guard opens (zero when open or never).
    struct VaultAssetRepayPreview {
        bytes refusal;
        bool priced;
        uint256 expectedOut;
        uint256 floor;
        uint8 floorSource;
        uint256 needed;
        uint256 expectedLeftover;
        uint256 ownBalance;
        uint8 holderStepCode;
        uint256 opensAt;
    }

    /// @notice The floor came from the price guard's value.
    uint8 internal constant FLOOR_ORACLE = 1;
    /// @notice The floor is the holder's own least (above the guard's value,
    ///         or with no price).
    uint8 internal constant FLOOR_HOLDER = 2;

    // ─── Events ──────────────────────────────────────────────────────

    /// @notice A loan was repaid by selling a token from the holder's vault.
    ///         Beside it: the vault outflow of `sold` (a holder sale), the
    ///         swap attempts, the ordinary repayment's events naming `holder`
    ///         as payer, and the leftover's arrival in the vault.
    /// @param loanId         The loan.
    /// @param holder         The borrower side's holder, who sold and paid.
    /// @param payAsset       The token sold.
    /// @param sold           How much of it was sold (all that was asked).
    /// @param principalAsset The lending asset bought.
    /// @param received       What the sale brought, measured on the Diamond.
    /// @param repaid         What of it paid the repayment's legs.
    /// @param leftover       What reached the holder's vault as own balance
    ///                       (measured).
    /// @param full           A full repayment (true) or a part (false).
    /// @param routeUsed      The swap route that sold it.
    /// @param floor          The least the sale accepted.
    /// @param floorSource    {FLOOR_ORACLE} or {FLOOR_HOLDER}.
    /// @custom:event-category state-change/loan-mutation
    event RepaidWithVaultAsset(
        uint256 indexed loanId,
        address indexed holder,
        address payAsset,
        uint256 sold,
        address principalAsset,
        uint256 received,
        uint256 repaid,
        uint256 leftover,
        bool full,
        uint256 routeUsed,
        uint256 floor,
        uint8 floorSource
    );

    // ─── Errors ──────────────────────────────────────────────────────

    /// @notice Repaying by selling a vault token was asked for a loan that is
    ///         not an ERC-20 loan.
    error VaultAssetRepayNeedsErc20Loan(uint256 loanId);
    /// @notice The token offered for sale is the loan's lending asset (repay
    ///         from the vault directly), or none, or the amount is zero.
    error VaultAssetNotSellable(address payAsset);
    /// @notice An asset has no price and the holder did not both state a least
    ///         output and agree to sell without one.
    error VaultAssetUnpricedNeedsConsent(address payAsset, address principalAsset);
    /// @notice Every route in the holder's list failed or was refused.
    error VaultAssetSaleAllRoutesFailed();
    /// @notice The L2 sequencer is down or inside its recovery grace
    ///         (PLT-090): no sale runs, priced or not. Same signature as the
    ///         liquidation routes' refusal.
    error SequencerUnhealthy();
    /// @notice The sale brought less than its floor.
    error VaultAssetSaleBelowFloor(uint256 received, uint256 floor);
    /// @notice What the sale brought does not cover what the repayment needs;
    ///         nothing moves.
    error SaleProceedsShort(uint256 needed, uint256 received);
    /// @notice After the step the Diamond's balance of `asset` is not what it
    ///         held before the sale (should be impossible).
    error SaleBalanceMoved(address asset, uint256 expected, uint256 actual);

    // ─── The step ────────────────────────────────────────────────────

    /**
     * @notice Repay `r.loanId` by selling exactly `r.sellAmount` of
     *         `r.payAsset` from the caller's own vault balance.
     * @param r     The request.
     * @param calls The swap routes to try, in order (a failing route unwinds
     *              alone and the next is tried).
     */
    function repayWithVaultAsset(SaleRepay calldata r, LibSwap.AdapterCall[] calldata calls) external {
        LibPausable.requireNotPaused();
        LibTiming.requireDeadline(r.validUntil);
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[r.loanId];
        address principalAsset = loan.principalAsset;

        // 1. The sale, under the guard.
        LibReentrancyGuard._enter();
        uint256 baseline = IERC20(principalAsset).balanceOf(address(this));
        (uint256 received, uint256 routeUsed, uint256 floor, uint8 floorSource) = _sell(r, loan, calls, baseline);
        _setBudget(received);
        LibReentrancyGuard._exit();

        // 2. The ordinary repayment, bound to the sale's proceeds.
        LibRepaymentPayer.bind(r.loanId, msg.sender, LibRepaymentPayer.FROM_SALE);
        LibFacet.crossFacetCall(
            r.full
                ? abi.encodeCall(RepayFacet.repayLoan, (r.loanId))
                : abi.encodeCall(RepayFacet.repayPartial, (r.loanId, r.partialAmount)),
            bytes4(0)
        );
        LibRepaymentPayer.clear();

        // 3. The leftover, under the guard, and the balance check.
        LibReentrancyGuard._enter();
        uint256 left = _budget();
        uint256 leftover;
        if (left != 0) {
            // The one arrival seam (#2624): checks the vault is the caller's
            // own, books what arrived and credits it as own balance, outside
            // the Ready balance (Ready is a tag only the holder's own top-up
            // raises).
            leftover = LibVaultArrival.freeMeasured(
                msg.sender, LibFacet.vaultOf(msg.sender), principalAsset, left
            );
        }
        _requireBalance(principalAsset, baseline + _kept());
        _clearBudget();
        LibReentrancyGuard._exit();

        emit RepaidWithVaultAsset(
            r.loanId,
            msg.sender,
            r.payAsset,
            r.sellAmount,
            principalAsset,
            received,
            received - left,
            leftover,
            r.full,
            routeUsed,
            floor,
            floorSource
        );
    }

    // ─── Leg hosts (self-calls from RepayFacet) ──────────────────────

    /// @notice A sale-paid full repayment's legs, from this step's proceeds
    ///         on the Diamond: the treasury share through the fee host, then
    ///         the lender's due (`t.amount`) into the stored lender's vault. A
    ///         leg the token refuses waits in `payer`'s vault under a lien, as
    ///         after a wallet repayment, and the repayment still completes.
    /// @dev    Self-only. The same moves as `VaultRepayFacet.payRepaymentFromVault`
    ///         after its vault outflow; only the source differs.
    /// @return lenderParked Whether the lender's due was parked.
    function payRepaymentFromSale(
        LibVaipakam.LegTerms calldata t,
        address payer,
        uint256 treasuryShare,
        ITreasuryFeeHost.FeeBasis calldata basis
    ) external returns (bool lenderParked) {
        if (msg.sender != address(this)) revert UnauthorizedCrossFacetCall();
        _draw(treasuryShare + t.amount);
        _treasuryShare(payer, t.loanId, t.asset, treasuryShare, basis);
        uint256 credited;
        (credited, lenderParked) = abi.decode(
            LibFacet.crossFacetCallReturn(
                abi.encodeCall(SettlementLegFacet.depositLenderShareOrPark, (t, payer)),
                VaultDepositFailed.selector
            ),
            (uint256, bool)
        );
        if (!lenderParked && credited != t.amount) revert TokenDeliveryShort(t.asset, t.amount, credited);
    }

    /// @notice A sale-paid part repayment's legs, from this step's proceeds:
    ///         `t.amount` held for the lender position (open seller claims
    ///         first), then the treasury share.
    /// @dev    Self-only. The same moves as `VaultRepayFacet.payPartialFromVault`
    ///         after its vault outflow.
    function payPartialFromSale(
        LibVaipakam.LegTerms calldata t,
        address payer,
        uint256 interestGross,
        uint256 interestNet,
        uint256 treasuryShare,
        ITreasuryFeeHost.FeeBasis calldata basis
    ) external {
        if (msg.sender != address(this)) revert UnauthorizedCrossFacetCall();
        _draw(t.amount + treasuryShare);
        uint256 delivered = abi.decode(
            LibFacet.crossFacetCallReturn(
                abi.encodeCall(SettlementLegFacet.holdLenderResidentOrPark, (t, payer, interestGross, interestNet)),
                bytes4(0)
            ),
            (uint256)
        );
        if (delivered != t.amount) revert TokenDeliveryShort(t.asset, t.amount, delivered);
        _treasuryShare(payer, t.loanId, t.asset, treasuryShare, basis);
    }

    // ─── The preview ─────────────────────────────────────────────────

    /**
     * @notice What {repayWithVaultAsset} by `caller` would find now: the
     *         first refusal it would raise before the sale, the figures, and
     *         when the holder-step guard opens.
     */
    function previewRepayWithVaultAsset(
        uint256 loanId,
        address caller,
        address payAsset,
        uint256 sellAmount,
        uint256 minOut,
        bool full,
        uint256 partialAmount
    ) external view returns (VaultAssetRepayPreview memory p) {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        p.ownBalance = payAsset == address(0) ? 0 : LibOwnSpend.available(caller, payAsset);
        (p.holderStepCode, p.opensAt) = VaultOutflowFacet(address(this)).holderStepBlocker(loanId, caller);
        if (loan.assetType == LibVaipakam.AssetType.ERC20 && payAsset != address(0) && payAsset != loan.principalAsset) {
            (p.priced, p.expectedOut, p.floor, p.floorSource) = _floor(payAsset, loan.principalAsset, sellAmount, minOut);
        }
        if (full) {
            p.refusal = _fullRefusal(loan, loanId);
            if (p.refusal.length == 0) p.needed = RepayFacet(address(this)).calculateRepaymentAmount(loanId);
        } else {
            RepayPeriodicFacet.PartialRepayPreview memory pp =
                RepayPeriodicFacet(address(this)).previewPartialRepay(loanId, partialAmount, caller);
            p.needed = pp.payerTotal;
            if (pp.refusal.length != 0) p.refusal = pp.refusal;
        }
        if (p.expectedOut > p.needed) p.expectedLeftover = p.expectedOut - p.needed;
        bytes memory first = _openRefusal(loan, loanId, caller, payAsset, sellAmount, minOut, p.priced);
        if (first.length != 0) p.refusal = first;
    }

    // ─── Internals ───────────────────────────────────────────────────

    /// @dev Source code of {TreasuryParkFacet.treasuryShareOrPark} for a
    ///      share the Diamond holds.
    uint8 private constant FROM_DIAMOND = 2;

    bytes32 private constant BUDGET_SLOT = keccak256("vaipakam.vaultAssetRepay.budget");
    bytes32 private constant RECEIVED_SLOT = keccak256("vaipakam.vaultAssetRepay.received");
    bytes32 private constant KEPT_SLOT = keccak256("vaipakam.vaultAssetRepay.kept");

    /// @dev Part 1: every check, the holder's own balance taken, the sale.
    function _sell(
        SaleRepay calldata r,
        LibVaipakam.Loan storage loan,
        LibSwap.AdapterCall[] calldata calls,
        uint256 baseline
    ) private returns (uint256 received, uint256 routeUsed, uint256 floor, uint8 floorSource) {
        _requireOpen(loan, r.loanId, msg.sender, r.payAsset, r.sellAmount);
        // PLT-090: the sequencer is asked on its own, before any price read,
        // so a sale with no price (one whose read never reaches the
        // sequencer check) cannot run during an outage or its recovery.
        if (!OracleFacet(address(this)).sequencerHealthyRecording()) revert SequencerUnhealthy();
        address principalAsset = loan.principalAsset;
        bool priced;
        (priced,, floor, floorSource) = _floor(r.payAsset, principalAsset, r.sellAmount, r.minOut);
        if (!priced && (r.minOut == 0 || !r.acceptUnpriced)) {
            revert VaultAssetUnpricedNeedsConsent(r.payAsset, principalAsset);
        }
        uint256 payBaseline = IERC20(r.payAsset).balanceOf(address(this));
        LibOwnSpend.spend(msg.sender, r.payAsset, r.sellAmount);
        LibVaultOutflow.toDiamondExact(msg.sender, r.payAsset, r.sellAmount, r.loanId, OutflowReason.HOLDER_SALE);
        bool success;
        (success,, routeUsed) = LibSwap.swapWithFailover(
            r.loanId, r.payAsset, principalAsset, r.sellAmount, floor, address(this), calls
        );
        if (!success) revert VaultAssetSaleAllRoutesFailed();
        // Exact input: the whole amount sold, nothing back on the Diamond.
        _requireBalance(r.payAsset, payBaseline);
        received = IERC20(principalAsset).balanceOf(address(this)) - baseline;
        if (received < floor) revert VaultAssetSaleBelowFloor(received, floor);
        _setReceived(received);
    }

    /// @dev Who may, on what, and when the platform lets it trade. The
    ///      holder-step wait and lock are the outflow policy's, asked as the
    ///      sale leaves the vault.
    function _requireOpen(
        LibVaipakam.Loan storage loan,
        uint256 loanId,
        address caller,
        address payAsset,
        uint256 sellAmount
    ) private view {
        bytes memory e = _callerRefusal(loan, loanId, caller, payAsset, sellAmount);
        if (e.length != 0) {
            assembly ("memory-safe") {
                revert(add(e, 0x20), mload(e))
            }
        }
    }

    /// @dev The refusals before the sale, in the step's order.
    function _callerRefusal(
        LibVaipakam.Loan storage loan,
        uint256 loanId,
        address caller,
        address payAsset,
        uint256 sellAmount
    ) private view returns (bytes memory) {
        if (loan.assetType != LibVaipakam.AssetType.ERC20) {
            return abi.encodeWithSelector(VaultAssetRepayNeedsErc20Loan.selector, loanId);
        }
        // #4537 — a basket loan is repaid from the wallet, the vault's own
        // balance, the payment reserve or a sale of its legs, not this way.
        if (LibLoanCollateral.isBasket(loan)) {
            return abi.encodeWithSelector(LibLoanCollateral.BasketNotSupported.selector, this.repayWithVaultAsset.selector);
        }
        if (LibPositionNFT.holderOrZero(loan.borrowerTokenId) != caller) {
            return abi.encodeWithSelector(NotNFTOwner.selector);
        }
        if (loan.borrower != caller) {
            return abi.encodeWithSelector(CollateralNotInCallersVault.selector, loanId, loan.borrower);
        }
        // The opening screen (PLT-065): a flagged holder is refused (#4210
        // ruling), and so is any holder while a set screen cannot be read.
        // This route sells into the market; the ordinary repayments stay open
        // on an outage, so no close-out depends on it.
        bytes memory screen = LibVaipakam.openingScreenRefusal(caller);
        if (screen.length != 0) return screen;
        if (payAsset == address(0) || payAsset == loan.principalAsset || sellAmount == 0) {
            return abi.encodeWithSelector(VaultAssetNotSellable.selector, payAsset);
        }
        if (LibFacet.isAssetPaused(payAsset)) return abi.encodeWithSelector(AssetPaused.selector, payAsset);
        if (LibFacet.isAssetPaused(loan.principalAsset)) {
            return abi.encodeWithSelector(AssetPaused.selector, loan.principalAsset);
        }
        return "";
    }

    /// @dev The preview's refusal, in the step's order: the pause, the
    ///      caller's, the price consent, the own balance, the guard.
    function _openRefusal(
        LibVaipakam.Loan storage loan,
        uint256 loanId,
        address caller,
        address payAsset,
        uint256 sellAmount,
        uint256 minOut,
        bool priced
    ) private view returns (bytes memory e) {
        if (LibPausable.paused()) return abi.encodeWithSelector(LibPausable.EnforcedPause.selector);
        e = _callerRefusal(loan, loanId, caller, payAsset, sellAmount);
        if (e.length != 0) return e;
        if (!OracleFacet(address(this)).sequencerHealthy()) {
            return abi.encodeWithSelector(SequencerUnhealthy.selector);
        }
        if (!priced && minOut == 0) {
            return abi.encodeWithSelector(VaultAssetUnpricedNeedsConsent.selector, payAsset, loan.principalAsset);
        }
        uint256 own = LibOwnSpend.available(caller, payAsset);
        if (own < sellAmount) {
            return abi.encodeWithSelector(LibOwnSpend.VaultOwnBalanceShort.selector, caller, payAsset, own, sellAmount);
        }
        return LibHolderStepGuard.refusal(loanId, caller, caller);
    }

    /// @dev The loan-level refusal {RepayFacet.repayLoan} raises now, in its
    ///      order: a live intent commit, a status that is neither Active nor
    ///      FallbackPending (every ended loan), then an Active loan whose
    ///      repayment window is closed. Who may pay is {_callerRefusal}'s. The full branch's
    ///      counterpart of {RepayPeriodicFacet.previewPartialRepay}'s refusal;
    ///      `calculateRepaymentAmount` alone reads zero on an ended loan, so
    ///      it cannot stand for this.
    function _fullRefusal(LibVaipakam.Loan storage loan, uint256 loanId) private view returns (bytes memory) {
        if (LibLiveOrder.stops(loanId, LibLiveOrder.OrderEnd.RepaidInFull, address(0))) {
            return abi.encodeWithSelector(IVaipakamErrors.IntentPending.selector, loanId);
        }
        LibVaipakam.LoanStatus st = loan.status;
        if (st != LibVaipakam.LoanStatus.Active && st != LibVaipakam.LoanStatus.FallbackPending) {
            return abi.encodeWithSelector(IVaipakamErrors.InvalidLoanStatus.selector);
        }
        if (st == LibVaipakam.LoanStatus.Active && LibRepayWindow.closedInFull(loan)) {
            return abi.encodeWithSelector(RepayFacet.RepaymentPastGracePeriod.selector);
        }
        return "";
    }

    /// @dev The sale's floor: with both prices, the higher of the holder's
    ///      least and the guard's value less the swap-to-repay cap; without,
    ///      the holder's least. A distrusted price reverts with its read's
    ///      own error, as every price read does.
    function _floor(address payAsset, address principalAsset, uint256 sellAmount, uint256 minOut)
        private
        view
        returns (bool priced, uint256 expected, uint256 floor, uint8 source)
    {
        LibFallback.Rate memory rate;
        (priced, rate) = LibFallback.tryOracleRate(address(this), payAsset, principalAsset);
        if (priced && rate.num != 0) {
            expected = LibFallback.toPrincipal(rate, sellAmount);
            floor = (expected * (LibVaipakam.BASIS_POINTS - LibVaipakam.cfgMaxSwapToRepaySlippageBps()))
                / LibVaipakam.BASIS_POINTS;
        } else {
            priced = false;
        }
        if (minOut > floor) (floor, source) = (minOut, FLOOR_HOLDER);
        else source = FLOOR_ORACLE;
    }

    /// @dev The treasury share from the Diamond; parked in `payer`'s vault
    ///      when the treasury refuses it. What the Diamond keeps as its own
    ///      treasury is counted, so the balance check allows it.
    function _treasuryShare(address payer, uint256 loanId, address asset, uint256 amount, ITreasuryFeeHost.FeeBasis calldata basis)
        private
    {
        if (amount == 0) return;
        (uint256 accrued, bool parked) = abi.decode(
            LibFacet.crossFacetCallReturn(
                abi.encodeCall(TreasuryParkFacet.treasuryShareOrPark, (FROM_DIAMOND, payer, loanId, asset, amount, basis)),
                TreasuryTransferFailed.selector
            ),
            (uint256, bool)
        );
        if (!parked && LibTreasury.current() == address(this)) _addKept(accrued);
    }

    /// @dev Take `amount` from this step's proceeds, refused above them.
    function _draw(uint256 amount) private {
        uint256 left = _budget();
        if (amount > left) revert SaleProceedsShort(amount, _tload(RECEIVED_SLOT));
        _tstore(BUDGET_SLOT, left - amount);
    }

    function _requireBalance(address asset, uint256 expected) private view {
        uint256 actual = IERC20(asset).balanceOf(address(this));
        if (actual != expected) revert SaleBalanceMoved(asset, expected, actual);
    }

    function _setBudget(uint256 v) private {
        _tstore(BUDGET_SLOT, v);
    }

    function _setReceived(uint256 v) private {
        _tstore(RECEIVED_SLOT, v);
    }

    function _addKept(uint256 v) private {
        _tstore(KEPT_SLOT, _tload(KEPT_SLOT) + v);
    }

    function _budget() private view returns (uint256) {
        return _tload(BUDGET_SLOT);
    }

    function _kept() private view returns (uint256) {
        return _tload(KEPT_SLOT);
    }

    function _clearBudget() private {
        _tstore(BUDGET_SLOT, 0);
        _tstore(RECEIVED_SLOT, 0);
        _tstore(KEPT_SLOT, 0);
    }

    function _tstore(bytes32 slot, uint256 v) private {
        assembly {
            tstore(slot, v)
        }
    }

    function _tload(bytes32 slot) private view returns (uint256 v) {
        assembly {
            v := tload(slot)
        }
    }
}
