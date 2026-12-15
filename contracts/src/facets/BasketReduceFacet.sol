// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibDelivery} from "../libraries/LibDelivery.sol";
import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibForcedSalePlan} from "../libraries/LibForcedSalePlan.sol";
import {LibBasketSale} from "../libraries/LibBasketSale.sol";
import {LibEntitlement} from "../libraries/LibEntitlement.sol";
import {LibInterestLedger} from "../libraries/LibInterestLedger.sol";
import {LibPeriodicInterest} from "../libraries/LibPeriodicInterest.sol";
import {LibLenderYieldFeeHost} from "../libraries/LibLenderYieldFeeHost.sol";
import {LibFeeFloor} from "../libraries/LibFeeFloor.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {IBasketHealth} from "../interfaces/IBasketHealth.sol";
import {ForcedSaleFacet} from "./ForcedSaleFacet.sol";
import {SettlementLegFacet} from "./SettlementLegFacet.sol";

/**
 * @title BasketReduceFacet
 * @author Vaipakam Developer Team
 * @notice #4537 part C2b — the basket sale's previews (the close-out plan,
 *         {previewBasketSale}, and the reducing form's, {previewBasketReduce})
 *         and the booking of the liquidation's REDUCING form. `BasketSaleFacet.reduceBasketOrClose` sells
 *         the legs and decides whether the call goes on to close; when it
 *         does not, it self-calls {bookBasketReduce} here, which books the
 *         slice once, as the single-asset partial liquidation books its own.
 * @dev Part of the Diamond Standard (EIP-2535). Split off `BasketSaleFacet`
 *      along its sell / read-and-book seam, because the reducing form took
 *      that facet over EIP-170. The previews read the same plan the sale
 *      enforces (`LibBasketSale`), never a copy. The division of the proceeds is one rule
 *      (`LibBasketSale.reduceSplit`), read by the sale's per-leg check, the
 *      booking here and {previewBasketReduce}.
 *
 *      TRUST MODEL: the mutator is `address(this)`-gated and carries no
 *      reentrancy guard of its own: its one caller is the reducing sale,
 *      under the basket liquidation entry's Diamond guard.
 *
 *      Refreshed together with `BasketSaleFacet` (the sale self-calls the
 *      booking) and `BasketLiquidationFacet`.
 */
contract BasketReduceFacet is IVaipakamErrors {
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

    /// @notice What the reducing sale hands the booking.
    /// @param loanId      The basket loan.
    /// @param slice       The debt slice the reduce was sized to.
    /// @param need        The slice with its charges.
    /// @param proceeds    What the reduce's sales raised.
    /// @param interestDue The segment's interest due (`LibBasketSale.interestDue`).
    /// @param keeper      Who is paid the reward.
    struct BookArgs {
        uint256 loanId;
        uint256 slice;
        uint256 need;
        uint256 proceeds;
        uint256 interestDue;
        address keeper;
    }

    /// @notice A basket loan was asked of a step that carries only baskets.
    error NotABasketLoan(uint256 loanId);
    /// @notice Nothing is owed on the loan.
    error BasketSaleNotDue(uint256 loanId);
    /// @notice The reduce left the stored health at `stored`, below 1, where
    ///         the one valuation said `predicted`. Should be impossible.
    error BasketReduceHealthMismatch(uint256 loanId, uint256 predicted, uint256 stored);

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
     * @notice Book the reduce of basket loan `loanId` once, as the
     *         single-asset partial books its slice: the reward to the caller,
     *         the handling fee and the interest's treasury share to the
     *         treasury, the lender side's part held for the lender position,
     *         the principal retired and the accrual restarted on what is
     *         left. Then the stored health must be at least 1.
     * @dev Self-call only, from `BasketSaleFacet.reduceBasketOrClose`, after
     *      its sales; the proceeds are in the Diamond.
     * @param a  The loan, its slice and need, the proceeds, the interest due
     *           and who is paid the reward ({BookArgs}).
     * @param sp The proceeds' division (`LibBasketSale.reduceSplit` at the
     *           reward rate the sale paid).
     * @return lenderPaid What was held for the lender side.
     * @return hfAfter    The stored basket health factor after.
     */
    function bookBasketReduce(BookArgs calldata a, LibBasketSale.ReduceSplit calldata sp)
        external
        onlySelf
        returns (uint256 lenderPaid, uint256 hfAfter)
    {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[a.loanId];
        uint256 segmentGross = LibEntitlement.grossBorrowInterest(loan);
        uint256 principalRepaid = sp.repaid - a.interestDue;
        // A reward books nobody by what arrives (LibDelivery outcome 3).
        if (sp.bonus > 0) LibDelivery.pushOut(loan.principalAsset, a.keeper, sp.bonus);

        uint256 interestPortion = a.interestDue + sp.lateFee;
        (uint256 treasuryInterestFee,) = LibEntitlement.splitTreasury(loan, interestPortion);
        (, treasuryInterestFee) = LibLenderYieldFeeHost.resolve(
            a.loanId, LibPositionNFT.ownerOf(loan.lenderTokenId), interestPortion, treasuryInterestFee
        );
        LibFacet.treasuryShareOrPark(2, loan.borrower, loan.principalAsset, sp.fee);
        LibFacet.treasuryShareOrPark(
            2,
            loan.borrower,
            loan.principalAsset,
            treasuryInterestFee,
            LibFeeFloor.interest(interestPortion, LibVaipakam.effectiveTreasuryFeeBps(loan))
        );
        lenderPaid = sp.repaid + sp.lateFee - treasuryInterestFee;
        if (lenderPaid > 0) {
            _holdForLender(a.loanId, loan, lenderPaid, principalRepaid, interestPortion, treasuryInterestFee);
        }
        LibInterestLedger.reducePrincipal(LibVaipakam.storageSlot(), loan, principalRepaid, principalRepaid);
        LibInterestLedger.restartAccrual(loan, segmentGross);
        LibPeriodicInterest.closeCoveredPeriods(loan, a.loanId, true);

        (hfAfter,,) = IBasketHealth(address(this)).basketHealthFactor(a.loanId);
        if (hfAfter < LibVaipakam.HF_SCALE) revert BasketReduceHealthMismatch(a.loanId, sp.hf, hfAfter);
        emit BasketReduceSettled(
            a.loanId,
            a.slice,
            a.need,
            a.proceeds,
            principalRepaid,
            a.interestDue,
            sp.lateFee,
            lenderPaid,
            sp.fee,
            sp.bonus,
            a.keeper
        );
    }

    /// @dev The lender side's part of the slice, held for the lender position
    ///      (or parked) through the settlement host, all of it or the step
    ///      reverts.
    function _holdForLender(
        uint256 loanId,
        LibVaipakam.Loan storage loan,
        uint256 lenderPaid,
        uint256 principalRepaid,
        uint256 interestPortion,
        uint256 treasuryInterestFee
    ) private {
        LibDelivery.requireFull(
            loan.principalAsset,
            lenderPaid,
            abi.decode(
                LibFacet.crossFacetCallReturn(
                    abi.encodeWithSelector(
                        SettlementLegFacet.holdLenderResidentOrPark.selector,
                        LibVaipakam.LegTerms(
                            loanId,
                            loan.lenderTokenId,
                            LibVaipakam.LegPurpose.Repayment,
                            loan.principalAsset,
                            lenderPaid,
                            principalRepaid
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

    // ─── Views ───────────────────────────────────────────────────────────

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
     * @notice #4537 C2b — what `BasketSaleFacet.reduceBasketOrClose` would do now: the reduce
     *         plan (debt slice, need, legs in order with each leg's range),
     *         whether the call would go on to close, and at that point the
     *         leg amounts (stored leg order), the proceeds raised and the
     *         close plan the close quotes must answer. It assumes each reduce
     *         leg raises only its floor; the sale reads what the legs
     *         actually raise, by the same rule (`LibBasketSale.reduceSplit`). When it does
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
        uint256 interestDue = LibBasketSale.interestDue(loan);
        LibVaipakam.BasketLeg[] memory legs = LibLoanCollateral.legs(loan);
        v.legAmounts = new uint256[](legs.length);
        for (uint256 i; i < legs.length; ++i) v.legAmounts[i] = legs[i].amount;
        LibBasketSale.ReduceSplit memory sp;
        for (uint256 k; k < v.reduce.legs.length && v.raised < v.reduce.need; ++k) {
            LibBasketSale.LegPlan memory lp = v.reduce.legs[k];
            if (lp.sell == 0) continue;
            v.legAmounts[lp.index] -= lp.sell;
            v.raised += lp.floor;
            sp = LibBasketSale.reduceSplit(loan, v.legAmounts, interestDue, v.raised, v.reduce.bonusCapBps);
            if (sp.hf < hfPrev) {
                v.escalates = true;
                break;
            }
            if (sp.covers && sp.hf >= LibBasketSale.targetHf()) break;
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
}
