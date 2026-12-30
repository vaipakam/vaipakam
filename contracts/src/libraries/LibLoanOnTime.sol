// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibLoanClock} from "./LibLoanClock.sol";
import {LibPeriodicInterest} from "./LibPeriodicInterest.sol";

/**
 * @title  LibLoanOnTime
 * @author Vaipakam Developer Team
 * @notice Whether an open loan is on time: not past its due date, and with no
 *         interest payment past its date and short. The one rule of every step
 *         that takes collateral out of an open loan or exchanges it: a
 *         withdrawal from a single asset or from one asset of a basket, their
 *         two "most that may leave" reads, and the collateral swap.
 * @dev    Both dates are the loan's own clock ({LibLoanClock}), so a pause
 *         moves them. Repaying and adding collateral never ask this.
 */
library LibLoanOnTime {
    /// @notice The loan was due at `dueAt`. Repay it instead.
    error LoanPastDue(uint256 dueAt);
    /// @notice The interest due at `boundary` is short by `short`. Pay it
    ///         first.
    error LoanInterestDue(uint256 boundary, uint256 short);

    /// @notice Revert unless `loan` is on time.
    function requireOnTime(LibVaipakam.Loan storage loan) internal view {
        (uint256 pastDueAt, uint256 boundary, uint256 short) = lateness(loan);
        if (pastDueAt != 0) revert LoanPastDue(pastDueAt);
        if (short != 0) revert LoanInterestDue(boundary, short);
    }

    /// @notice {requireOnTime}, as an answer.
    function isOnTime(LibVaipakam.Loan storage loan) internal view returns (bool) {
        (uint256 pastDueAt,, uint256 short) = lateness(loan);
        return pastDueAt == 0 && short == 0;
    }

    /// @notice What makes `loan` late.
    /// @return pastDueAt Its due date once that has passed, else 0.
    /// @return boundary  The date of the interest payment that is short.
    /// @return short     What is missing of it; 0 when nothing is.
    function lateness(LibVaipakam.Loan storage loan)
        internal
        view
        returns (uint256 pastDueAt, uint256 boundary, uint256 short)
    {
        uint256 maturity = LibLoanClock.maturity(loan);
        if (block.timestamp > maturity) return (maturity, 0, 0);
        boundary = LibPeriodicInterest.periodEndAt(loan);
        if (boundary != 0 && block.timestamp >= boundary) {
            short = LibPeriodicInterest.periodShortfall(loan, boundary);
        }
    }
}
