// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {AggregatorV3Interface} from "@chainlink/contracts/src/v0.8/shared/interfaces/AggregatorV3Interface.sol";
import {LibSafeRead} from "./LibSafeRead.sol";

/// @dev The three reads the record makes of its guard.
interface ISequencerRecordGuard {
    function sequencerFeed() external view returns (address);
    function sequencerUnknownCap() external view returns (uint64);
    function READER() external view returns (address);
}

/// @dev The reader's pinned outage clock, and the clock's pinned record:
///      the chain {SequencerOutageRecord.bind} checks.
interface ISequencerRecordReader {
    function CLOCK() external view returns (address);
}

interface ISequencerRecordClock {
    function RECORD() external view returns (address);
}

/**
 * @title  SequencerOutageRecord
 * @author Vaipakam Developer Team
 * @notice The platform's own record of the L2 sequencer's outages (#4455,
 *         PLT-091, PRM-106). A late fee leaves out every outage after the due
 *         date, and the sequencer uptime feed keeps only its recent rounds of
 *         its current phase: a feed upgrade, a change of the feed the guard
 *         reads, or a busy run of outages leaves part of the history unread.
 *         This contract keeps the history from its deployment on, so it
 *         survives all three.
 * @dev    Anyone may call {record}: it reads the guard's current sequencer
 *         feed, walks back from the latest round to the point the record was
 *         last brought up to ({observedTo}), at most {ROUNDS_PER_CALL} rounds,
 *         and appends the outage windows it finds. Windows are facts about the
 *         sequencer, not about a feed address, and are kept as one sorted list
 *         of disjoint spans, each through the recovery grace after its end,
 *         with the running total of outage seconds before it, so the outage in
 *         any span is two binary searches ({outageIn}). Where a call cannot
 *         walk back to {observedTo} (its bound, a round that cannot be read,
 *         the first round of a feed phase, a new feed), the gap from the oldest
 *         round it read back counts as outage for at most the guard's
 *         unreadable-state cap in force when written (PRM-106), and is named in
 *         {OutageUnreadRecorded}. The record writes nothing else, takes no
 *         input but the guard's own feed, and never moves funds.
 *
 *         The outage clock reads the record through its immutable
 *         {ISequencerRecordClock.RECORD}; for the time after {observedTo} it
 *         walks the feed live, as before.
 */
contract SequencerOutageRecord {
    /// @notice The guard's sequencer recovery grace, held equal to
    ///         {PriceGuardState.SEQUENCER_GRACE_PERIOD} by a test.
    uint256 public constant SEQUENCER_GRACE_PERIOD = 1 hours;
    /// @notice The guard's {PriceGuardState.FEED_ROUND_GAS}, held equal the
    ///         same way.
    uint256 public constant FEED_ROUND_GAS = 25_000;
    /// @notice The guard's {PriceGuardState.SEQUENCER_UNKNOWN_CAP_DEFAULT},
    ///         the cap while the guard has none set.
    uint64 public constant UNKNOWN_CAP_DEFAULT = 7 days;
    /// @notice The most rounds one {record} call reads, the latest included.
    uint256 public constant ROUNDS_PER_CALL = 16;

    /// @notice One outage span: from `lo` through `hi` (the recovery grace
    ///         included), and the outage seconds recorded before it.
    struct Window {
        uint64 lo;
        uint64 hi;
        uint128 before;
    }

    /// @notice The only account that may {bind} the record, once.
    address public immutable BINDER;
    /// @notice When the record began: it knows nothing before this time.
    uint64 public immutable START;

    /// @notice The guard whose sequencer feed the record reads; zero until bound.
    address public guard;
    /// @notice The record is complete from {START} up to this time.
    uint64 public observedTo;
    /// @notice The feed the record last read.
    address public lastFeed;

    Window[] private _windows;

    /// @notice An outage span the feed's rounds show, as appended or merged.
    event OutageRecorded(uint256 indexed index, uint64 lo, uint64 hi);
    /// @notice A span the record could not read back, counted as outage from
    ///         `lo` (capped) to the oldest round read; `from` is where the gap
    ///         began, so `lo - from` is the part the cap left out.
    event OutageUnreadRecorded(uint64 from, uint64 lo, uint64 oldestRead, address feed);
    /// @notice The record was brought up to `observedTo` by `recorder`.
    event OutageRecordAdvanced(uint64 observedTo, address indexed feed, address indexed recorder);
    /// @notice The record was bound to its guard.
    event OutageRecordBound(address indexed guard);

    error NotBinder(address caller);
    error AlreadyBound(address guard);
    error GuardNotPinningRecord(address guard);
    error NotBound();

    constructor() {
        BINDER = msg.sender;
        START = uint64(block.timestamp);
        observedTo = uint64(block.timestamp);
    }

    /// @notice Binds the record to `g`, once, by its deployer. Refused unless
    ///         `g`'s reader pins an outage clock that pins this record, so a
    ///         record is only ever bound to the guard that reads it.
    function bind(address g) external {
        if (msg.sender != BINDER) revert NotBinder(msg.sender);
        if (guard != address(0)) revert AlreadyBound(guard);
        address clock = ISequencerRecordReader(ISequencerRecordGuard(g).READER()).CLOCK();
        if (ISequencerRecordClock(clock).RECORD() != address(this)) revert GuardNotPinningRecord(g);
        guard = g;
        emit OutageRecordBound(g);
    }

    /// @notice Brings the record up to now from the guard's current sequencer
    ///         feed. Anyone may call it. With no feed, a feed that does not
    ///         read, or a latest round with a missing or future start, it
    ///         records nothing and returns false: the clock's live walk still
    ///         covers the time after {observedTo}.
    function record() external returns (bool advanced) {
        address g = guard;
        if (g == address(0)) revert NotBound();
        address feed = ISequencerRecordGuard(g).sequencerFeed();
        if (feed == address(0)) return false;
        // Every round read gets its whole cap: a caller who sends too little
        // gas is refused, never read as a round that cannot be read (which
        // would write an unread gap counted as outage).
        LibSafeRead.requireGas(FEED_ROUND_GAS);
        (bool ok, LibSafeRead.Round memory r) =
            LibSafeRead.round(feed, abi.encodeCall(AggregatorV3Interface.latestRoundData, ()), FEED_ROUND_GAS);
        if (!ok || r.startedAt == 0 || r.startedAt > block.timestamp) return false;

        uint256 prev = observedTo;
        uint256 nowTs = block.timestamp;
        // Newest first: each round's window [start, next start + grace], the
        // latest still down closing at now (no grace yet: the record is
        // complete only up to now, and the live walk counts what follows).
        uint64[2][] memory found = new uint64[2][](ROUNDS_PER_CALL + 1);
        uint256 n;
        uint256 next = nowTs;
        bool latest = true;
        bool reached;
        for (uint256 i = 1; ; ++i) {
            uint256 lo = r.startedAt;
            if (r.answer != 0) {
                found[n++] = [uint64(lo), uint64(latest ? nowTs : next + SEQUENCER_GRACE_PERIOD)];
            }
            latest = false;
            // This round was current at `prev`: everything after is read,
            // unless it is an up round whose recovery grace runs past `prev`.
            // That grace closes the down round before it, so the walk reads
            // that round too (a record deployed, or a feed changed, during a
            // recovery); where it cannot, the unread gap below counts from
            // `prev` through this round's grace.
            if (lo <= prev && (r.answer != 0 || lo + SEQUENCER_GRACE_PERIOD <= prev)) {
                reached = true;
                break;
            }
            if (i == ROUNDS_PER_CALL) break;
            LibSafeRead.requireGas(FEED_ROUND_GAS);
            (bool earlier, LibSafeRead.Round memory p) = _prevRound(feed, r);
            if (!earlier) break;
            next = lo;
            r = p;
        }
        if (!reached) {
            // The oldest round read starts after `prev`: the gap before it is
            // unread, counted as outage for at most the cap, then its grace.
            uint256 oldest = r.startedAt;
            uint256 cap = ISequencerRecordGuard(g).sequencerUnknownCap();
            if (cap == 0) cap = UNKNOWN_CAP_DEFAULT;
            uint256 from = oldest > cap && oldest - cap > prev ? oldest - cap : prev;
            found[n++] = [uint64(from), uint64(oldest + SEQUENCER_GRACE_PERIOD)];
            emit OutageUnreadRecorded(uint64(prev), uint64(from), uint64(oldest), feed);
        }
        for (uint256 k = n; k > 0; --k) {
            _append(found[k - 1][0], found[k - 1][1]);
        }
        observedTo = uint64(nowTs);
        lastFeed = feed;
        emit OutageRecordAdvanced(uint64(nowTs), feed, msg.sender);
        return true;
    }

    /// @notice The outage seconds the record holds from `since` to `until`,
    ///         counted only up to {observedTo}; the caller counts what follows
    ///         from the feed itself. Zero before {START}.
    function outageIn(uint256 since, uint256 until) external view returns (uint256 total) {
        uint256 to = observedTo;
        if (until > to) until = to;
        if (since < START) since = START;
        if (until <= since) return 0;
        uint256 len = _windows.length;
        if (len == 0) return 0;
        // i: the first window ending after `since`; j: the first starting at
        // or after `until`. Windows are disjoint and sorted, so both are
        // binary searches.
        uint256 i = _firstEndingAfter(since, len);
        uint256 j = _firstStartingFrom(until, len);
        if (i >= j) return 0;
        total = _beforeAt(j, len) - _windows[i].before;
        Window memory a = _windows[i];
        if (a.lo < since) total -= since - a.lo;
        Window memory b = _windows[j - 1];
        if (b.hi > until) total -= b.hi - until;
    }

    /// @notice How many outage spans the record holds.
    function windowCount() external view returns (uint256) {
        return _windows.length;
    }

    /// @notice The outage span at `index` (oldest first).
    function windowAt(uint256 index) external view returns (Window memory) {
        return _windows[index];
    }

    /// @dev Appends [lo, hi], merged into the last span where they meet.
    function _append(uint64 lo, uint64 hi) private {
        uint256 len = _windows.length;
        if (len != 0) {
            Window storage last = _windows[len - 1];
            if (lo <= last.hi) {
                if (hi > last.hi) {
                    last.hi = hi;
                    emit OutageRecorded(len - 1, last.lo, hi);
                }
                return;
            }
            _windows.push(Window({lo: lo, hi: hi, before: last.before + (last.hi - last.lo)}));
        } else {
            _windows.push(Window({lo: lo, hi: hi, before: 0}));
        }
        emit OutageRecorded(len, lo, hi);
    }

    /// @dev The total before span `j`, or the whole total when `j` is past the last.
    function _beforeAt(uint256 j, uint256 len) private view returns (uint256) {
        if (j < len) return _windows[j].before;
        Window memory last = _windows[len - 1];
        return uint256(last.before) + (last.hi - last.lo);
    }

    function _firstEndingAfter(uint256 t, uint256 len) private view returns (uint256 lo) {
        uint256 hi = len;
        while (lo < hi) {
            uint256 mid = (lo + hi) >> 1;
            if (_windows[mid].hi > t) hi = mid;
            else lo = mid + 1;
        }
    }

    function _firstStartingFrom(uint256 t, uint256 len) private view returns (uint256 lo) {
        uint256 hi = len;
        while (lo < hi) {
            uint256 mid = (lo + hi) >> 1;
            if (_windows[mid].lo >= t) hi = mid;
            else lo = mid + 1;
        }
    }

    /// @dev The round before `r`, as the clock reads it: ok only when it
    ///      answered with a start no later than `r`'s; round 1 of a phase has
    ///      none.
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
}
