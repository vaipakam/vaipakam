// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {PriceGuard} from "../src/oracle/PriceGuard.sol";
import {PriceGuardState} from "../src/oracle/PriceGuardState.sol";
import {SequencerOutageRecord} from "../src/oracle/SequencerOutageRecord.sol";
import {MockSequencerUptimeFeed} from "./mocks/MockSequencerUptimeFeed.sol";
import {LibSafeRead} from "../src/oracle/LibSafeRead.sol";
import {IPriceGuard} from "../src/interfaces/IPriceGuard.sol";
import {MisbehavingPriceSource} from "./mocks/MisbehavingPriceSource.sol";
import {LibTestPriceGuard} from "./helpers/LibTestPriceGuard.sol";

/**
 * @title  PriceGuardSequencerEpisodeTest
 * @notice An unreadable sequencer feed (#4003, PRC-135, PRC-136, PLT-090,
 *         PRM-106). On a
 *         network that reports its sequencer's state, a feed that cannot be
 *         read at its full bound vouches for no price, and counts for the
 *         loan clock as an outage of unknown length:
 *           1. A permissionless record opens an episode at the first failed
 *              read it sees, never for a caller that starved the read.
 *           2. The episode's window runs from that first failure through the
 *              recovery grace after the first recorded good read, and while
 *              no good read is recorded it runs to now plus the grace.
 *           3. One episode moves an end of grace by at most the cap (7 days
 *              by default, a bounded setting changed by the delayed change);
 *              prices stay distrusted while the read fails, cap or not.
 *           4. A down answer is reported, not recorded: the feed's own round
 *              times carry that outage.
 *           5. A change of feed ends no episode and no recovery: the first
 *              good read does, on whichever feed.
 *           6. An open episode vouches for no price even when the feed answers,
 *              and none is vouched for until the recovery grace after the
 *              recorded good read is over, whatever the cap (PRC-136).
 *           7. Every episode is kept. One that begins inside the recovery
 *              grace of the last carries it on, with its start and its cap.
 */
contract PriceGuardSequencerEpisodeTest is Test {
    PriceGuard internal g;
    MisbehavingPriceSource internal seq;
    uint256 internal grace;

    event SequencerFault(address indexed feed, uint8 finding, uint256 since);
    event SequencerReadRecovered(address indexed feed, uint256 failedAt, uint256 recoveredAt);

    function setUp() public {
        vm.warp(1_000_000);
        g = LibTestPriceGuard.deployGuard(address(this));
        seq = new MisbehavingPriceSource(0, vm.getBlockTimestamp(), 0);
        // Up since this moment; the tests start well past its grace.
        seq.setRound(0, vm.getBlockTimestamp());
        LibTestPriceGuard.setAddressOn(g, PriceGuardState.Kind.SequencerFeed, address(seq));
        grace = g.SEQUENCER_GRACE_PERIOD();
        vm.warp(vm.getBlockTimestamp() + 1 days);
    }

    // ─── 1. The record ───────────────────────────────────────────────────

    function test_NoFeedRecordsNothing() public {
        PriceGuard bare = LibTestPriceGuard.deployGuard(address(this));
        assertEq(bare.recordSequencerState(), uint8(PriceGuardState.SequencerFinding.NoFeed));
        assertEq(bare.SEQUENCER_RECORD().state().failedAt, 0);
    }

    function test_AGoodReadRecordsNothing() public {
        assertEq(g.recordSequencerState(), uint8(PriceGuardState.SequencerFinding.Up));
        (uint64 failedAt,) = _episode();
        assertEq(failedAt, 0);
        assertFalse(g.sequencerRecoveryPending());
    }

    function test_AStarvedCallerRecordsNoFailure() public {
        _break();
        // Too little gas to hand the read its bound: refused by name, and
        // nothing is recorded.
        vm.expectRevert(LibSafeRead.PriceReadOutOfGas.selector);
        g.recordSequencerState{gas: 30_000}();
        (uint64 failedAt,) = _episode();
        assertEq(failedAt, 0, "a starved read is not a failure");
    }

    function test_EveryFailedShapeOpensOneEpisode() public {
        for (uint256 m = 1; m <= uint256(type(MisbehavingPriceSource.Mode).max); ++m) {
            seq.setModes(MisbehavingPriceSource.Mode(m), MisbehavingPriceSource.Mode.Good, MisbehavingPriceSource.Mode.Good);
            assertEq(g.recordSequencerState(), uint8(PriceGuardState.SequencerFinding.Unreadable));
        }
        (uint64 failedAt, uint64 recoveredAt) = _episode();
        assertEq(failedAt, vm.getBlockTimestamp());
        assertEq(recoveredAt, 0);
    }

    function test_TheFirstFailureIsKeptWhileTheEpisodeIsOpen() public {
        _break();
        uint256 t0 = vm.getBlockTimestamp();
        vm.expectEmit(address(g.SEQUENCER_RECORD()));
        emit SequencerFault(address(seq), uint8(PriceGuardState.SequencerFinding.Unreadable), t0);
        g.recordSequencerState();
        vm.warp(vm.getBlockTimestamp() + 3 hours);
        vm.expectEmit(address(g.SEQUENCER_RECORD()));
        emit SequencerFault(address(seq), uint8(PriceGuardState.SequencerFinding.Unreadable), t0);
        g.recordSequencerState();
        (uint64 failedAt,) = _episode();
        assertEq(failedAt, t0, "the start does not move");
    }

    // ─── 2. The window ───────────────────────────────────────────────────

    function test_TheWindowRunsFromTheFirstFailureThroughTheGraceAfterRecovery() public {
        _break();
        uint256 t0 = vm.getBlockTimestamp();
        g.recordSequencerState();

        vm.warp(t0 + 3 hours);
        _assertWindow(t0, vm.getBlockTimestamp() + grace, "open and failing: to now plus the grace");
        assertFalse(g.sequencerHealthy());
        assertFalse(g.sequencerRecoveryPending(), "the feed still fails");

        _fix();
        assertFalse(g.sequencerHealthy(), "a good read nobody recorded vouches for no price");
        assertTrue(g.sequencerRecoveryPending());
        _assertWindow(t0, vm.getBlockTimestamp() + grace, "recovered but not recorded: still to now plus the grace");

        uint256 t1 = vm.getBlockTimestamp();
        vm.expectEmit(address(g.SEQUENCER_RECORD()));
        emit SequencerReadRecovered(address(seq), t0, t1);
        assertEq(g.recordSequencerState(), uint8(PriceGuardState.SequencerFinding.Up));
        assertFalse(g.sequencerRecoveryPending());

        vm.warp(t1 + 5 hours);
        _assertWindow(t0, t1 + grace, "closed: through the grace after the first recorded good read");

        // A later failure opens a new episode.
        _break();
        uint256 t2 = vm.getBlockTimestamp();
        _assertWindow(t2, t2 + grace, "a failure not yet recorded counts from now");
        g.recordSequencerState();
        (uint64 failedAt, uint64 recoveredAt) = _episode();
        assertEq(failedAt, t2);
        assertEq(recoveredAt, 0);
    }

    // ─── 3. The cap ──────────────────────────────────────────────────────

    function test_TheCapBoundsTheWindowNotThePrice() public {
        _break();
        uint256 t0 = vm.getBlockTimestamp();
        g.recordSequencerState();
        vm.warp(t0 + 10 days);
        _assertWindow(t0, t0 + 7 days, "the window ends at the first failure plus the cap");
        assertFalse(g.sequencerHealthy(), "prices stay distrusted while the read fails");
    }

    /// @dev The cap bounds the episode's whole protection (PRM-106): an
    ///      unreadable state one second shorter than the cap still holds a
    ///      deadline inside it; one second longer, the protection is over,
    ///      deadlines run again (a grace end inside the episode has passed),
    ///      and prices stay distrusted until the state is read.
    function test_TheCapBoundsTheWholeProtection_OneSecondEitherSide() public {
        _break();
        uint256 t0 = vm.getBlockTimestamp();
        g.recordSequencerState();
        uint256 cap = g.sequencerUnknownCap();
        uint256 graceEnd = t0 + 1 days;

        vm.warp(t0 + cap - 1);
        assertTrue(_inWindow(), "one second short of the cap: still an outage");
        assertEq(_moved(graceEnd), t0 + cap, "a grace end inside moves to the window's end");
        assertGt(_moved(graceEnd), vm.getBlockTimestamp(), "so it is not due yet");

        vm.warp(t0 + cap + 1);
        assertFalse(_inWindow(), "one second past the cap: the episode protects no loan");
        assertLe(_moved(graceEnd), vm.getBlockTimestamp(), "the grace end has passed: the loan may default");
        assertEq(_moved(t0 + cap + 1), t0 + cap + 1, "a deadline after the cap does not move");
        assertFalse(g.sequencerHealthy(), "prices stay distrusted until the state is read");
    }

    /// @dev #4404: the time a late fee leaves out for an unreadable state
    ///      is the episode's, capped at PRM-106: one second short of the cap
    ///      it is all of it so far; one second past, the cap and no more.
    /// @custom:spec PLT-090 unit
    function test_TheLateFeeOutageIsCappedPerEpisode_OneSecondEitherSide() public {
        uint256 due = vm.getBlockTimestamp() - 12 hours;
        _break();
        uint256 t0 = vm.getBlockTimestamp();
        g.recordSequencerState();
        uint256 cap = g.sequencerUnknownCap();

        vm.warp(t0 + cap - 1);
        assertEq(g.sequencerOutageBetween(due, vm.getBlockTimestamp()), cap - 1, "inside the cap: all of it");
        vm.warp(t0 + cap + 1);
        assertEq(g.sequencerOutageBetween(due, vm.getBlockTimestamp()), cap, "past the cap: the cap only");
    }

    function test_TheCapIsABoundedSetting() public {
        assertEq(g.sequencerUnknownCap(), 7 days);
        for (uint256 i; i < 2; ++i) {
            bytes32 bad = bytes32(uint256(i == 0 ? 1 days - 1 : 30 days + 1));
            vm.expectRevert(
                abi.encodeWithSelector(
                    PriceGuardState.InvalidChange.selector, PriceGuardState.Kind.SequencerUnknownCap, bytes32(0), bad
                )
            );
            g.proposeChange(PriceGuardState.Kind.SequencerUnknownCap, 0, bad);
        }
        LibTestPriceGuard.setOn(g, PriceGuardState.Kind.SequencerUnknownCap, 0, bytes32(uint256(2 days)));
        assertEq(g.sequencerUnknownCap(), 2 days);

        _break();
        uint256 t0 = vm.getBlockTimestamp();
        g.recordSequencerState();
        vm.warp(t0 + 3 days);
        _assertWindow(t0, t0 + 2 days, "the cap in force applies");
    }

    // ─── 4. A down answer ────────────────────────────────────────────────

    function test_ADownAnswerIsReportedNotRecorded() public {
        seq.setRound(1, vm.getBlockTimestamp());
        vm.expectEmit(address(g.SEQUENCER_RECORD()));
        emit SequencerFault(address(seq), uint8(PriceGuardState.SequencerFinding.Down), vm.getBlockTimestamp());
        assertEq(g.recordSequencerState(), uint8(PriceGuardState.SequencerFinding.Down));
        (uint64 failedAt,) = _episode();
        assertEq(failedAt, 0, "the feed's own times carry it");
    }

    /// @dev A newest round whose start is missing or ahead of now is a state
    ///      that cannot be read: it opens an episode, and it is no good read,
    ///      so it does not end an open one.
    /// @custom:spec PRC-135 unit
    function test_ABrokenRoundCannotBeRead_AndEndsNoEpisode() public {
        uint256 t0 = vm.getBlockTimestamp();
        seq.setRound(0, 0);
        assertEq(g.recordSequencerState(), uint8(PriceGuardState.SequencerFinding.Unreadable), "a missing start");
        vm.warp(t0 + 2 hours);
        seq.setRound(0, vm.getBlockTimestamp() + 1 days);
        assertFalse(g.sequencerRecoveryPending());
        assertFalse(g.sequencerHealthy());
        assertEq(g.recordSequencerState(), uint8(PriceGuardState.SequencerFinding.Unreadable), "a start ahead of now");
        (uint64 failedAt, uint64 recoveredAt) = _episode();
        assertEq(failedAt, t0, "still the first episode");
        assertEq(recoveredAt, 0, "still open");
    }

    // ─── 5. A change of feed ─────────────────────────────────────────────

    /// @dev The first good read ends the episode, whichever feed gives it
    ///      (PRC-136): the recovery grace runs from that record.
    /// @custom:spec PRC-136 unit
    function test_AGoodReadOnANewFeedEndsTheEpisode() public {
        _break();
        uint256 t0 = vm.getBlockTimestamp();
        g.recordSequencerState();
        vm.warp(t0 + 5 hours);
        _changeFeed(vm.getBlockTimestamp() - 1 days);
        uint256 t1 = vm.getBlockTimestamp();
        assertFalse(g.sequencerHealthy(), "the open episode vouches for no price on the new feed either");
        assertTrue(g.sequencerRecoveryPending());
        _assertWindow(t0, t1 + grace, "open until a good read is recorded");
        g.recordSequencerState();
        vm.warp(t1 + 3 hours);
        _assertWindow(t0, t1 + grace, "then through the grace after it");
    }

    /// @dev A new feed that cannot be read either carries the episode on: one
    ///      start, one cap.
    /// @custom:spec PLT-090 unit
    function test_ANewFeedThatCannotBeReadCarriesTheEpisodeOn() public {
        _break();
        uint256 t0 = vm.getBlockTimestamp();
        g.recordSequencerState();
        vm.warp(t0 + 6 days);
        MisbehavingPriceSource next = _changeFeed(t0 - 1 days);
        next.setModes(
            MisbehavingPriceSource.Mode.Revert, MisbehavingPriceSource.Mode.Good, MisbehavingPriceSource.Mode.Good
        );
        g.recordSequencerState();
        (uint64 failedAt,) = _episode();
        assertEq(failedAt, t0);
        vm.warp(t0 + 9 days);
        _assertWindow(t0, t0 + 7 days, "one cap from the first failure");
    }

    /// @dev The feed changes while the old one's recovery grace is running,
    ///      to a feed that was up throughout: the change itself takes the old
    ///      feed's rounds in, so the end of grace, the late fee and the wait
    ///      before prices are vouched for each keep the whole grace.
    function _changeFeedDuringRecovery() internal returns (uint256 down, uint256 up) {
        MockSequencerUptimeFeed a = new MockSequencerUptimeFeed(0, vm.getBlockTimestamp() - 20 hours);
        LibTestPriceGuard.setAddressOn(g, PriceGuardState.Kind.SequencerFeed, address(a));
        down = vm.getBlockTimestamp() + 1 days;
        up = down + 2 hours;
        vm.warp(down);
        a.setStatus(1, down);
        vm.warp(up);
        a.setStatus(0, up);
        vm.warp(up + 10 minutes);
        _changeFeed(down - 10 days);
        vm.warp(up + 40 minutes);
    }

    /// @custom:spec PLT-090 unit
    function test_FeedChangeDuringRecovery_EndOfGraceKeepsTheWindow() public {
        (uint256 down, uint256 up) = _changeFeedDuringRecovery();
        _assertWindow(down, up + grace, "the old feed's outage");
        assertEq(_moved(down + 1 hours), up + grace, "an end of grace inside it waits for its end");
        g.SEQUENCER_RECORD().record();
        _assertWindow(down, up + grace, "the same once the new feed is taken in");
    }

    /// @custom:spec PLT-091 unit
    function test_FeedChangeDuringRecovery_LateFeeKeepsTheWindow() public {
        (uint256 down, uint256 up) = _changeFeedDuringRecovery();
        uint256 t = vm.getBlockTimestamp();
        assertEq(g.sequencerOutageBetween(down - 1 days, t), t - down, "all of it so far");
        assertEq(g.sequencerOutageBetween(up + 20 minutes, t), 20 minutes, "from inside the grace");
        g.SEQUENCER_RECORD().record();
        assertEq(g.sequencerOutageBetween(down - 1 days, t), t - down, "the same after a record");
        vm.warp(up + 2 days);
        assertEq(g.sequencerOutageBetween(down - 1 days, vm.getBlockTimestamp()), 2 hours + grace);
    }

    /// @custom:spec PRC-135 unit
    function test_FeedChangeDuringRecovery_PricesWaitTheGraceOut() public {
        (, uint256 up) = _changeFeedDuringRecovery();
        assertFalse(g.sequencerHealthy());
        g.SEQUENCER_RECORD().record();
        assertFalse(g.sequencerHealthy(), "nor after a record");
        vm.warp(up + grace - 1);
        assertFalse(g.sequencerHealthy(), "one second short");
        vm.warp(up + grace);
        assertTrue(g.sequencerHealthy());
    }

    /// @dev More rounds of the outgoing feed are waiting than one call takes
    ///      in: the change is refused until the record is up to date, then
    ///      carries the newest outage over.
    /// @custom:spec PLT-090 unit
    function test_FeedChange_RefusedWhileRoundsAreNotRecorded() public {
        SequencerOutageRecord rec = g.SEQUENCER_RECORD();
        (MockSequencerUptimeFeed a, uint256 down) = _feedWithRoundsWaiting(rec.ROUNDS_PER_CALL() / 2 + 1);
        (bytes32 next, uint64 at) = _proposeFeed();
        // 18 rounds follow the one taken in; one call reads 16.
        vm.expectRevert(
            abi.encodeWithSelector(SequencerOutageRecord.FeedRoundsNotRecorded.selector, address(a), uint256(2))
        );
        g.executeChange(PriceGuardState.Kind.SequencerFeed, 0);
        assertEq(g.sequencerFeed(), address(a), "nothing changed");
        rec.record();
        g.executeChange(PriceGuardState.Kind.SequencerFeed, 0);
        assertEq(g.sequencerFeed(), address(uint160(uint256(next))));
        _assertWindow(down, down + 10 minutes + grace, "the newest outage is kept");
        assertGt(at, 0);
    }

    /// @dev The outgoing feed stopped answering with rounds waiting: nothing
    ///      can take them in, so they hold nothing up.
    /// @custom:spec PRC-136 unit
    function test_FeedChange_ABrokenFeedHoldsNothingUp() public {
        (MockSequencerUptimeFeed a,) = _feedWithRoundsWaiting(12);
        (bytes32 next,) = _proposeFeed();
        vm.mockCallRevert(address(a), abi.encodeWithSelector(a.latestRoundData.selector), "down");
        g.executeChange(PriceGuardState.Kind.SequencerFeed, 0);
        assertEq(g.sequencerFeed(), address(uint160(uint256(next))));
    }

    /// @dev One missing round among those waiting: the record reads back from
    ///      the latest instead, and the change goes through.
    /// @custom:spec PLT-090 unit
    function test_FeedChange_AMissingRoundHoldsNothingUp() public {
        (MockSequencerUptimeFeed a, uint256 down) = _feedWithRoundsWaiting(12);
        a.setRoundMissing(5, true);
        (bytes32 next,) = _proposeFeed();
        g.executeChange(PriceGuardState.Kind.SequencerFeed, 0);
        assertEq(g.sequencerFeed(), address(uint160(uint256(next))));
        _assertWindow(down, down + 10 minutes + grace, "the newest outage is kept");
    }

    /// @dev A feed whose latest round is further ahead than the change waits
    ///      for.
    /// @custom:spec PRC-136 unit
    function test_FeedChange_TooFarAheadIsNotWaitedFor() public {
        SequencerOutageRecord rec = g.SEQUENCER_RECORD();
        (MockSequencerUptimeFeed a,) = _feedWithRoundsWaiting(12);
        // One more than waited for, after the 16 one call takes in.
        uint80 far = rec.state().roundId + uint80(rec.ROUNDS_PER_CALL() + rec.ROUNDS_WAITED_FOR()) + 1;
        a.setStatusAtRound(far, 0, vm.getBlockTimestamp());
        (bytes32 next,) = _proposeFeed();
        g.executeChange(PriceGuardState.Kind.SequencerFeed, 0);
        assertEq(g.sequencerFeed(), address(uint160(uint256(next))));
    }

    /// @dev Only the guard takes in the outgoing feed's rounds this way.
    /// @custom:spec PRC-136 unit
    function test_RecordOutgoingFeed_onlyTheGuard() public {
        SequencerOutageRecord rec = g.SEQUENCER_RECORD();
        vm.expectRevert(abi.encodeWithSelector(SequencerOutageRecord.NotGuard.selector, address(this)));
        rec.recordOutgoingFeed();
    }

    /// @dev A feed whose first round is taken in, then `outages` outages of
    ///      ten minutes, five hours apart, none recorded. `down` is the start
    ///      of the last.
    function _feedWithRoundsWaiting(uint256 outages) internal returns (MockSequencerUptimeFeed a, uint256 down) {
        a = new MockSequencerUptimeFeed(0, vm.getBlockTimestamp() - 20 hours);
        LibTestPriceGuard.setAddressOn(g, PriceGuardState.Kind.SequencerFeed, address(a));
        g.SEQUENCER_RECORD().record();
        // The change's own wait is over before the first outage.
        vm.warp(vm.getBlockTimestamp() + 1 days);
        for (uint256 i; i < outages; ++i) {
            down = vm.getBlockTimestamp();
            a.setStatus(1, down);
            a.setStatus(0, down + 10 minutes);
            vm.warp(down + 5 hours);
        }
    }

    /// @dev Proposes a feed that was up throughout and waits its delay out.
    function _proposeFeed() internal returns (bytes32 next, uint64 at) {
        MockSequencerUptimeFeed b = new MockSequencerUptimeFeed(0, 1);
        next = bytes32(uint256(uint160(address(b))));
        g.proposeChange(PriceGuardState.Kind.SequencerFeed, 0, next);
        at = uint64(vm.getBlockTimestamp()) + g.delay();
        vm.warp(at);
    }

    // ─── 6. Prices wait the recovery grace out ───────────────────────────

    /// @dev Recording the recovery takes no trust away: there is none before
    ///      it. After it, none to the last second of the grace.
    /// @custom:spec PRC-136 unit
    function test_PricesWaitTheGraceAfterTheRecordedGoodRead_OneSecondEitherSide() public {
        _break();
        g.recordSequencerState();
        vm.warp(vm.getBlockTimestamp() + 2 hours);
        _fix();
        assertFalse(g.sequencerHealthy(), "a good read, not recorded");
        assertEq(_trustFrom(), type(uint256).max, "no time is known yet");
        vm.warp(vm.getBlockTimestamp() + 2 days);
        assertFalse(g.sequencerHealthy(), "however long it stays unrecorded");
        g.recordSequencerState();
        uint256 t1 = vm.getBlockTimestamp();
        assertFalse(g.sequencerHealthy(), "recorded: the grace begins");
        assertEq(_trustFrom(), t1 + grace, "and says when it ends");
        vm.warp(t1 + grace - 1);
        assertFalse(g.sequencerHealthy(), "one second short of the grace");
        vm.warp(t1 + grace);
        assertTrue(g.sequencerHealthy(), "the grace is over");
    }

    /// @dev The cap ends the loan clock's protection, never the prices' wait.
    /// @custom:spec PRC-136 unit
    function test_AnEpisodePastTheCap_DeadlinesRunAndPricesStillWait() public {
        uint256 t0 = vm.getBlockTimestamp();
        uint256 cap = g.sequencerUnknownCap();
        _episodeOf(cap + 1 days);
        uint256 t1 = vm.getBlockTimestamp();
        _assertWindow(t0, t0 + cap, "the span ends at the cap");
        assertFalse(_inWindow(), "deadlines run");
        assertFalse(g.sequencerHealthy(), "prices wait");
        vm.warp(t1 + grace - 1);
        assertFalse(g.sequencerHealthy(), "one second short of the grace");
        vm.warp(t1 + grace);
        assertTrue(g.sequencerHealthy());
    }

    /// @dev A network with no sequencer feed has no state to wait for.
    /// @custom:spec PRC-135 unit
    function test_TheFeedRemovedDuringAnEpisode_PricesAreVouchedFor() public {
        _break();
        g.recordSequencerState();
        assertFalse(g.sequencerHealthy());
        LibTestPriceGuard.setAddressOn(g, PriceGuardState.Kind.SequencerFeed, address(0));
        assertTrue(g.sequencerHealthy());
    }

    /// @dev A second failure inside the grace: the wait starts over at the
    ///      good read recorded after it.
    /// @custom:spec PRC-136 unit
    function test_AFailureInsideTheGrace_PricesWaitFromTheLastRecovery() public {
        _episodeOf(2 hours);
        uint256 t1 = vm.getBlockTimestamp();
        vm.warp(t1 + 40 minutes);
        _episodeOf(5 minutes);
        uint256 t2 = vm.getBlockTimestamp();
        vm.warp(t1 + grace);
        assertFalse(g.sequencerHealthy(), "the first grace no longer ends the wait");
        vm.warp(t2 + grace - 1);
        assertFalse(g.sequencerHealthy(), "one second short");
        vm.warp(t2 + grace);
        assertTrue(g.sequencerHealthy());
    }

    /// @dev A new feed, up throughout, during the grace after an episode: the
    ///      wait runs on, since the record holds it.
    /// @custom:spec PRC-136 unit
    function test_FeedChangeDuringAnEpisodesGrace_PricesWaitItOut() public {
        _episodeOf(2 hours);
        uint256 t1 = vm.getBlockTimestamp();
        _changeFeed(t1 - 1 days);
        vm.warp(t1 + grace - 1);
        assertFalse(g.sequencerHealthy(), "one second short");
        vm.warp(t1 + grace);
        assertTrue(g.sequencerHealthy());
    }

    // ─── 7. More than one episode ────────────────────────────────────────

    /// @dev Two episodes apart from each other, the feed up throughout: each
    ///      counts in a late fee and in the cross-check wait's figure, with
    ///      the record brought up to date after each.
    /// @custom:spec PLT-090 unit
    function test_TwoEpisodes_TheLateFeeLeavesBothOut() public {
        uint256 due = vm.getBlockTimestamp();
        _episodeOf(2 hours);
        g.SEQUENCER_RECORD().record();
        vm.warp(vm.getBlockTimestamp() + 1 days);
        _episodeOf(3 hours);
        g.SEQUENCER_RECORD().record();
        vm.warp(vm.getBlockTimestamp() + 1 days);
        assertEq(g.sequencerOutageBetween(due, vm.getBlockTimestamp()), (2 hours + grace) + (3 hours + grace));
    }

    /// @dev An end of grace inside the first failure waits for the recovery
    ///      grace of the second when the second began inside the first's.
    /// @custom:spec PLT-090 unit
    function test_AFailureInsideTheRecoveryGrace_EndOfGraceWaitsForTheLastRecovery() public {
        uint256 t0 = vm.getBlockTimestamp();
        _episodeOf(2 hours);
        vm.warp(t0 + 2 hours + 10 minutes);
        _break();
        _assertWindow(t0, vm.getBlockTimestamp() + grace, "carried on before it is recorded");
        g.recordSequencerState();
        (uint64 failedAt,) = _episode();
        assertEq(failedAt, t0, "the same episode");
        vm.warp(t0 + 4 hours);
        _fix();
        g.recordSequencerState();
        assertEq(_moved(t0 + 1 hours), t0 + 4 hours + grace);
        assertTrue(_inWindow());
        vm.warp(t0 + 4 hours + grace);
        assertFalse(_inWindow());
    }

    /// @dev The state fails, reads once and fails again inside every hour:
    ///      one episode, one cap. One second either side of it.
    /// @custom:spec PLT-090 unit
    function test_RepeatedFailuresInsideTheGrace_ShareOneCap() public {
        uint256 t0 = vm.getBlockTimestamp();
        uint256 cap = g.sequencerUnknownCap();
        for (uint256 t = t0; t < t0 + cap; t += 1 hours) {
            vm.warp(t);
            _break();
            g.recordSequencerState();
            vm.warp(t + 30 minutes);
            _fix();
            g.recordSequencerState();
        }
        _break();
        g.recordSequencerState();
        vm.warp(t0 + cap - 1);
        assertTrue(_inWindow(), "one second short of the cap");
        assertEq(_moved(t0 + 1 days), t0 + cap);
        vm.warp(t0 + cap + 1);
        assertFalse(_inWindow(), "one second past it");
        assertEq(g.sequencerOutageBetween(t0, vm.getBlockTimestamp()), cap, "the late fee: the cap and no more");
        assertFalse(g.sequencerHealthy(), "prices stay distrusted");
    }

    /// @dev A new cap begins only after a whole recovery grace of good reads.
    /// @custom:spec PLT-090 unit
    function test_AFailureAfterTheGrace_IsANewEpisode_OneSecondEitherSide() public {
        uint256 t0 = vm.getBlockTimestamp();
        _episodeOf(2 hours);
        uint256 snap = vm.snapshotState();
        for (uint256 i; i < 2; ++i) {
            vm.warp(t0 + 2 hours + grace + i);
            _break();
            g.recordSequencerState();
            (uint64 failedAt,) = _episode();
            assertEq(failedAt, i == 0 ? t0 : vm.getBlockTimestamp());
            vm.revertToState(snap);
        }
    }

    // ─── Helpers ─────────────────────────────────────────────────────────

    function _episode() internal view returns (uint64 failedAt, uint64 recoveredAt) {
        SequencerOutageRecord.State memory s = g.SEQUENCER_RECORD().state();
        return (s.failedAt, s.recoveredAt);
    }

    function _trustFrom() internal view returns (uint256 from) {
        (, from) = g.SEQUENCER_RECORD().trustFrom(g.sequencerFeed());
    }

    /// @dev A failure recorded now and a good read recorded `len` later.
    function _episodeOf(uint256 len) internal {
        _break();
        g.recordSequencerState();
        vm.warp(vm.getBlockTimestamp() + len);
        _fix();
        g.recordSequencerState();
    }

    /// @dev The guard reads a new feed, up since `upSince`.
    function _changeFeed(uint256 upSince) internal returns (MisbehavingPriceSource next) {
        next = new MisbehavingPriceSource(0, upSince, 0);
        next.setRound(0, upSince);
        LibTestPriceGuard.setAddressOn(g, PriceGuardState.Kind.SequencerFeed, address(next));
    }

    function _break() internal {
        seq.setModes(MisbehavingPriceSource.Mode.Revert, MisbehavingPriceSource.Mode.Good, MisbehavingPriceSource.Mode.Good);
    }

    function _fix() internal {
        seq.setModes(MisbehavingPriceSource.Mode.Good, MisbehavingPriceSource.Mode.Good, MisbehavingPriceSource.Mode.Good);
    }

    /// @dev The loan clock's rule (LibLoanClock.outageMoved / inOutageWindow).
    function _moved(uint256 deadline) internal view returns (uint256) {
        (uint256 d, uint256 e) = g.sequencerOutageWindow();
        return (deadline >= d && deadline < e) ? e : deadline;
    }

    function _inWindow() internal view returns (bool) {
        (, uint256 e) = g.sequencerOutageWindow();
        return vm.getBlockTimestamp() < e;
    }

    function _assertWindow(uint256 downAt, uint256 windowEnd, string memory why) internal view {
        (uint256 d, uint256 e) = g.sequencerOutageWindow();
        assertEq(d, downAt, why);
        assertEq(e, windowEnd, why);
    }
}
