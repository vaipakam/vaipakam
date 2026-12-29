// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibSafeRead} from "./LibSafeRead.sol";
import {
    SequencerOutageRecord, sameSequencerSource, sequencerEpisodeStart, sequencerUnreadFrom
} from "./SequencerOutageRecord.sol";

/**
 * @title  SequencerOutageClock
 * @notice When the L2 sequencer was out: the latest outage window
 *         ({outageWindow}, #3410 / #4003) and the total outage time in a span
 *         ({outageBetween}, PRC-115, PLT-091). Both answer from ONE set of
 *         spans: what the platform's own record stores, joined with what is
 *         live now ({_live}).
 * @dev    Split out of {PriceGuardReader}, which had no room for the walk
 *         over the feed's rounds. Stateless: it holds no storage and reads
 *         nothing of the guard's; the reader passes the feed and the cap in
 *         force, and reaches this contract by static call only, at the
 *         address pinned in its {PriceGuardReader.CLOCK}. Like the reader it
 *         may not write, log, create, destroy or delegate
 *         (`PriceGuardReaderOpcodeTest`), so the pinned code is all it can
 *         ever do.
 */
contract SequencerOutageClock {
    /// @notice The platform's own outage record (#4455), pinned at deploy.
    SequencerOutageRecord public immutable RECORD;

    /// @notice The guard's {PriceGuardState.SEQUENCER_GRACE_PERIOD}; a test
    ///         holds the two equal (`PriceGuardReaderOpcodeTest`).
    uint256 public constant SEQUENCER_GRACE_PERIOD = 1 hours;

    /// @dev The most rounds {outageBetween} reads live, the latest included.
    uint256 private constant ROUNDS_BETWEEN = 6;
    /// @dev The most rounds {outageWindow} reads live: the latest and the one
    ///      before it, which tell the feed's own latest outage.
    uint256 private constant ROUNDS_LATEST = 2;
    /// @dev The spans besides the rounds': the episode, the outage open at
    ///      the record's last round, one unread gap, and the time before the
    ///      record begins.
    uint256 private constant OTHER_SPANS = 4;

    /// @dev {PriceGuardState.SequencerFinding}, held equal by a test.
    uint8 private constant NO_FEED = 0;
    uint8 private constant UNREADABLE = 3;

    /// @notice The clock was built on a record address with no code.
    error OutageRecordMissing(address record);

    /// @param record The outage record (see {RECORD}).
    constructor(SequencerOutageRecord record) {
        if (address(record).code.length == 0) revert OutageRecordMissing(address(record));
        RECORD = record;
    }

    /// @notice The latest outage of the sequencer behind `feed` through its
    ///         recovery grace, joined with every outage or unreadable episode
    ///         it meets, stored or live; `(0, 0)` when none is known. Time
    ///         nobody could read is no part of it (PLT-091). The
    ///         guard's {IPriceGuard.sequencerOutageWindow}. An unreadable
    ///         episode's span ends no later than `unknownCap` after it began.
    function outageWindow(address feed, uint256 unknownCap)
        external
        view
        returns (uint256 downAt, uint256 windowEnd)
    {
        // A `since` later than now leaves the time nobody read out.
        return RECORD.latestWith(_live(feed, unknownCap, type(uint256).max, ROUNDS_LATEST));
    }

    /// @notice The total time from `since` to `until` (never past now) inside
    ///         a sequencer outage: the union of every stored span and what is
    ///         live. The cross-check wait (PRC-115) reads it up to now, a
    ///         loan's late-fee start (#4404) up to the moment the fee is
    ///         priced. Time in the span that neither the record nor the
    ///         feed's rounds reach counts as outage (PLT-091), for at most
    ///         `unknownCap` (PRM-106) back from the oldest round read: a wait
    ///         opens later, never sooner, and a late fee starts later, never
    ///         sooner.
    function outageBetween(address feed, uint256 unknownCap, uint256 since, uint256 until)
        external
        view
        returns (uint256)
    {
        if (until > block.timestamp) until = block.timestamp;
        if (until <= since) return 0;
        return RECORD.outageWith(since, until, _live(feed, unknownCap, since, ROUNDS_BETWEEN));
    }

    /// @notice What the sequencer's state is and whether prices may be vouched
    ///         for now; see {SequencerOutageRecord.trust}.
    function trust(address feed) external view returns (uint8 finding, bool trusted) {
        return RECORD.trust(feed);
    }

    /// @notice Whether a record of the sequencer's state now would close an
    ///         open unreadable episode. The guard's
    ///         {IPriceGuard.sequencerRecoveryPending}.
    function recoveryPending(address feed) external view returns (bool) {
        SequencerOutageRecord.State memory s = RECORD.state();
        if (s.failedAt == 0 || s.recoveredAt != 0) return false;
        (uint8 finding,) = RECORD.read(feed);
        return finding != UNREADABLE;
    }

    /// @dev Every outage span the record does not store: the open unreadable
    ///      episode, the rounds after the last one the record took in (at most
    ///      `most`, read back from the latest), an outage open at that round,
    ///      and the unread time since `since`. A `since` later than now asks
    ///      for no unread time.
    function _live(address feed, uint256 cap, uint256 since, uint256 most)
        private
        view
        returns (SequencerOutageRecord.Span[] memory spans)
    {
        SequencerOutageRecord.State memory s = RECORD.state();
        spans = new SequencerOutageRecord.Span[](most + OTHER_SPANS);
        uint256 n;
        (uint8 finding, LibSafeRead.Round memory r) = RECORD.read(feed);

        // The unreadable episode: the open one, or the one a record made now
        // would open, through the grace after now, for at most the cap.
        uint256 failedAt;
        if (s.failedAt != 0 && s.recoveredAt == 0) failedAt = s.failedAt;
        else if (finding == UNREADABLE) failedAt = sequencerEpisodeStart(s.failedAt, s.recoveredAt);
        if (failedAt != 0) {
            uint256 end = block.timestamp + SEQUENCER_GRACE_PERIOD;
            uint256 last = failedAt + cap;
            spans[n++] = SequencerOutageRecord.Span(failedAt, end < last ? end : last);
        }

        bool closed;
        if (finding != NO_FEED && finding != UNREADABLE) {
            (n, closed) = _walk(spans, n, s, r, feed, cap, since, most);
        } else if (s.down && failedAt > s.observedTo && since <= block.timestamp) {
            // Down when last seen, unreadable since: the time between was read
            // by nobody and follows an outage. Counted, never seen.
            uint256 lo = failedAt > cap && failedAt - cap > s.observedTo ? failedAt - cap : s.observedTo;
            spans[n++] = SequencerOutageRecord.Span(lo, failedAt);
        }
        // An outage open at the record's last round that no later round of its
        // own source closes: as far as it was seen, through the grace.
        if (s.down && !closed) {
            spans[n++] = SequencerOutageRecord.Span(s.roundStart, s.observedTo + SEQUENCER_GRACE_PERIOD);
        }
        if (s.roundId != 0) {
            // Before the oldest round the record read: unread since `since`,
            // for at most the cap, and through the grace of an up round.
            uint256 lo = _unreadStart(since, s.oldestStart, cap);
            spans[n++] = SequencerOutageRecord.Span(lo, s.coveredFrom);
        }
    }

    /// @dev Adds the outage of every round from `r`, the latest, back to the
    ///      last one the record took in, and where the walk stops short of it
    ///      the unread time between. `closed` is whether a round of the record's
    ///      own source says how an outage open at that round ended (or that it
    ///      has not), so what the record saw of it adds nothing.
    function _walk(
        SequencerOutageRecord.Span[] memory spans,
        uint256 n,
        SequencerOutageRecord.State memory s,
        LibSafeRead.Round memory r,
        address feed,
        uint256 cap,
        uint256 since,
        uint256 most
    ) private view returns (uint256, bool closed) {
        uint80 latestId = r.roundId;
        bool latestOnly = since > block.timestamp;
        // `next`: the start of the round after `r`; now for the latest.
        uint256 next = block.timestamp;
        for (uint256 i = 1; ; ++i) {
            uint256 lo = r.startedAt;
            bool lastTaken = s.feed == feed && r.roundId == s.roundId;
            if (r.answer != 0) spans[n++] = SequencerOutageRecord.Span(lo, next + SEQUENCER_GRACE_PERIOD);
            // The record holds everything before its last round; and nothing
            // older than this round reaches past its start plus the grace.
            if (
                lastTaken || (s.roundId != 0 && lo <= s.roundStart)
                    || (!latestOnly && lo + SEQUENCER_GRACE_PERIOD <= since)
            ) {
                closed = sameSequencerSource(s, feed, latestId);
                break;
            }
            (bool earlier, LibSafeRead.Round memory p) = i == most ? (false, r) : RECORD.previousRound(feed, r);
            if (!earlier) {
                uint256 from = lo;
                if (!latestOnly) from = s.roundId == 0 ? since : sequencerUnreadFrom(s, feed, latestId, lo);
                // Unread time, or this round's own recovery grace where it
                // runs past what the record saw.
                if (from < lo || latestOnly || lo + SEQUENCER_GRACE_PERIOD > s.observedTo) {
                    spans[n++] = SequencerOutageRecord.Span(_unreadStart(from, lo, cap), lo + SEQUENCER_GRACE_PERIOD);
                }
                break;
            }
            next = lo;
            r = p;
        }
        return (n, closed);
    }

    /// @dev Where unread time ending at `end` begins to count: `from`, or
    ///      `cap` before `end` when that is later; never after `end`.
    function _unreadStart(uint256 from, uint256 end, uint256 cap) private pure returns (uint256) {
        if (from >= end) return end;
        return end - from > cap ? end - cap : from;
    }
}
