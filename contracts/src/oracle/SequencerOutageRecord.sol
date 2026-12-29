// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {AggregatorV3Interface} from "@chainlink/contracts/src/v0.8/shared/interfaces/AggregatorV3Interface.sol";
import {LibSafeRead} from "./LibSafeRead.sol";

/// @dev The calls the record makes of its guard.
interface ISequencerRecordGuard {
    function sequencerFeed() external view returns (address);
    function sequencerUnknownCap() external view returns (uint64);
    function recordSequencerState() external returns (uint8 finding);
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
 *         PLT-090, PLT-091, PRC-136, PRM-106): every FINISHED outage the
 *         sequencer uptime feed's rounds show, every finished episode in
 *         which the sequencer's state could not be read, and the one episode
 *         that may still be open. The feed keeps only the rounds of its
 *         current phase and may be replaced; this record outlives both.
 * @dev    HISTORY IS KEPT BY FEED ROUND. {state} names the last round the
 *         record took in (its feed, id, start and status), and {record} goes
 *         on from there round by round, so a round counts whenever the feed
 *         publishes it, however long after the outage it tells of. A round's
 *         outage is stored once the round after it is known, as the span from
 *         the down round's start through the recovery grace after the next
 *         round's start. The span's end may lie ahead of now: a recovery in
 *         progress is known whole.
 *
 *         An outage or an episode still open is never stored as a span. The
 *         outage clock ({ISequencerRecordClock.RECORD} names this record)
 *         adds what is live: the feed's rounds after the last one taken in,
 *         an outage still open and the open episode, and asks {outageWith}
 *         and {latestWith} for the UNION of stored and live spans, so time
 *         both know counts once and time either knows is never dropped.
 *
 *         Two lists are kept. SEEN holds only outages the feed's rounds show
 *         and unreadable episodes: it answers which window an end of grace
 *         falls in ({latestWith}). COUNTED holds those and the time nobody
 *         could read: it answers how much time a late fee and the cross-check
 *         wait leave out ({outageWith}). Time nobody read never moves an end
 *         of grace (PLT-091).
 *
 *         Each list is disjoint and sorted, each span with the running total
 *         of seconds before it, so the outage in any span of time is two
 *         binary searches. A span that belongs earlier than the last is put in
 *         its place and the totals after it are brought up to date.
 *
 *         Where rounds cannot be read back to the last one taken in (a round
 *         the feed does not answer, a new phase or feed whose rounds begin
 *         later), the time between counts as outage for at most the guard's
 *         unreadable-state cap in force when written (PRM-106), and is named
 *         in {OutageUnreadRecorded}.
 *
 *         {read} is the one rule for what the sequencer's state is: up, down
 *         or not readable. The guard's price check and health read, its record
 *         step and the outage clock all take their answer from it. The record takes no input from its
 *         callers and never moves funds.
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
    /// @notice The most rounds one {record} call reads onward from the last
    ///         round taken in, and the most it reads back from the latest.
    uint256 public constant ROUNDS_PER_CALL = 16;
    /// @notice A change of the guard's feed waits while this many rounds of
    ///         the outgoing feed, or fewer, are not taken in yet (64 {record}
    ///         calls). A feed whose latest round is further ahead than that is
    ///         not waited for: its time counts as unread instead.
    uint256 public constant ROUNDS_WAITED_FOR = 1_024;

    /// @dev {PriceGuardState.SequencerFinding}, held equal by a test.
    uint8 internal constant FINDING_NO_FEED = 0;
    uint8 internal constant FINDING_UP = 1;
    uint8 internal constant FINDING_DOWN = 2;
    uint8 internal constant FINDING_UNREADABLE = 3;

    /// @notice One stored outage span: from `lo` through `hi` (the recovery
    ///         grace included), and the outage seconds stored before it.
    struct Window {
        uint64 lo;
        uint64 hi;
        uint128 before;
    }

    /// @notice A span of time, `lo` to `hi`.
    struct Span {
        uint256 lo;
        uint256 hi;
    }

    /// @notice What the record holds besides its stored spans.
    /// @param feed        The feed of the last round taken in.
    /// @param roundStart  When that round's status began.
    /// @param down        Whether that round says the sequencer is down.
    /// @param roundId     That round's id; zero while none was taken in.
    /// @param observedTo  The latest time that round was seen to be the
    ///                    feed's newest.
    /// @param oldestStart The start of the oldest round the record read.
    /// @param failedAt    When the last unreadable episode began; zero while
    ///                    there was none.
    /// @param recoveredAt When the first good read after it was recorded; zero
    ///                    while that episode is open.
    /// @param coveredFrom The record holds every outage from this time on:
    ///                    `oldestStart`, plus the recovery grace when that
    ///                    round is an up round.
    /// @param trustedFrom The end of the last recovery grace the record holds,
    ///                    after a round taken in or after an unreadable episode
    ///                    closed: no price is vouched for before it, whichever
    ///                    feed is read by then.
    struct State {
        address feed;
        uint64 roundStart;
        bool down;
        uint80 roundId;
        uint64 observedTo;
        uint64 oldestStart;
        uint64 failedAt;
        uint64 recoveredAt;
        uint64 coveredFrom;
        uint64 trustedFrom;
    }

    /// @notice The only account that may {bind} the record, once.
    address public immutable BINDER;

    /// @notice The guard whose sequencer feed the record reads; zero until bound.
    address public guard;

    State private _state;
    /// @dev Outages the rounds show and unreadable episodes.
    Window[] private _seen;
    /// @dev Those, and the time nobody could read.
    Window[] private _counted;

    /// @notice An outage span, as it now stands at `index` of the counted
    ///         spans: added there, or joined with the spans it meets.
    event OutageRecorded(uint256 indexed index, uint64 lo, uint64 hi);
    /// @notice A span the record could not read back, counted as outage from
    ///         `lo` (capped) to the oldest round read; `from` is where the gap
    ///         began, so `lo - from` is the part the cap left out.
    event OutageUnreadRecorded(uint64 from, uint64 lo, uint64 oldestRead, address feed);
    /// @notice The record took in the feed's rounds up to `roundId`, which
    ///         was the newest at `observedTo`; `recorder` called.
    event OutageRecordAdvanced(uint64 observedTo, address indexed feed, address indexed recorder, uint80 roundId);
    /// @notice The record was bound to its guard.
    event OutageRecordBound(address indexed guard);
    /// @notice The sequencer's state was found not up: `finding` is
    ///         {PriceGuardState.SequencerFinding} Down or Unreadable, `since`
    ///         when that began as far as is known (the episode's first
    ///         recorded failure, or the feed's own start of the round).
    event SequencerFault(address indexed feed, uint8 finding, uint256 since);
    /// @notice An unreadable episode closed: a good read was recorded at
    ///         `recoveredAt` after failures recorded from `failedAt`. Its span
    ///         runs through the recovery grace after `recoveredAt`, capped.
    event SequencerReadRecovered(address indexed feed, uint256 failedAt, uint256 recoveredAt);

    error NotBinder(address caller);
    error AlreadyBound(address guard);
    error GuardNotPinningRecord(address guard);
    error NotBound();
    error NotGuard(address caller);
    /// @notice `left` rounds of the outgoing `feed`, at least, are not taken in
    ///         yet. Anyone may call {record} until none are, and the change goes
    ///         through then.
    error FeedRoundsNotRecorded(address feed, uint256 left);

    constructor() {
        BINDER = msg.sender;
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

    // ─── The sequencer's state: one episode open at a time ───────────────

    /// @notice Records what the sequencer's state is now (PRC-136): a state
    ///         that cannot be read opens an episode when none is open, and the
    ///         first good read after it closes the episode and stores its span,
    ///         whichever feed the guard reads by then. No price is vouched for
    ///         until the recovery grace after that good read is over ({trustFrom});
    ///         the cap bounds the stored span alone. Only the guard calls it,
    ///         from {PriceGuard.recordSequencerState}, which anyone may call.
    /// @dev    A failure inside the recovery grace of the last episode carries
    ///         that episode on, with its start and so its cap: a new cap begins
    ///         only after the state was readable for a whole recovery grace.
    ///
    ///         A caller that cannot hand the read its bound is refused
    ///         {LibSafeRead.PriceReadOutOfGas} before anything is read, so a
    ///         failure is only ever recorded for a feed that refused its full
    ///         bound. A down answer is a good read: it is reported and opens
    ///         nothing, since the feed's rounds carry that outage.
    /// @param feed The guard's sequencer feed; zero for none.
    /// @param cap  The guard's unreadable-state cap; zero reads as the default.
    /// @return finding {PriceGuardState.SequencerFinding}.
    function noteState(address feed, uint256 cap) external returns (uint8 finding) {
        if (msg.sender != guard) revert NotGuard(msg.sender);
        LibSafeRead.Round memory r;
        (finding, r) = read(feed);
        uint64 failedAt = _state.failedAt;
        bool open = failedAt != 0 && _state.recoveredAt == 0;
        if (finding == FINDING_UNREADABLE) {
            if (!open) {
                failedAt = uint64(sequencerEpisodeStart(failedAt, _state.recoveredAt));
                (_state.failedAt, _state.recoveredAt) = (failedAt, 0);
            }
            emit SequencerFault(feed, finding, failedAt);
            return finding;
        }
        if (open) {
            _state.recoveredAt = uint64(block.timestamp);
            emit SequencerReadRecovered(feed, failedAt, block.timestamp);
            uint256 hi = block.timestamp + SEQUENCER_GRACE_PERIOD;
            // safe: now plus an hour.
            // forge-lint: disable-next-line(unsafe-typecast)
            if (hi > _state.trustedFrom) _state.trustedFrom = uint64(hi);
            uint256 last = failedAt + _capOr(cap);
            _addSeen(failedAt, hi < last ? hi : last);
        }
        if (finding == FINDING_DOWN) emit SequencerFault(feed, finding, r.startedAt);
    }

    // ─── The feed's rounds ───────────────────────────────────────────────

    /// @notice Records the sequencer's state and takes in the rounds of the
    ///         guard's sequencer feed since the last one taken in. Anyone may
    ///         call it. It reads on from that round while the feed answers the
    ///         next one; where it does not (a round that cannot be read, a new
    ///         phase, a new feed) it reads back from the latest instead. A run
    ///         of more than {ROUNDS_PER_CALL} rounds takes more than one call
    ///         and loses nothing.
    /// @return finding {PriceGuardState.SequencerFinding}.
    /// @return changed Whether the call recorded anything new: an episode
    ///         opened or closed, or a round taken in. False when it only
    ///         confirmed what the record already held.
    function record() external returns (uint8 finding, bool changed) {
        (finding, changed,) = _record();
    }

    /// @notice Takes in the rounds of the guard's feed before the guard reads
    ///         another one. Only the guard calls it, in the transaction that
    ///         carries the change out. Refused while rounds of the outgoing
    ///         feed stay unread after it ({FeedRoundsNotRecorded}), at most
    ///         {ROUNDS_WAITED_FOR} of them: each {record} call before the
    ///         change takes in {ROUNDS_PER_CALL}. A feed that cannot be read,
    ///         or that skips a round, holds nothing up.
    /// @return finding As {record}.
    /// @return changed As {record}.
    function recordOutgoingFeed() external returns (uint8 finding, bool changed) {
        if (msg.sender != guard) revert NotGuard(msg.sender);
        uint256 left;
        (finding, changed, left) = _record();
        if (left != 0 && left <= ROUNDS_WAITED_FOR) revert FeedRoundsNotRecorded(_state.feed, left);
    }

    /// @dev {record}, and how many rounds it left for the next call, at
    ///      least; zero when it reached the latest.
    function _record() private returns (uint8 finding, bool changed, uint256 left) {
        ISequencerRecordGuard g = ISequencerRecordGuard(guard);
        if (address(g) == address(0)) revert NotBound();
        // Through the guard, so its answer stamp moves with every write here.
        (uint64 failedBefore, uint64 recoveredBefore) = (_state.failedAt, _state.recoveredAt);
        finding = g.recordSequencerState();
        State memory s = _state;
        changed = s.failedAt != failedBefore || s.recoveredAt != recoveredBefore;
        address feed = g.sequencerFeed();
        (uint8 now_, LibSafeRead.Round memory latest) = read(feed);
        if (now_ != FINDING_UP && now_ != FINDING_DOWN) return (finding, changed, 0);

        uint80 had = s.roundId;
        bool sameFeed = s.feed == feed;
        if (had != 0 && sameFeed && had != latest.roundId && _readOn(s, latest)) {
            // More rounds follow than one call reads: the next call goes on.
            _save(s);
            if (latest.roundId <= s.roundId) return (finding, true, 0);
            // The latest round may stand in a later phase, whose ids say
            // nothing of how many are left in this one: one at least.
            return (finding, true, latest.roundId >> 64 == s.roundId >> 64 ? latest.roundId - s.roundId : 1);
        }
        if (s.roundId != latest.roundId || !sameFeed) _readBack(s, latest, feed, g.sequencerUnknownCap());
        changed = changed || s.roundId != had || !sameFeed;
        s.observedTo = uint64(block.timestamp);
        _save(s);
    }

    /// @dev Takes in the rounds after `s.roundId` one by one, up to `latest`,
    ///      while each is the next of its phase. `more` when the call's bound
    ///      stopped it with rounds still to read.
    function _readOn(State memory s, LibSafeRead.Round memory latest) private returns (bool more) {
        for (uint256 i; i < ROUNDS_PER_CALL; ++i) {
            uint80 id = s.roundId + 1;
            bool ok = true;
            LibSafeRead.Round memory p = latest;
            if (id != latest.roundId) (ok, p) = _roundAt(s.feed, id);
            // An answer that is not the next round, or one that starts before
            // the round it follows, continues nothing.
            if (!ok || p.startedAt < s.roundStart || p.startedAt > block.timestamp) return false;
            if (s.down) _addRound(s, s.roundStart, p.startedAt);
            _take(s, p);
            if (id == latest.roundId) return false;
        }
        return true;
    }

    /// @dev Takes in the latest rounds of `feed`, read back from `latest` to
    ///      one that began no later than the last round taken in, at most
    ///      {ROUNDS_PER_CALL} of them; on the first call ever, as many as the
    ///      bound allows. An outage open at the last round taken in counts as
    ///      far as it was seen, through a recovery grace, since no round of its
    ///      own source closes it.
    function _readBack(State memory s, LibSafeRead.Round memory latest, address feed, uint256 cap) private {
        LibSafeRead.Round[] memory got = new LibSafeRead.Round[](ROUNDS_PER_CALL);
        got[0] = latest;
        uint256 n = 1;
        bool known = s.roundId != 0;
        bool reached = known && latest.startedAt <= s.roundStart;
        while (!reached && n < ROUNDS_PER_CALL) {
            (bool ok, LibSafeRead.Round memory p) = previousRound(feed, got[n - 1]);
            if (!ok) break;
            got[n++] = p;
            reached = known && p.startedAt <= s.roundStart;
        }
        uint64 oldest = uint64(got[n - 1].startedAt);
        if (!known) {
            s.oldestStart = oldest;
            s.coveredFrom = got[n - 1].answer != 0 ? oldest : oldest + uint64(SEQUENCER_GRACE_PERIOD);
        } else {
            if (s.down) _addRound(s, s.roundStart, s.observedTo);
            if (!reached) _addUnread(s, latest.roundId, oldest, feed, _capOr(cap));
        }
        for (uint256 k = n - 1; k > 0; --k) {
            if (got[k].answer != 0) _addRound(s, got[k].startedAt, got[k - 1].startedAt);
        }
        s.feed = feed;
        _take(s, latest);
    }

    /// @dev Stores the time between the last round taken in and `oldest`, the
    ///      oldest round read back, as outage for at most `cap`: counted in a
    ///      late fee, never seen. The recovery grace after that round's start is
    ///      the round's own and is seen.
    function _addUnread(State memory s, uint80 latestId, uint64 oldest, address feed, uint256 cap) private {
        uint256 from = sequencerUnreadFrom(s, feed, latestId, oldest);
        if (from < oldest) {
            uint256 lo = oldest - from > cap ? oldest - cap : from;
            // safe: both are at most `oldest`, a uint64.
            // forge-lint: disable-next-line(unsafe-typecast)
            emit OutageUnreadRecorded(uint64(from), uint64(lo), oldest, feed);
            _count(lo, oldest);
        }
        // The round's own recovery grace, where it runs past what was seen.
        if (oldest + SEQUENCER_GRACE_PERIOD > s.observedTo) _addRound(s, oldest, oldest);
    }

    function _take(State memory s, LibSafeRead.Round memory r) private pure {
        s.roundId = r.roundId;
        // safe: a usable round's start is at most now.
        // forge-lint: disable-next-line(unsafe-typecast)
        s.roundStart = uint64(r.startedAt);
        s.observedTo = s.roundStart;
        s.down = r.answer != 0;
    }

    function _save(State memory s) private {
        _state = s;
        emit OutageRecordAdvanced(s.observedTo, s.feed, msg.sender, s.roundId);
    }

    // ─── Reads the clock shares ──────────────────────────────────────────

    /// @notice The last round taken in, the open episode and how far back the
    ///         record reaches; see {State}.
    function state() external view returns (State memory) {
        return _state;
    }

    /// @notice What the state of the sequencer behind `feed` is, and the round
    ///         that says so: the one rule every reader takes it from.
    ///         Unreadable is a feed that does not answer in the agreed shape at
    ///         its full gas bound, or whose newest round has a start that is
    ///         missing or ahead of now (PRC-135).
    /// @return finding {PriceGuardState.SequencerFinding}; NoFeed for no feed.
    function read(address feed) public view returns (uint8 finding, LibSafeRead.Round memory r) {
        if (feed == address(0)) return (FINDING_NO_FEED, r);
        bool ok;
        (ok, r) = LibSafeRead.round(feed, abi.encodeCall(AggregatorV3Interface.latestRoundData, ()), FEED_ROUND_GAS);
        if (!ok || r.startedAt == 0 || r.startedAt > block.timestamp) return (FINDING_UNREADABLE, r);
        return (r.answer == 0 ? FINDING_UP : FINDING_DOWN, r);
    }

    /// @notice {read}, with whether prices may be vouched for now: the time
    ///         {trustFrom} gives has come.
    function trust(address feed) external view returns (uint8 finding, bool trusted) {
        uint256 from;
        (finding, from) = trustFrom(feed);
        trusted = block.timestamp >= from;
    }

    /// @notice {read}, with the time from which prices may be vouched for: the
    ///         end of the recovery grace after the last outage or episode the
    ///         feed or the record knows of (PRC-135, PRC-136). A recovery the
    ///         record holds counts whichever feed is read by then.
    /// @dev    An open episode vouches for no price even when the feed answers
    ///         now: its recovery grace starts at the recorded good read, so
    ///         recording the recovery never takes trust away.
    /// @return finding {PriceGuardState.SequencerFinding}.
    /// @return from    That time, which may be past; zero for no feed; the
    ///         largest uint256 while it is not known: the state is down or
    ///         not readable, or an episode's good read is not recorded yet.
    function trustFrom(address feed) public view returns (uint8 finding, uint256 from) {
        LibSafeRead.Round memory r;
        (finding, r) = read(feed);
        if (finding == FINDING_NO_FEED) return (finding, 0);
        if (finding != FINDING_UP) return (finding, type(uint256).max);
        if (_state.failedAt != 0 && _state.recoveredAt == 0) return (finding, type(uint256).max);
        from = r.startedAt + SEQUENCER_GRACE_PERIOD;
        if (_state.trustedFrom > from) from = _state.trustedFrom;
        // Down when last seen, on a source this round does not continue.
        if (_state.down && !(_state.feed == feed && (_state.roundId >> 64) == (r.roundId >> 64))) {
            uint256 seen = _state.observedTo + SEQUENCER_GRACE_PERIOD;
            if (seen > from) from = seen;
        }
    }

    /// @notice The round of `feed` before `r`: `ok` only when it answers with
    ///         a start no later than `r`'s. A proxy round id carries its phase
    ///         above bit 64, so round 1 of a phase has none.
    function previousRound(address feed, LibSafeRead.Round memory r)
        public
        view
        returns (bool ok, LibSafeRead.Round memory p)
    {
        // forge-lint: disable-next-line(unsafe-typecast)
        if (uint64(r.roundId) < 2) return (false, p);
        (ok, p) = _roundAt(feed, r.roundId - 1);
        ok = ok && p.startedAt <= r.startedAt;
    }

    /// @dev Round `id` of `feed`. A caller that cannot hand the read its
    ///      bound is refused, never told the round cannot be read.
    function _roundAt(address feed, uint80 id) private view returns (bool ok, LibSafeRead.Round memory p) {
        (ok, p) =
            LibSafeRead.round(feed, abi.encodeCall(AggregatorV3Interface.getRoundData, (id)), FEED_ROUND_GAS);
        ok = ok && p.startedAt != 0 && p.roundId == id;
    }

    // ─── The union of stored and live spans ──────────────────────────────

    /// @notice The outage seconds from `since` to `until` inside a counted span
    ///         or one of `live`, each second once.
    function outageWith(uint256 since, uint256 until, Span[] memory live) external view returns (uint256 total) {
        if (until <= since) return 0;
        total = _storedIn(_counted, since, until);
        uint256 n = _joined(live);
        for (uint256 i; i < n; ++i) {
            uint256 lo = live[i].lo > since ? live[i].lo : since;
            uint256 hi = live[i].hi < until ? live[i].hi : until;
            if (hi > lo) total += (hi - lo) - _storedIn(_counted, lo, hi);
        }
    }

    /// @notice The outage seconds from `since` to `until` inside a counted span.
    function outageIn(uint256 since, uint256 until) external view returns (uint256) {
        return until > since ? _storedIn(_counted, since, until) : 0;
    }

    /// @notice The outage that ends last among the seen spans and `live`,
    ///         joined with every one it meets; `(0, 0)` with none.
    function latestWith(Span[] memory live) external view returns (uint256 lo, uint256 hi) {
        uint256 len = _seen.length;
        if (len != 0) (lo, hi) = (_seen[len - 1].lo, _seen[len - 1].hi);
        uint256 n = _joined(live);
        for (uint256 i; i < n; ++i) {
            if (live[i].hi > hi) (lo, hi) = (live[i].lo, live[i].hi);
        }
        // Back through every span that meets the block, stored and live in
        // turn, until neither reaches further.
        for (bool moved = hi != 0; moved;) {
            moved = false;
            uint256 k = _firstEndingFrom(_seen, lo, len);
            if (k < len && _seen[k].lo < lo) (lo, moved) = (_seen[k].lo, true);
            for (uint256 i; i < n; ++i) {
                if (live[i].lo < lo && live[i].hi >= lo) (lo, moved) = (live[i].lo, true);
            }
        }
    }

    /// @notice How many spans the record holds: seen outages, and counted ones
    ///         (those and the time nobody could read).
    function windowCounts() external view returns (uint256 seen, uint256 counted) {
        return (_seen.length, _counted.length);
    }

    /// @notice The seen outage span at `index` (oldest first).
    function seenAt(uint256 index) external view returns (Window memory) {
        return _seen[index];
    }

    /// @notice The counted span at `index` (oldest first).
    function countedAt(uint256 index) external view returns (Window memory) {
        return _counted[index];
    }

    /// @dev Sorts `spans` by start and joins the ones that meet, in place;
    ///      the first `n` are the result. An empty span is dropped.
    function _joined(Span[] memory spans) private pure returns (uint256 n) {
        for (uint256 i; i < spans.length; ++i) {
            Span memory x = spans[i];
            if (x.hi <= x.lo) continue;
            uint256 j = n;
            for (; j > 0 && spans[j - 1].lo > x.lo; --j) {
                spans[j] = spans[j - 1];
            }
            spans[j] = x;
            ++n;
        }
        uint256 m;
        for (uint256 i; i < n; ++i) {
            if (m != 0 && spans[i].lo <= spans[m - 1].hi) {
                if (spans[i].hi > spans[m - 1].hi) spans[m - 1].hi = spans[i].hi;
            } else {
                spans[m++] = spans[i];
            }
        }
        return m;
    }

    // ─── The stored spans ────────────────────────────────────────────────

    /// @dev An outage the rounds show: from `lo` through the recovery grace
    ///      after `up`, before whose end no price is vouched for.
    function _addRound(State memory s, uint256 lo, uint256 up) private {
        uint256 hi = up + SEQUENCER_GRACE_PERIOD;
        // safe: a round's start plus an hour.
        // forge-lint: disable-next-line(unsafe-typecast)
        if (hi > s.trustedFrom) s.trustedFrom = uint64(hi);
        _addSeen(lo, hi);
    }

    /// @dev An outage that was seen, which counts too.
    function _addSeen(uint256 lo, uint256 hi) private {
        _add(_seen, lo, hi);
        _count(lo, hi);
    }

    /// @dev Time that counts as outage.
    function _count(uint256 lo, uint256 hi) private {
        (uint256 at, uint256 from, uint256 to) = _add(_counted, lo, hi);
        // safe: times fit uint64.
        // forge-lint: disable-next-line(unsafe-typecast)
        if (to != 0) emit OutageRecorded(at, uint64(from), uint64(to));
    }

    /// @dev Stores [lo, hi] in `list`, joined with every stored span it meets, and
    ///      brings the running totals after it up to date. A span already
    ///      held changes nothing. The totals rewritten are those of spans later than
    ///      this one, which for a round published late, or a new feed read
    ///      back, are the few since then. Returns where the span stands and
    ///      what it is now; zeros when nothing changed.
    function _add(Window[] storage list, uint256 lo, uint256 hi) private returns (uint256, uint256, uint256) {
        if (hi <= lo) return (0, 0, 0);
        uint256 len = list.length;
        uint256 i = _firstEndingFrom(list, lo, len);
        uint256 before = _beforeAt(list, i, len);
        uint256 j = i;
        for (; j < len && list[j].lo <= hi; ++j) {
            Window memory w = list[j];
            if (w.lo <= lo && w.hi >= hi) return (0, 0, 0);
            if (w.lo < lo) lo = w.lo;
            if (w.hi > hi) hi = w.hi;
        }
        // Spans i to j-1 become one; the rest keep their order after it.
        uint256 tail = len - j;
        Window[] memory rest = new Window[](tail);
        for (uint256 k; k < tail; ++k) {
            rest[k] = list[j + k];
        }
        _put(list, i, lo, hi, before);
        before += hi - lo;
        for (uint256 k; k < tail; ++k) {
            _put(list, i + 1 + k, rest[k].lo, rest[k].hi, before);
            before += rest[k].hi - rest[k].lo;
        }
        for (uint256 want = i + 1 + tail; len > want; --len) {
            list.pop();
        }
        return (i, lo, hi);
    }

    function _put(Window[] storage list, uint256 at, uint256 lo, uint256 hi, uint256 before) private {
        // safe: times fit uint64 and their sum fits uint128.
        // forge-lint: disable-next-line(unsafe-typecast)
        Window memory w = Window({lo: uint64(lo), hi: uint64(hi), before: uint128(before)});
        if (at == list.length) list.push(w);
        else list[at] = w;
    }

    /// @dev The stored outage from `since` to `until`, `until` later.
    function _storedIn(Window[] storage list, uint256 since, uint256 until) private view returns (uint256 total) {
        uint256 len = list.length;
        // i: the first span ending at or after `since`; j: the first starting
        // at or after `until`. Spans are disjoint and sorted, so both are
        // binary searches.
        uint256 i = _firstEndingFrom(list, since, len);
        uint256 j = _firstStartingFrom(list, until, len);
        if (i >= j) return 0;
        total = _beforeAt(list, j, len) - list[i].before;
        uint256 lo = list[i].lo;
        if (lo < since) total -= since - lo;
        uint256 hi = list[j - 1].hi;
        if (hi > until) total -= hi - until;
    }

    /// @dev The total before span `j`, or the whole total when `j` is past the last.
    function _beforeAt(Window[] storage list, uint256 j, uint256 len) private view returns (uint256) {
        if (j < len) return list[j].before;
        if (len == 0) return 0;
        Window memory last = list[len - 1];
        return uint256(last.before) + (last.hi - last.lo);
    }

    function _firstEndingFrom(Window[] storage list, uint256 t, uint256 len) private view returns (uint256 lo) {
        uint256 hi = len;
        while (lo < hi) {
            uint256 mid = (lo + hi) >> 1;
            if (list[mid].hi >= t) hi = mid;
            else lo = mid + 1;
        }
    }

    function _firstStartingFrom(Window[] storage list, uint256 t, uint256 len) private view returns (uint256 lo) {
        uint256 hi = len;
        while (lo < hi) {
            uint256 mid = (lo + hi) >> 1;
            if (list[mid].lo >= t) hi = mid;
            else lo = mid + 1;
        }
    }

    function _capOr(uint256 cap) private pure returns (uint256) {
        return cap == 0 ? UNKNOWN_CAP_DEFAULT : cap;
    }
}

/// @dev When an unreadable episode recorded now, with none open, began: at
///      the start of the last one while its recovery grace has not passed, else
///      now.
function sequencerEpisodeStart(uint256 failedAt, uint256 recoveredAt) view returns (uint256) {
    return failedAt != 0 && block.timestamp <= recoveredAt + 1 hours ? failedAt : block.timestamp;
}

/// @dev Whether round `id` of `feed` is of the same source as the last round
///      `s` names: the same feed, in the same phase (above bit 64 of the id).
function sameSequencerSource(SequencerOutageRecord.State memory s, address feed, uint80 id) pure returns (bool) {
    return s.roundId != 0 && s.feed == feed && (s.roundId >> 64) == (id >> 64);
}

/// @dev Where the time nobody read begins when the rounds of `feed`, read
///      back from `latestId`, stop at one begun at `oldest`, after the last
///      round `s` names; `oldest` when there is none. That last round was
///      still the newest at `s.observedTo`, so the time after it is unread. A
///      round of the SAME source begun before then was published late with
///      the ones between missing, so the time is unread from the last round's
///      own start. A new phase or feed begun before then overlaps what was
///      seen.
function sequencerUnreadFrom(SequencerOutageRecord.State memory s, address feed, uint80 latestId, uint256 oldest)
    pure
    returns (uint256)
{
    if (oldest > s.observedTo) return s.observedTo;
    return sameSequencerSource(s, feed, latestId) ? s.roundStart : oldest;
}
