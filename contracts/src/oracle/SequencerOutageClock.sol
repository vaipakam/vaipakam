// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {AggregatorV3Interface} from "@chainlink/contracts/src/v0.8/shared/interfaces/AggregatorV3Interface.sol";
import {PriceGuardState} from "./PriceGuardState.sol";
import {LibSafeRead} from "./LibSafeRead.sol";
import {SequencerOutageRecord} from "./SequencerOutageRecord.sol";

/**
 * @title  SequencerOutageClock
 * @notice When the L2 sequencer was out, read from its uptime feed and the
 *         guard's record of an unreadable-feed episode: the latest outage
 *         window ({outageWindow}, #3410 / #4003) and the total outage time
 *         since a moment ({outageBetween}, PRC-115: the cross-check wait
 *         leaves out every outage since its notice, not only the latest).
 * @dev    Split out of {PriceGuardReader}, which had no room for the walk
 *         over the feed's rounds. Stateless: it holds no storage and reads
 *         nothing of the guard's; the reader passes the episode and the cap
 *         in force, and reaches this contract by static call only, at the
 *         address pinned in its {PriceGuardReader.CLOCK}. Like the reader it
 *         may not write, log, create, destroy or delegate
 *         (`PriceGuardReaderOpcodeTest`), so the pinned code is all it can
 *         ever do. Its timings are the guard's own constants, held equal by a test.
 */
contract SequencerOutageClock {
    /// @notice The platform's own outage record this clock reads history
    ///         from (#4455), pinned at deploy; zero where none was deployed,
    ///         and then the clock reads the feed's rounds alone.
    SequencerOutageRecord public immutable RECORD;

    /// @notice The clock was built on a record address with no code.
    error OutageRecordMissing(address record);

    /// @param record The outage record (see {RECORD}); zero for none.
    constructor(SequencerOutageRecord record) {
        if (address(record) != address(0) && address(record).code.length == 0) {
            revert OutageRecordMissing(address(record));
        }
        RECORD = record;
    }

    /// @notice The guard's {PriceGuardState.SEQUENCER_GRACE_PERIOD}; a test
    ///         holds the two equal (`PriceGuardReaderOpcodeTest`).
    uint256 public constant SEQUENCER_GRACE_PERIOD = 1 hours;
    /// @notice The guard's {PriceGuardState.FEED_ROUND_GAS}, held equal the
    ///         same way.
    uint256 public constant FEED_ROUND_GAS = 25_000;

    /// @notice The latest outage of the sequencer behind `feed`, merged with
    ///         the unreadable-sequencer episode `e` (the guard's record) when
    ///         the two overlap, else the later of the two; `(0, 0)` with no
    ///         feed. The guard's {IPriceGuard.sequencerOutageWindow}.
    function outageWindow(address feed, PriceGuardState.SequencerEpisode calldata e, uint256 unknownCap)
        external
        view
        returns (uint256 downAt, uint256 windowEnd)
    {
        if (feed == address(0)) return (0, 0);
        (bool ok, LibSafeRead.Round memory r) = _round(feed);
        (uint256 eDown, uint256 eEnd) = _episodeWindow(feed, ok, e, unknownCap);
        // A failed read of the state is an outage of unknown length (#4003):
        // only the episode's window is known.
        if (!ok) return (eDown, eEnd);
        (downAt, windowEnd) = _feedWindow(feed, r);
        if (eEnd == 0) return (downAt, windowEnd);
        // Both are known: one window when they overlap, else the later.
        if (eDown <= windowEnd && downAt <= eEnd) {
            return (eDown < downAt ? eDown : downAt, eEnd > windowEnd ? eEnd : windowEnd);
        }
        return eEnd > windowEnd ? (eDown, eEnd) : (downAt, windowEnd);
    }

    /// @dev The unreadable-sequencer episode's window for `feed` (#4003), or
    ///      `(0, 0)` when none applies. It runs from the first recorded failure
    ///      (from now while the read fails with no open episode recorded)
    ///      through the grace after the first recorded good read (now plus
    ///      the grace while none is recorded), and ends no later than its
    ///      start plus `unknownCap` (the guard's cap in force). `readOk` is whether the feed
    ///      reads now.
    function _episodeWindow(
        address feed,
        bool readOk,
        PriceGuardState.SequencerEpisode calldata e,
        uint256 unknownCap
    ) private view returns (uint256 downAt, uint256 windowEnd) {
        bool applies = e.feed == feed && e.failedAt != 0;
        bool open = applies && e.recoveredAt == 0;
        if (!readOk) {
            downAt = open ? e.failedAt : block.timestamp;
            windowEnd = block.timestamp + SEQUENCER_GRACE_PERIOD;
        } else if (applies) {
            downAt = e.failedAt;
            windowEnd = (open ? block.timestamp : e.recoveredAt) + SEQUENCER_GRACE_PERIOD;
        } else {
            return (0, 0);
        }
        uint256 cap = downAt + unknownCap;
        if (windowEnd > cap) windowEnd = cap;
    }

    /// @dev The feed's own latest outage, from a round it answered.
    function _feedWindow(address feed, LibSafeRead.Round memory r)
        private
        view
        returns (uint256 downAt, uint256 windowEnd)
    {
        // A missing or future start is a broken feed: read as down from now.
        if (r.startedAt == 0 || r.startedAt > block.timestamp) {
            return (block.timestamp, block.timestamp + SEQUENCER_GRACE_PERIOD);
        }
        if (r.answer != 0) return (r.startedAt, block.timestamp + SEQUENCER_GRACE_PERIOD);
        // Up since `startedAt`: the outage began at the previous round, when
        // that round is readable and was a down round; otherwise unknown,
        // and only the recovery grace counts.
        downAt = r.startedAt;
        windowEnd = r.startedAt + SEQUENCER_GRACE_PERIOD;
        (bool prevOk, LibSafeRead.Round memory p) = _prevRound(feed, r);
        if (prevOk && p.answer != 0) downAt = p.startedAt;
    }

    /// @dev The round before `r` on `feed`, read with {FEED_ROUND_GAS}: ok
    ///      only when it answered with a start no later than `r`'s. A proxy
    ///      round id carries its phase above bit 64, so round 1 of a phase
    ///      has no readable round before it.
    function _prevRound(address feed, LibSafeRead.Round memory r)
        private
        view
        returns (bool ok, LibSafeRead.Round memory p)
    {
        // forge-lint: disable-next-line(unsafe-typecast)
        if (uint64(r.roundId) < 2) return (false, p);
        (ok, p) = LibSafeRead.round(
            feed, abi.encodeCall(AggregatorV3Interface.getRoundData, (r.roundId - 1)), FEED_ROUND_GAS
        );
        ok = ok && p.startedAt != 0 && p.startedAt <= r.startedAt;
    }

    /// @dev The most sequencer rounds {outageBetween} reads, the latest
    ///      included: each costs at most {FEED_ROUND_GAS}.
    uint256 private constant SEQUENCER_ROUNDS_WALKED = 6;

    /// @notice The total time from `since` to `until` (never past now)
    ///      inside a sequencer outage window of `feed`: the union of every
    ///      outage the feed's rounds show since then (down from a down
    ///      round's start through the recovery grace after the next round, or
    ///      through now plus the grace while it is the latest) and the
    ///      unreadable-sequencer episode's window. The cross-check wait
    ///      (PRC-115) reads it up to now; a loan's late-fee start (#4404) up
    ///      to the moment the fee is priced. Rounds are walked back from the
    ///      latest, at most {SEQUENCER_ROUNDS_WALKED} of them. Wherever the
    ///      walk stops with the record not read back as far as `since` (its
    ///      bound reached, or a round before the oldest read that cannot be
    ///      read, such as the first round of a phase), the time from `since`
    ///      to the oldest round read counts as outage (PLT-091), one rule on
    ///      both branches: a wait opens later, never sooner, and a late fee
    ///      starts later, never sooner. That unread time counts for at most
    ///      `unknownCap` (PRM-106) back from the oldest round read (#4455);
    ///      every window the walk did read counts in full, and the current
    ///      unreadable episode keeps its own cap (PLT-090). A latest round
    ///      with a missing or future start is a broken feed, down from now:
    ///      nothing of it is behind now yet.
    ///
    ///      With a {RECORD} that began no later than `since`, the time up to
    ///      the record's {SequencerOutageRecord.observedTo} is read from the
    ///      record (its windows and capped unread spans, joined with the
    ///      unreadable episode's window) and only the time after it from the
    ///      feed's rounds, so history the feed no longer holds (an earlier
    ///      phase, a replaced feed, more outages than the walk reads) still
    ///      counts as it happened (#4455, PLT-091).
    function outageBetween(
        address feed,
        PriceGuardState.SequencerEpisode calldata e,
        uint256 unknownCap,
        uint256 since,
        uint256 until
    ) external view returns (uint256 total) {
        if (feed == address(0)) return 0;
        if (until > block.timestamp) until = block.timestamp;
        if (until <= since) return 0;
        SequencerOutageRecord rec = RECORD;
        if (address(rec) != address(0) && since >= rec.START()) {
            uint256 obs = rec.observedTo();
            if (obs > since) {
                uint256 to = obs < until ? obs : until;
                total = rec.outageIn(since, to);
                // The unreadable episode is not in the record: add the part
                // of its window the record does not already count.
                (bool ok,) = _round(feed);
                (uint256 eDown, uint256 eEnd) = _episodeWindow(feed, ok, e, unknownCap);
                if (eEnd != 0) {
                    uint256 lo = eDown > since ? eDown : since;
                    uint256 hi = eEnd < to ? eEnd : to;
                    if (hi > lo) total += (hi - lo) - rec.outageIn(lo, hi);
                }
                if (to == until) return total;
                since = obs;
            }
        }
        return total + _walkBetween(feed, e, unknownCap, since, until);
    }

    /// @dev {outageBetween} from the feed's own rounds and the episode alone.
    function _walkBetween(
        address feed,
        PriceGuardState.SequencerEpisode calldata e,
        uint256 unknownCap,
        uint256 since,
        uint256 until
    ) private view returns (uint256 total) {
        (bool ok, LibSafeRead.Round memory r) = _round(feed);
        (uint256 eDown, uint256 eEnd) = _episodeWindow(feed, ok, e, unknownCap);
        // [a, b]: the block of windows being merged, newest first; the
        // episode's window joins in its place by start.
        uint256 a;
        uint256 b;
        if (ok && r.startedAt != 0 && r.startedAt <= block.timestamp) {
            // `next`: the start of the round after `r`; now for the latest.
            uint256 next = block.timestamp;
            for (uint256 i = 1; ; ++i) {
                uint256 lo = r.startedAt;
                if (eEnd != 0 && lo < eDown) {
                    (a, b, total) = _mergeWindow(a, b, eDown, eEnd - SEQUENCER_GRACE_PERIOD, since, until, total);
                    eEnd = 0;
                }
                if (r.answer != 0) (a, b, total) = _mergeWindow(a, b, lo, next, since, until, total);
                // Nothing older can reach `since`: every older window ends
                // by this round's start plus the grace.
                if (lo + SEQUENCER_GRACE_PERIOD <= since) break;
                (bool earlier, LibSafeRead.Round memory p) =
                    i == SEQUENCER_ROUNDS_WALKED ? (false, r) : _prevRound(feed, r);
                if (!earlier) {
                    // PLT-091: the record is not read back as far as `since`
                    // (the walk's bound, or an earlier round that cannot be
                    // read). The time it does not reach counts as down, on
                    // either branch alike, for at most `unknownCap` (PRM-106)
                    // back from the oldest round read (#4455). Windows the
                    // walk did read stay uncapped.
                    uint256 from = lo > unknownCap && lo - unknownCap > since ? lo - unknownCap : since;
                    (a, b, total) = _mergeWindow(a, b, from, lo, since, until, total);
                    break;
                }
                next = lo;
                r = p;
            }
        }
        if (eEnd != 0) (a, b, total) = _mergeWindow(a, b, eDown, eEnd - SEQUENCER_GRACE_PERIOD, since, until, total);
        total += _counted(a, b, since, until);
    }

    /// @dev Adds the window from `lo` through the recovery grace after `up`
    ///      to the block [`a`, `b`]: one block when they meet; else the
    ///      block's time from `since` to `until` is added to `total` and the
    ///      window starts the next block. Every window starts after zero, so
    ///      an empty block (`b` zero) never meets one.
    function _mergeWindow(uint256 a, uint256 b, uint256 lo, uint256 up, uint256 since, uint256 until, uint256 total)
        private
        pure
        returns (uint256, uint256, uint256)
    {
        uint256 hi = up + SEQUENCER_GRACE_PERIOD;
        if (lo <= b && hi >= a) return (lo < a ? lo : a, hi > b ? hi : b, total);
        return (lo, hi, total + _counted(a, b, since, until));
    }

    /// @dev The part of [`lo`, `hi`] from `since` to `until`.
    function _counted(uint256 lo, uint256 hi, uint256 since, uint256 until) private pure returns (uint256) {
        if (lo < since) lo = since;
        if (hi > until) hi = until;
        return hi > lo ? hi - lo : 0;
    }

    /// @dev A feed's newest round, by the safe read.
    function _round(address feed) private view returns (bool ok, LibSafeRead.Round memory r) {
        return LibSafeRead.round(feed, abi.encodeCall(AggregatorV3Interface.latestRoundData, ()), FEED_ROUND_GAS);
    }
}
