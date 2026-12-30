// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibLoanFees} from "./LibLoanFees.sol";
import {LibLiquidationForm} from "./LibLiquidationForm.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {LibVaipakam} from "./LibVaipakam.sol";
import {LibLoanCollateral} from "./LibLoanCollateral.sol";
import {LibFallback} from "./LibFallback.sol";
import {LibFallbackCustody} from "./LibFallbackCustody.sol";
import {LibSaleSizing} from "./LibSaleSizing.sol";
import {LibEntitlement} from "./LibEntitlement.sol";
import {LibPeriodicInterest} from "./LibPeriodicInterest.sol";
import {LibLoanClock} from "./LibLoanClock.sol";
import {LibDefaultRoute} from "./LibDefaultRoute.sol";
import {ForcedSaleFacet} from "../facets/ForcedSaleFacet.sol";
import {RiskFacet} from "../facets/RiskFacet.sol";
import {SaleFloorFacet} from "../facets/SaleFloorFacet.sol";

/**
 * @title  LibForcedSalePlan
 * @author Vaipakam Developer Team
 * @notice The ONE sizing rule of a forced sale (#2795 / #2796): whether a
 *         sale of a kind is due, the debt it settles, and the plan (need,
 *         collateral to sell, floor, largest accepted quote). The sale itself
 *         (`ForcedSaleFacet.sellToNeed`, which checks the caller's quote
 *         against it) and its preview (`ForcedSalePreviewFacet`) both size
 *         through this library, so the figure a keeper is shown and the
 *         figure the sale enforces cannot drift.
 * @dev    Split out with the preview facet (#3205 part 2) because
 *         ForcedSaleFacet had reached 11 bytes under EIP-170. The types stay on
 *         ForcedSaleFacet, where every caller already names them.
 */
library LibForcedSalePlan {
    /// @dev The quote margin a covered sale accepts above `sell`. The ONE
    ///      definition: `ForcedSaleFacet.QUOTE_MARGIN_BPS` publishes it.
    uint256 internal constant QUOTE_MARGIN_BPS = 200;


    /// @dev Whether a sale of `kind` is due on `loan` now (the preview's
    ///      gate; each caller enforces its own, stricter set).
    function isDue(LibVaipakam.Loan storage loan, ForcedSaleFacet.ForcedSaleKind kind) internal view returns (bool) {
        if (loan.status != LibVaipakam.LoanStatus.Active) return false;
        if (kind == ForcedSaleFacet.ForcedSaleKind.TimeBasedDefault) {
            // A default sells only on its sale route (#2796): the plan exists
            // exactly when `triggerDefault` would sell, by the one rule both
            // read. The unpriced fallback, the in-kind move and a refused
            // default sell nothing, so they need no quote and no price here.
            return LibLoanClock.pastGrace(loan) &&
                loan.assetType == LibVaipakam.AssetType.ERC20 &&
                LibDefaultRoute.erc20Route(loan) == LibDefaultRoute.Route.Sale;
        }
        if (kind == ForcedSaleFacet.ForcedSaleKind.PeriodicSettlement) return true;
        return RiskFacet(address(this)).calculateHealthFactor(loan.id) < LibVaipakam.HF_SCALE;
    }

    /// @dev `D` for `kind`. Periodic: the period's shortfall when its
    ///      settlement is allowed, else 0. Terminal: the borrow balance net of
    ///      interest already settled, plus the late fee — the figure every
    ///      forced close-out of the whole loan settles.
    function debtFor(LibVaipakam.Loan storage loan, ForcedSaleFacet.ForcedSaleKind kind) internal view returns (uint256) {
        if (kind == ForcedSaleFacet.ForcedSaleKind.PeriodicSettlement) {
            return LibPeriodicInterest.settleableShortfall(loan);
        }
        if (loan.status != LibVaipakam.LoanStatus.Active) return 0;
        return LibEntitlement.currentBorrowBalance(loan) + LibVaipakam.calculateLateFee(loan.id);
    }

    /// @dev The plan for selling `loan`'s collateral to cover `debt`, and the
    ///      oracle rate it was sized at.
    function planFor(LibVaipakam.Loan storage loan, uint256 debt)
        internal
        view
        returns (ForcedSaleFacet.ForcedSalePlan memory plan, LibFallback.Rate memory rate)
    {
        return _plan(
            loan,
            debt,
            debt
                + Math.mulDiv(debt, loan.liquidationHandlingFeeBps, LibVaipakam.BASIS_POINTS, Math.Rounding.Ceil)
                + Math.mulDiv(debt, maxBonusBps(loan), LibVaipakam.BASIS_POINTS, Math.Rounding.Ceil)
        );
    }

    /// @dev The plan for a part sale that pays `slice` of `loan`'s debt and
    ///      leaves it open: sized to the slice with its charges, the late fee
    ///      on it included ({LibLiquidationForm.needFor}).
    function planPart(LibVaipakam.Loan storage loan, uint256 slice)
        internal
        view
        returns (ForcedSaleFacet.ForcedSalePlan memory plan, LibFallback.Rate memory rate)
    {
        return _plan(loan, slice, LibLiquidationForm.needFor(loan, slice));
    }

    /// @dev Either plan: a sale paying `debt`, which must raise `need`.
    function _plan(LibVaipakam.Loan storage loan, uint256 debt, uint256 need)
        private
        view
        returns (ForcedSaleFacet.ForcedSalePlan memory plan, LibFallback.Rate memory rate)
    {
        uint256 pledged = LibLoanCollateral.amount(loan);
        // #3359 — the one floor rule, read by self-call so it exists once.
        // Its cushion is measured against the whole loan's debt, never only
        // what this sale covers: a periodic sale covers one period's
        // shortfall and a part sale one slice, which says nothing about how well the loan is cushioned.
        // A terminal sale's `debt` already is the whole balance plus the late
        // fee, so the larger of the two serves every kind.
        plan.floorBps = SaleFloorFacet(address(this))
            .saleFloorBps(loan.id, Math.max(debt, LibEntitlement.currentBorrowBalance(loan))).bps;
        plan.debt = debt;
        plan.need = need;
        rate = _size(loan, plan, pledged);
    }

    /// @dev The plan for the lender's second try of a sale on a loan in the
    ///      fallback state (`ForcedSaleKind.FallbackRetry`): all zero unless
    ///      the record is live and custody is left. It settles what the loan
    ///      owes now (principal, interest not yet paid, late fee) and the
    ///      handling charge on it, with no reward for a caller, and may draw
    ///      on the custody row alone: a top-up added since is never sold. The
    ///      floor and the sizing are every forced sale's.
    function retryPlan(LibVaipakam.Loan storage loan)
        internal
        view
        returns (ForcedSaleFacet.ForcedSalePlan memory plan)
    {
        uint256 row = LibFallbackCustody.held(loan.id);
        if (
            loan.status != LibVaipakam.LoanStatus.FallbackPending
                || !LibVaipakam.storageSlot().fallbackSnapshot[loan.id].active || row == 0
        ) return plan;
        plan.debt = LibEntitlement.currentBorrowBalance(loan) + LibVaipakam.calculateLateFee(loan.id);
        plan.need = plan.debt
            + Math.mulDiv(
                plan.debt,
                loan.liquidationHandlingFeeBps,
                LibVaipakam.BASIS_POINTS,
                Math.Rounding.Ceil
            );
        plan.floorBps = SaleFloorFacet(address(this)).saleFloorBps(loan.id, plan.need).bps;
        _size(loan, plan, row);
    }

    /// @dev Sizes `plan` to its need at the oracle rate, out of at most
    ///      `available`: the least covering amount with the quote margin on
    ///      top, or all of it when it can't cover.
    function _size(
        LibVaipakam.Loan storage loan,
        ForcedSaleFacet.ForcedSalePlan memory plan,
        uint256 available
    ) private view returns (LibFallback.Rate memory rate) {
        rate = LibFallback.oracleRate(address(this), LibLoanCollateral.asset(loan), loan.principalAsset);
        (plan.covered, plan.sell, plan.floor) =
            LibSaleSizing.sizeSaleAtRate(rate, plan.need, available, plan.floorBps);
        if (plan.covered) {
            plan.maxSell = plan.sell + (plan.sell * QUOTE_MARGIN_BPS) / LibVaipakam.BASIS_POINTS;
            if (plan.maxSell > available) plan.maxSell = available;
        } else {
            plan.sell = available;
            plan.floor = LibSaleSizing.floorAtRate(rate, available, plan.floorBps);
            plan.maxSell = available;
        }
    }

    /// @dev `bMax`: the protocol's largest keeper bonus, lowered by the
    ///      collateral's own ceiling when one is set — the one cap
    ///      ({LibLoanFees.rewardCapBps}) the bonus paid is held to.
    function maxBonusBps(LibVaipakam.Loan storage loan) internal view returns (uint256) {
        return LibLoanFees.rewardCapBps(loan);
    }
}
