// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibLoanClock} from "./LibLoanClock.sol";

/**
 * @title LibDueWindow — when the automatic steps around a loan's due date may run (#4424).
 * @author Vaipakam Developer Team
 * @notice One rule for every automatic step before a due date, scaled to the
 *         loan's term (owner decision 2026-12-13):
 *         - the lead `L` is the shorter of {MAX_LEAD} (3 days) and half the
 *           loan's current term;
 *         - a CONTINUATION step (the in-place extension, and later the
 *           rollover and re-borrow steps) may run from `L` before the due date;
 *         - a REPAYMENT step (the reserve's repayment at the due date) may run
 *           from the shorter of the borrower's own lead and `L / 3` before it;
 *         - every window closes at the grace end, so a step that could not run
 *           before the due date may still run in grace, with the late fee
 *           (owner decision 2026-12-13, option 0: the rescue in grace stays).
 *         On loans of 6 days or longer this is the rule that held before:
 *         continuation 3 days ahead, repayment at most 1 day ahead. On
 *         shorter loans the windows shrink with the term, and no step runs in
 *         the first half of it, which is what the old first-day floor was for.
 * @dev    The due date and grace end are {LibLoanClock}'s, so a pause moves
 *         the windows with the loan. The term is the loan's current
 *         `durationDays` (an extension resets it). Read by `LibAutoExtend`
 *         (the extension window), `StandingInstructionPlanFacet` (the reserve
 *         repayment and the extension's reserve draw) and the
 *         `LoanClockFacet.getDueWindow` view, so none of them can disagree.
 */
library LibDueWindow {
    /// @notice The longest lead a continuation step gets before the due date.
    uint256 internal constant MAX_LEAD = 3 days;

    /// @notice How far before the due date a continuation step may run on
    ///         `loan`: the shorter of {MAX_LEAD} and half its current term.
    function lead(LibVaipakam.Loan storage loan) internal view returns (uint256) {
        uint256 half = (uint256(loan.durationDays) * 1 days) / 2;
        return half < MAX_LEAD ? half : MAX_LEAD;
    }

    /// @notice How far before the due date a repayment step may run on
    ///         `loan` for a borrower who chose `ownLead`: the shorter of that
    ///         and a third of {lead}.
    function repaymentLead(LibVaipakam.Loan storage loan, uint256 ownLead) internal view returns (uint256) {
        uint256 cap = lead(loan) / 3;
        return ownLead < cap ? ownLead : cap;
    }

    /// @notice The continuation window: from {lead} before the due date to
    ///         the grace end.
    function continuation(LibVaipakam.Loan storage loan) internal view returns (uint256 opensAt, uint256 closesAt) {
        uint256 m = LibLoanClock.maturity(loan);
        uint256 l = lead(loan);
        opensAt = m > l ? m - l : 0;
        closesAt = LibLoanClock.graceEnd(loan);
    }

    /// @notice The repayment window for a borrower lead of `ownLead`: from
    ///         {repaymentLead} before the due date to the grace end.
    function repayment(LibVaipakam.Loan storage loan, uint256 ownLead)
        internal
        view
        returns (uint256 opensAt, uint256 closesAt)
    {
        uint256 m = LibLoanClock.maturity(loan);
        uint256 l = repaymentLead(loan, ownLead);
        opensAt = m > l ? m - l : 0;
        closesAt = LibLoanClock.graceEnd(loan);
    }
}
