// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibEntitlement} from "./LibEntitlement.sol";
import {LibPartialSwapPlan} from "./LibPartialSwapPlan.sol";
import {LibRepayWindow} from "./LibRepayWindow.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {RepayFacet} from "../facets/RepayFacet.sol";

/**
 * @title  LibPartialRepay
 * @author Vaipakam Developer Team
 * @notice The ONE rule for a partial repayment's refusals and its charge
 *         (#3299). `RepayFacet.repayPartial` acts on it and
 *         `RepayPeriodicFacet.previewPartialRepay` reports it, so the preview
 *         and the payment cannot disagree on whether a payment is refused or
 *         on what interest it charges.
 */
library LibPartialRepay {
    /// @notice Why a partial repayment is refused, or `None`.
    enum Refusal {
        None,
        NotActive,
        NotAllowed,
        AmountTooSmall,
        PastGrace,
        RetiresFullPrincipal,
        TooManyDays,
        PrepayShort
    }

    /// @notice The refusal a partial repayment of `partialAmount` on `loan`
    ///         meets now, or `None`. Covers the loan-level checks only: the
    ///         caller's own checks (who may pay, a live intent commit, a live
    ///         refinance request) are made by the entry and the preview
    ///         around it.
    /// @dev    In the entry's order: status, the lender's consent, a zero
    ///         amount, the ERC-20 floor, the repayment window, then the ERC-20
    ///         "retires the whole principal" refusal, or the rental's day and
    ///         prepay bounds. A code rather than encoded bytes, so the
    ///         size-tight entry carries only its reverts ({revertFor}).
    function refusal(LibVaipakam.Loan storage loan, uint256 partialAmount) internal view returns (Refusal) {
        if (loan.status != LibVaipakam.LoanStatus.Active) return Refusal.NotActive;
        if (!loan.allowsPartialRepay) return Refusal.NotAllowed;
        if (partialAmount == 0) return Refusal.AmountTooSmall;
        bool erc20 = loan.assetType == LibVaipakam.AssetType.ERC20;
        if (erc20) {
            // #956 — the floor is in ERC-20 principal units; a rental's
            // `partialAmount` is a day count, so it has its own bounds below.
            if (partialAmount < LibPartialSwapPlan.minPrincipal(loan)) return Refusal.AmountTooSmall;
        }
        if (LibRepayWindow.closedInPart(loan)) return Refusal.PastGrace;
        if (erc20) {
            // #921 item 3 — a "partial" that retires the whole principal goes
            // through the full repayment instead.
            if (partialAmount >= loan.principal) return Refusal.RetiresFullPrincipal;
        } else {
            // #1188 — bounded by the rental days remaining.
            if (partialAmount > LibVaipakam.remainingRentalDays(loan)) return Refusal.TooManyDays;
            if (loan.principal * partialAmount > loan.prepayAmount) return Refusal.PrepayShort;
        }
        return Refusal.None;
    }

    /// @notice Revert with the error `repayPartial` raises for `r`; return
    ///         when `r` is `None`.
    function revertFor(Refusal r) internal pure {
        if (r == Refusal.None) return;
        if (r == Refusal.NotActive) revert IVaipakamErrors.InvalidLoanStatus();
        if (r == Refusal.NotAllowed) revert RepayFacet.PartialRepayNotAllowed();
        if (r == Refusal.PastGrace) revert RepayFacet.RepaymentPastGracePeriod();
        if (r == Refusal.RetiresFullPrincipal) revert RepayFacet.PartialWouldRetireFullPrincipal();
        if (r == Refusal.PrepayShort) revert RepayFacet.InsufficientPrepay();
        if (r == Refusal.TooManyDays) revert RepayFacet.PartialAboveRemainingDays();
        revert RepayFacet.InsufficientPartialAmount();
    }

    /// @notice The ABI-encoded error {revertFor} raises for `r`, or empty for
    ///         `None` (the preview's form).
    function encoded(Refusal r) internal pure returns (bytes memory) {
        if (r == Refusal.None) return "";
        if (r == Refusal.NotActive) return abi.encodeWithSelector(IVaipakamErrors.InvalidLoanStatus.selector);
        if (r == Refusal.NotAllowed) return abi.encodeWithSelector(RepayFacet.PartialRepayNotAllowed.selector);
        if (r == Refusal.PastGrace) return abi.encodeWithSelector(RepayFacet.RepaymentPastGracePeriod.selector);
        if (r == Refusal.RetiresFullPrincipal) {
            return abi.encodeWithSelector(RepayFacet.PartialWouldRetireFullPrincipal.selector);
        }
        if (r == Refusal.PrepayShort) return abi.encodeWithSelector(RepayFacet.InsufficientPrepay.selector);
        if (r == Refusal.TooManyDays) return abi.encodeWithSelector(RepayFacet.PartialAboveRemainingDays.selector);
        return abi.encodeWithSelector(RepayFacet.InsufficientPartialAmount.selector);
    }

    /// @notice What a partial repayment of `partialAmount` on the ERC-20 `loan`
    ///         charges as interest now.
    /// @return segmentGross The current accrual segment's gross interest, kept
    ///         for the accrual restart.
    /// @return charged      The interest charged: the segment's accrual net of
    ///         any periodic interest already settled (#1191), plus `lateFee`.
    /// @return lateFee      Past the due date, the late fee on the principal
    ///         this payment retires (the one late-fee rule).
    function erc20Charge(LibVaipakam.Loan storage loan, uint256 partialAmount)
        internal
        view
        returns (uint256 segmentGross, uint256 charged, uint256 lateFee)
    {
        segmentGross = LibEntitlement.accruedInterestToTime(loan, block.timestamp);
        (charged, ) = LibEntitlement.splitSettledInterest(loan, segmentGross);
        lateFee = LibVaipakam.lateFeeOnPrincipal(loan, partialAmount, block.timestamp);
        charged += lateFee;
    }
}
