// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibGraceSchedule} from "./LibGraceSchedule.sol";
import {LibPausable} from "./LibPausable.sol";
import {LibPriceGuard} from "./LibPriceGuard.sol";
import {IPriceGuard} from "../interfaces/IPriceGuard.sol";
import {LoanClockFacet} from "../facets/LoanClockFacet.sol";

/**
 * @title LibLoanClock — the ONE place a loan's deadlines are computed
 * @notice #668 / #935 (owner decision D2, 2026-10-20): the time the
 *         protocol spends paused is added to every open loan's due date
 *         and grace period, so no loan defaults, pays a late fee or is
 *         liquidated because of a pause. Every deadline a loan has — its
 *         maturity, its grace end, its periodic-interest checkpoints — is
 *         read through this library, and the credit is applied here once.
 * @dev    The credit is the paused time between the loan's `startTime` and
 *         now, read from the pause-interval log in {LibPausable}. It moves
 *         the loan's whole schedule, so a pause during the grace period
 *         extends the grace period, and a pause after the loan became
 *         defaultable puts it back inside its grace window for as long as
 *         the pause lasted. Interest ACCRUAL is NOT moved: it accrues by
 *         elapsed time, and repay stays open during a pause. The interest
 *         TERM is: the remaining term a sale or an early close prices a rate
 *         shortfall over ends at the moved maturity ({interestTermEnd}). Nor
 *         is a rental's paid use: rent, like interest, is charged by elapsed
 *         day, so the renter's use ends when the prepaid days do, and the
 *         credit moves only the late-fee and default deadlines. A loan whose
 *         `startTime` is reset (an in-place extension, an obligation
 *         handover) is credited only the pauses after its new start. See
 *         docs/DesignsAndPlans/GlobalPauseD2Design.md.
 *
 *         #3410 (owner decision 2026-11-09) — an L2 sequencer outage is
 *         handled here too, without a recorded log: the price guard reads
 *         the latest outage and its recovery window from the sequencer
 *         uptime feed ({IPriceGuard.sequencerOutageWindow}). A grace end
 *         that falls inside that window moves to the window's end, the
 *         same post-recovery grace liquidations wait out, so a borrower who
 *         could not send a repayment during the outage can repay in the
 *         recovery window and is not defaulted the moment it ends. The late
 *         fee does not run for time inside ANY outage window after the due
 *         date (#4404): the guard totals every outage and unreadable
 *         episode since then that the platform's outage record holds or the
 *         uptime feed's rounds show, each second once
 *         ({IPriceGuard.sequencerOutageBetween}). Paused time and outage time
 *         after the due date are counted from the same fixed moment, each
 *         second once ({computeLateFeeStart}). A deadline still moves by
 *         the latest window only: an earlier window has ended, so a
 *         deadline inside it is past either way. The due date ({maturity}) does not move: an
 *         outage changes when a deadline may be ENFORCED, not the loan's
 *         term or its interest.
 */
library LibLoanClock {
    /// @notice Paused time between the loan's start and now.
    function pauseCredit(LibVaipakam.Loan storage loan) internal view returns (uint256) {
        return LibPausable.pausedSecondsBetween(loan.startTime, block.timestamp);
    }

    /// @notice The maturity the loan was originated with, before any credit.
    function originalMaturity(LibVaipakam.Loan storage loan) internal view returns (uint256) {
        return uint256(loan.startTime) + uint256(loan.durationDays) * 1 days;
    }

    /// @notice The loan's effective maturity: the original one plus the
    ///         pause credit. Past it the loan is due and the late fee runs.
    function maturity(LibVaipakam.Loan storage loan) internal view returns (uint256) {
        return originalMaturity(loan) + pauseCredit(loan);
    }

    /// @notice Whole days left until the effective maturity, counting a
    ///         part day as a day; zero once the loan has reached it. The
    ///         remaining term a listing of the loan carries.
    function remainingTermDays(LibVaipakam.Loan storage loan) internal view returns (uint256) {
        uint256 m = maturity(loan);
        if (block.timestamp >= m) return 0;
        return (m - block.timestamp + 1 days - 1) / 1 days;
    }

    /// @notice The end of the loan's interest term as of `at`: the original
    ///         maturity moved by the paused time since the loan's start. The
    ///         term a rate shortfall at a sale or an early close is priced
    ///         over.
    /// @dev    #3169 — derived from the term tuple, to the second. A partial
    ///         re-stamps only the interest clock's start, never the term, so
    ///         the term's end needs no counter of its own: it was the clock's
    ///         start plus a whole-day remaining-term counter, which lost the
    ///         part day at every partial. This is exactly what that sum was
    ///         meant to be. At `at = block.timestamp` it is {maturity}.
    function interestTermEnd(LibVaipakam.Loan storage loan, uint256 at)
        internal
        view
        returns (uint256)
    {
        return originalMaturity(loan) + LibPausable.pausedSecondsBetween(loan.startTime, at);
    }

    /// @notice #3169 — the seconds of interest a full-term loan owes at least,
    ///         for its current accrual segment: from the interest clock's start
    ///         to the term's end as it stood at that start.
    /// @dev    The term's end is read at the SEGMENT START, not now, so a pause
    ///         inside the segment does not raise the minimum: accrual already
    ///         counts the paused seconds by elapsed time, and the pause only
    ///         moves the deadline. A pause before the segment moved the term,
    ///         and a partial at that point owes the moved remainder. On a loan
    ///         never re-stamped the segment starts at `startTime`, and this is
    ///         exactly `durationDays` of interest, as before.
    function minimumInterestSeconds(LibVaipakam.Loan storage loan)
        internal
        view
        returns (uint256)
    {
        uint256 start = LibVaipakam.interestAccrualStartOf(loan);
        uint256 end = interestTermEnd(loan, start);
        return end > start ? end - start : 0;
    }

    /// @notice Seconds of interest term left at `at`; zero past the end.
    function remainingInterestSeconds(LibVaipakam.Loan storage loan, uint256 at)
        internal
        view
        returns (uint256)
    {
        uint256 end = interestTermEnd(loan, at);
        return end > at ? end - at : 0;
    }

    /// @notice The loan's effective grace end: past it the loan may be
    ///         defaulted and may no longer be repaid. A grace end inside a
    ///         sequencer outage or its recovery window moves to the window's
    ///         end (#3410).
    function graceEnd(LibVaipakam.Loan storage loan) internal view returns (uint256) {
        return outageMoved(maturity(loan) + LibGraceSchedule.period(loan.durationDays, loan.graceSchedule));
    }

    /// @notice Whether the loan is past its {graceEnd} now: the time-based
    ///         default's own test. Everything that acts on an overdue loan
    ///         asks here, so no step opens a second earlier or later.
    function pastGrace(LibVaipakam.Loan storage loan) internal view returns (bool) {
        return block.timestamp > graceEnd(loan);
    }

    /// @notice #3865 — the date after which anyone may finish a loan left in
    ///         the fallback state in kind: the entry time plus the wait
    ///         recorded at entry, plus the paused time since entry (a pause
    ///         stops this count as it stops every other deadline of a loan),
    ///         moved to the end of the latest sequencer outage window when it
    ///         falls inside it, exactly as {graceEnd} is (#3410: a holder who
    ///         could not send a claim during an outage gets the recovery
    ///         window to send it).
    /// @dev    Takes the record's two figures rather than the loan: the count
    ///         starts at fallback ENTRY, not at the loan's start, so it is not
    ///         {pauseCredit}. The one place this date is computed; read it
    ///         through `LibFallbackEnd.dateOf`, never by hand.
    /// @param enteredAt   When the loan entered the fallback state.
    /// @param waitSeconds The wait recorded at that entry.
    function fallbackEnd(uint256 enteredAt, uint256 waitSeconds) internal view returns (uint256) {
        return outageMoved(
            enteredAt + waitSeconds + LibPausable.pausedSecondsBetween(enteredAt, block.timestamp)
        );
    }

    /// @notice #3410 / #4404 — the time the late fee starts counting from,
    ///         for a fee priced at `asOf`, as {LoanClockFacet.getLateFeeStart}
    ///         computes it: the moment the loan fell due, moved later by every
    ///         second since then the protocol was paused or the sequencer was
    ///         out, each second once. No late fee runs for time a borrower
    ///         could not act in.
    /// @dev    A self-call to the one host of the rule, best-effort like
    ///         {outageWindow}: with no answer it is the effective {maturity},
    ///         so a repayment never fails because the outage could not be
    ///         read. The one failure passed on is a read starved of gas
    ///         ({LibPriceGuard.PriceReadOutOfGas}): the host makes one guard
    ///         read per stretch between pauses, and a caller must not be able
    ///         to turn a low gas limit into a missing outage.
    function lateFeeStart(LibVaipakam.Loan storage loan, uint256 asOf)
        internal
        view
        returns (uint256 start)
    {
        start = maturity(loan);
        if (asOf <= start) return start;
        LibPriceGuard.requireSelfReadGas();
        uint256 loanId = loan.id;
        bytes4 sel = LoanClockFacet.getLateFeeStart.selector;
        bytes4 starved = LibPriceGuard.PriceReadOutOfGas.selector;
        // Memory-safe: the 68-byte input is written at the free memory
        // pointer without moving it (temporary use past the pointer), and
        // the one-word answer or a 4-byte error lands in scratch space
        // (0x00-0x1f), cleared first so a short answer leaves no stale bytes.
        // The call is bound first, as in {outageWindow}.
        assembly ("memory-safe") {
            let p := mload(0x40)
            mstore(p, sel)
            mstore(add(p, 0x04), loanId)
            mstore(add(p, 0x24), asOf)
            mstore(0x00, 0)
            let ok := staticcall(gas(), address(), p, 0x44, 0x00, 0x20)
            switch ok
            case 0 {
                if and(eq(returndatasize(), 0x04), eq(mload(0x00), starved)) { revert(0x00, 0x04) }
            }
            default { if iszero(lt(returndatasize(), 0x20)) { start := mload(0x00) } }
        }
    }

    /// @dev The most pauses {computeLateFeeStart} separates from the outages,
    ///      newest first; each costs one more guard read.
    uint256 private constant LATE_FEE_PAUSES_SPLIT = 8;

    /// @notice The rule behind {lateFeeStart}. Only {LoanClockFacet} calls
    ///         this; every other reader goes through {lateFeeStart}.
    /// @dev    The loan fell due the first moment its own term was used up,
    ///         counting unpaused time only. That moment is fixed: a later
    ///         pause does not move it. From it to `asOf` (never past now),
    ///         paused time is credited from the pause log, and outage time is
    ///         read only for the stretches between the pauses, so a second
    ///         that was both is credited once and an outage before a later
    ///         pause is not lost. With more than {LATE_FEE_PAUSES_SPLIT}
    ///         pauses since the due moment, the stretch before the oldest one
    ///         split is read whole: an outage inside a still older pause is
    ///         then credited twice, in the borrower's favour, never less than
    ///         once.
    function computeLateFeeStart(LibVaipakam.Loan storage loan, uint256 asOf)
        internal
        view
        returns (uint256 start)
    {
        uint256 opened = loan.startTime;
        uint256 due = LibPausable.timeAtActiveSeconds(
            originalMaturity(loan) - LibPausable.pausedSecondsAt(opened)
        );
        uint256 hi = asOf < block.timestamp ? asOf : block.timestamp;
        if (hi <= due) return maturity(loan);
        start = due + LibPausable.pausedSecondsBetween(due, hi);

        uint256 n = LibPausable.pauseIntervalCount();
        for (uint256 split; n != 0 && split < LATE_FEE_PAUSES_SPLIT; --n) {
            LibPausable.PauseInterval memory iv = LibPausable.pauseIntervalAt(n - 1);
            if (iv.end <= due) break;
            if (iv.start >= hi) continue;
            if (iv.end < hi) start += guardOutageBetween(iv.end, hi);
            // A pause running at the due moment moved that moment to its end,
            // so every interval here starts at or after it.
            hi = iv.start;
            ++split;
        }
        if (hi > due) start += guardOutageBetween(due, hi);
    }

    /// @notice #3410 — `deadline`, moved to the end of the latest sequencer
    ///         outage window when it falls inside that window; unchanged
    ///         otherwise, and always unchanged where no sequencer feed is set.
    function outageMoved(uint256 deadline) internal view returns (uint256) {
        (uint256 downAt, uint256 windowEnd) = outageWindow();
        return (deadline >= downAt && deadline < windowEnd) ? windowEnd : deadline;
    }

    /// @notice #3410 — true while the sequencer is down or inside its
    ///         recovery window. A deadline-driven action that is not
    ///         already refused on a price read (a grace-period listing)
    ///         waits it out.
    function inOutageWindow() internal view returns (bool) {
        (, uint256 windowEnd) = outageWindow();
        return block.timestamp < windowEnd;
    }

    /// @notice PLT-090 — whether a sale must wait for the sequencer: it reads
    ///         unhealthy, its recovery window has not ended, or either answer
    ///         cannot be read. The strict counterpart of {inOutageWindow},
    ///         for a step that hands collateral away; a repayment or a cancel
    ///         never asks it.
    /// @dev    Reads the guard directly, not through {outageWindow}, which
    ///         turns a failed read into "no outage". True where the Diamond
    ///         reaches no guard.
    function outageOrUnread() internal view returns (bool) {
        (bool ok, IPriceGuard g) = LibPriceGuard.tryGuardForRead();
        if (!ok) return true;
        try g.sequencerHealthy{gas: LibPriceGuard.GUARD_READ_GAS}() returns (bool healthy) {
            if (!healthy) return true;
        } catch {
            return true;
        }
        LibPriceGuard.requireReadGas(0);
        try g.sequencerOutageWindow{gas: LibPriceGuard.GUARD_READ_GAS}() returns (uint256, uint256 windowEnd) {
            return block.timestamp < windowEnd;
        } catch {
            return true;
        }
    }

    /// @notice #3410 — the latest sequencer outage and its recovery window,
    ///         as {LoanClockFacet.getSequencerOutageWindow} reports it; `(0, 0)`
    ///         where it cannot be read.
    /// @dev    Read by a self-call to the one host of the guard read, so the
    ///         many facets that price a deadline carry a single call rather
    ///         than the registry and guard lookups each (#3410 put five of
    ///         them over EIP-170 inline). Best-effort by design: repayment and
    ///         every other deadline reader must never fail because the outage
    ///         could not be read, so a failed or short answer moves nothing,
    ///         exactly as a network with no sequencer feed. A time-based
    ///         default does not rely on this: it separately refuses while the
    ///         sequencer is unhealthy, reading the guard fail-closed.
    function outageWindow() internal view returns (uint256 downAt, uint256 windowEnd) {
        // A failed call reads as "no outage", so the call must never fail
        // for want of gas: check first that it can give the guard its whole
        // budget, and revert by name when it cannot (#3504).
        LibPriceGuard.requireSelfReadGas();
        bytes4 sel = LoanClockFacet.getSequencerOutageWindow.selector;
        // Memory-safe: the call's 4-byte input and its two-word answer use
        // only the scratch space (0x00-0x3f), which inline assembly may use
        // freely; nothing past it is read or written and no pointer leaves
        // the block. A failed call or a short answer leaves both at zero.
        // The call is bound first: Yul evaluates arguments right to left, so
        // a `returndatasize()` beside the call would read the size before it.
        assembly ("memory-safe") {
            mstore(0x00, sel)
            let ok := staticcall(gas(), address(), 0x00, 0x04, 0x00, 0x40)
            if and(ok, iszero(lt(returndatasize(), 0x40))) {
                downAt := mload(0x00)
                windowEnd := mload(0x20)
            }
        }
    }

    /// @notice #4404 — the total time from `from` to `to` (never past now)
    ///         inside any sequencer outage window, as
    ///         {LoanClockFacet.getSequencerOutageBetween} reports it; zero
    ///         where it cannot be read. For the waits that leave out-of-reach
    ///         time out ({LibFallbackGate}, {LibLastSale}); a late fee's start
    ///         is {lateFeeStart}, which counts a second that was also paused
    ///         once.
    /// @dev    The same self-call and the same best-effort rule as
    ///         {outageWindow}: a failed or short answer moves nothing, and a
    ///         caller that cannot hand the guard its whole budget reverts by
    ///         name rather than read "no outage".
    function outageBetween(uint256 from, uint256 to) internal view returns (uint256 total) {
        LibPriceGuard.requireSelfReadGas();
        bytes4 sel = LoanClockFacet.getSequencerOutageBetween.selector;
        // Memory-safe: the 68-byte input is written at the free memory
        // pointer without moving it (temporary use past the pointer), and
        // the one-word answer lands in scratch space (0x00-0x1f). A failed
        // call or a short answer leaves the total at zero. The call is bound
        // first, as in {outageWindow}.
        assembly ("memory-safe") {
            let p := mload(0x40)
            mstore(p, sel)
            mstore(add(p, 0x04), from)
            mstore(add(p, 0x24), to)
            let ok := staticcall(gas(), address(), p, 0x44, 0x00, 0x20)
            if and(ok, iszero(lt(returndatasize(), 0x20))) { total := mload(0x00) }
        }
    }

    /// @notice #3410 — the latest sequencer outage and its recovery window
    ///         read from the price guard; `(0, 0)` where the Diamond reaches
    ///         no guard or the guard has no sequencer feed (an L1). Only
    ///         {LoanClockFacet} calls this; every other reader goes through
    ///         {outageWindow}.
    /// @dev    Best-effort: an unreadable guard moves nothing. The guard
    ///         itself reads an unreadable FEED as down. The guard is given
    ///         exactly {LibPriceGuard.GUARD_READ_GAS} (#3504), so "unreadable"
    ///         is never a read the caller starved.
    function guardOutageWindow() internal view returns (uint256 downAt, uint256 windowEnd) {
        (bool ok, IPriceGuard g) = LibPriceGuard.tryGuardForRead();
        if (!ok) return (0, 0);
        try g.sequencerOutageWindow{gas: LibPriceGuard.GUARD_READ_GAS}() returns (uint256 d, uint256 e) {
            return (d, e);
        } catch {
            return (0, 0);
        }
    }

    /// @notice #4404 — the total time from `from` to `to` inside any
    ///         sequencer outage window, read from the price guard; zero where
    ///         the Diamond reaches no guard or the guard has no sequencer
    ///         feed. {LoanClockFacet}'s reads and the day record
    ///         ({LibPriceDays}) use this.
    /// @dev    Best-effort, given exactly {LibPriceGuard.GUARD_READ_GAS}, as
    ///         {guardOutageWindow}.
    function guardOutageBetween(uint256 from, uint256 to) internal view returns (uint256) {
        (bool ok, IPriceGuard g) = LibPriceGuard.tryGuardForRead();
        if (!ok) return 0;
        try g.sequencerOutageBetween{gas: LibPriceGuard.GUARD_READ_GAS}(from, to) returns (uint256 t) {
            return t;
        } catch {
            return 0;
        }
    }
}
