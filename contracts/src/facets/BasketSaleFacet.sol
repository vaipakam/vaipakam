// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibRecipientScreen} from "../libraries/LibRecipientScreen.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibSwap} from "../libraries/LibSwap.sol";
import {LibDelivery} from "../libraries/LibDelivery.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibForcedSalePlan} from "../libraries/LibForcedSalePlan.sol";
import {LibForcedSaleSplit} from "../libraries/LibForcedSaleSplit.sol";
import {LibForcedSaleBook} from "../libraries/LibForcedSaleBook.sol";
import {LibBasketSale} from "../libraries/LibBasketSale.sol";
import {OutflowReason} from "../vault/VaultOutflowTypes.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {IBasketSaleEvents} from "../interfaces/IBasketSaleEvents.sol";
import {LibBasketLegSale} from "../libraries/LibBasketLegSale.sol";
import {ForcedSaleFacet} from "./ForcedSaleFacet.sol";
import {BasketReduceFacet} from "./BasketReduceFacet.sol";
import {IBasketInKindHost} from "../interfaces/IBasketInKindHost.sol";

/**
 * @title BasketSaleFacet
 * @author Vaipakam Developer Team
 * @notice #4537 part C — the ONE place a basket loan's legs are sold to close
 *         it: the chain's leg order, each leg under its own floor, sold to
 *         need, one capped reward, one event per leg sold or returned. The
 *         plan is `LibBasketSale`'s, which `BasketReduceFacet.previewBasketSale` reads too.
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
 *      leg. Until the loan's fallback is open (`LibFallbackGate`, #3538) the
 *      whole step is undone (`BasketLegSaleFailed`) and the entry records it.
 *      Once it is open, #4537 C4 — the leg goes back under its lien, nothing more is
 *      sold, what the earlier legs raised is booked as usual (lender first,
 *      one capped reward), and the rest of the debt is split in kind over
 *      what is left of every leg (`BasketInKindFacet.settleBasketRest`).
 *      The outcome says so (`inKind`), and the caller ends the loan
 *      Defaulted.
 *
 *      TRUST MODEL: the mutator is `address(this)`-gated and carries no
 *      reentrancy guard of its own, because every caller already holds the
 *      Diamond guard.
 */
contract BasketSaleFacet is IVaipakamErrors, IBasketSaleEvents {
    /// @notice What a basket sale did, for its caller.
    struct BasketSaleOutcome {
        uint256 proceeds;
        uint256 lenderPaid;
        uint256 handlingFee;
        uint256 keeperBonus;
        uint256 borrowerExtra;
        uint256 treasuryInterest;
        bool inKind;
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

    /// @notice A basket sale was asked for a kind this host does not carry.
    error BasketSaleKindNotCarried(uint256 loanId, uint8 kind);

    /// @notice The caller's quotes do not match the basket's legs (one per
    ///         leg, in the plan's order).
    error BasketQuoteCount(uint256 loanId, uint256 given, uint256 legs);

    /// @notice A basket sale was asked for on a loan that is not a basket.
    error NotABasketLoan(uint256 loanId);

    /// @notice A basket sale was asked for while nothing is owed.
    error BasketSaleNotDue(uint256 loanId);

    /// @notice The reducing form had to go on to close the loan (a leg sale
    ///         would lower its health, or health stays below 1), and the call
    ///         carried no close quotes. Nothing moved; quote both sets
    ///         (`BasketReduceFacet.previewBasketReduce`).
    error BasketCloseQuotesMissing(uint256 loanId);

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
     *                     (`BasketReduceFacet.previewBasketSale`): what the caller's swap data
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

        LibBasketLegSale.Job memory j = LibBasketLegSale.Job({
            loanId: loanId,
            kind: uint8(kind),
            keeper: keeper,
            expected: 0,
            reason: OutflowReason.LIQUIDATION,
            inKind: true,
            failed: address(0)
        });
        for (uint256 k; k < p.legs.length && out.proceeds < p.need && j.failed == address(0); ++k) {
            LibBasketSale.LegPlan memory lp = p.legs[k];
            if (lp.pledged == 0) continue;
            // Re-size against what is still unraised after the earlier legs'
            // ACTUAL proceeds, so a later leg sells only for what remains.
            out.proceeds += LibBasketLegSale.sellPlanned(j, loan, lp, p.need - out.proceeds, quotes[k], adapterCalls[k]);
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

        LibBasketLegSale.Job memory j = LibBasketLegSale.Job({
            loanId: loanId,
            kind: uint8(ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation),
            keeper: keeper,
            expected: 0,
            reason: OutflowReason.LIQUIDATION,
            inKind: true,
            failed: address(0)
        });
        (bool escalate, LibBasketSale.ReduceSplit memory sp, uint256 interestDue) = _sellReduce(j, loan, p, hfBefore, reduce, r);
        if (escalate) {
            r.escalated = true;
            out = _closeAfter(j, loan, r.proceeds, close);
            return (r, out);
        }
        _bookReduce(j, p, interestDue, sp, r);
    }

    // ─── Internals ───────────────────────────────────────────────────────

    /// @dev The quote sets must hold one quote and one try-list per leg.
    function _requireCount(uint256 loanId, LegQuotes calldata q, uint256 n) private pure {
        if (q.quotes.length != n || q.calls.length != n) revert BasketQuoteCount(loanId, q.quotes.length, n);
    }

    /// @dev The reduce's sales: each leg in the plan's order, re-sized against
    ///      what is still unraised, with the per-leg health check after each
    ///      (at the largest reward the plan reserved, so the health it reads
    ///      is the least the reduce could leave). Returns whether the call
    ///      must go on to close, and the split the reduce would book.
    function _sellReduce(
        LibBasketLegSale.Job memory j,
        LibVaipakam.Loan storage loan,
        LibBasketSale.Plan memory p,
        uint256 hfPrev,
        LegQuotes calldata reduce,
        ReduceOutcome memory r
    ) private returns (bool escalate, LibBasketSale.ReduceSplit memory sp, uint256 interestDue) {
        interestDue = LibBasketSale.interestDue(loan);
        for (uint256 k; k < p.legs.length && r.proceeds < p.need; ++k) {
            if (p.legs[k].pledged == 0) continue;
            r.proceeds += LibBasketLegSale.sellPlanned(j, loan, p.legs[k], p.need - r.proceeds, reduce.quotes[k], reduce.calls[k]);
            // A leg no route could sell: the loan goes to the in-kind close.
            if (j.failed != address(0)) return (true, sp, interestDue);
            sp = LibBasketSale.reduceSplit(loan, LibBasketSale.storedAmounts(loan), interestDue, r.proceeds, p.bonusCapBps);
            if (sp.hf < hfPrev) return (true, sp, interestDue);
            // The single-asset partial's over-sale guard: no further leg once
            // the loan is back to the target health.
            if (sp.covers && sp.hf >= LibBasketSale.targetHf()) break;
            hfPrev = sp.hf;
        }
        uint256 rewardBps = _rewardBps(j, p, r.proceeds);
        sp = LibBasketSale.reduceSplit(loan, LibBasketSale.storedAmounts(loan), interestDue, r.proceeds, rewardBps);
        escalate = !sp.covers || sp.repaid - interestDue >= loan.principal || sp.hf < LibVaipakam.HF_SCALE;
    }

    /// @dev The escalation: plan the close on the legs as the reduce left
    ///      them, with what the reduce raised counted, sell to the terminal
    ///      need with the close quotes, and settle the whole call once (one
    ///      reward over every leg sold).
    function _closeAfter(LibBasketLegSale.Job memory j, LibVaipakam.Loan storage loan, uint256 raised, LegQuotes calldata close)
        private
        returns (BasketSaleOutcome memory out)
    {
        // After a leg no route could sell, nothing more is sold and the close
        // quotes are not read.
        bool sells = j.failed == address(0);
        if (sells && close.quotes.length == 0) revert BasketCloseQuotesMissing(j.loanId);
        LibBasketSale.Plan memory cp = LibBasketSale.planAt(
            loan, LibLoanCollateral.legs(loan), LibForcedSalePlan.debtFor(loan, ForcedSaleFacet.ForcedSaleKind(j.kind)), raised
        );
        if (sells) _requireCount(j.loanId, close, cp.legs.length);
        out.proceeds = raised;
        for (uint256 k; sells && k < cp.legs.length && out.proceeds < cp.need && j.failed == address(0); ++k) {
            if (cp.legs[k].pledged == 0) continue;
            out.proceeds +=
                LibBasketLegSale.sellPlanned(j, loan, cp.legs[k], cp.need - out.proceeds, close.quotes[k], close.calls[k]);
        }
        _settle(j, loan, cp, out);
    }

    /// @dev Book the reduce's slice through the booking host
    ///      ({BasketReduceFacet.bookBasketReduce}, split off for EIP-170 room):
    ///      the single-asset partial's division, the principal retired and the
    ///      accrual restarted, then the stored health checked.
    function _bookReduce(
        LibBasketLegSale.Job memory j,
        LibBasketSale.Plan memory p,
        uint256 interestDue,
        LibBasketSale.ReduceSplit memory sp,
        ReduceOutcome memory r
    ) private {
        r.principalRepaid = sp.repaid - interestDue;
        r.interestPaid = interestDue;
        r.lateFee = sp.lateFee;
        r.keeperBonus = sp.bonus;
        r.handlingFee = sp.fee;
        (r.lenderPaid, r.hfAfter) = abi.decode(
            LibFacet.crossFacetCallReturn(
                abi.encodeCall(
                    BasketReduceFacet.bookBasketReduce,
                    (
                        BasketReduceFacet.BookArgs(j.loanId, p.debt, p.need, r.proceeds, interestDue, j.keeper),
                        sp
                    )
                ),
                bytes4(0)
            ),
            (uint256, uint256)
        );
    }

    /// @dev The caller's reward rate on `proceeds`: nothing for a caller
    ///      barred from being paid (PLT-063, PLT-065), else the shared curve.
    function _rewardBps(LibBasketLegSale.Job memory j, LibBasketSale.Plan memory p, uint256 proceeds)
        private
        view
        returns (uint256)
    {
        return LibRecipientScreen.isRecipientBarred(j.keeper)
            ? 0
            : LibBasketSale.rewardBps(p.bonusCapBps, proceeds, j.expected);
    }

    /// @dev Divide the proceeds (one reward), book them by the terminal rule,
    ///      return what is left of every leg in kind, and state the figures.
    function _settle(
        LibBasketLegSale.Job memory j,
        LibVaipakam.Loan storage loan,
        LibBasketSale.Plan memory p,
        BasketSaleOutcome memory out
    ) private {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 rewardBps = _rewardBps(j, p, out.proceeds);
        LibForcedSaleSplit.Split memory sp = LibForcedSaleSplit.split(
            p.debt, out.proceeds, rewardBps, LibVaipakam.effectiveLiquidationHandlingFeeBps(loan)
        );
        out.keeperBonus = sp.bonus;
        out.handlingFee = sp.fee;
        // A reward books nobody by what arrives (LibDelivery outcome 3).
        if (sp.bonus > 0) LibDelivery.pushOut(loan.principalAsset, j.keeper, sp.bonus);
        (out.lenderPaid, out.borrowerExtra, out.treasuryInterest) = LibForcedSaleBook.bookTerminal(s, j.loanId, loan, sp);
        // #4537 C4 — after a leg no route could sell, the rest of the debt is
        // split in kind over what is left of every leg; otherwise what is
        // left returns in kind to the borrower position holder.
        // One host for both (EIP-170 room).
        out.inKind = j.failed != address(0);
        address holder = abi.decode(
            LibFacet.crossFacetCallReturn(
                abi.encodeCall(IBasketInKindHost.settleBasketRest, (j.loanId, sp.lender, sp.fee, j.failed)), bytes4(0)
            ),
            (address)
        );
        emit BasketSaleSettled(
            j.loanId,
            j.kind,
            p.debt,
            p.need,
            out.proceeds,
            out.lenderPaid,
            out.handlingFee,
            out.treasuryInterest,
            out.keeperBonus,
            out.borrowerExtra,
            j.keeper,
            holder
        );
    }
}
