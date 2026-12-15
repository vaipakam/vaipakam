// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibSwap} from "../libraries/LibSwap.sol";
import {LibFallback} from "../libraries/LibFallback.sol";
import {LibSaleSizing} from "../libraries/LibSaleSizing.sol";
import {LibDelivery} from "../libraries/LibDelivery.sol";
import {LibSanctionedLock} from "../libraries/LibSanctionedLock.sol";
import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibForcedSalePlan} from "../libraries/LibForcedSalePlan.sol";
import {LibForcedSaleSplit} from "../libraries/LibForcedSaleSplit.sol";
import {LibForcedSaleBook} from "../libraries/LibForcedSaleBook.sol";
import {LibBasketSale} from "../libraries/LibBasketSale.sol";
import {LibEntitlement} from "../libraries/LibEntitlement.sol";
import {LibInterestLedger} from "../libraries/LibInterestLedger.sol";
import {LibPeriodicInterest} from "../libraries/LibPeriodicInterest.sol";
import {LibLenderYieldFeeHost} from "../libraries/LibLenderYieldFeeHost.sol";
import {LibFeeFloor} from "../libraries/LibFeeFloor.sol";
import {OutflowReason} from "../vault/VaultOutflowTypes.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {IBasketLienHost} from "../interfaces/IBasketLienHost.sol";
import {IBasketHealth} from "../interfaces/IBasketHealth.sol";
import {ForcedSaleFacet} from "./ForcedSaleFacet.sol";
import {SettlementLegFacet} from "./SettlementLegFacet.sol";

/**
 * @title BasketSaleFacet
 * @author Vaipakam Developer Team
 * @notice #4537 part C — the ONE place a basket loan's legs are sold to close
 *         it: the chain's leg order, each leg under its own floor, sold to
 *         need, one capped reward, one event per leg sold or returned. The
 *         plan is `LibBasketSale`'s, which the preview here reads too.
 *         Design: designs/notes/2026-12-14-basket-collateral-design.md §3.4,
 *         with the closing-step ruling and Security's five conditions.
 * @dev Part of the Diamond Standard (EIP-2535). Its own facet because
 *      ForcedSaleFacet has no EIP-170 room; the proceeds are booked by the
 *      same terminal rule (`LibForcedSaleBook`), never a copy.
 *
 *      WHAT THIS STEP CARRIES NOW (C1): the two steps that close the loan,
 *      the Health-Factor liquidation's closing form and the time-based
 *      default (`ForcedSaleKind.HealthFactorLiquidation`, `TimeBasedDefault`).
 *      The caller (the basket liquidation entry, the default) owns its own
 *      preconditions and the loan's terminal transition, as with
 *      `ForcedSaleFacet.sellToNeed`. Any other kind is refused by name
 *      ({BasketSaleKindNotCarried}). Since C2b it also carries the
 *      liquidation's REDUCING form ({reduceBasketOrClose}), which sells to
 *      the close factor's slice, books it as the single-asset partial does
 *      and leaves the loan open, or goes on to close in the same call.
 *
 *      A LEG WHOSE EVERY ROUTE FAILS: the walk never moves on to a thinner
 *      leg. Until the basket's in-kind close-out is built (part C4), the whole
 *      step reverts {BasketLegSaleFailed} naming the leg, so nothing moves;
 *      C4 turns that branch into the in-kind close-out over what is left.
 *
 *      TRUST MODEL: the mutator is `address(this)`-gated and carries no
 *      reentrancy guard of its own, because every caller already holds the
 *      Diamond guard.
 */
contract BasketSaleFacet is IVaipakamErrors {
    /// @notice What a basket sale did, for its caller.
    struct BasketSaleOutcome {
        uint256 proceeds;
        uint256 lenderPaid;
        uint256 handlingFee;
        uint256 keeperBonus;
        uint256 borrowerExtra;
    }

    /// @notice One set of quotes: one amount and one failover try-list per
    ///         leg, in the order of the plan it answers.
    struct LegQuotes {
        uint256[] quotes;
        LibSwap.AdapterCall[][] calls;
    }

    /// @notice What the reducing form did, for its caller.
    /// @param escalated       Whether the call went on to close the loan
    ///                        (the outcome is then the close's).
    /// @param hfAfter         The basket health factor the reduce left (1e18);
    ///                        zero when it escalated.
    /// @param proceeds        What the reduce's leg sales raised.
    /// @param principalRepaid The principal the reduce retired.
    /// @param interestPaid    The interest it paid (the late fee apart).
    /// @param lateFee         The late fee on the principal retired.
    /// @param lenderPaid      What it held for the lender side.
    /// @param handlingFee     The treasury's handling fee.
    /// @param keeperBonus     The caller's reward.
    struct ReduceOutcome {
        bool escalated;
        uint256 hfAfter;
        uint256 proceeds;
        uint256 principalRepaid;
        uint256 interestPaid;
        uint256 lateFee;
        uint256 lenderPaid;
        uint256 handlingFee;
        uint256 keeperBonus;
    }

    /// @notice How the reduce's proceeds `raised` divide, by the single-asset
    ///         partial's rule, and the health they would leave.
    /// @param covers    Whether `raised` pays the segment's interest with its
    ///                  charges (otherwise the reduce cannot be booked).
    /// @param repaid    Interest plus principal retired (`I + x`).
    /// @param lateFee   The late fee on `x`.
    /// @param bonus     The caller's reward on `repaid`.
    /// @param fee       The handling fee (the rest of `raised`).
    /// @param debtAfter The debt the loan would carry after.
    /// @param hf        The basket health factor at the legs given and
    ///                  `debtAfter` (part A2's one valuation).
    struct ReduceSplit {
        bool covers;
        uint256 repaid;
        uint256 lateFee;
        uint256 bonus;
        uint256 fee;
        uint256 debtAfter;
        uint256 hf;
    }

    /// @notice What the reducing-form preview finds: the reduce plan, whether
    ///         the call would go on to close (assuming each reduce leg raises
    ///         only its floor), the leg amounts and the proceeds at that
    ///         point, and the close plan the close quotes answer there.
    struct ReducePreview {
        LibBasketSale.Plan reduce;
        bool escalates;
        uint256[] legAmounts;
        uint256 raised;
        uint256 hfAfter;
        LibBasketSale.Plan close;
    }

    /// @dev The sale's working figures.
    struct Job {
        uint256 loanId;
        ForcedSaleFacet.ForcedSaleKind kind;
        address keeper;
        uint256 expected;
    }

    /// @notice A basket sale was asked for a kind this host does not carry.
    error BasketSaleKindNotCarried(uint256 loanId, uint8 kind);

    /// @notice The caller's quotes do not match the basket's legs (one per
    ///         leg, in the plan's order).
    error BasketQuoteCount(uint256 loanId, uint256 given, uint256 legs);

    /// @notice Leg `asset` was quoted outside the plan's range (`least` to
    ///         `most`; both zero when the plan sells none of it). Nothing
    ///         moved; quote again.
    error BasketLegQuoteOutOfRange(uint256 loanId, address asset, uint256 quoted, uint256 least, uint256 most);

    /// @notice Every sale route for leg `asset` failed. The walk never moves
    ///         on to another leg in its place; nothing moved.
    error BasketLegSaleFailed(uint256 loanId, address asset);

    /// @notice A basket sale was asked for on a loan that is not a basket.
    error NotABasketLoan(uint256 loanId);

    /// @notice A basket sale was asked for while nothing is owed.
    error BasketSaleNotDue(uint256 loanId);

    /// @notice The reducing form had to go on to close the loan (a leg sale
    ///         would lower its health, or health stays below 1), and the call
    ///         carried no close quotes. Nothing moved; quote both sets
    ///         ({previewBasketReduce}).
    error BasketCloseQuotesMissing(uint256 loanId);

    /// @notice The reduce left the stored health at `stored`, below 1, where
    ///         the one valuation said `predicted`. Should be impossible.
    error BasketReduceHealthMismatch(uint256 loanId, uint256 predicted, uint256 stored);

    /// @notice One leg of a basket was sold: `amountSold` of `asset` left the
    ///         stored borrower's vault and raised `proceeds` of the lending
    ///         asset on the Diamond, under the leg's own floor `floorBps`.
    /// @custom:event-category informational/liquidation
    event BasketLegSold(
        uint256 indexed loanId,
        address indexed asset,
        uint256 amountSold,
        uint256 proceeds,
        uint256 floorBps,
        uint8 kind
    );

    /// @notice What was left of one leg after a step that closed the loan
    ///         went, in kind and released from the lien, to `to`'s vault (the
    ///         borrower position holder's).
    /// @custom:event-category informational/liquidation
    event BasketLegReturned(uint256 indexed loanId, address indexed asset, uint256 amount, address indexed to);

    /// @notice A basket close-out's division: what the leg sales raised in
    ///         all, the lender side's share, the handling fee, the caller's
    ///         one reward and the borrower's extra held for the borrower
    ///         position.
    /// @custom:event-category informational/settlement
    event BasketSaleSettled(
        uint256 indexed loanId,
        uint8 kind,
        uint256 debt,
        uint256 need,
        uint256 proceeds,
        uint256 lenderPaid,
        uint256 handlingFee,
        uint256 keeperBonus,
        uint256 borrowerExtra,
        address indexed keeper
    );

    /// @notice #4537 C2b — the reducing form settled and left the loan open:
    ///         of `proceeds`, `principalRepaid` and `interestPaid` (and the late
    ///         fee) went to the debt, `lenderPaid` was held for the lender
    ///         side, `handlingFee` to the treasury and `keeperBonus` to the
    ///         caller. `slice` and `need` are the plan's.
    /// @custom:event-category informational/settlement
    event BasketReduceSettled(
        uint256 indexed loanId,
        uint256 slice,
        uint256 need,
        uint256 proceeds,
        uint256 principalRepaid,
        uint256 interestPaid,
        uint256 lateFee,
        uint256 lenderPaid,
        uint256 handlingFee,
        uint256 keeperBonus,
        address indexed keeper
    );

    modifier onlySelf() {
        if (msg.sender != address(this)) revert UnauthorizedCrossFacetCall();
        _;
    }

    // ─── Mutator (Diamond-internal) ──────────────────────────────────────

    /**
     * @notice Sell basket loan `loanId`'s legs to close it: in the plan's
     *         order, each leg only for what is still uncovered, each under its
     *         own floor, stopping once the need is covered. What is left of
     *         every leg returns in kind to the borrower position holder's
     *         vault. The proceeds are divided by the single-asset rule with
     *         one reward over the whole sale.
     * @dev Self-call only, from a caller that holds the Diamond guard and has
     *      checked its own trigger.
     * @param loanId       The basket loan.
     * @param kind         `HealthFactorLiquidation` (the closing form) or
     *                     `TimeBasedDefault`.
     * @param quotes       One amount per leg, in the plan's order
     *                     ({previewBasketSale}): what the caller's swap data
     *                     for that leg was built for. The first leg's range
     *                     is the preview's; each later leg's is sized when
     *                     it is reached, against the need less what the
     *                     earlier legs actually raised, so a caller sizes it by
     *                     simulating the earlier sales. A quote for a leg the
     *                     sale never reaches is ignored.
     * @param adapterCalls One failover try-list per leg, in the same order.
     * @param keeper       Who is paid the reward (none if sanctions-flagged).
     */
    function sellBasketToNeed(
        uint256 loanId,
        ForcedSaleFacet.ForcedSaleKind kind,
        uint256[] calldata quotes,
        LibSwap.AdapterCall[][] calldata adapterCalls,
        address keeper
    ) external onlySelf returns (BasketSaleOutcome memory out) {
        if (kind != ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation
            && kind != ForcedSaleFacet.ForcedSaleKind.TimeBasedDefault)
        {
            revert BasketSaleKindNotCarried(loanId, uint8(kind));
        }
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        if (!LibLoanCollateral.isBasket(loan)) revert NotABasketLoan(loanId);
        uint256 debt = LibForcedSalePlan.debtFor(loan, kind);
        if (debt == 0) revert BasketSaleNotDue(loanId);
        LibBasketSale.Plan memory p = LibBasketSale.planFor(loan, debt);
        if (quotes.length != p.legs.length || adapterCalls.length != p.legs.length) {
            revert BasketQuoteCount(loanId, quotes.length, p.legs.length);
        }

        Job memory j = Job({loanId: loanId, kind: kind, keeper: keeper, expected: 0});
        for (uint256 k; k < p.legs.length && out.proceeds < p.need; ++k) {
            LibBasketSale.LegPlan memory lp = p.legs[k];
            if (lp.pledged == 0) continue;
            // Re-size against what is still unraised after the earlier legs'
            // ACTUAL proceeds, so a later leg sells only for what remains.
            LibBasketSale.sizeLeg(loan, lp, p.need - out.proceeds);
            if (quotes[k] < lp.sell || quotes[k] > lp.maxSell) {
                revert BasketLegQuoteOutOfRange(loanId, lp.asset, quotes[k], lp.sell, lp.maxSell);
            }
            out.proceeds += _sellLeg(j, loan, lp, quotes[k], adapterCalls[k]);
        }
        _settle(j, loan, p, out);
    }

    /**
     * @notice #4537 C2b — the reducing form of the basket liquidation: sell
     *         the legs, in the plan's order and each under its own floor, to
     *         the need of the debt slice ({LibBasketSale.planReduce}), then
     *         book the slice once, as the single-asset partial books it,
     *         leaving the loan open. The call goes on to close the loan in
     *         the same call, selling to the terminal need with the close
     *         quotes and counting what the reduce raised, when:
     *         - a leg's sale would leave the basket's health below what it
     *           was before that leg (the per-leg check, after each leg);
     *         - health after the reduce is still below 1; or
     *         - the reduce cannot be booked as a partial (its proceeds do not
     *           pay the segment's interest, or would retire all principal).
     *         The reward is paid once over the whole call.
     * @dev Self-call only, from the basket liquidation entry, which holds the
     *      Diamond guard and has checked the health range. Each health figure
     *      is part A2's `basketHealthFactorOf` at the legs as they stand and
     *      the debt the proceeds so far would leave, so the check and the
     *      preview read one valuation.
     * @param loanId   The basket loan.
     * @param hfBefore The basket health factor that opened the call.
     * @param reduce   The reduce quotes, in {LibBasketSale.planReduce}'s order.
     * @param close    The close quotes, in the order of the close plan on the
     *                 legs as the reduce left them; may be empty when the call
     *                 does not go on to close.
     * @param keeper   Who is paid the reward (none if sanctions-flagged).
     */
    function reduceBasketOrClose(
        uint256 loanId,
        uint256 hfBefore,
        LegQuotes calldata reduce,
        LegQuotes calldata close,
        address keeper
    ) external onlySelf returns (ReduceOutcome memory r, BasketSaleOutcome memory out) {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        if (!LibLoanCollateral.isBasket(loan)) revert NotABasketLoan(loanId);
        LibBasketSale.Plan memory p = LibBasketSale.planReduce(loan);
        if (p.debt == 0) revert BasketSaleNotDue(loanId);
        _requireCount(loanId, reduce, p.legs.length);

        Job memory j = Job({
            loanId: loanId,
            kind: ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation,
            keeper: keeper,
            expected: 0
        });
        (bool escalate, ReduceSplit memory sp, uint256 interestDue) = _sellReduce(j, loan, p, hfBefore, reduce, r);
        if (escalate) {
            r.escalated = true;
            out = _closeAfter(j, loan, r.proceeds, close);
            return (r, out);
        }
        _bookReduce(j, loan, p, interestDue, sp, r);
    }

    // ─── View ────────────────────────────────────────────────────────────

    /**
     * @notice The plan a basket close-out of `kind` would enforce now: the
     *         debt, the need, the reward cap, whether the legs' floors cover
     *         the need, and per leg in sale order its tier, floor, the least
     *         amount the sale sells and the largest quote accepted. The
     *         first leg's range binds as shown; a later leg's assumes the
     *         earlier legs raise only their floors, and the sale re-sizes it
     *         against what they actually raised.
     * @dev Reverts {NotABasketLoan} for a loan that is not a basket and
     *      {BasketSaleNotDue} when nothing is owed. A price the guard does not
     *      vouch for reverts with the price reader's own error.
     */
    function previewBasketSale(uint256 loanId, ForcedSaleFacet.ForcedSaleKind kind)
        external
        view
        returns (LibBasketSale.Plan memory p)
    {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        if (!LibLoanCollateral.isBasket(loan)) revert NotABasketLoan(loanId);
        uint256 debt = LibForcedSalePlan.debtFor(loan, kind);
        if (debt == 0) revert BasketSaleNotDue(loanId);
        p = LibBasketSale.planFor(loan, debt);
    }

    /**
     * @notice #4537 C2b — what {reduceBasketOrClose} would do now: the reduce
     *         plan (debt slice, need, legs in order with each leg's range),
     *         whether the call would go on to close, and at that point the
     *         leg amounts (stored leg order), the proceeds raised and the
     *         close plan the close quotes must answer. It assumes each reduce
     *         leg raises only its floor; the sale reads what the legs
     *         actually raise, by the same rule ({reduceSplit}). When it does
     *         not escalate, `hfAfter` is the health the reduce would leave.
     * @dev Reverts {NotABasketLoan} and {BasketSaleNotDue} as the sale does.
     */
    function previewBasketReduce(uint256 loanId) external view returns (ReducePreview memory v) {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        if (!LibLoanCollateral.isBasket(loan)) revert NotABasketLoan(loanId);
        if (LibVaipakam.cfgMaxPartialLiquidationCloseFactorBps() >= LibVaipakam.BASIS_POINTS) {
            // A whole-debt slice is the close itself: the trigger runs the
            // close directly, with the close quote set alone.
            v.escalates = true;
            v.close = LibBasketSale.planFor(
                loan, LibForcedSalePlan.debtFor(loan, ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation)
            );
            return v;
        }
        v.reduce = LibBasketSale.planReduce(loan);
        if (v.reduce.debt == 0) revert BasketSaleNotDue(loanId);
        (uint256 hfPrev,,) = IBasketHealth(address(this)).basketHealthFactor(loanId);
        uint256 interestDue = _interestDue(loan);
        LibVaipakam.BasketLeg[] memory legs = LibLoanCollateral.legs(loan);
        v.legAmounts = new uint256[](legs.length);
        for (uint256 i; i < legs.length; ++i) v.legAmounts[i] = legs[i].amount;
        ReduceSplit memory sp;
        for (uint256 k; k < v.reduce.legs.length && v.raised < v.reduce.need; ++k) {
            LibBasketSale.LegPlan memory lp = v.reduce.legs[k];
            if (lp.sell == 0) continue;
            v.legAmounts[lp.index] -= lp.sell;
            v.raised += lp.floor;
            sp = reduceSplit(loan, v.legAmounts, interestDue, v.raised, v.reduce.bonusCapBps);
            if (sp.hf < hfPrev) {
                v.escalates = true;
                break;
            }
            if (sp.covers && sp.hf >= _targetHf()) break;
            hfPrev = sp.hf;
        }
        if (!v.escalates) {
            v.escalates = !sp.covers || sp.repaid - interestDue >= loan.principal || sp.hf < LibVaipakam.HF_SCALE;
        }
        if (!v.escalates) {
            v.hfAfter = sp.hf;
            return v;
        }
        for (uint256 i; i < legs.length; ++i) legs[i].amount = v.legAmounts[i];
        v.close = LibBasketSale.planAt(
            loan,
            legs,
            LibForcedSalePlan.debtFor(loan, ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation),
            v.raised
        );
    }

    /**
     * @notice How the reduce's proceeds `raised` would divide at reward rate
     *         `bonusBps`, and the basket health they would leave at leg
     *         amounts `legAmounts` (stored leg order). The one rule the sale's
     *         per-leg check, its booking and {previewBasketReduce} read.
     * @dev The split is the single-asset partial's (`RiskFacet`): with `I`
     *      the segment's interest due, `b` the reward rate, `f` the handling
     *      fee and `l` the late-fee rate now, `k = BPS + b + f`, the principal
     *      retired is `x = (raised * BPS - I * k) / (k + l)`; the reward and
     *      the handling fee are on `I + x` only. When `raised` does not pay
     *      `I` with its charges, `covers` is false and the debt after is the
     *      interest left unpaid on top of the principal.
     */
    function reduceSplit(
        LibVaipakam.Loan storage loan,
        uint256[] memory legAmounts,
        uint256 interestDue,
        uint256 raised,
        uint256 bonusBps
    ) internal view returns (ReduceSplit memory sp) {
        uint256 k = LibVaipakam.BASIS_POINTS + bonusBps + LibVaipakam.effectiveLiquidationHandlingFeeBps(loan);
        if (raised * LibVaipakam.BASIS_POINTS < interestDue * k) {
            uint256 paid = (raised * LibVaipakam.BASIS_POINTS) / k;
            sp.debtAfter = loan.principal + interestDue - paid;
        } else {
            sp.covers = true;
            uint256 x = (raised * LibVaipakam.BASIS_POINTS - interestDue * k)
                / (k + LibVaipakam.loanLateFeeBpsAt(loan, block.timestamp));
            sp.lateFee = LibVaipakam.lateFeeOnPrincipal(loan, x, block.timestamp);
            sp.repaid = interestDue + x;
            sp.bonus = (sp.repaid * bonusBps) / LibVaipakam.BASIS_POINTS;
            sp.fee = raised - sp.repaid - sp.lateFee - sp.bonus;
            sp.debtAfter = x >= loan.principal ? 0 : loan.principal - x;
        }
        (sp.hf,,) = IBasketHealth(address(this)).basketHealthFactorOf(loan.id, legAmounts, sp.debtAfter);
    }

    // ─── Internals ───────────────────────────────────────────────────────

    /// @dev The quote sets must hold one quote and one try-list per leg.
    function _requireCount(uint256 loanId, LegQuotes calldata q, uint256 n) private pure {
        if (q.quotes.length != n || q.calls.length != n) revert BasketQuoteCount(loanId, q.quotes.length, n);
    }

    /// @dev The segment's interest due now: the gross accrual less the
    ///      periodic credit already forwarded (`LibEntitlement`).
    function _interestDue(LibVaipakam.Loan storage loan) private view returns (uint256 due) {
        (due,) = LibEntitlement.splitSettledInterest(loan, LibEntitlement.grossBorrowInterest(loan));
    }

    /// @dev The target health a reduce stops selling at (1e18 scale): the
    ///      single-asset partial liquidation's ceiling, read once per leg.
    function _targetHf() private view returns (uint256) {
        return LibVaipakam.cfgPartialLiqTargetHfCeilingBps() * (LibVaipakam.HF_SCALE / LibVaipakam.BASIS_POINTS);
    }

    /// @dev The legs' stored amounts, in leg order.
    function _storedAmounts(LibVaipakam.Loan storage loan) private view returns (uint256[] memory a) {
        LibVaipakam.BasketLeg[] memory legs = LibLoanCollateral.legs(loan);
        a = new uint256[](legs.length);
        for (uint256 i; i < legs.length; ++i) a[i] = legs[i].amount;
    }

    /// @dev The reduce's sales: each leg in the plan's order, re-sized against
    ///      what is still unraised, with the per-leg health check after each
    ///      (at the largest reward the plan reserved, so the health it reads
    ///      is the least the reduce could leave). Returns whether the call
    ///      must go on to close, and the split the reduce would book.
    function _sellReduce(
        Job memory j,
        LibVaipakam.Loan storage loan,
        LibBasketSale.Plan memory p,
        uint256 hfPrev,
        LegQuotes calldata reduce,
        ReduceOutcome memory r
    ) private returns (bool escalate, ReduceSplit memory sp, uint256 interestDue) {
        interestDue = _interestDue(loan);
        for (uint256 k; k < p.legs.length && r.proceeds < p.need; ++k) {
            if (p.legs[k].pledged == 0) continue;
            r.proceeds += _sellPlanned(j, loan, p.legs[k], p.need - r.proceeds, reduce.quotes[k], reduce.calls[k]);
            sp = reduceSplit(loan, _storedAmounts(loan), interestDue, r.proceeds, p.bonusCapBps);
            if (sp.hf < hfPrev) return (true, sp, interestDue);
            // The single-asset partial's over-sale guard: no further leg once
            // the loan is back to the target health.
            if (sp.covers && sp.hf >= _targetHf()) break;
            hfPrev = sp.hf;
        }
        uint256 rewardBps = LibVaipakam.isSanctionedAddress(j.keeper)
            ? 0
            : LibBasketSale.rewardBps(p.bonusCapBps, r.proceeds, j.expected);
        sp = reduceSplit(loan, _storedAmounts(loan), interestDue, r.proceeds, rewardBps);
        escalate = !sp.covers || sp.repaid - interestDue >= loan.principal || sp.hf < LibVaipakam.HF_SCALE;
    }

    /// @dev Size one planned leg against `left`, refuse a quote outside its
    ///      range by name (nothing sold), and sell it.
    function _sellPlanned(
        Job memory j,
        LibVaipakam.Loan storage loan,
        LibBasketSale.LegPlan memory lp,
        uint256 left,
        uint256 quote,
        LibSwap.AdapterCall[] calldata calls
    ) private returns (uint256) {
        LibBasketSale.sizeLeg(loan, lp, left);
        if (quote < lp.sell || quote > lp.maxSell) {
            revert BasketLegQuoteOutOfRange(j.loanId, lp.asset, quote, lp.sell, lp.maxSell);
        }
        return _sellLeg(j, loan, lp, quote, calls);
    }

    /// @dev The escalation: plan the close on the legs as the reduce left
    ///      them, with what the reduce raised counted, sell to the terminal
    ///      need with the close quotes, and settle the whole call once (one
    ///      reward over every leg sold).
    function _closeAfter(Job memory j, LibVaipakam.Loan storage loan, uint256 raised, LegQuotes calldata close)
        private
        returns (BasketSaleOutcome memory out)
    {
        if (close.quotes.length == 0) revert BasketCloseQuotesMissing(j.loanId);
        LibBasketSale.Plan memory cp = LibBasketSale.planAt(
            loan, LibLoanCollateral.legs(loan), LibForcedSalePlan.debtFor(loan, j.kind), raised
        );
        _requireCount(j.loanId, close, cp.legs.length);
        out.proceeds = raised;
        for (uint256 k; k < cp.legs.length && out.proceeds < cp.need; ++k) {
            if (cp.legs[k].pledged == 0) continue;
            out.proceeds +=
                _sellPlanned(j, loan, cp.legs[k], cp.need - out.proceeds, close.quotes[k], close.calls[k]);
        }
        _settle(j, loan, cp, out);
    }

    /// @dev Book the reduce once, as the single-asset partial books its
    ///      slice: the reward to the caller, the handling fee and the
    ///      interest's treasury share to the treasury, the lender side's part
    ///      held for the lender position, the principal retired and the
    ///      accrual restarted on what is left. Then the stored health must be
    ///      the one the valuation predicted (at least 1).
    function _bookReduce(
        Job memory j,
        LibVaipakam.Loan storage loan,
        LibBasketSale.Plan memory p,
        uint256 interestDue,
        ReduceSplit memory sp,
        ReduceOutcome memory r
    ) private {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 segmentGross = LibEntitlement.grossBorrowInterest(loan);
        r.principalRepaid = sp.repaid - interestDue;
        r.interestPaid = interestDue;
        r.lateFee = sp.lateFee;
        r.keeperBonus = sp.bonus;
        r.handlingFee = sp.fee;
        // A reward books nobody by what arrives (LibDelivery outcome 3).
        if (sp.bonus > 0) LibDelivery.pushOut(loan.principalAsset, j.keeper, sp.bonus);

        uint256 interestPortion = interestDue + sp.lateFee;
        (uint256 treasuryInterestFee,) = LibEntitlement.splitTreasury(loan, interestPortion);
        (, treasuryInterestFee) = LibLenderYieldFeeHost.resolve(
            j.loanId, LibPositionNFT.ownerOf(loan.lenderTokenId), interestPortion, treasuryInterestFee
        );
        LibFacet.treasuryShareOrPark(2, loan.borrower, loan.principalAsset, sp.fee);
        LibFacet.treasuryShareOrPark(
            2,
            loan.borrower,
            loan.principalAsset,
            treasuryInterestFee,
            LibFeeFloor.interest(interestPortion, LibVaipakam.effectiveTreasuryFeeBps(loan))
        );
        r.lenderPaid = sp.repaid + sp.lateFee - treasuryInterestFee;
        if (r.lenderPaid > 0) {
            LibDelivery.requireFull(
                loan.principalAsset,
                r.lenderPaid,
                abi.decode(
                    LibFacet.crossFacetCallReturn(
                        abi.encodeWithSelector(
                            SettlementLegFacet.holdLenderResidentOrPark.selector,
                            LibVaipakam.LegTerms(
                                j.loanId,
                                loan.lenderTokenId,
                                LibVaipakam.LegPurpose.Repayment,
                                loan.principalAsset,
                                r.lenderPaid,
                                r.principalRepaid
                            ),
                            loan.borrower,
                            interestPortion,
                            interestPortion - treasuryInterestFee
                        ),
                        bytes4(0)
                    ),
                    (uint256)
                )
            );
        }
        LibInterestLedger.reducePrincipal(s, loan, r.principalRepaid, r.principalRepaid);
        LibInterestLedger.restartAccrual(loan, segmentGross);
        LibPeriodicInterest.closeCoveredPeriods(loan, j.loanId, true);

        (r.hfAfter,,) = IBasketHealth(address(this)).basketHealthFactor(j.loanId);
        if (r.hfAfter < LibVaipakam.HF_SCALE) revert BasketReduceHealthMismatch(j.loanId, sp.hf, r.hfAfter);
        emit BasketReduceSettled(
            j.loanId,
            p.debt,
            p.need,
            r.proceeds,
            r.principalRepaid,
            r.interestPaid,
            r.lateFee,
            r.lenderPaid,
            r.handlingFee,
            r.keeperBonus,
            j.keeper
        );
    }

    /// @dev One leg: lower its lien, pull `amount` from the stored borrower's
    ///      vault, sell what arrived demanding the leg's floor, and record the
    ///      leg's new amount. Every route failing reverts the whole step.
    function _sellLeg(
        Job memory j,
        LibVaipakam.Loan storage loan,
        LibBasketSale.LegPlan memory lp,
        uint256 amount,
        LibSwap.AdapterCall[] calldata calls
    ) private returns (uint256 got) {
        LibFacet.crossFacetCall(
            abi.encodeCall(IBasketLienHost.decrementBasketLegLien, (j.loanId, lp.index, amount)), bytes4(0)
        );
        uint256 received = LibSanctionedLock.pullToDiamond(
            LibVaipakam.storageSlot(), loan.borrower, lp.asset, amount, j.loanId, OutflowReason.LIQUIDATION
        );
        LibFallback.Rate memory rate = LibFallback.oracleRate(address(this), lp.asset, loan.principalAsset);
        bool ok;
        (ok, got,) = LibSwap.swapWithFailover(
            j.loanId,
            lp.asset,
            loan.principalAsset,
            received,
            LibSaleSizing.floorAtRate(rate, received, lp.floorBps),
            address(this),
            calls
        );
        if (!ok) revert BasketLegSaleFailed(j.loanId, lp.asset);
        LibLoanCollateral.reduceLeg(loan, lp.index, amount);
        j.expected += LibFallback.toPrincipal(rate, received);
        emit BasketLegSold(j.loanId, lp.asset, amount, got, lp.floorBps, uint8(j.kind));
    }

    /// @dev Divide the proceeds (one reward), book them by the terminal rule,
    ///      return what is left of every leg in kind, and state the figures.
    function _settle(
        Job memory j,
        LibVaipakam.Loan storage loan,
        LibBasketSale.Plan memory p,
        BasketSaleOutcome memory out
    ) private {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 rewardBps = LibVaipakam.isSanctionedAddress(j.keeper)
            ? 0
            : LibBasketSale.rewardBps(p.bonusCapBps, out.proceeds, j.expected);
        LibForcedSaleSplit.Split memory sp = LibForcedSaleSplit.split(
            p.debt, out.proceeds, rewardBps, LibVaipakam.effectiveLiquidationHandlingFeeBps(loan)
        );
        out.keeperBonus = sp.bonus;
        out.handlingFee = sp.fee;
        // A reward books nobody by what arrives (LibDelivery outcome 3).
        if (sp.bonus > 0) LibDelivery.pushOut(loan.principalAsset, j.keeper, sp.bonus);
        (out.lenderPaid, out.borrowerExtra) = LibForcedSaleBook.bookTerminal(s, j.loanId, loan, sp);
        _returnInKind(s, j.loanId, loan);
        emit BasketSaleSettled(
            j.loanId,
            uint8(j.kind),
            p.debt,
            p.need,
            out.proceeds,
            out.lenderPaid,
            out.handlingFee,
            out.keeperBonus,
            out.borrowerExtra,
            j.keeper
        );
    }

    /// @dev What is left of every leg goes, released from the lien, to the
    ///      borrower position holder's vault; the leg record then holds
    ///      nothing. The borrower's collateral claim row is written claimed
    ///      (nothing is left to claim in kind; the extra is paid from the
    ///      surplus row on its own), with its claimant marker, as a
    ///      single-asset terminal sale writes it.
    function _returnInKind(LibVaipakam.Storage storage s, uint256 loanId, LibVaipakam.Loan storage loan) private {
        address holder = LibPositionNFT.ownerOf(loan.borrowerTokenId);
        LibVaipakam.BasketLeg[] memory left = LibLoanCollateral.legs(loan);
        LibFacet.crossFacetCall(abi.encodeCall(IBasketLienHost.returnBasketLegsInKind, (loanId, holder)), bytes4(0));
        for (uint256 i; i < left.length; ++i) {
            if (left[i].amount == 0) continue;
            LibLoanCollateral.reduceLeg(loan, i, left[i].amount);
            emit BasketLegReturned(loanId, left[i].asset, left[i].amount, holder);
        }
        s.borrowerClaims[loanId] = LibVaipakam.ClaimInfo({
            asset: address(0),
            amount: 0,
            assetType: LibVaipakam.AssetType.ERC20,
            tokenId: 0,
            quantity: 0,
            claimed: true
        });
        LibSanctionedLock.recordFrozenClaimantForLoan(s, loan, false);
    }
}
