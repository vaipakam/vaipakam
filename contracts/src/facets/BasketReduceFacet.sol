// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibForcedSalePlan} from "../libraries/LibForcedSalePlan.sol";
import {LibLiquidationForm} from "../libraries/LibLiquidationForm.sol";
import {LibBasketSale} from "../libraries/LibBasketSale.sol";
import {ILiquidationForm} from "../interfaces/ILiquidationForm.sol";
import {IBasketHealth} from "../interfaces/IBasketHealth.sol";
import {ForcedSaleFacet} from "./ForcedSaleFacet.sol";

/**
 * @title BasketReduceFacet
 * @author Vaipakam Developer Team
 * @notice The basket sale's previews: the close-out plan
 *         ({previewBasketSale}), and what a basket liquidation would do now
 *         with the plan its quotes answer ({previewBasketReduce}).
 * @dev Part of the Diamond Standard (EIP-2535). Views only. They read the plan
 *      the sale enforces (`LibBasketSale`) and the form the entry runs
 *      ({ILiquidationForm.liquidationForm}), never a copy. Refreshed together
 *      with `BasketSaleFacet`, `BasketReduceSaleFacet` and
 *      `LiquidationFormFacet`.
 */
contract BasketReduceFacet {
    /// @notice What {previewBasketReduce} finds.
    /// @param form       What the liquidation would do now, and why.
    /// @param reduce     Bringing the loan back: the plan its quotes answer.
    /// @param legAmounts Bringing the loan back: the leg amounts left (stored
    ///                   leg order) when each sale raises only its floor.
    /// @param raised     Bringing the loan back: what the floors come to.
    /// @param hfAfter    Bringing the loan back: the least health it leaves.
    /// @param close      Closing the loan: the plan its quotes answer.
    struct ReducePreview {
        ILiquidationForm.Verdict form;
        LibBasketSale.Plan reduce;
        uint256[] legAmounts;
        uint256 raised;
        uint256 hfAfter;
        LibBasketSale.Plan close;
    }

    /// @notice A basket loan was asked of a step that carries only baskets.
    error NotABasketLoan(uint256 loanId);
    /// @notice Nothing is owed on the loan.
    error BasketSaleNotDue(uint256 loanId);

    // ─── Views ───────────────────────────────────────────────────────────

    /**
     * @notice The plan a basket close-out of `kind` would enforce now: the
     *         debt, the need, the reward cap, whether the legs' floors cover
     *         the need, and per leg in sale order its tier, floor, the least
     *         amount the sale sells and the largest quote accepted. The
     *         first leg's range binds as shown. A later leg's assumes the
     *         earlier legs sell their least and raise only their floors. In
     *         the sale its least falls as they raise more, and its most falls
     *         only by the floor of what they sell above their least, so a
     *         caller who quotes every leg against the need plus 1%, less the
     *         floors of what it already quoted, stays inside every range.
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
     * @notice What `BasketLiquidationFacet.triggerBasketLiquidation` would do
     *         to basket loan `loanId` now, and the plan its quotes answer. The
     *         entry reads the same form before it sells anything. The plan of
     *         the form it does not take is empty, and both are empty when the
     *         loan is not due.
     * @dev Reverts {NotABasketLoan} for a loan that is not a basket. A price
     *      the guard does not vouch for reverts with the price reader's own
     *      error.
     */
    function previewBasketReduce(uint256 loanId) external view returns (ReducePreview memory v) {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        if (!LibLoanCollateral.isBasket(loan)) revert NotABasketLoan(loanId);
        v.form = LibLiquidationForm.read(loanId);
        if (v.form.form == ILiquidationForm.Form.Close) {
            v.close = LibBasketSale.planFor(
                loan, LibForcedSalePlan.debtFor(loan, ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation)
            );
        } else if (v.form.form == ILiquidationForm.Form.BringBack) {
            _walkReduce(loan, v);
        }
    }

    /// @dev Plan the part sale into `v` and walk it at the legs' floors.
    function _walkReduce(LibVaipakam.Loan storage loan, ReducePreview memory v) private view {
        v.reduce = LibBasketSale.planReduce(loan, v.form.slice);
        v.legAmounts = LibBasketSale.storedAmounts(loan);
        for (uint256 k; k < v.reduce.legs.length; ++k) {
            LibBasketSale.LegPlan memory lp = v.reduce.legs[k];
            v.legAmounts[lp.index] -= lp.sell;
            v.raised += lp.floor;
        }
        LibLiquidationForm.Division memory d =
            LibLiquidationForm.divide(loan, LibBasketSale.interestDue(loan), v.raised, v.reduce.bonusCapBps);
        (v.hfAfter,,) = IBasketHealth(address(this)).basketHealthFactorOf(loan.id, v.legAmounts, d.debtAfter);
    }
}
