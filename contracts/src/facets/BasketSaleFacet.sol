// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibSwap} from "../libraries/LibSwap.sol";
import {LibDelivery} from "../libraries/LibDelivery.sol";
import {ConsolidationFacet} from "./ConsolidationFacet.sol";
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
import {IBasketLegSaleHost} from "../interfaces/IBasketLegSaleHost.sol";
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
 *      ({BasketSaleKindNotCarried}). The liquidation's REDUCING form,
 *      which leaves the loan open, is `BasketReduceSaleFacet`'s and never
 *      goes on to close.
 *
 *      A LEG THAT CANNOT BE SOLD (no route takes it, or its token refuses to
 *      leave the vault): the walk never moves on to a thinner
 *      leg. Until the loan's fallback is open (`LibFallbackGate`, #3538) the
 *      whole step is undone (`BasketLegSaleFailed`) and the entry records it.
 *      Once it is open, #4537 C4 — that leg's sale is undone whole, so it stays
 *      in its vault under its lien, nothing more is sold, what the earlier legs raised is booked as usual (lender first,
 *      one capped reward), and the rest of the debt is split in kind over
 *      what is left of every leg (`BasketInKindFacet.settleBasketRest`).
 *      The outcome says so (`inKind`), and the caller ends the loan
 *      Defaulted.
 *
 *      TRUST MODEL: the mutator is `address(this)`-gated and carries no
 *      reentrancy guard of its own, because every caller already holds the
 *      Diamond guard.
 */
contract BasketSaleFacet is IBasketLegSaleHost, IVaipakamErrors, IBasketSaleEvents {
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

    /// @notice A basket sale was asked for a kind this host does not carry.
    error BasketSaleKindNotCarried(uint256 loanId, uint8 kind);

    /// @notice The caller's quotes do not match the basket's legs (one per
    ///         leg, in the plan's order).
    error BasketQuoteCount(uint256 loanId, uint256 given, uint256 legs);

    /// @notice A basket sale was asked for on a loan that is not a basket.
    error NotABasketLoan(uint256 loanId);

    /// @notice A basket sale was asked for while nothing is owed.
    error BasketSaleNotDue(uint256 loanId);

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
     *                     for that leg was built for. The least of a later leg
     *                     falls when the earlier legs raise more than their
     *                     floors; its most does not
     *                     ({LibBasketSale.sizeLeg}). A quote for a leg the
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
        // Both sides to their current holders first, inside this frame: a sale
        // the entry undoes and only records leaves the parties as they were.
        LibFacet.crossFacetCall(
            abi.encodeCall(ConsolidationFacet.eagerConsolidateBothSides, (loanId)), bytes4(0)
        );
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
            failed: address(0),
            raised: 0,
            assured: 0
        });
        for (uint256 k; k < p.legs.length && out.proceeds < p.need && j.failed == address(0); ++k) {
            LibBasketSale.LegPlan memory lp = p.legs[k];
            if (lp.pledged == 0) continue;
            out.proceeds += LibBasketLegSale.sellPlanned(j, loan, lp, p.need, quotes[k], adapterCalls[k]);
        }
        _settle(j, loan, p, out);
    }

    /// @inheritdoc IBasketLegSaleHost
    function sellBasketLeg(
        LibBasketLegSale.Job calldata j,
        LibBasketSale.LegPlan calldata lp,
        uint256 amount,
        LibSwap.AdapterCall[] calldata calls
    ) external onlySelf returns (uint256 got, uint256 floor, uint256 value) {
        return LibBasketLegSale.runLeg(j, lp, amount, calls);
    }

    // ─── Internals ───────────────────────────────────────────────────────

    /// @dev Divide the proceeds (one reward), book them by the terminal rule,
    ///      return what is left of every leg in kind, and state the figures.
    function _settle(
        LibBasketLegSale.Job memory j,
        LibVaipakam.Loan storage loan,
        LibBasketSale.Plan memory p,
        BasketSaleOutcome memory out
    ) private {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 rewardBps = LibBasketLegSale.callerRewardBps(j, p.bonusCapBps, out.proceeds);
        LibForcedSaleSplit.Split memory sp = LibForcedSaleSplit.split(
            p.debt, out.proceeds, rewardBps, loan.liquidationHandlingFeeBps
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
