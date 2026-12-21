// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {LibVaipakam} from "./LibVaipakam.sol";
import {LibLoanCollateral} from "./LibLoanCollateral.sol";
import {LibFallback} from "./LibFallback.sol";
import {LibSaleSizing} from "./LibSaleSizing.sol";
import {LibEntitlement} from "./LibEntitlement.sol";
import {LibForcedSalePlan} from "./LibForcedSalePlan.sol";
import {OracleFacet} from "../facets/OracleFacet.sol";
import {SaleFloorFacet} from "../facets/SaleFloorFacet.sol";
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
 *           tier first (`OracleFacet.getCloseOutLiquidityTier`), ties to the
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
    /// @param maxSell  The largest quote accepted for the leg: `sell` plus the
    ///                 quote margin, never above `pledged`; `sell` when the
    ///                 leg is sold whole or not at all.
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

    /// @notice The leg order: deepest close-out tier first, ties to the
    ///         larger oracle value in the lending asset, then to the lower
    ///         index.
    /// @param legs         The loan's legs, as recorded.
    /// @param lendingAsset The loan's lending asset.
    /// @return order The leg indexes in sale order.
    /// @return tiers Each leg's tier, by leg index.
    function order(LibVaipakam.BasketLeg[] memory legs, address lendingAsset)
        internal
        view
        returns (uint8[] memory order, uint8[] memory tiers)
    {
        uint256 n = legs.length;
        order = new uint8[](n);
        tiers = new uint8[](n);
        uint256[] memory value = new uint256[](n);
        for (uint256 i; i < n; ++i) {
            order[i] = uint8(i);
            tiers[i] = OracleFacet(address(this)).getCloseOutLiquidityTier(legs[i].asset);
            value[i] = LibFallback.expectedSwapOutput(address(this), legs[i].asset, lendingAsset, legs[i].amount);
        }
        // At most three legs: an insertion sort is the whole cost.
        for (uint256 i = 1; i < n; ++i) {
            uint8 cur = order[i];
            uint256 j = i;
            while (j > 0 && _before(cur, order[j - 1], tiers, value)) {
                order[j] = order[j - 1];
                --j;
            }
            order[j] = cur;
        }
    }

    /// @notice The plan for selling `loan`'s legs to cover `debt`, with the
    ///         terminal need (the debt plus the handling fee and the largest
    ///         reward, each on the debt).
    /// @param loan The basket loan.
    /// @param debt What the sale settles (`LibForcedSalePlan.debtFor`).
    function planFor(LibVaipakam.Loan storage loan, uint256 debt) internal view returns (Plan memory p) {
        return planAt(loan, LibLoanCollateral.legs(loan), debt, 0);
    }

    /// @notice The terminal plan over `legs` (the loan's legs, at the amounts
    ///         given), with `raised` of the need already raised by earlier
    ///         sales in the same call. The reducing form's escalation plans
    ///         its close through this, on the legs as the reduce left them.
    function planAt(
        LibVaipakam.Loan storage loan,
        LibVaipakam.BasketLeg[] memory legs,
        uint256 debt,
        uint256 raised
    ) internal view returns (Plan memory p) {
        p.debt = debt;
        p.bonusCapBps = bonusCapBps(loan, legs);
        p.need = debt + _charges(loan, debt, p.bonusCapBps);
        _walk(loan, legs, p, raised, RULE_FLOOR);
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
        _walk(loan, LibLoanCollateral.legs(loan), p, 0, floorBps);
    }

    /// @notice #4537 C2b — the plan of the reducing form: the debt slice is
    ///         the loan's debt now times the close factor in force
    ///         (`cfgMaxPartialLiquidationCloseFactorBps`, the one setting the
    ///         single-asset partial reads), and the need is that slice plus
    ///         the handling fee and the largest reward on it, plus the late
    ///         fee on it past the due date. The chain sizes it; the caller
    ///         gives no size.
    /// @param loan The basket loan.
    function planReduce(LibVaipakam.Loan storage loan) internal view returns (Plan memory p) {
        LibVaipakam.BasketLeg[] memory legs = LibLoanCollateral.legs(loan);
        p.debt = Math.mulDiv(
            LibEntitlement.currentBorrowBalance(loan),
            LibVaipakam.cfgMaxPartialLiquidationCloseFactorBps(),
            LibVaipakam.BASIS_POINTS,
            Math.Rounding.Ceil
        );
        p.bonusCapBps = bonusCapBps(loan, legs);
        p.need = p.debt + _charges(loan, p.debt, p.bonusCapBps)
            + LibVaipakam.lateFeeOnPrincipal(loan, p.debt, block.timestamp);
        _walk(loan, legs, p, 0, RULE_FLOOR);
    }

    /// @dev `_walk`'s floor argument meaning "each leg's floor is the one
    ///      basket floor rule" (`SaleFloorFacet.basketLegFloorBps`).
    uint256 private constant RULE_FLOOR = type(uint256).max;

    /// @dev The handling fee and the largest reward on `debt`, rounded up.
    function _charges(LibVaipakam.Loan storage loan, uint256 debt, uint256 capBps) private view returns (uint256) {
        return Math.mulDiv(debt, LibVaipakam.effectiveLiquidationHandlingFeeBps(loan), LibVaipakam.BASIS_POINTS, Math.Rounding.Ceil)
            + Math.mulDiv(debt, capBps, LibVaipakam.BASIS_POINTS, Math.Rounding.Ceil);
    }

    /// @dev Order `legs`, read each leg's floor, and size the legs in order
    ///      against the need less `raised`, each at its floor: the one basket
    ///      floor rule when `fixedFloorBps` is `RULE_FLOOR`, else that bound
    ///      for every leg (a holder's own step).
    function _walk(
        LibVaipakam.Loan storage loan,
        LibVaipakam.BasketLeg[] memory legs,
        Plan memory p,
        uint256 raised,
        uint256 fixedFloorBps
    ) private view {
        (uint8[] memory ord, uint8[] memory tiers) = order(legs, loan.principalAsset);
        // The floor's cushion is the whole loan's, as on a single-asset loan.
        uint256 cushionDebt = Math.max(p.debt, LibEntitlement.currentBorrowBalance(loan));
        p.legs = new LegPlan[](legs.length);
        // The cushion values the basket this plan sells from, which on a
        // reduce's close is what the reduce left, not what is stored now.
        uint256[] memory amounts = new uint256[](legs.length);
        for (uint256 i; i < legs.length; ++i) amounts[i] = legs[i].amount;
        uint256 left = p.need > raised ? p.need - raised : 0;
        for (uint256 k; k < ord.length; ++k) {
            LibVaipakam.BasketLeg memory leg = legs[ord[k]];
            LegPlan memory lp = p.legs[k];
            lp.index = ord[k];
            lp.asset = leg.asset;
            lp.pledged = leg.amount;
            lp.tier = tiers[ord[k]];
            if (leg.amount == 0) continue;
            // The one basket floor: the leg's stamped tier at least, its own
            // pair's calm, the whole basket's cushion.
            lp.floorBps = fixedFloorBps != RULE_FLOOR
                ? fixedFloorBps
                : SaleFloorFacet(address(this)).basketLegFloorBps(loan.id, ord[k], amounts, cushionDebt).bps;
            if (left == 0) continue;
            left = (sizeLeg(loan, lp, left) || lp.floor >= left) ? 0 : left - lp.floor;
        }
        p.covered = left == 0;
    }

    /// @notice Size one leg's sale against `left`, the part of the need still
    ///         unraised: the least amount whose floor covers `left` (with the
    ///         quote margin above it, capped at the leg), or the whole leg when
    ///         even all of it does not. Writes `sell`, `maxSell` and `floor`,
    ///         and returns whether the leg covers `left`.
    /// @dev The plan calls it with what is left after the earlier legs' floors;
    ///      the sale calls it again with what is left after the earlier legs'
    ///      actual proceeds, so a later leg sells only for what remains.
    function sizeLeg(LibVaipakam.Loan storage loan, LegPlan memory lp, uint256 left)
        internal
        view
        returns (bool covers)
    {
        LibFallback.Rate memory rate = LibFallback.oracleRate(address(this), lp.asset, loan.principalAsset);
        uint256 sell;
        uint256 floor;
        (covers, sell, floor) = LibSaleSizing.sizeSaleAtRate(rate, left, lp.pledged, lp.floorBps);
        if (covers) {
            lp.sell = sell;
            lp.floor = floor;
            lp.maxSell = sell + (sell * LibForcedSalePlan.QUOTE_MARGIN_BPS) / LibVaipakam.BASIS_POINTS;
            if (lp.maxSell > lp.pledged) lp.maxSell = lp.pledged;
        } else {
            lp.sell = lp.pledged;
            lp.maxSell = lp.pledged;
            lp.floor = LibSaleSizing.floorAtRate(rate, lp.pledged, lp.floorBps);
        }
    }

    /// @notice The reward's rate cap for a basket: the protocol's cap stamped
    ///         on the loan, lowered by the lowest per-asset cap among ALL its
    ///         legs (sold or not), so the need and the reward paid read one
    ///         figure whichever legs a sale ends up selling.
    function bonusCapBps(LibVaipakam.Loan storage loan, LibVaipakam.BasketLeg[] memory legs)
        internal
        view
        returns (uint256 bps)
    {
        bps = LibVaipakam.effectiveMaxLiquidatorIncentiveBps(loan);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        for (uint256 i; i < legs.length; ++i) {
            uint256 assetCap = s.assetRiskParams[legs[i].asset].liqBonusBps;
            if (assetCap != 0 && bps > assetCap) bps = assetCap;
        }
    }

    /// @notice The reward's rate for the whole close-out: the shared
    ///         execution-quality curve (`LibEntitlement`'s), on the total
    ///         proceeds against the total oracle value of what was sold,
    ///         capped at {bonusCapBps}. Paid once; the 3%-of-min(proceeds,
    ///         debt) bound is the curve's own ceiling.
    /// @param capBps   {bonusCapBps} for the loan.
    /// @param proceeds Everything the close-out's leg sales raised.
    /// @param expected The oracle value of every amount sold.
    function rewardBps(uint256 capBps, uint256 proceeds, uint256 expected) internal view returns (uint256 bps) {
        uint256 maxSlippageBps = LibVaipakam.cfgMaxLiquidationSlippageBps();
        uint256 realized;
        if (proceeds < expected && expected != 0) {
            realized = ((expected - proceeds) * LibVaipakam.BASIS_POINTS) / expected;
            if (realized > maxSlippageBps) realized = maxSlippageBps;
        }
        bps = maxSlippageBps - realized;
        if (bps > capBps) bps = capBps;
    }

    /// @dev Whether leg `a` sells before leg `b`.
    function _before(uint8 a, uint8 b, uint8[] memory tiers, uint256[] memory value) private pure returns (bool) {
        if (tiers[a] != tiers[b]) return tiers[a] > tiers[b];
        if (value[a] != value[b]) return value[a] > value[b];
        return a < b;
    }

    // ─── The reducing form (#4537 C2b) ───────────────────────────────────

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

    /**
     * @notice How the reduce's proceeds `raised` would divide at reward rate
     *         `bonusBps`, and the basket health they would leave at leg
     *         amounts `legAmounts` (stored leg order). The one rule the sale's
     *         per-leg check, its booking and `BasketReduceFacet.previewBasketReduce` read.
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
        uint256 k = LibVaipakam.BASIS_POINTS + bonusBps + LibVaipakam.effectiveLiquidationHandlingFeeBps(loan);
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

    /// @dev The target health a reduce stops selling at (1e18 scale): the
    ///      single-asset partial liquidation's ceiling, read once per leg.
    function targetHf() internal view returns (uint256) {
        return LibVaipakam.cfgPartialLiqTargetHfCeilingBps() * (LibVaipakam.HF_SCALE / LibVaipakam.BASIS_POINTS);
    }
}
