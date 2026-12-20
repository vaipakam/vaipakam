// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibDelivery} from "../libraries/LibDelivery.sol";
import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {LibForcedSalePlan} from "../libraries/LibForcedSalePlan.sol";
import {LibForcedSaleSplit} from "../libraries/LibForcedSaleSplit.sol";
import {LibForcedSaleBook} from "../libraries/LibForcedSaleBook.sol";
import {LibBasketSale} from "../libraries/LibBasketSale.sol";
import {LibBasketLegSale} from "../libraries/LibBasketLegSale.sol";
import {OutflowReason} from "../vault/VaultOutflowTypes.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {IBasketHealth} from "../interfaces/IBasketHealth.sol";
import {IBasketSaleEvents} from "../interfaces/IBasketSaleEvents.sol";
import {ForcedSaleFacet} from "./ForcedSaleFacet.sol";
import {BasketSaleFacet} from "./BasketSaleFacet.sol";

/**
 * @title BasketOpenSaleFacet
 * @author Vaipakam Developer Team
 * @notice #4537 part C3 — the sales of a basket loan's legs on the steps that
 *         leave the loan open: the periodic interest sale (C3a), and later
 *         the holder's swap-to-repay and exit runs. Each sells through the one
 *         leg sale (`LibBasketLegSale`) in the chain's leg order
 *         (`LibBasketSale`), each leg under the one basket floor, to need
 *         and no further, and checks after every leg that the basket's
 *         health did not fall (#4560 r1: the per-leg check binds every step
 *         that leaves the loan open). A leg that would lower health, or whose
 *         every route fails, reverts the whole step by name: nothing is sold,
 *         and no leg is passed over for another. Unsold legs stay in the
 *         holder's vault under the loan's lien.
 *         Design: cash-out/designs/4537-basket-c3-plan.md, ruled in
 *         designs/notes/2026-12-20-basket-c3-rulings.md.
 * @dev Part of the Diamond Standard (EIP-2535). Its own facet because
 *      BasketSaleFacet (the close-outs) has no EIP-170 room; the two share the
 *      leg sale, the plan and the events (`IBasketSaleEvents`), and the
 *      proceeds are booked by the single-asset rules, never a copy
 *      (`LibForcedSaleBook.bookPeriodic` for the periodic sale).
 *
 *      TRUST MODEL: the mutators are `address(this)`-gated and carry no
 *      reentrancy guard of their own, because every caller (the public
 *      entries on `BasketOpenStepFacet`) holds the Diamond guard and has
 *      checked its own preconditions.
 */
contract BasketOpenSaleFacet is IVaipakamErrors, IBasketSaleEvents {
    /// @notice A leg sale on a step that leaves the loan open would leave the
    ///         basket's health (`hfAfter`) below what it was before that leg
    ///         (`hfBefore`), both 1e18. Nothing moved. On the periodic sale
    ///         this happens near the liquidation line, where a leg's counted
    ///         weight exceeds what its sale pays off; the period then follows
    ///         the ordinary grace and default path.
    error BasketLegLowersHealth(uint256 loanId, address asset, uint256 hfBefore, uint256 hfAfter);

    /// @notice The booked sale, read from the loan as it now stands, left the
    ///         basket less healthy than before the sale: the payment reduced
    ///         the debt by less than the sale assumed (a lending token that
    ///         delivers short). The whole step reverts; nothing moves.
    error BasketSaleLowersHealth(uint256 loanId, uint256 hfBefore, uint256 hfAfter);

    /// @notice A basket sale was asked for on a loan that is not a basket.
    error NotABasketLoan(uint256 loanId);

    /// @notice A basket sale was asked for while nothing is owed.
    error BasketSaleNotDue(uint256 loanId);

    /// @notice The caller's quotes do not match the basket's legs (one per
    ///         leg, in the plan's order).
    error BasketQuoteCount(uint256 loanId, uint256 given, uint256 legs);

    modifier onlySelf() {
        if (msg.sender != address(this)) revert UnauthorizedCrossFacetCall();
        _;
    }

    /**
     * @notice #4537 C3a — sell basket loan `loanId`'s legs to cover the
     *         current period's shortfall: in the plan's order, each leg only
     *         for what is still unraised, each under the one basket floor,
     *         stopping once the need (the shortfall plus the handling fee and
     *         the largest reward) is covered. After every leg the basket's
     *         health is read (part A2's one valuation, at the legs as they
     *         stand and the debt the proceeds so far would leave) and must
     *         not have fallen. The proceeds are divided by the single-asset
     *         rule with one reward over the whole sale and booked through the
     *         one interest booking (`LibForcedSaleBook.bookPeriodic`). The
     *         loan stays open; unsold legs stay under its lien.
     * @dev Self-call only, from `BasketOpenStepFacet.settleBasketPeriodicInterest`,
     *      which holds the Diamond guard, has checked the period is due and
     *      consolidated both sides; it advances the period once afterwards.
     * @param loanId The basket loan.
     * @param q      One quote and one failover try-list per leg, in the plan's
     *               order (`BasketOpenStepFacet.previewBasketPeriodic`). A quote
     *               for a leg the sale never reaches is ignored.
     * @param keeper Who is paid the reward (none if sanctions-flagged).
     */
    function sellBasketPeriodic(uint256 loanId, BasketSaleFacet.LegQuotes calldata q, address keeper)
        external
        onlySelf
        returns (BasketSaleFacet.BasketSaleOutcome memory out)
    {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        if (!LibLoanCollateral.isBasket(loan)) revert NotABasketLoan(loanId);
        uint256 debt = LibForcedSalePlan.debtFor(loan, ForcedSaleFacet.ForcedSaleKind.PeriodicSettlement);
        if (debt == 0) revert BasketSaleNotDue(loanId);
        LibBasketSale.Plan memory p = LibBasketSale.planFor(loan, debt);
        if (q.quotes.length != p.legs.length || q.calls.length != p.legs.length) {
            revert BasketQuoteCount(loanId, q.quotes.length, p.legs.length);
        }

        LibBasketLegSale.Job memory j = LibBasketLegSale.Job({
            loanId: loanId,
            kind: uint8(ForcedSaleFacet.ForcedSaleKind.PeriodicSettlement),
            keeper: keeper,
            expected: 0,
            reason: OutflowReason.LIQUIDATION,
            inKind: false,
            failed: address(0)
        });
        (uint256 hfPrev,,) = IBasketHealth(address(this)).basketHealthFactor(loanId);
        uint256 hfStart = hfPrev;
        for (uint256 k; k < p.legs.length && out.proceeds < p.need; ++k) {
            LibBasketSale.LegPlan memory lp = p.legs[k];
            if (lp.pledged == 0) continue;
            out.proceeds += LibBasketLegSale.sellPlanned(j, loan, lp, p.need - out.proceeds, q.quotes[k], q.calls[k]);
            // The per-leg check, at the largest reward the plan reserved, so
            // the health read is the least the sale could leave.
            uint256 hf = LibBasketSale.periodicHealthAfter(
                loan, LibBasketSale.storedAmounts(loan), debt, out.proceeds, p.bonusCapBps
            );
            if (hf < hfPrev) revert BasketLegLowersHealth(loanId, lp.asset, hfPrev, hf);
            hfPrev = hf;
        }
        _settlePeriodic(j, loan, p, out);
        // The measured check: the per-leg reads assume the booking reduces
        // the debt by what the sale pays; the booking credits only what
        // arrived. Read the loan as it now stands, once.
        (uint256 hfEnd,,) = IBasketHealth(address(this)).basketHealthFactor(loanId);
        if (hfEnd < hfStart) revert BasketSaleLowersHealth(loanId, hfStart, hfEnd);
    }

    /**
     * @notice #4537 C3b — sell basket loan `loanId`'s legs on a step the
     *         borrower-position holder chose, for `need` of the lending asset:
     *         in the chain's leg order, each leg only for what is still
     *         unraised and each under the holder's one price bound `capBps`
     *         (`LibBasketSale.planHolder`), leaving the vault as the holder's
     *         own sale (`OutflowReason.HOLDER_SALE`). The proceeds stay on the
     *         Diamond for the caller's settlement.
     *         - On a step that closes the loan (`closes`), selling stops once
     *           the need is raised and what is left of every leg goes in kind,
     *           released from the lien, to the borrower position holder's
     *           vault (`LibBasketLegSale.returnInKind`).
     *         - On a step that leaves it open, after every leg the basket's
     *           health is read (part A2's one valuation, at the legs as they
     *           stand and the debt the proceeds so far would leave) and must
     *           not have fallen ({BasketLegLowersHealth}); unsold legs stay
     *           under the lien.
     *         A plan whose floors cannot raise the need, or a sale that did
     *         not, reverts {IBasketSaleEvents.BasketHolderSaleShort}: nothing
     *         moves.
     * @dev Self-call only, from the holder's entries on `BasketHolderStepFacet`,
     *      which hold the Diamond guard and have checked who may run the step
     *      and when. Pays nobody a reward or a handling fee.
     * @param loanId The basket loan.
     * @param need   What the sale must raise, in the lending asset.
     * @param capBps The largest slippage each leg's sale accepts.
     * @param kind   The step, as the leg events state it.
     * @param closes Whether the step closes the loan.
     * @param q      One quote and one failover try-list per leg, in the plan's
     *               order. A quote for a leg the sale never reaches is ignored.
     * @return proceeds What the leg sales raised, measured on the Diamond.
     */
    function sellBasketForHolder(
        uint256 loanId,
        uint256 need,
        uint256 capBps,
        uint8 kind,
        bool closes,
        BasketSaleFacet.LegQuotes calldata q
    ) external onlySelf returns (uint256 proceeds) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        if (!LibLoanCollateral.isBasket(loan)) revert NotABasketLoan(loanId);
        LibBasketSale.Plan memory p = LibBasketSale.planHolder(loan, need, capBps);
        if (!p.covered) revert BasketHolderSaleShort(loanId, need, _floors(p));
        if (q.quotes.length != p.legs.length || q.calls.length != p.legs.length) {
            revert BasketQuoteCount(loanId, q.quotes.length, p.legs.length);
        }
        LibBasketLegSale.Job memory j = LibBasketLegSale.Job({
            loanId: loanId,
            kind: kind,
            keeper: address(0),
            expected: 0,
            reason: OutflowReason.HOLDER_SALE,
            inKind: false,
            failed: address(0)
        });
        uint256 hfPrev;
        if (!closes) (hfPrev,,) = IBasketHealth(address(this)).basketHealthFactor(loanId);
        for (uint256 k; k < p.legs.length && proceeds < need; ++k) {
            LibBasketSale.LegPlan memory lp = p.legs[k];
            if (lp.pledged == 0) continue;
            proceeds += LibBasketLegSale.sellPlanned(j, loan, lp, need - proceeds, q.quotes[k], q.calls[k]);
            if (closes) continue;
            uint256 hf = LibBasketSale.holderHealthAfter(loan, LibBasketSale.storedAmounts(loan), proceeds);
            if (hf < hfPrev) revert BasketLegLowersHealth(loanId, lp.asset, hfPrev, hf);
            hfPrev = hf;
        }
        if (proceeds < need) revert BasketHolderSaleShort(loanId, need, proceeds);
        if (closes) LibBasketLegSale.returnInKind(s, loanId, loan);
    }

    // ─── Internals ───────────────────────────────────────────────────────

    /// @dev Divide the proceeds (one reward), pay the reward, book the period
    ///      by the single-asset periodic rule, and state the figures.
    function _settlePeriodic(
        LibBasketLegSale.Job memory j,
        LibVaipakam.Loan storage loan,
        LibBasketSale.Plan memory p,
        BasketSaleFacet.BasketSaleOutcome memory out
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
        (out.lenderPaid, out.borrowerExtra, out.treasuryInterest) = LibForcedSaleBook.bookPeriodic(s, j.loanId, loan, sp, p.debt);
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
            LibPositionNFT.ownerOf(loan.borrowerTokenId)
        );
    }

    /// @dev What the plan's legs raise at their floors, in all.
    function _floors(LibBasketSale.Plan memory p) private pure returns (uint256 sum) {
        for (uint256 k; k < p.legs.length; ++k) sum += p.legs[k].floor;
    }
}
