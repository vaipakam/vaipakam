// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {console} from "forge-std/console.sol";
import {SequencerOutageClock} from "../src/oracle/SequencerOutageClock.sol";
import {SequencerOutageRecord} from "../src/oracle/SequencerOutageRecord.sol";
import {PriceGuardState} from "../src/oracle/PriceGuardState.sol";
import {MockSequencerUptimeFeed} from "./mocks/MockSequencerUptimeFeed.sol";

/// @dev Stands in for the guard (its sequencer feed, cap and reader) and the
///      reader (its clock): the three reads the record makes.
contract RecordGuardStub {
    address public sequencerFeed;
    uint64 public sequencerUnknownCap;
    address public READER;
    address public CLOCK;

    function set(address feed, uint64 cap) external {
        sequencerFeed = feed;
        sequencerUnknownCap = cap;
    }

    function wire(address clock) external {
        READER = address(this);
        CLOCK = clock;
    }
}

/// @title SequencerOutageRecordTest
/// @notice #4455 (PLT-091, PRM-106): the platform keeps its own record of the
///         sequencer's outages, so a late fee leaves out every outage after
///         the due date even when the feed no longer holds it (a phase
///         upgrade, a changed feed, more outages than one walk reads). Where
///         the record could not read back, the gap counts as outage for at
///         most the cap. The clock reads the record up to its last
///         observation and the feed's rounds after it.
contract SequencerOutageRecordTest is Test {
    uint256 internal constant GRACE = 1 hours;
    uint64 internal constant CAP = 7 days;

    SequencerOutageRecord internal rec;
    SequencerOutageClock internal clock;
    SequencerOutageClock internal bareClock;
    RecordGuardStub internal guard;
    MockSequencerUptimeFeed internal feed;
    PriceGuardState.SequencerEpisode internal noEpisode;
    uint256 internal start;

    function setUp() public {
        vm.warp(400 days);
        // Up since long before the record began.
        feed = new MockSequencerUptimeFeed(0, 300 days);
        rec = new SequencerOutageRecord();
        start = block.timestamp;
        clock = new SequencerOutageClock(rec);
        bareClock = new SequencerOutageClock(SequencerOutageRecord(address(0)));
        guard = new RecordGuardStub();
        guard.set(address(feed), CAP);
        guard.wire(address(clock));
        rec.bind(address(guard));
    }

    function _between(uint256 since, uint256 until) internal view returns (uint256) {
        return clock.outageBetween(address(feed), noEpisode, CAP, since, until);
    }

    /// @dev An outage from `down` lasting `len`, the feed's two rounds set
    ///      and the clock moved past it.
    function _outage(MockSequencerUptimeFeed f, uint256 down, uint256 len) internal {
        vm.warp(down);
        f.setStatus(1, down);
        vm.warp(down + len);
        f.setStatus(0, down + len);
    }

    // ── binding ────────────────────────────────────────────────────────

    function test_bind_onlyTheDeployer_once_andOnlyToAGuardPinningIt() public {
        SequencerOutageRecord r = new SequencerOutageRecord();
        RecordGuardStub g = new RecordGuardStub();
        g.wire(address(clock)); // a clock that pins another record
        vm.prank(address(0xBEEF));
        vm.expectRevert(abi.encodeWithSelector(SequencerOutageRecord.NotBinder.selector, address(0xBEEF)));
        r.bind(address(g));
        vm.expectRevert(abi.encodeWithSelector(SequencerOutageRecord.GuardNotPinningRecord.selector, address(g)));
        r.bind(address(g));
        vm.expectRevert(abi.encodeWithSelector(SequencerOutageRecord.AlreadyBound.selector, address(guard)));
        rec.bind(address(guard));
        vm.expectRevert(SequencerOutageRecord.NotBound.selector);
        r.record();
    }

    function test_clock_refusesARecordWithNoCode() public {
        vm.expectRevert(abi.encodeWithSelector(SequencerOutageClock.OutageRecordMissing.selector, address(0xD00D)));
        new SequencerOutageClock(SequencerOutageRecord(address(0xD00D)));
    }

    // ── the record agrees with the feed while the feed holds it all ────

    /// @custom:spec PLT-091 functional
    function test_readableHistory_sameAsTheFeedAlone() public {
        _outage(feed, start + 1 days, 30 minutes);
        rec.record();
        _outage(feed, start + 2 days, 3 hours);
        vm.warp(start + 4 days);
        rec.record();
        uint256 since = start + 12 hours;
        uint256 expected = (30 minutes + GRACE) + (3 hours + GRACE);
        assertEq(bareClock.outageBetween(address(feed), noEpisode, CAP, since, vm.getBlockTimestamp()), expected, "feed");
        assertEq(_between(since, vm.getBlockTimestamp()), expected, "record");
        // A span ending inside the recorded history.
        assertEq(_between(since, start + 1 days + 10 minutes), 10 minutes);
    }

    /// @dev The latest round still down when recorded: the record counts it
    ///      up to its observation and the live walk the rest.
    /// @custom:spec PLT-091 functional
    function test_openOutage_recordThenLive() public {
        vm.warp(start + 1 days);
        feed.setStatus(1, start + 1 days);
        vm.warp(start + 1 days + 2 hours);
        rec.record();
        vm.warp(start + 1 days + 5 hours);
        assertEq(_between(start, vm.getBlockTimestamp()), 5 hours);
        feed.setStatus(0, vm.getBlockTimestamp());
        vm.warp(vm.getBlockTimestamp() + 2 days);
        rec.record();
        assertEq(_between(start, vm.getBlockTimestamp()), 5 hours + GRACE);
    }

    // ── what the feed alone would lose ─────────────────────────────────

    /// @dev A feed phase upgrade after the due date: the record keeps the
    ///      windows of the earlier phase; the feed alone cannot read past
    ///      the new phase's first round.
    /// @custom:spec PLT-091 functional
    function test_phaseUpgrade_recordKeepsTheEarlierWindows() public {
        uint256 due = start + 1 hours;
        _outage(feed, start + 1 days, 1 hours);
        vm.warp(start + 2 days);
        rec.record();
        // The aggregator is upgraded: round 1 of phase 2, up, a day later.
        uint256 upgradedAt = start + 3 days;
        vm.warp(upgradedAt);
        feed.setStatusAtRound(uint80((uint256(2) << 64) | 1), 0, upgradedAt);
        vm.warp(start + 20 days);
        rec.record();
        // The gap from the last record to the new phase's first round is
        // unread (one day, under the cap), then that round's grace.
        uint256 expected = (1 hours + GRACE) + (upgradedAt - (start + 2 days)) + GRACE;
        assertEq(_between(due, vm.getBlockTimestamp()), expected, "record");
        // The feed alone counts everything from the due date to the new
        // phase as outage (under the cap here), the real outage lost in it.
        assertEq(
            bareClock.outageBetween(address(feed), noEpisode, CAP, due, vm.getBlockTimestamp()),
            (upgradedAt - due) + GRACE,
            "feed alone"
        );
    }

    /// @dev The guard's feed changes after the due date: windows recorded
    ///      from the old feed still count.
    /// @custom:spec PLT-091 functional
    function test_feedChange_windowsBeforeTheChangeStillCount() public {
        uint256 due = start + 1 hours;
        _outage(feed, start + 1 days, 2 hours);
        vm.warp(start + 2 days);
        rec.record();
        // A new feed, whose own rounds begin after the outage.
        MockSequencerUptimeFeed next = new MockSequencerUptimeFeed(0, start + 1 days + 12 hours);
        guard.set(address(next), CAP);
        _outage(next, start + 5 days, 30 minutes);
        vm.warp(start + 6 days);
        rec.record();
        assertEq(rec.lastFeed(), address(next));
        uint256 expected = (2 hours + GRACE) + (30 minutes + GRACE);
        assertEq(clock.outageBetween(address(next), noEpisode, CAP, due, vm.getBlockTimestamp()), expected);
    }

    /// @dev More outages after the due date than one walk reads: with the
    ///      record kept up, every one counts as it happened.
    /// @custom:spec PLT-091 functional
    function test_manyOutages_keptUp_eachCountsAsItHappened() public {
        uint256 due = start + 1 hours;
        uint256 expected;
        for (uint256 k; k < 12; ++k) {
            _outage(feed, start + 1 days + k * 1 days, 10 minutes);
            vm.warp(vm.getBlockTimestamp() + 2 hours);
            rec.record();
            expected += 10 minutes + GRACE;
        }
        assertEq(_between(due, vm.getBlockTimestamp()), expected);
        assertGt(rec.windowCount(), 6, "more windows than one walk reads");
    }

    /// @dev The same outages with no record call between them: one call
    ///      reads its bound, and the gap before is capped.
    /// @custom:spec PLT-091 functional
    function test_manyOutages_notKeptUp_unreadGapCapped() public {
        uint256 due = start + 1 hours;
        // 10 outages, 20 rounds after the record began: more than one call reads.
        for (uint256 k; k < 10; ++k) {
            _outage(feed, start + 10 days + k * 1 days, 10 minutes);
        }
        vm.warp(vm.getBlockTimestamp() + 2 hours);
        rec.record();
        // The call read 16 rounds back: the newest 8 outages. The gap from
        // the record's start to the oldest round read is unread, capped.
        uint256 oldestRead = start + 12 days;
        uint256 expected = CAP + (10 minutes + GRACE) + 7 * (10 minutes + GRACE);
        assertGt(oldestRead - start, CAP);
        assertEq(_between(due, vm.getBlockTimestamp()), expected);
    }

    /// @dev A keeper gap: windows on both sides count, and the gap the
    ///      record could not read back is capped.
    /// @custom:spec PLT-091 functional
    function test_keeperGap_windowsOnBothSides_gapCapped() public {
        uint256 due = start + 1 hours;
        _outage(feed, start + 1 days, 1 hours);
        vm.warp(start + 2 days);
        rec.record();
        // The feed's history is lost in the gap (a round cannot be read).
        _outage(feed, start + 20 days, 1 hours);
        feed.setRoundMissing(3, true);
        vm.warp(start + 21 days);
        rec.record();
        uint256 expected = (1 hours + GRACE) + CAP + (1 hours + GRACE);
        assertEq(_between(due, vm.getBlockTimestamp()), expected);
    }

    // ── the cap on an unread gap ───────────────────────────────────────

    function _gap(uint256 gap) internal returns (uint256) {
        // The round before the new one cannot be read, so the gap from the
        // last record to the new round is unread.
        vm.warp(start + gap - 1 minutes);
        feed.setStatus(1, vm.getBlockTimestamp());
        vm.warp(start + gap);
        feed.setStatus(0, vm.getBlockTimestamp());
        feed.setRoundMissing(2, true);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        rec.record();
        return _between(start, vm.getBlockTimestamp());
    }

    /// @custom:spec PLT-091 functional
    function test_unreadGap_oneSecondShorterThanTheCap_countsInFull() public {
        assertEq(_gap(CAP - 1), (CAP - 1) + GRACE);
    }

    /// @custom:spec PLT-091 functional
    function test_unreadGap_oneSecondLongerThanTheCap_countsTheCap() public {
        assertEq(_gap(CAP + 1), CAP + GRACE);
    }

    /// @dev The cap in force when the gap is written is the one that binds.
    /// @custom:spec PLT-091 functional
    function test_unreadGap_capInForceWhenWritten() public {
        guard.set(address(feed), 1 days);
        assertEq(_gap(3 days), 1 days + GRACE);
    }

    // ── no feed, no history before the record ──────────────────────────

    /// @custom:spec PLT-091 functional
    function test_noFeed_recordsNothing_clockCountsNothing() public {
        guard.set(address(0), CAP);
        vm.warp(start + 1 days);
        assertFalse(rec.record());
        assertEq(rec.observedTo(), start);
        assertEq(clock.outageBetween(address(0), noEpisode, CAP, start, vm.getBlockTimestamp()), 0);
    }

    /// @dev A span starting before the record began reads the feed alone.
    function test_spanBeforeTheRecord_readsTheFeedAlone() public {
        _outage(feed, start + 1 days, 1 hours);
        vm.warp(start + 2 days);
        rec.record();
        uint256 since = start - 1 days;
        assertEq(
            _between(since, vm.getBlockTimestamp()),
            bareClock.outageBetween(address(feed), noEpisode, CAP, since, vm.getBlockTimestamp())
        );
    }

    /// @dev The unreadable episode inside the recorded span counts too,
    ///      joined with the record's windows, never twice.
    /// @custom:spec PLT-091 functional
    function test_episodeInsideTheRecordedSpan_joinedNotDoubled() public {
        _outage(feed, start + 1 days, 2 hours);
        vm.warp(start + 3 days);
        rec.record();
        PriceGuardState.SequencerEpisode memory e;
        e.feed = address(feed);
        // From an hour into the outage to well after it.
        e.failedAt = uint64(start + 1 days + 1 hours);
        e.recoveredAt = uint64(start + 1 days + 6 hours);
        uint256 got = clock.outageBetween(address(feed), e, CAP, start, vm.getBlockTimestamp());
        // The union: [down, recoveredAt + grace].
        assertEq(got, 6 hours + GRACE);
    }

    /// @dev A caller who sends too little gas for a round read is refused,
    ///      never read as a round that cannot be read (which would write an
    ///      unread gap counted as outage).
    function test_record_tooLittleGas_refusedNotUnread() public {
        _outage(feed, start + 1 days, 10 minutes);
        vm.warp(vm.getBlockTimestamp() + 1 hours);
        (bool ok, bytes memory ret) = address(rec).call{gas: 60_000}(abi.encodeCall(SequencerOutageRecord.record, ()));
        assertFalse(ok);
        assertEq(bytes4(ret), bytes4(keccak256("PriceReadOutOfGas()")));
        assertEq(rec.windowCount(), 0);
        assertEq(rec.observedTo(), start);
    }

    // ── cost ───────────────────────────────────────────────────────────

    /// @dev The gas row: record() per new window, and the clock's read of a
    ///      long record on a late repayment.
    function test_gas_recordPerWindow_andLongRecordRead() public {
        _outage(feed, start + 1 days, 10 minutes);
        vm.warp(vm.getBlockTimestamp() + 2 hours);
        uint256 g = gasleft();
        rec.record();
        uint256 one = g - gasleft();
        for (uint256 k = 1; k < 200; ++k) {
            _outage(feed, start + 1 days + k * 1 days, 10 minutes);
            vm.warp(vm.getBlockTimestamp() + 2 hours);
            rec.record();
        }
        g = gasleft();
        uint256 v = _between(start + 1 hours, vm.getBlockTimestamp());
        uint256 read = g - gasleft();
        assertEq(v, 200 * (10 minutes + GRACE));
        console.log("record() with one new window:", one);
        console.log("clock read over 200 windows:", read);
        assertLt(one, 150_000, "record cost");
        assertLt(read, 120_000, "read cost");
    }

    // ── the record's events and reads, named ───────────────────────────

    /// @dev Binding states the guard it bound to.
    /// @custom:spec PLT-091 functional
    function test_bind_emitsOutageRecordBound() public {
        SequencerOutageRecord r = new SequencerOutageRecord();
        SequencerOutageClock c = new SequencerOutageClock(r);
        RecordGuardStub g = new RecordGuardStub();
        g.wire(address(c));
        vm.expectEmit(true, false, false, true, address(r));
        emit SequencerOutageRecord.OutageRecordBound(address(g));
        r.bind(address(g));
        assertEq(r.guard(), address(g));
    }

    /// @dev One closed outage: the record appends its span through the
    ///      recovery grace, states it and the time it reached, and its reads
    ///      return the span and the outage inside any part of it.
    /// @custom:spec PLT-091 functional
    function test_record_emitsTheSpanAndTheAdvance_windowAtAndOutageInReadIt() public {
        uint64 down = uint64(start + 1 days);
        uint64 hi = uint64(start + 1 days + 30 minutes + GRACE);
        _outage(feed, down, 30 minutes);
        vm.warp(start + 2 days);
        vm.expectEmit(true, false, false, true, address(rec));
        emit SequencerOutageRecord.OutageRecorded(0, down, hi);
        vm.expectEmit(true, true, false, true, address(rec));
        emit SequencerOutageRecord.OutageRecordAdvanced(uint64(start + 2 days), address(feed), address(this));
        assertTrue(rec.record());

        SequencerOutageRecord.Window memory w = rec.windowAt(0);
        assertEq(w.lo, down, "span start");
        assertEq(w.hi, hi, "span end, grace included");
        assertEq(w.before, 0, "nothing recorded before the first span");
        vm.expectRevert();
        rec.windowAt(1);

        assertEq(rec.outageIn(start, start + 2 days), 30 minutes + GRACE, "the whole span");
        assertEq(rec.outageIn(down + 10 minutes, down + 20 minutes), 10 minutes, "inside the span");
        assertEq(rec.outageIn(down + 1 hours, start + 30 days), 30 minutes, "counted only up to the observation");
        assertEq(rec.outageIn(start + 30 days, start + 31 days), 0, "after the observation");
        assertEq(rec.outageIn(start - 1 days, start), 0, "before the record began");
    }

    /// @dev An outage still open when recorded, then recorded again after it
    ///      ends: the second call widens the same span and states it again
    ///      under the same index.
    /// @custom:spec PLT-091 functional
    function test_record_openOutageWidened_emitsTheSameIndex() public {
        uint64 down = uint64(start + 1 days);
        vm.warp(down);
        feed.setStatus(1, down);
        vm.warp(down + 2 hours);
        vm.expectEmit(true, false, false, true, address(rec));
        emit SequencerOutageRecord.OutageRecorded(0, down, down + 2 hours);
        rec.record();
        vm.warp(down + 5 hours);
        feed.setStatus(0, down + 5 hours);
        vm.warp(down + 2 days);
        vm.expectEmit(true, false, false, true, address(rec));
        emit SequencerOutageRecord.OutageRecorded(0, down, uint64(down + 5 hours + GRACE));
        rec.record();
        assertEq(rec.windowCount(), 1);
        assertEq(rec.windowAt(0).hi, down + 5 hours + GRACE);
    }

    /// @dev A gap the record cannot read back is stated with where it began,
    ///      the capped start counted, and the oldest round read.
    /// @custom:spec PLT-091 functional
    function test_record_unreadGap_emitsOutageUnreadRecorded() public {
        uint256 gap = CAP + 1;
        vm.warp(start + gap - 1 minutes);
        feed.setStatus(1, vm.getBlockTimestamp());
        vm.warp(start + gap);
        feed.setStatus(0, vm.getBlockTimestamp());
        feed.setRoundMissing(2, true);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        uint64 from = uint64(start + gap - CAP);
        vm.expectEmit(false, false, false, true, address(rec));
        emit SequencerOutageRecord.OutageUnreadRecorded(uint64(start), from, uint64(start + gap), address(feed));
        vm.expectEmit(true, false, false, true, address(rec));
        emit SequencerOutageRecord.OutageRecorded(0, from, uint64(start + gap + GRACE));
        rec.record();
        assertEq(rec.windowAt(0).lo, from, "the gap counts from the capped start");
    }

    // ── a recovery grace running when the walk reaches the record's edge ──

    /// @dev A record, clock and guard over `f`, deployed now.
    function _freshRecord(MockSequencerUptimeFeed f) internal returns (SequencerOutageRecord r, SequencerOutageClock c) {
        r = new SequencerOutageRecord();
        c = new SequencerOutageClock(r);
        RecordGuardStub g = new RecordGuardStub();
        g.set(address(f), CAP);
        g.wire(address(c));
        r.bind(address(g));
    }

    /// @dev Codex #4522 r1: deployed 100 s after a recovery, recorded 600 s
    ///      later. The latest round (up) began before the record did, but its
    ///      recovery grace runs on: the walk reads the down round before it,
    ///      so the 600 s inside that grace count as outage, not uptime.
    /// @custom:spec PLT-090 functional
    function test_deployedDuringRecovery_graceAfterStartCounts() public {
        uint256 down = start + 10 days;
        MockSequencerUptimeFeed f = new MockSequencerUptimeFeed(0, 300 days);
        vm.warp(down);
        f.setStatus(1, down);
        vm.warp(down + 2 hours);
        f.setStatus(0, down + 2 hours);
        vm.warp(down + 2 hours + 100);
        (SequencerOutageRecord r, SequencerOutageClock c) = _freshRecord(f);
        uint256 born = vm.getBlockTimestamp();
        vm.warp(born + 600);
        assertTrue(r.record());
        assertEq(r.windowCount(), 1);
        assertEq(r.windowAt(0).lo, down, "the down round was read");
        assertEq(r.windowAt(0).hi, down + 2 hours + GRACE, "through its grace");
        assertEq(r.outageIn(born, born + 600), 600, "recorded");
        assertEq(c.outageBetween(address(f), noEpisode, CAP, born, born + 600), 600, "clock");
        // After the grace, uptime again.
        vm.warp(down + 2 hours + GRACE + 1 days);
        r.record();
        assertEq(c.outageBetween(address(f), noEpisode, CAP, born, vm.getBlockTimestamp()), GRACE - 100);
    }

    /// @dev The same with the down round unreadable: the grace after the
    ///      record's edge counts, as an unread gap from that edge.
    /// @custom:spec PLT-090 functional
    function test_deployedDuringRecovery_downRoundUnread_graceStillCounts() public {
        uint256 down = start + 10 days;
        MockSequencerUptimeFeed f = new MockSequencerUptimeFeed(0, 300 days);
        vm.warp(down);
        f.setStatus(1, down);
        vm.warp(down + 2 hours);
        f.setStatus(0, down + 2 hours);
        f.setRoundMissing(2, true);
        vm.warp(down + 2 hours + 100);
        (SequencerOutageRecord r,) = _freshRecord(f);
        uint256 born = vm.getBlockTimestamp();
        vm.warp(born + 600);
        r.record();
        assertEq(r.windowAt(0).lo, born);
        assertEq(r.windowAt(0).hi, down + 2 hours + GRACE);
        assertEq(r.outageIn(born, born + 600), 600);
    }

    /// @dev The guard's feed changes while the new feed is in a recovery
    ///      that began before the last record: that grace still counts.
    /// @custom:spec PLT-090 functional
    function test_feedChangeDuringRecovery_graceAfterLastRecordCounts() public {
        vm.warp(start + 1 days);
        rec.record();
        uint256 prev = rec.observedTo();
        MockSequencerUptimeFeed next = new MockSequencerUptimeFeed(0, 300 days);
        vm.warp(prev);
        next.setStatus(1, prev - 3 hours);
        next.setStatus(0, prev - 100);
        guard.set(address(next), CAP);
        vm.warp(prev + 600);
        rec.record();
        assertEq(rec.outageIn(prev, prev + 600), 600);
        assertEq(clock.outageBetween(address(next), noEpisode, CAP, prev, prev + 600), 600);
    }
}
