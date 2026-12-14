// src/facets/ForcedSaleFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {SettlementLegFacet} from "./SettlementLegFacet.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLenderSide} from "../libraries/LibLenderSide.sol";
import {LibMetricsHooks} from "../libraries/LibMetricsHooks.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {ITreasuryFeeHost} from "../interfaces/ITreasuryFeeHost.sol";
import {LibFeeFloor} from "../libraries/LibFeeFloor.sol";
import {LibSwap} from "../libraries/LibSwap.sol";
import {LibFallback} from "../libraries/LibFallback.sol";
import {LibSaleSizing} from "../libraries/LibSaleSizing.sol";
import {LibEntitlement} from "../libraries/LibEntitlement.sol";
import {LibDelivery} from "../libraries/LibDelivery.sol";
import {OutflowReason} from "../vault/VaultOutflowTypes.sol";
import {LibSanctionedLock} from "../libraries/LibSanctionedLock.sol";
import {LibCloseoutFreeze} from "../libraries/LibCloseoutFreeze.sol";
import {LibPeriodicInterest} from "../libraries/LibPeriodicInterest.sol";
import {LibInterestPayment, IInterestPaymentHost} from "../libraries/LibInterestPayment.sol";
import {LibEncumbrance} from "../libraries/LibEncumbrance.sol";
import {LibLenderYieldFeeHost} from "../libraries/LibLenderYieldFeeHost.sol";
import {LibLoanClock} from "../libraries/LibLoanClock.sol";
import {LibDefaultRoute} from "../libraries/LibDefaultRoute.sol";
import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {LibPausable} from "../libraries/LibPausable.sol";
import {LibDiscountedLiquidation} from "../libraries/LibDiscountedLiquidation.sol";
import {LibForcedSalePlan} from "../libraries/LibForcedSalePlan.sol";
import {LibForcedSaleSplit} from "../libraries/LibForcedSaleSplit.sol";
import {LibFallbackGate} from "../libraries/LibFallbackGate.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {RiskFacet} from "./RiskFacet.sol";
import {OracleFacet} from "./OracleFacet.sol";
import {SaleFloorFacet} from "./SaleFloorFacet.sol";
import {LibInternalMatchPriority} from "../libraries/LibInternalMatchPriority.sol";

/**
 * @title ForcedSaleFacet
 * @author Vaipakam Developer Team
 * @notice The ONE place a forced sale is sized, sold and divided
 *         (#2796, #2795; design `docs/DesignsAndPlans/ForcedSaleSizingDesign.md`).
 *         A forced sale sells only what the debt needs: the least collateral
 *         whose worst-case proceeds cover the debt plus the largest charges.
 *         The charges are on the debt, the lender is paid first, and what the
 *         sale raised above the lender and the charges goes back to the
 *         borrower (owner decisions 2026-10-25).
 * @dev Part of the Diamond Standard (EIP-2535).
 *
 *      USERS ({ForcedSaleKind}): the periodic-interest settlement
 *      ({RepayPeriodicFacet.settlePeriodicInterest}), the Health-Factor
 *      liquidation on one route ({RiskFacet.triggerLiquidation}) and split
 *      across routes ({RiskSplitLiquidationFacet.triggerLiquidationSplit}),
 *      and the time-based default of liquid collateral
 *      ({DefaultedFacet.triggerDefault}). Each caller keeps its own
 *      preconditions, its failure branch, its terminal transition and its own
 *      lifecycle event; this host owns everything between: the size, the
 *      lien, the pull, the sale and the division of the proceeds.
 *
 *      THE RULE, with `D` the debt the sale settles (periodic: the period's
 *      shortfall; terminal: the borrow balance plus the late fee), `f` the
 *      handling-fee rate, `bMax` the largest keeper-bonus rate
 *      (`cfgMaxLiquidatorIncentiveBps`, lowered by the collateral's
 *      per-asset `liqBonusBps`) and `cap` the liquidation slippage cap:
 *      - need `N = D + ⌈f·D⌉ + ⌈bMax·D⌉`;
 *      - the least `x ≤ C` whose floor (oracle value less `cap`) is `≥ N`
 *        ({LibSaleSizing}); when none covers `N`, all of `C` (`covered =
 *        false`);
 *      - the sale sells the amount the caller's swap quote was built for.
 *        A covered sale accepts any quote from `x` up to {QUOTE_MARGIN_BPS}
 *        above it (never above `C`), because interest accrues every second
 *        and prices tick between the quote and the block; an uncovered sale
 *        accepts only `C`. Any other quote reverts
 *        {ForcedSaleQuoteOutOfRange} and nothing moves. The floor every
 *        route must deliver is that of what was sold, so a filled covered
 *        sale always pays the lender in full;
 *      - with proceeds `P`: bonus `B = b·min(D, P)` first (`b` is the shared
 *        execution-quality curve, {LibEntitlement.liquidatorIncentiveBps},
 *        and zero for a sanctions-flagged caller), lender `L = min(D, P − B)`,
 *        handling fee `F = min(f·D, P − B − L)` subordinated to the lender,
 *        borrower extra `X = P − B − L − F`.
 *
 *      WHERE THE BORROWER'S SHARE GOES. Periodic (the loan stays open): `X`
 *      to the current borrower-position holder's wallet, or held in the
 *      stored borrower's vault for the claim when the holder is flagged or
 *      the wallet refuses it. Terminal: the unsold collateral stays in the
 *      stored borrower's vault under the loan's lien and is named by the
 *      borrower's collateral claim; `X` is held in that vault on the
 *      borrower's surplus row; `claimAsBorrower` pays both.
 *
 *      TRUST MODEL: every mutator is `address(this)`-gated and carries no
 *      reentrancy guard of its own, because every caller already holds the
 *      Diamond guard.
 *
 *      Refresh-together family: this facet + every facet that sells through
 *      it (RepayPeriodicFacet, RiskFacet, RiskSplitLiquidationFacet,
 *      DefaultedFacet). A caller refreshed without the host reverts
 *      `FunctionDoesNotExist` on every forced sale — a hard revert, never a
 *      silent old waterfall.
 */
contract ForcedSaleFacet is IVaipakamErrors {
    /// @notice Which forced sale. Values are append-only.
    enum ForcedSaleKind {
        PeriodicSettlement,
        HealthFactorLiquidation,
        HealthFactorSplitLiquidation,
        TimeBasedDefault
    }

    /// @notice How far above the least covering amount a covered sale's
    ///         quote may be (2%). It absorbs the interest that accrues and
    ///         the price ticks between the moment a keeper builds its swap
    ///         quote and the block that settles it; the extra proceeds go
    ///         back to the borrower like the rest of the extra, so the
    ///         borrower's cost is the slippage on at most this much more
    ///         collateral. Owner decision 2026-10-25 (#2796).
    uint256 public constant QUOTE_MARGIN_BPS = LibForcedSalePlan.QUOTE_MARGIN_BPS;

    /// @notice The size of a forced sale, computed before anything moves.
    /// @param debt    `D`: what the sale must pay the lender.
    /// @param need    `N`: the debt plus the largest handling fee and the
    ///                largest keeper bonus, each rounded up.
    /// @param sell    The least collateral whose floor covers `need`, or all
    ///                of it when none does. A swap quote for exactly this
    ///                amount is always accepted while the plan holds.
    /// @param floor   The least proceeds every route must deliver for `sell`
    ///                (its oracle value less the liquidation slippage cap).
    /// @param covered True when `floor >= need`.
    /// @param maxSell The largest quote a sale accepts now: `sell` plus
    ///                {QUOTE_MARGIN_BPS} (never above the collateral) when
    ///                covered, `sell` itself when not.
    /// @param floorBps The most the sale may lose to the market, in bps of
    ///                the oracle value of what it sells: the per-tier figure
    ///                when the collateral is deep, the pair calm and the
    ///                cushion wide, else the full slippage cap (#3359,
    ///                {SaleFloorFacet.saleFloorBps}). `floor` and every
    ///                route's minimum output are set from it.
    struct ForcedSalePlan {
        uint256 debt;
        uint256 need;
        uint256 sell;
        uint256 floor;
        bool covered;
        uint256 maxSell;
        uint256 floorBps;
    }

    /// @notice What one forced sale did, returned to the caller.
    /// @param sold              False only when every failover route failed
    ///                          on a terminal sale. With `fallbackDeferred`
    ///                          false the fallback is open: nothing was paid,
    ///                          the loan's lien is released and its whole
    ///                          collateral is on the Diamond for the caller's
    ///                          fallback entry.
    /// @param collateralSold    Collateral that reached the Diamond and was sold.
    /// @param proceeds          `P`: lending-asset proceeds that arrived.
    /// @param lenderPaid        What the lender side received (periodic: the
    ///                          sellers' part plus what was held for the
    ///                          position, #3629; terminal: what the stored
    ///                          lender's vault received for the claim, after
    ///                          the ordinary treasury cut on interest).
    /// @param handlingFee       `F`, to the treasury.
    /// @param keeperBonus       `B`, to the caller.
    /// @param borrowerExtra     `X` as the stored borrower's vault received
    ///                          it, held on the surplus row for the claim.
    /// @param fallbackDeferred  True when every route failed but the
    ///                          fallback is not open yet (#3538): the sale
    ///                          was undone, nothing moved, and only the
    ///                          failure was recorded. The caller returns
    ///                          without entering the fallback.
    struct ForcedSaleOutcome {
        bool sold;
        uint256 collateralSold;
        uint256 proceeds;
        uint256 lenderPaid;
        uint256 handlingFee;
        uint256 keeperBonus;
        uint256 borrowerExtra;
        bool fallbackDeferred;
    }

    /// @notice A sale was asked to sell `quoted`, outside the range the plan
    ///         accepts now (`least` to `most`). Nothing moved; quote again.
    error ForcedSaleQuoteOutOfRange(uint256 loanId, uint256 quoted, uint256 least, uint256 most);

    /// @notice No sale of this kind is owed on the loan now (nothing is
    ///         owed, or the kind's own window is not open).
    error ForcedSaleNotDue(uint256 loanId, uint8 kind);

    /// @notice #3538 — every listed route failed on a terminal sale whose
    ///         fallback is not open yet. Raised inside {sellOrRefuse} only,
    ///         and caught by {sellToNeed}, which records the failure.
    error ForcedSaleRoutesFailed(uint256 loanId);

    /// @notice #3538 — every listed swap route failed on a terminal forced
    ///         sale, and the loan's in-kind fallback is not open yet, so the
    ///         sale was undone and nothing moved. The loan stays as it was;
    ///         anyone with a working route may sell it. A sale that fails at
    ///         or after `fallbackOpensAt` moves the loan into the fallback.
    /// @param loanId          The loan.
    /// @param kind            Which forced sale ({ForcedSaleKind}).
    /// @param failedSales     Failed sales in the loan's current record,
    ///                        this one included.
    /// @param fallbackOpensAt The earliest time a failed sale opens the
    ///                        fallback (the first failure plus the minimum
    ///                        span, `LibFallbackGate.MIN_SPAN`).
    /// @param caller          Who submitted the sale.
    /// @custom:event-category informational/liquidation
    event ForcedSaleFallbackDeferred(
        uint256 indexed loanId,
        uint8 indexed kind,
        uint256 failedSales,
        uint256 fallbackOpensAt,
        address indexed caller
    );

    /// @notice Every figure of one forced sale. Nothing is left to be
    ///         inferred from balance changes.
    /// @param loanId            The loan.
    /// @param kind              Which forced sale ({ForcedSaleKind}).
    /// @param debt              `D`.
    /// @param need              `N`.
    /// @param collateralSold    Collateral that reached the Diamond and was sold.
    /// @param proceeds          `P`: lending-asset proceeds that arrived.
    /// @param lenderPaid        What the lender side received (paid to open
    ///                          seller claims, or held for the position), at
    ///                          most `debt`.
    /// @param handlingFee       `F`, to the treasury.
    /// @param keeperBonus       `B`, to the caller.
    /// @param borrowerExtra     `X`, the borrower's share of the proceeds, held
    ///                          in the stored borrower's vault on the surplus
    ///                          row for the borrower-position holder's claim
    ///                          (#3629: never paid to a wallet).
    /// @param collateralUnsold  Collateral the sale left in the borrower's
    ///                          vault (with the open loan, or for the claim).
    /// @param covered           Whether the sale's floor covered the need.
    /// @param keeper            Who submitted the sale and received `B`.
    /// @dev    The breakdown only: the loan's own change is carried by the
    ///         kind's state event in the same transaction
    ///         (`PeriodicInterestAutoLiquidated`, `HFLiquidationTriggered`,
    ///         `LoanDefaulted`), which is what the indexer folds into the
    ///         loan row.
    /// @custom:event-category informational/settlement
    event ForcedSaleSettled(
        uint256 indexed loanId,
        uint8 indexed kind,
        uint256 debt,
        uint256 need,
        uint256 collateralSold,
        uint256 proceeds,
        uint256 lenderPaid,
        uint256 handlingFee,
        uint256 keeperBonus,
        uint256 borrowerExtra,
        uint256 collateralUnsold,
        bool covered,
        address indexed keeper
    );

    /// @dev One sale's working figures, kept in memory so no frame carries
    ///      them all on the stack.
    struct Job {
        uint256 loanId;
        ForcedSaleKind kind;
        uint256 debt;
        uint256 need;
        uint256 unsold;
        uint256 minOut;
        address keeper;
    }

    modifier onlySelf() {
        if (msg.sender != address(this)) revert UnauthorizedCrossFacetCall();
        _;
    }

    // ─── Mutators (Diamond-internal) ────────────────────────────────────

    /**
     * @notice Size, sell and divide one forced sale of `loanId`'s collateral.
     * @dev    The caller has checked the kind's preconditions and holds the
     *         Diamond guard. In order:
     *         1. The plan for the kind's debt; `quotedSell` must lie in the
     *            plan's accepted range ({ForcedSaleQuoteOutOfRange}).
     *         2. The collateral lien falls by `quotedSell` and that much
     *            leaves the stored borrower's vault for the Diamond under the
     *            forced close-out move-out exemption (a flagged borrower
     *            never blocks it). The sale acts on what arrived.
     *         3. The sale, held to the floor of what arrived: the caller's
     *            failover try-list, or for the split kind the caller's legs
     *            (atomic: any failure reverts the whole call).
     *         4. A failover with every route failed: periodic reverts
     *            {PeriodicSettleSwapFailed} (nothing moves). Terminal, with
     *            the fallback open ({LibFallbackGate.opensNow}, #3538):
     *            releases the rest of the lien, brings the rest of the
     *            collateral to the Diamond and returns `sold = false` for the
     *            caller's fallback entry, which finds the loan's whole
     *            collateral there. Terminal, with the fallback not open yet:
     *            the sale runs in its own frame ({sellOrRefuse}), which
     *            reverts {ForcedSaleRoutesFailed} and so undoes the pull;
     *            the failure is recorded, {ForcedSaleFallbackDeferred} is
     *            emitted and `fallbackDeferred = true` is returned with
     *            nothing moved.
     *         5. Otherwise the division (see the contract notes), the kind's
     *            booking and {ForcedSaleSettled}. Each vault movement
     *            refreshes the owner's VPFI tier record at the write (#1820).
     *         Leaves the checkpoint (periodic), the terminal transition, the
     *         NFT status and the lifecycle event to the caller.
     * @param loanId       The loan.
     * @param kind         Which forced sale.
     * @param quotedSell   The collateral amount the caller's quote was built
     *                     for (the split kind: the sum of its legs).
     * @param adapterCalls The failover try-list (empty for the split kind).
     * @param splits       The split legs (empty for every other kind).
     * @param keeper       Who submitted the sale; receives `B`.
     */
    function sellToNeed(
        uint256 loanId,
        ForcedSaleKind kind,
        uint256 quotedSell,
        LibSwap.AdapterCall[] calldata adapterCalls,
        LibSwap.SplitCall[] calldata splits,
        address keeper
    ) external onlySelf returns (ForcedSaleOutcome memory out) {
        // Periodic and split sales never enter the fallback (periodic
        // reverts, a split is atomic), so they need no gate.
        if (kind != ForcedSaleKind.HealthFactorLiquidation && kind != ForcedSaleKind.TimeBasedDefault
            || LibFallbackGate.opensNow(loanId))
        {
            return _sellToNeed(loanId, kind, quotedSell, adapterCalls, splits, keeper, false);
        }
        // #3538 — the fallback is not open: a sale whose routes all fail must
        // change nothing but the record, so it runs in its own frame, which
        // reverts on that outcome and undoes the pull and the lien change.
        try ForcedSaleFacet(address(this)).sellOrRefuse(loanId, kind, quotedSell, adapterCalls, splits, keeper)
            returns (ForcedSaleOutcome memory o)
        {
            return o;
        } catch (bytes memory err) {
            if (err.length != 36 || bytes4(err) != ForcedSaleRoutesFailed.selector) {
                assembly ("memory-safe") {
                    revert(add(err, 0x20), mload(err))
                }
            }
        }
        LibVaipakam.FallbackGate memory g = LibFallbackGate.recordFailure(loanId);
        emit ForcedSaleFallbackDeferred(
            loanId, uint8(kind), g.fails, uint256(g.firstFailAt) + LibFallbackGate.MIN_SPAN, keeper
        );
        out.fallbackDeferred = true;
    }

    /**
     * @notice #3538 — {sellToNeed}'s sale, run in its own frame while the
     *         loan's fallback is not open: the same sale, except that when
     *         every route fails it reverts {ForcedSaleRoutesFailed} so the
     *         pull and the lien change are undone.
     * @dev    Self-call from {sellToNeed} only; same parameters.
     */
    function sellOrRefuse(
        uint256 loanId,
        ForcedSaleKind kind,
        uint256 quotedSell,
        LibSwap.AdapterCall[] calldata adapterCalls,
        LibSwap.SplitCall[] calldata splits,
        address keeper
    ) external onlySelf returns (ForcedSaleOutcome memory) {
        return _sellToNeed(loanId, kind, quotedSell, adapterCalls, splits, keeper, true);
    }

    /// @dev The sale itself. `refuseOnFail` (the fallback is not open):
    ///      every route failing reverts instead of gathering for the fallback.
    function _sellToNeed(
        uint256 loanId,
        ForcedSaleKind kind,
        uint256 quotedSell,
        LibSwap.AdapterCall[] calldata adapterCalls,
        LibSwap.SplitCall[] calldata splits,
        address keeper,
        bool refuseOnFail
    ) private returns (ForcedSaleOutcome memory out) {
        Job memory j;
        (j, out.collateralSold) = _open(loanId, kind, quotedSell, keeper);
        (out.sold, out.proceeds) = _sell(j, out.collateralSold, adapterCalls, splits);
        if (!out.sold) {
            if (kind == ForcedSaleKind.PeriodicSettlement) revert PeriodicSettleSwapFailed(loanId);
            if (refuseOnFail) revert ForcedSaleRoutesFailed(loanId);
            _gatherForFallback(j, out.collateralSold);
            return out;
        }
        _settle(j, out);
    }

    // ─── Internals: sell ────────────────────────────────────────────────

    /// @dev The plan for `kind`, the quote check, and the pull: the lien falls
    ///      by `quotedSell` and that much leaves the stored borrower's vault
    ///      for the Diamond under the forced close-out move-out exemption.
    /// @return j        The sale's working figures, the floor set from what
    ///                  arrived.
    /// @return received The collateral that reached the Diamond.
    function _open(uint256 loanId, ForcedSaleKind kind, uint256 quotedSell, address keeper)
        private
        returns (Job memory j, uint256 received)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        j.loanId = loanId;
        j.kind = kind;
        j.keeper = keeper;
        j.debt = LibForcedSalePlan.debtFor(loan, kind);
        if (j.debt == 0) revert ForcedSaleNotDue(loanId, uint8(kind));
        (ForcedSalePlan memory plan, LibFallback.Rate memory rate) = LibForcedSalePlan.planFor(loan, j.debt);
        if (quotedSell < plan.sell || quotedSell > plan.maxSell) {
            revert ForcedSaleQuoteOutOfRange(loanId, quotedSell, plan.sell, plan.maxSell);
        }
        j.need = plan.need;
        j.unsold = LibLoanCollateral.amount(loan) - quotedSell;
        LibEncumbrance.decrementCollateralLien(loanId, quotedSell);
        received = LibSanctionedLock.pullToDiamond(s, loan.borrower, LibLoanCollateral.asset(loan), quotedSell, loanId, OutflowReason.LIQUIDATION);
        j.minOut = LibSaleSizing.floorAtRate(rate, received, plan.floorBps);
    }

    /// @dev Sell `amount` collateral (on the Diamond) demanding the floor of
    ///      what arrived: the split legs for the split kind (atomic), else the
    ///      failover try-list.
    function _sell(
        Job memory j,
        uint256 amount,
        LibSwap.AdapterCall[] calldata adapterCalls,
        LibSwap.SplitCall[] calldata splits
    ) private returns (bool ok, uint256 got) {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[j.loanId];
        if (j.kind == ForcedSaleKind.HealthFactorSplitLiquidation) {
            got = LibSwap.swapWithSplit(
                j.loanId, LibLoanCollateral.asset(loan), loan.principalAsset, amount, j.minOut, address(this), splits
            );
            ok = true;
        } else {
            (ok, got, ) = LibSwap.swapWithFailover(
                j.loanId, LibLoanCollateral.asset(loan), loan.principalAsset, amount, j.minOut, address(this), adapterCalls
            );
        }
    }

    /// @dev Every failover route failed on a terminal sale. Release what is
    ///      left of the lien, bring the unsold collateral to the Diamond too,
    ///      and make the loan's collateral what is now on the Diamond, so the
    ///      caller's fallback entry finds the whole of it there.
    function _gatherForFallback(Job memory j, uint256 alreadyHere) private {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[j.loanId];
        LibEncumbrance.releaseCollateralLien(j.loanId);
        uint256 rest = j.unsold == 0
            ? 0
            : LibSanctionedLock.pullToDiamond(s, loan.borrower, LibLoanCollateral.asset(loan), j.unsold, j.loanId, OutflowReason.LIQUIDATION);
        LibLoanCollateral.set(loan, alreadyHere + rest);
    }

    // ─── Internals: divide and book ─────────────────────────────────────

    /// @dev A filled sale: divide the proceeds, pay the keeper, book the kind,
    ///      and state every figure ({ForcedSaleSettled}).
    function _settle(Job memory j, ForcedSaleOutcome memory out) private {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[j.loanId];
        LibForcedSaleSplit.Split memory sp = _split(loan, j.debt, out.proceeds, out.collateralSold, j.keeper);
        out.keeperBonus = sp.bonus;
        out.handlingFee = sp.fee;
        // A bonus books nobody by what arrives (LibDelivery outcome 3).
        if (sp.bonus > 0) LibDelivery.pushOut(loan.principalAsset, j.keeper, sp.bonus);

        if (j.kind == ForcedSaleKind.PeriodicSettlement) {
            _bookPeriodic(s, j.loanId, loan, sp, out, j.debt);
            LibLoanCollateral.set(loan, j.unsold);
        } else {
            _bookTerminal(s, j.loanId, loan, sp, out);
            _recordUnsold(s, j.loanId, loan, j.unsold, out.collateralSold);
        }

        emit ForcedSaleSettled(
            j.loanId,
            uint8(j.kind),
            j.debt,
            j.need,
            out.collateralSold,
            out.proceeds,
            out.lenderPaid,
            out.handlingFee,
            out.keeperBonus,
            out.borrowerExtra,
            j.unsold,
            j.minOut >= j.need,
            j.keeper
        );
    }

    /// @dev Resolves the caller's incentive rate, then divides the proceeds
    ///      by the one waterfall, {LibForcedSaleSplit.split}. `sold` prices the
    ///      execution-quality bonus against what was actually sold. A
    ///      sanctions-flagged caller earns no bonus; it stays in the
    ///      waterfall (the HF and periodic entries refuse such a caller
    ///      outright, the time-based default stays open to it).
    function _split(
        LibVaipakam.Loan storage loan,
        uint256 debt,
        uint256 proceeds,
        uint256 sold,
        address keeper
    ) private view returns (LibForcedSaleSplit.Split memory sp) {
        uint256 b;
        if (!LibVaipakam.isSanctionedAddress(keeper)) {
            uint256 expected = LibFallback.expectedSwapOutput(
                address(this), LibLoanCollateral.asset(loan), loan.principalAsset, sold
            );
            b = LibEntitlement.liquidatorIncentiveBps(loan, proceeds, expected);
        }
        sp = LibForcedSaleSplit.split(debt, proceeds, b, LibVaipakam.effectiveLiquidationHandlingFeeBps(loan));
    }

    /// @dev Periodic booking (the loan stays open): the handling fee to the
    ///      treasury, the recovered interest through the one interest booking
    ///      (#3681, `LibInterestPayment` on `RepayPeriodicFacet`, shared with
    ///      the "pay my interest" standing instruction), and the borrower's
    ///      extra held on the surplus row (#3629: neither is paid to a
    ///      wallet). `debt` is the period's gross shortfall the sale was sized
    ///      for; `sp.lender` is what it recovered toward it. The booking
    ///      takes the treasury's share of the interest at the loan's stamped
    ///      rate (lender first on a short recovery) and counts what arrived as
    ///      settled; the caller then advances the period once.
    function _bookPeriodic(
        LibVaipakam.Storage storage s,
        uint256 loanId,
        LibVaipakam.Loan storage loan,
        LibForcedSaleSplit.Split memory sp,
        ForcedSaleOutcome memory out,
        uint256 debt
    ) private {
        // The treasury accrues what reached it (TreasuryFeeFacet). #3396 — a
        // refused share waits in the borrower's vault (Diamond source 2).
        LibFacet.treasuryShareOrPark(2, loan.borrower, loan.principalAsset, sp.fee);
        (out.lenderPaid, ) = abi.decode(
            LibFacet.crossFacetCallReturn(
                abi.encodeCall(
                    IInterestPaymentHost.bookInterestPayment,
                    (loanId, debt, sp.lender, LibInterestPayment.SOURCE_PERIODIC_SALE, loan.borrower)
                ),
                bytes4(0)
            ),
            (uint256, uint256)
        );
        // #3629 (owner decision 2026-11-15) — held for the borrower position,
        // claimable while the loan is open (`ClaimFacet.claimHeldForBorrower`)
        // or with the borrower claim at loan end.
        if (sp.extra > 0) {
            out.borrowerExtra = LibCloseoutFreeze.holdBorrowerExtra(
                s, loanId, loan, LibPositionNFT.ownerOf(loan.borrowerTokenId), loan.principalAsset, sp.extra
            );
        }
    }

    /// @dev Terminal booking (the caller ends the loan): the fee and the
    ///      ordinary treasury cut on the recovered interest to the treasury,
    ///      the lender's share into the stored lender's vault for the claim,
    ///      and the borrower's extra held on the surplus row. The lender's
    ///      share repays principal first, then interest and the late fee;
    ///      only the interest part carries the treasury cut, resolved for the
    ///      current lender-position holder's discounts (#1383).
    function _bookTerminal(
        LibVaipakam.Storage storage s,
        uint256 loanId,
        LibVaipakam.Loan storage loan,
        LibForcedSaleSplit.Split memory sp,
        ForcedSaleOutcome memory out
    ) private {
        // `sp.lender` is already capped at the debt ({_split}), so the
        // interest it recovers never exceeds the interest owed.
        uint256 treasuryInterest;
        uint256 interestRecovered;
        uint256 lenderNet = sp.lender;
        if (sp.lender > loan.principal) {
            interestRecovered = sp.lender - loan.principal;
            // #1832 — terminal seam of the lifetime interest counter: what the
            // sale recovered, not what was owed.
            LibMetricsHooks.onInterestPaid(loan, interestRecovered);
            (treasuryInterest, ) = LibEntitlement.splitTreasury(loan, interestRecovered);
            (, treasuryInterest) = LibLenderYieldFeeHost.resolve(
                loanId, LibPositionNFT.ownerOf(loan.lenderTokenId), interestRecovered, treasuryInterest
            );
            lenderNet = sp.lender - treasuryInterest;
        }
        // #3669 — a frozen treasury never stops the close-out: a refused share
        // waits, liened, in the borrower's vault. #3649 stage 3 — two legs:
        // the handling fee is the treasury's whole, the interest share is
        // split at its floor (fixed at parking when it waits).
        LibFacet.treasuryShareOrPark(2, loan.borrower, loan.principalAsset, sp.fee);
        LibFacet.treasuryShareOrPark(
            2,
            loan.borrower,
            loan.principalAsset,
            treasuryInterest,
            LibFeeFloor.interest(interestRecovered, LibVaipakam.effectiveTreasuryFeeBps(loan))
        );

        // #821 — through the receive-side exemption so a flagged stored lender
        // never blocks the close-out; the claim names what the vault received
        // (#2440).
        // #3669 — a share the token refuses to deposit there parks in the
        // stored borrower's vault under a lien for the lender side; the lender
        // claim releases it. The claim names what was credited.
        bool parked;
        (lenderNet, parked) = abi.decode(
            LibFacet.crossFacetCallReturn(
                abi.encodeWithSelector(
                    SettlementLegFacet.depositLenderShareOrPark.selector,
                    // #3268 — principal first, as booked above.
                    LibVaipakam.LegTerms(
                        loanId,
                        loan.lenderTokenId,
                        LibVaipakam.LegPurpose.Repayment,
                        loan.principalAsset,
                        lenderNet,
                        sp.lender < loan.principal ? sp.lender : loan.principal
                    ),
                    loan.borrower
                ),
                VaultDepositFailed.selector
            ),
            (uint256, bool)
        );
        uint256 lenderKept = LibLenderSide.setFinal(s, loanId, LibVaipakam.ClaimInfo({
            asset: loan.principalAsset,
            amount: lenderNet,
            assetType: LibVaipakam.AssetType.ERC20,
            tokenId: 0,
            quantity: 0,
            claimed: false
        }));
        // #1132 (S10) — the row's writer registers its holder: the current
        // lender-position holder's fail-closed claimant marker lands with the
        // claim itself, whichever entry reached this host. The caller's
        // terminal transition records both holders again; the marker is
        // idempotent (first-write-wins for a still-flagged party).
        LibSanctionedLock.recordFrozenClaimantForLoan(s, loan, true);
        // #592 — reserve VPFI lender proceeds against the unstake path until
        // the current holder claims; ClaimFacet releases.
        if (!parked && loan.principalAsset == s.vpfiToken) {
            LibEncumbrance.encumberLenderProceeds(loanId, loan.lender, loan.principalAsset, lenderKept);
        }
        out.lenderPaid = lenderNet;

        if (sp.extra > 0) {
            out.borrowerExtra = LibCloseoutFreeze.holdBorrowerExtra(
                s, loanId, loan, LibPositionNFT.ownerOf(loan.borrowerTokenId), loan.principalAsset, sp.extra
            );
        }
    }

    /// @dev The borrower's collateral claim after a terminal sale: the
    ///      collateral the sale did not take, still in the stored borrower's
    ///      vault under the loan's lien (which now equals it).
    ///      `ClaimFacet.claimAsBorrower` releases the lien with the payout.
    ///      Written claimed when nothing is left; the claim pays the surplus
    ///      row on its own flag either way. The loan's collateral figure
    ///      becomes what the sale left plus what reached the Diamond, which
    ///      on an ordinary token is the figure it pledged.
    function _recordUnsold(
        LibVaipakam.Storage storage s,
        uint256 loanId,
        LibVaipakam.Loan storage loan,
        uint256 unsold,
        uint256 sold
    ) private {
        s.borrowerClaims[loanId] = LibVaipakam.ClaimInfo({
            asset: LibLoanCollateral.asset(loan),
            amount: unsold,
            assetType: LibVaipakam.AssetType.ERC20,
            tokenId: 0,
            quantity: 0,
            claimed: unsold == 0
        });
        // #1132 (S10) — the borrower-side marker lands with its row, as the
        // lender's does in {_bookTerminal}.
        LibSanctionedLock.recordFrozenClaimantForLoan(s, loan, false);
        LibLoanCollateral.set(loan, unsold + sold);
    }
}
