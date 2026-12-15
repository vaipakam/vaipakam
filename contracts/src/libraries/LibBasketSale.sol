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
 *         - FLOOR: each leg under its own `SaleFloorFacet.saleFloorBps`, read
 *           for that leg's asset against the lending asset, its pledged
 *           amount and the whole loan's debt.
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

    /// @notice The plan for selling `loan`'s legs to cover `debt`.
    /// @param loan The basket loan.
    /// @param debt What the sale settles (`LibForcedSalePlan.debtFor`).
    function planFor(LibVaipakam.Loan storage loan, uint256 debt) internal view returns (Plan memory p) {
        LibVaipakam.BasketLeg[] memory legs = LibLoanCollateral.legs(loan);
        (uint8[] memory ord, uint8[] memory tiers) = order(legs, loan.principalAsset);
        p.debt = debt;
        p.bonusCapBps = bonusCapBps(loan, legs);
        p.need = debt
            + Math.mulDiv(debt, LibVaipakam.effectiveLiquidationHandlingFeeBps(loan), LibVaipakam.BASIS_POINTS, Math.Rounding.Ceil)
            + Math.mulDiv(debt, p.bonusCapBps, LibVaipakam.BASIS_POINTS, Math.Rounding.Ceil);
        // The floor's cushion is the whole loan's, as on a single-asset loan.
        uint256 cushionDebt = Math.max(debt, LibEntitlement.currentBorrowBalance(loan));
        p.legs = new LegPlan[](legs.length);
        uint256 left = p.need;
        for (uint256 k; k < ord.length; ++k) {
            LibVaipakam.BasketLeg memory leg = legs[ord[k]];
            LegPlan memory lp = p.legs[k];
            lp.index = ord[k];
            lp.asset = leg.asset;
            lp.pledged = leg.amount;
            lp.tier = tiers[ord[k]];
            lp.floorBps = SaleFloorFacet(address(this))
                .saleFloorBps(leg.asset, loan.principalAsset, leg.amount, cushionDebt).bps;
            if (left == 0 || leg.amount == 0) continue;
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
}
