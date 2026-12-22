// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibLoanCollateral} from "./LibLoanCollateral.sol";
import {LibEntitlement} from "./LibEntitlement.sol";
import {LibLoanClock} from "./LibLoanClock.sol";
import {LibFallback} from "./LibFallback.sol";
import {LibRefinanceRequest} from "./LibRefinanceRequest.sol";
import {LibPositionNFT} from "./LibPositionNFT.sol";
import {LibVPFIDiscount} from "./LibVPFIDiscount.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {SwapToRepayPartialFacet} from "../facets/SwapToRepayPartialFacet.sol";

/**
 * @title  LibPartialSwapPlan
 * @author Vaipakam Developer Team
 * @notice The ONE sizing rule for a partial swap-to-repay (#3186):
 *         `SwapToRepayPartialFacet` books by it and
 *         `SwapToRepayFacet.previewSwapToRepayPartial` reports it, so the
 *         preview and the sale cannot disagree on how proceeds are applied or
 *         on when the sale is refused.
 */
library LibPartialSwapPlan {
    /// @notice Why proceeds of a partial sale are refused, or `None`, in the
    ///         entry's order.
    enum Refusal {
        None,
        Short,
        RetiresFullPrincipal,
        BelowMinimum
    }

    /// @notice How a partial swap-to-repay applies its proceeds.
    /// @param interest      The interest charged: the accrual since the last
    ///        restart net of periodic interest already settled, plus `lateFee`.
    /// @param lateFee       Past the due date, the late fee on `principal`.
    /// @param principal     The principal retired.
    /// @param treasuryShare The treasury's share of `interest`, before any
    ///        lender yield-fee discount.
    /// @param lenderShare   The lender position's share of `interest`, before
    ///        that discount; open seller claims are paid from it first.
    struct Plan {
        uint256 interest;
        uint256 lateFee;
        uint256 principal;
        uint256 treasuryShare;
        uint256 lenderShare;
    }

    /// @notice What a partial swap-to-repay would book for a sale now.
    /// @param refusal            Empty, or the ABI-encoded error the entry
    ///        raises for a sale delivering `expectedProceeds`.
    /// @param expectedProceeds   The sale's output at the oracle price.
    /// @param minProceeds        The least the sale may deliver: the expected
    ///        output less the route's slippage cap.
    /// @param plan               The legs at `expectedProceeds`.
    /// @param borrowerRemainder  What is left of `expectedProceeds` after the
    ///        interest and the principal retired; held for the borrower
    ///        position, never paid to a wallet.
    /// @param remainingPrincipal The principal left after `plan.principal`.
    ///        The loan's term and due date do not change.
    /// @param principalAtMin     The principal a sale delivering exactly
    ///        `minProceeds` would retire, or zero when that sale is refused.
    /// @param discountMayApply   True when the treasury share is not zero and
    ///        the lender position's holder qualifies for a yield-fee discount,
    ///        which moves part of it to the lender side at the sale.
    struct Preview {
        bytes refusal;
        uint256 expectedProceeds;
        uint256 minProceeds;
        Plan plan;
        uint256 borrowerRemainder;
        uint256 remainingPrincipal;
        uint256 principalAtMin;
        bool discountMayApply;
    }

    /// @notice The legs a sale delivering `proceeds` books on `loan` now:
    ///         interest first, then principal and, past the due date, the
    ///         late fee on that principal together (`principal : lateFee =
    ///         BPS : lateFeeBps`), so retiring the principal in parts owes
    ///         what retiring it whole would. Periodic interest already settled
    ///         is credited (#1191).
    /// @return why          The refusal, or `None`.
    /// @return segmentGross The accrual segment's gross, for the restart.
    /// @return p            The legs.
    function plan(LibVaipakam.Loan storage loan, uint256 proceeds)
        internal
        view
        returns (Refusal why, uint256 segmentGross, Plan memory p)
    {
        segmentGross = LibEntitlement.accruedInterestToTime(loan, block.timestamp);
        (uint256 accrued, ) = LibEntitlement.splitSettledInterest(loan, segmentGross);
        if (proceeds < accrued) return (Refusal.Short, segmentGross, p);
        p.principal = ((proceeds - accrued) * LibVaipakam.BASIS_POINTS)
            / (LibVaipakam.BASIS_POINTS + LibVaipakam.loanLateFeeBpsAt(loan, block.timestamp));
        if (p.principal == 0) return (Refusal.Short, segmentGross, p);
        p.lateFee = LibVaipakam.lateFeeOnPrincipal(loan, p.principal, block.timestamp);
        p.interest = accrued + p.lateFee;
        (p.treasuryShare, p.lenderShare) = LibEntitlement.splitTreasury(loan, p.interest);
        // #921 — a "partial" that retires the whole principal goes through the
        // full close-out instead.
        if (p.principal >= loan.principal) return (Refusal.RetiresFullPrincipal, segmentGross, p);
        uint256 minPartial = (loan.principal *
            LibVaipakam.storageSlot().assetRiskParams[loan.principalAsset].minPartialBps) /
            LibVaipakam.BASIS_POINTS;
        if (p.principal < minPartial) return (Refusal.BelowMinimum, segmentGross, p);
    }

    /// @notice Revert with the error the entry raises for `r`; return when
    ///         `r` is `None`.
    function revertFor(Refusal r) internal pure {
        if (r == Refusal.None) return;
        if (r == Refusal.Short) revert IVaipakamErrors.InsufficientProceeds();
        if (r == Refusal.RetiresFullPrincipal) revert SwapToRepayPartialFacet.PartialWouldRetireFullPrincipal();
        revert SwapToRepayPartialFacet.InsufficientPartialAmount();
    }

    /// @notice What a partial swap-to-repay of `collateralAmount` on `loanId`
    ///         would book now, at the expected proceeds and at the slippage
    ///         floor. Loan-level only: who may run it (the borrower position's
    ///         manager, not the lender side, not a Held account) and the
    ///         post-sale checks (health factor no worse, loan-to-value back
    ///         inside the loan's opening limit) are not covered.
    function preview(uint256 loanId, uint256 collateralAmount) internal view returns (Preview memory p) {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        p.refusal = _gateRefusal(loanId, loan, collateralAmount);
        if (p.refusal.length != 0) return p;
        p.expectedProceeds = LibFallback.expectedSwapOutput(
            address(this), LibLoanCollateral.asset(loan), loan.principalAsset, collateralAmount
        );
        p.minProceeds = (p.expectedProceeds * (LibVaipakam.BASIS_POINTS - LibVaipakam.cfgMaxSwapToRepaySlippageBps()))
            / LibVaipakam.BASIS_POINTS;
        Refusal why;
        (why, , p.plan) = plan(loan, p.expectedProceeds);
        if (why != Refusal.None) {
            p.refusal = why == Refusal.Short
                ? abi.encodeWithSelector(IVaipakamErrors.InsufficientProceeds.selector)
                : why == Refusal.RetiresFullPrincipal
                    ? abi.encodeWithSelector(SwapToRepayPartialFacet.PartialWouldRetireFullPrincipal.selector)
                    : abi.encodeWithSelector(SwapToRepayPartialFacet.InsufficientPartialAmount.selector);
            return p;
        }
        p.borrowerRemainder = p.expectedProceeds - p.plan.interest - p.plan.principal;
        p.remainingPrincipal = loan.principal - p.plan.principal;
        (Refusal whyMin, , Plan memory atMin) = plan(loan, p.minProceeds);
        if (whyMin == Refusal.None) p.principalAtMin = atMin.principal;
        p.discountMayApply =
            p.plan.treasuryShare != 0 &&
            LibVPFIDiscount.lenderYieldFeeEligible(loan, LibPositionNFT.ownerOf(loan.lenderTokenId));
    }

    /// @dev The entry's loan-level pre-flight refusals, encoded, in its order.
    function _gateRefusal(uint256 loanId, LibVaipakam.Loan storage loan, uint256 amount)
        private
        view
        returns (bytes memory)
    {
        if (LibVaipakam.storageSlot().intentCommits[loanId].orderHash != bytes32(0)) {
            return abi.encodeWithSelector(IVaipakamErrors.IntentPending.selector, loanId);
        }
        uint256 requestId = LibRefinanceRequest.live(loanId);
        if (requestId != 0) {
            return abi.encodeWithSelector(IVaipakamErrors.RefinanceRequestOpen.selector, loanId, requestId);
        }
        if (loan.status != LibVaipakam.LoanStatus.Active) {
            return abi.encodeWithSelector(IVaipakamErrors.InvalidLoanStatus.selector);
        }
        if (
            loan.assetType != LibVaipakam.AssetType.ERC20 ||
            LibLoanCollateral.assetType(loan) != LibVaipakam.AssetType.ERC20 ||
            loan.collateralLiquidity != LibVaipakam.LiquidityStatus.Liquid ||
            loan.principalLiquidity != LibVaipakam.LiquidityStatus.Liquid
        ) return abi.encodeWithSelector(SwapToRepayPartialFacet.UnsupportedLoanShape.selector);
        if (!loan.allowsPartialRepay) {
            return abi.encodeWithSelector(SwapToRepayPartialFacet.PartialRepayNotAllowed.selector);
        }
        if (amount == 0 || amount > LibLoanCollateral.amount(loan)) {
            return abi.encodeWithSelector(IVaipakamErrors.InvalidAmount.selector);
        }
        if (block.timestamp > LibLoanClock.graceEnd(loan)) {
            return abi.encodeWithSelector(SwapToRepayPartialFacet.RepaymentPastGracePeriod.selector);
        }
        return "";
    }
}
