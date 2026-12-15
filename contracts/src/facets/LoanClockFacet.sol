// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLoanClock} from "../libraries/LibLoanClock.sol";
import {LibDueWindow} from "../libraries/LibDueWindow.sol";
import {LibBorrowing} from "../libraries/LibBorrowing.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";

/**
 * @title LoanClockFacet
 * @author Vaipakam Developer Team
 * @notice The loan clock's disclosure: the deadlines an open loan is held to
 *         now, and what moved them. Every deadline is computed in
 *         {LibLoanClock}; this facet only reports it, so no reader has to
 *         recompute a deadline a pause or a sequencer outage has moved.
 * @dev    Split out of `LoanFacet` in #3410. `LoanFacet` hosts loan
 *         initiation, which fills it to the EIP-170 limit, and the outage
 *         read #3410 adds to the grace end did not fit beside it. It is
 *         also the ONE host of that read: every facet that checks a grace
 *         end or prices a late fee self-calls {getSequencerOutageWindow}
 *         rather than inlining the price-guard read. A Diamond that does
 *         not route it reads no outage (deadlines unmoved, never a revert),
 *         so a reader refreshed without this facet keeps working with the
 *         pre-#3410 deadlines. Read-only; never paused.
 */
contract LoanClockFacet is IVaipakamErrors {
    /**
     * @notice The deadlines an ACTIVE loan is held to now, with the global
     *         pause credit applied (#668 / #935, owner decision D2) and the
     *         latest L2 sequencer outage taken into account (#3410).
     * @dev    The protocol's paused time since the loan started is added to
     *         its due date and grace end ({LibLoanClock}), so a deadline a
     *         pause has moved is read here, never recomputed from
     *         `startTime + durationDays`. The `dueTimestamp` in
     *         `LoanInitiatedDetails` is the ORIGINAL due date and goes stale
     *         after a pause. A loan that is not Active is refused: its
     *         deadlines no longer govern anything, and the credit would keep
     *         growing with every later pause.
     * @param loanId The loan ID.
     * @return originalMaturity `startTime + durationDays` days, before credit.
     * @return pauseCredit Paused time between the loan's start and now.
     * @return maturity The effective due date; the late fee runs past it,
     *         except for time inside a sequencer outage and its recovery
     *         window ({getSequencerOutageWindow}).
     * @return graceEnd The effective grace end; past it the loan may be
     *         defaulted and may no longer be repaid. One that fell inside the
     *         latest sequencer outage or its recovery window reads as the
     *         window's end, so it is not always `maturity` plus the grace
     *         period.
     */
    function getLoanDeadlines(uint256 loanId)
        external
        view
        returns (uint256 originalMaturity, uint256 pauseCredit, uint256 maturity, uint256 graceEnd)
    {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        if (loan.startTime == 0 || loan.status != LibVaipakam.LoanStatus.Active) {
            revert InvalidLoanStatus();
        }
        originalMaturity = LibLoanClock.originalMaturity(loan);
        pauseCredit = LibLoanClock.pauseCredit(loan);
        maturity = originalMaturity + pauseCredit;
        graceEnd = LibLoanClock.graceEnd(loan);
    }

    /**
     * @notice #4424 — when the automatic steps around an ACTIVE loan's due
     *         date may run now: the one due-window rule ({LibDueWindow}),
     *         reported so the keeper and the app never compute it.
     * @dev    The lead is the shorter of three days and half the loan's
     *         current term. A continuation step (the in-place extension)
     *         may run from `continuationOpensAt`; the repayment at the due
     *         date may run from `repaymentOpensAt`, which uses the lead the
     *         borrower set on the borrowing the loan counts in, cut to a third
     *         of the term-scaled lead. Every window closes at `closesAt`, the
     *         effective grace end. Pauses and the latest sequencer outage are
     *         applied, as in {getLoanDeadlines}.
     * @param  loanId The loan.
     * @return continuationOpensAt When a continuation step may first run.
     * @return repaymentOpensAt When the repayment at the due date may first
     *         run. It equals `maturity` when the loan counts in no borrowing
     *         or its borrowing has no repay-at-due instruction (no lead).
     * @return maturity The effective due date.
     * @return closesAt The effective grace end, where every window closes.
     * @return lead The term-scaled lead in seconds.
     */
    function getDueWindow(uint256 loanId)
        external
        view
        returns (
            uint256 continuationOpensAt,
            uint256 repaymentOpensAt,
            uint256 maturity,
            uint256 closesAt,
            uint256 lead
        )
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        if (loan.startTime == 0 || loan.status != LibVaipakam.LoanStatus.Active) {
            revert InvalidLoanStatus();
        }
        maturity = LibLoanClock.maturity(loan);
        lead = LibDueWindow.lead(loan);
        (continuationOpensAt, closesAt) = LibDueWindow.continuation(loan);
        uint256 b = LibBorrowing.current(s, loanId);
        uint256 ownLead;
        if (b != 0 && s.borrowings[b].instructions.repayAtDue) {
            ownLead = s.borrowings[b].instructions.repayLeadSeconds;
        }
        (repaymentOpensAt,) = LibDueWindow.repayment(loan, ownLead);
    }

    /**
     * @notice #3410 — the latest L2 sequencer outage the loan clock takes
     *         into account, so a reader can say why a grace end moved.
     * @dev    Read from the sequencer uptime feed the price guard holds,
     *         without a recorded history. A loan deadline inside
     *         `[downAt, windowEnd)` moves to `windowEnd`, and no late fee
     *         runs for time inside it. `windowEnd` is in the future while the
     *         sequencer is down or recovering. Both are zero where the
     *         network has no sequencer feed (an L1) or the guard cannot be
     *         read; then no deadline is moved. The one host of the guard
     *         read: every deadline reader reaches it by self-call
     *         ({LibLoanClock.outageWindow}).
     * @return downAt When the latest outage began (the recovery time when the
     *         feed holds no earlier round).
     * @return windowEnd The end of its recovery window.
     */
    function getSequencerOutageWindow() external view returns (uint256 downAt, uint256 windowEnd) {
        return LibLoanClock.guardOutageWindow();
    }

    /**
     * @notice #4404 — the total time from `from` to `to` (never past now)
     *         inside any sequencer outage window: every outage the uptime
     *         feed's rounds show in that span and the unreadable-sequencer
     *         episode, each with its recovery window. A loan's late fee
     *         starts at its due date moved later by this figure from the due
     *         date to the moment the fee is priced. Zero where the network
     *         has no sequencer feed (an L1) or the guard cannot be read. The
     *         feed's rounds are read back a bounded number; history in the
     *         span left unread counts as outage, so the figure is never less
     *         than the true one. The one host of the guard read: the late fee
     *         reaches it by self-call ({LibLoanClock.outageBetween}).
     * @param from The start of the span.
     * @param to The end of the span; time after now is not counted.
     * @return total The time inside an outage window, in seconds.
     */
    function getSequencerOutageBetween(uint256 from, uint256 to) external view returns (uint256 total) {
        return LibLoanClock.guardOutageBetween(from, to);
    }
}
