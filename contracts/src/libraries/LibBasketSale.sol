// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibLoanFees} from "./LibLoanFees.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {LibVaipakam} from "./LibVaipakam.sol";
import {LibLoanCollateral} from "./LibLoanCollateral.sol";
import {LibFallback} from "./LibFallback.sol";
import {LibSaleSizing} from "./LibSaleSizing.sol";
import {LibEntitlement} from "./LibEntitlement.sol";
import {LibForcedSalePlan} from "./LibForcedSalePlan.sol";
import {LibLiquidationForm} from "./LibLiquidationForm.sol";
import {OracleFacet} from "../facets/OracleFacet.sol";
import {SaleFloorFacet} from "../facets/SaleFloorFacet.sol";
import {IBasketInKindHost} from "../interfaces/IBasketInKindHost.sol";
import {IBasketHealth} from "../interfaces/IBasketHealth.sol";

/**
 * @title  LibBasketSale
 * @author Vaipakam Developer Team
 * @notice #4537 part C — the ONE plan of a basket close-out sale: the order
 *         the legs are sold in, each leg's own floor, how much of each leg the
 *         step needs, and the one capped reward. The sale
 *         (`BasketSaleFacet.sellBasketToNeed`, which checks the caller's
 *         quotes against it) and its preview both plan through this library,
 *         so the figures a keeper is shown and the figures the sale enforces
 *         cannot drift. It moves no token.
 *
 *         THE RULES (design note §3.4, Security's conditions 2-5):
 *         - ORDER: the chain's, never the caller's. The deepest close-out
 *           tier first, as the floor reads it
 *           (`OracleFacet.getEffectiveCloseOutLiquidityTier`), ties to the
 *           larger value at the oracle, ties again to the lower leg index.
 *         - FLOOR: each leg under the one basket floor,
 *           `SaleFloorFacet.basketLegFloorBps`: the tier is the higher of the
 *           leg's stamped tier and its tier now, the calm test is the leg's
 *           own pair, and the cushion test reads the whole basket against
 *           the whole loan's debt (#4537 C3 ruling 3).
 *         - SELL TO NEED: the need is the single-asset need (debt plus the
 *           handling fee plus the largest reward, each on the debt). Walking
 *           the order, each leg covers what is still uncovered at its floor:
 *           the least amount of it whose floor covers the rest, or all of it
 *           when none does. Legs after the one that covers sell nothing.
 *         - ONE QUOTE MARGIN: a caller may quote above the least so far as the
 *           whole sale stays within the need plus 2%
 *           (`LibForcedSalePlan.QUOTE_MARGIN_BPS`), judged at the floors, as
 *           a one-asset sale is judged. The most a leg may sell therefore
 *           does not move with what an earlier leg happened to raise, and the
 *           margin is counted once however many legs are sold.
 *         - ONE REWARD: the reward's rate cap is the protocol's, lowered by
 *           the LOWEST per-asset cap among the basket's legs, and the reward
 *           is paid once, on the whole close-out's proceeds against the whole
 *           close-out's oracle value (`LibEntitlement`'s curve), so it is
 *           never summed per leg. The need is sized with the same cap, so the
 *           reward the sale may pay is the reward its plan reserved.
 */
library LibBasketSale {
    /// @notice The `kind` a holder's full swap-to-repay states on its leg
    ///         and settlement events (after the four
    ///         `ForcedSaleFacet.ForcedSaleKind`s).
    uint8 internal constant KIND_SWAP_TO_REPAY_FULL = 4;
    /// @notice The `kind` a holder's partial swap-to-repay states.
    uint8 internal constant KIND_SWAP_TO_REPAY_PARTIAL = 5;
    /// @notice `BasketLegSold.kind` / `BasketRepaySettled.kind`: the exit
    ///         instruction's close, run by anyone for the holder (#4537 C3c).
    uint8 internal constant KIND_EXIT_CLOSE = 6;
    /// @notice The exit instruction's reduce, run by anyone for the holder.
    uint8 internal constant KIND_EXIT_REDUCE = 7;

    /// @notice One leg's part of the plan, in the order the sale walks.
    /// @param index    The leg's position in the loan's leg record.
    /// @param asset    The leg's asset.
    /// @param pledged  The leg's amount now.
    /// @param tier     The close-out tier the order read.
    /// @param floorBps The leg's own sale floor (largest accepted slippage).
    /// @param sell     The least amount of the leg the plan sells (0: none).
    /// @param maxSell  The largest quote accepted for the leg ({sizeLeg}):
    ///                 with it, everything the call sells, each amount at its
    ///                 own floor, is worth at most the need plus the quote
    ///                 margin. Never above `pledged`; `sell` when the leg is
    ///                 sold whole or not at all. A holder's own sale accepts
    ///                 a quote up to it but sells at most `sell`.
    /// @param floor    The worst-case proceeds of `sell` at the floor.
    struct LegPlan {
        uint8 index;
        address asset;
        uint256 pledged;
        uint8 tier;
        uint256 floorBps;
        uint256 sell;
        uint256 maxSell;
        uint256 floor;
        bool unpriced;
    }

    /// @notice The whole plan.
    /// @param debt        What the sale settles.
    /// @param need        `debt` plus the handling fee and the largest reward.
    /// @param bonusCapBps The reward's rate cap for this basket.
    /// @param covered     Whether the legs' floors cover `need`.
    /// @param legs        Every leg, in the order the sale walks.
    struct Plan {
        uint256 debt;
        uint256 need;
        uint256 bonusCapBps;
        bool covered;
        LegPlan[] legs;
    }

    /// @notice The leg order, at the amounts in `legs`: priced legs first,
    ///         by deepest close-out tier, ties to the larger oracle value in
    ///         the lending asset, then to the lower index; a leg that has
    ///         lost its price last, never sold (Codex #4861 r1). One runtime
    ///         copy, `IBasketInKindHost.basketSaleOrder`, which classifies the
    ///         price by the in-kind split's rule and refuses a distrusted one
    ///         by name.
    /// @param legs   The loan's legs (stored order; amounts as given).
    /// @param loanId The loan.
    /// @return ord      The leg indexes in sale order.
    /// @return tiers    Each leg's tier, by leg index.
    /// @return unpriced Bit `i` set when leg `i` has no price.
    function order(LibVaipakam.BasketLeg[] memory legs, uint256 loanId)
        internal
        view
        returns (uint8[] memory ord, uint8[] memory tiers, uint8 unpriced)
    {
        return IBasketInKindHost(address(this)).basketSaleOrder(loanId, amountsOf(legs));
    }

    /// @notice The amounts of `legs`, in their order.
    function amountsOf(LibVaipakam.BasketLeg[] memory legs) internal pure returns (uint256[] memory a) {
        a = new uint256[](legs.length);
        for (uint256 i; i < legs.length; ++i) a[i] = legs[i].amount;
    }

    /// @notice The plan for selling `loan`'s legs to cover `debt`, with the
    ///         terminal need (the debt plus the handling fee and the largest
    ///         reward, each on the debt).
    /// @param loan The basket loan.
    /// @param debt What the sale settles (`LibForcedSalePlan.debtFor`).
    function planFor(LibVaipakam.Loan storage loan, uint256 debt) internal view returns (Plan memory p) {
        p.debt = debt;
        p.bonusCapBps = LibLoanFees.rewardCapBps(loan);
        p.need = debt
            + Math.mulDiv(debt, loan.liquidationHandlingFeeBps, LibVaipakam.BASIS_POINTS, Math.Rounding.Ceil)
            + Math.mulDiv(debt, p.bonusCapBps, LibVaipakam.BASIS_POINTS, Math.Rounding.Ceil);
        _walk(loan, p, RULE_FLOOR);
    }

    /// @notice #4537 C3b — the plan of a step the borrower-position holder
    ///         chose (swap-to-repay, and the exit runs): the legs sold, in the
    ///         chain's order, for `need` of the lending asset and no more,
    ///         each under the holder's one price bound `floorBps` (the
    ///         swap-to-repay cap, or the holder's tighter exit tolerance), as
    ///         the single-asset swap-to-repay sells. No handling fee and no
    ///         reward: the holder's own sale pays nobody to run it.
    /// @param loan     The basket loan.
    /// @param need     What the sale must raise.
    /// @param floorBps The largest slippage each leg's sale accepts.
    function planHolder(LibVaipakam.Loan storage loan, uint256 need, uint256 floorBps)
        internal
        view
        returns (Plan memory p)
    {
        p.debt = need;
        p.need = need;
        _walk(loan, p, floorBps);
    }

    /// @notice The plan of a part sale that pays `slice` of the loan's debt
    ///         and leaves it open. The chain sizes the slice
    ///         ({ILiquidationForm.liquidationForm}); the caller gives none.
    ///         The need is the slice with its charges, the late fee on it
    ///         included ({LibLiquidationForm.needFor}).
    /// @param loan  The basket loan.
    /// @param slice The part of the debt the sale pays.
    function planReduce(LibVaipakam.Loan storage loan, uint256 slice) internal view returns (Plan memory p) {
        p.debt = slice;
        p.bonusCapBps = LibLoanFees.rewardCapBps(loan);
        p.need = LibLiquidationForm.needFor(loan, slice);
        _walk(loan, p, RULE_FLOOR);
    }

    /// @dev `_walk`'s floor argument meaning "each leg's floor is the one
    ///      basket floor rule" (`SaleFloorFacet.basketLegFloorBps`).
    uint256 private constant RULE_FLOOR = type(uint256).max;

    /// @dev Order the loan's legs, read each leg's floor, and size the legs in
    ///      order against the need ({sizeLeg}), each at its floor, as if each
    ///      raised only that: the one basket floor rule when `fixedFloorBps`
    ///      is `RULE_FLOOR`, else that bound for every leg (a holder's own
    ///      step).
    function _walk(
        LibVaipakam.Loan storage loan,
        Plan memory p,
        uint256 fixedFloorBps
    ) private view {
        LibVaipakam.BasketLeg[] memory legs = LibLoanCollateral.legs(loan);
        (uint8[] memory ord, uint8[] memory tiers, uint8 unpriced) = order(legs, loan.id);
        // The floor's cushion is the whole loan's, as on a single-asset loan.
        uint256 cushionDebt = Math.max(p.debt, LibEntitlement.currentBorrowBalance(loan));
        p.legs = new LegPlan[](legs.length);
        uint256[] memory amounts = amountsOf(legs);
        // As if each leg raised only its floor, so both running totals of
        // {sizeLeg} are the same figure.
        uint256 raised;
        for (uint256 k; k < ord.length; ++k) {
            LibVaipakam.BasketLeg memory leg = legs[ord[k]];
            LegPlan memory lp = p.legs[k];
            lp.index = ord[k];
            lp.asset = leg.asset;
            lp.pledged = leg.amount;
            lp.tier = tiers[ord[k]];
            // A leg with no price is planned to no sale. With need left, a
            // close stops there and goes to the in-kind close-out.
            lp.unpriced = (unpriced >> ord[k]) & 1 == 1;
            if (leg.amount == 0 || lp.unpriced) continue;
            // The one basket floor: the leg's stamped tier at least, its own
            // pair's calm, the whole basket's cushion.
            lp.floorBps = fixedFloorBps != RULE_FLOOR
                ? fixedFloorBps
                : SaleFloorFacet(address(this)).basketLegFloorBps(loan.id, ord[k], amounts, cushionDebt).bps;
            if (raised >= p.need) continue;
            sizeLeg(loan, lp, p.need, raised, raised);
            raised += lp.floor;
        }
        p.covered = raised >= p.need;
    }

    /**
     * @notice Size one leg's sale, given what the call's earlier sales came
     *         to. Writes `sell`, `maxSell` and `floor`.
     *         - Least: the least amount whose floor covers what is still
     *           unraised, `need - raised`; the whole leg when even all of it
     *           does not.
     *         - Most: the least amount whose floor covers `need` plus the
     *           quote margin, less `assured`; the whole leg when even all of
     *           it does not. So everything the call sells, each amount at its
     *           own floor, is worth at most the need plus the margin.
     * @dev The one place a basket leg is sized. The plan calls it as if every
     *      earlier leg raised only its floor; the sale calls it again with
     *      what the earlier legs actually raised. Only the least moves with
     *      `raised`: a most that moved with it too would refuse a quote built
     *      before the call whenever an earlier leg sold a little better than
     *      its floor. The most is sized for its own figure, never scaled up
     *      from the least, whose rounding would be scaled with it. Both
     *      subtractions stop at zero.
     * @param need    What the whole call must raise.
     * @param raised  What its sales have raised so far (below `need`).
     * @param assured The floors of those sales. Never above `raised`, because
     *                a sale below its floor does not settle.
     */
    function sizeLeg(
        LibVaipakam.Loan storage loan,
        LegPlan memory lp,
        uint256 need,
        uint256 raised,
        uint256 assured
    ) internal view {
        LibFallback.Rate memory rate = LibFallback.oracleRate(address(this), lp.asset, loan.principalAsset);
        bool covers;
        (covers, lp.sell, lp.floor) =
            LibSaleSizing.sizeSaleAtRate(rate, Math.saturatingSub(need, raised), lp.pledged, lp.floorBps);
        if (!covers) {
            lp.sell = lp.pledged;
            lp.maxSell = lp.pledged;
            lp.floor = LibSaleSizing.floorAtRate(rate, lp.pledged, lp.floorBps);
            return;
        }
        need += (need * LibForcedSalePlan.QUOTE_MARGIN_BPS) / LibVaipakam.BASIS_POINTS;
        (covers, lp.maxSell,) =
            LibSaleSizing.sizeSaleAtRate(rate, Math.saturatingSub(need, assured), lp.pledged, lp.floorBps);
        if (!covers) lp.maxSell = lp.pledged;
        // The most is at least the least by construction (`assured` never
        // passes `raised`); held here too, because an empty range would stop
        // a liquidation.
        else if (lp.maxSell < lp.sell) lp.maxSell = lp.sell;
    }

    /**
     * @notice #4537 C3 — the basket health a periodic sale would leave: the
     *         legs at `legAmounts` (stored leg order) and the debt now less
     *         what `raised` pays toward the period's shortfall `debt` at the
     *         reward rate `bonusBps` and the handling fee. The one rule the
     *         periodic sale's per-leg check and its preview read (part A2's
     *         one valuation). The lender's part is the most `raised` can pay
     *         after the charges, never more than `debt`.
     */
    function periodicHealthAfter(
        LibVaipakam.Loan storage loan,
        uint256[] memory legAmounts,
        uint256 debt,
        uint256 raised,
        uint256 bonusBps
    ) internal view returns (uint256 hf) {
        uint256 k = LibVaipakam.BASIS_POINTS + bonusBps + loan.liquidationHandlingFeeBps;
        uint256 paid = Math.min(debt, (raised * LibVaipakam.BASIS_POINTS) / k);
        uint256 balance = LibEntitlement.currentBorrowBalanceOf(loan);
        (hf,,) = IBasketHealth(address(this)).basketHealthFactorOf(
            loan.id, legAmounts, balance > paid ? balance - paid : 0
        );
    }

    /**
     * @notice #4537 C3b — the basket health a holder's partial step would
     *         leave: the legs at `legAmounts` (stored leg order) and the debt
     *         now less what `raised` pays, all of it toward the interest due
     *         and the principal (a holder's sale pays no fee and no reward).
     *         The late fee a partial repayment pays on the principal it
     *         retires is taken off at the whole of `raised`, so the figure is
     *         the least the step could leave. The one rule the holder steps'
     *         per-leg check and their previews read (part A2's one valuation).
     */
    function holderHealthAfter(LibVaipakam.Loan storage loan, uint256[] memory legAmounts, uint256 raised)
        internal
        view
        returns (uint256 hf)
    {
        uint256 paid = (raised * LibVaipakam.BASIS_POINTS)
            / (LibVaipakam.BASIS_POINTS + LibVaipakam.loanLateFeeBpsAt(loan, block.timestamp));
        uint256 balance = LibEntitlement.currentBorrowBalanceOf(loan);
        (hf,,) = IBasketHealth(address(this)).basketHealthFactorOf(
            loan.id, legAmounts, balance > paid ? balance - paid : 0
        );
    }

    /// @notice The legs' stored amounts, in leg order.
    function storedAmounts(LibVaipakam.Loan storage loan) internal view returns (uint256[] memory a) {
        LibVaipakam.BasketLeg[] memory legs = LibLoanCollateral.legs(loan);
        a = new uint256[](legs.length);
        for (uint256 i; i < legs.length; ++i) a[i] = legs[i].amount;
    }

    /// @dev The segment's interest due now: the gross accrual less the
    ///      periodic credit already forwarded (`LibEntitlement`).
    function interestDue(LibVaipakam.Loan storage loan) internal view returns (uint256 due) {
        (due,) = LibEntitlement.splitSettledInterest(loan, LibEntitlement.grossBorrowInterest(loan));
    }

}
