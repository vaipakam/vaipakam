// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {PriceGuard} from "../src/oracle/PriceGuard.sol";
import {PriceGuardState} from "../src/oracle/PriceGuardState.sol";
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
 *           5. Changing the feed ends the episode.
 */
contract PriceGuardSequencerEpisodeTest is Test {
    PriceGuard internal g;
    MisbehavingPriceSource internal seq;
    uint256 internal grace;

    event SequencerFault(address indexed feed, PriceGuardState.SequencerFinding finding, uint256 since);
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
        (address feed,,) = bare.sequencerEpisode();
        assertEq(feed, address(0));
    }

    function test_AGoodReadRecordsNothing() public {
        assertEq(g.recordSequencerState(), uint8(PriceGuardState.SequencerFinding.Up));
        (, uint64 failedAt,) = g.sequencerEpisode();
        assertEq(failedAt, 0);
        assertFalse(g.sequencerRecoveryPending());
    }

    function test_AStarvedCallerRecordsNoFailure() public {
        _break();
        // Too little gas to hand the read its bound: refused by name, and
        // nothing is recorded.
        vm.expectRevert(LibSafeRead.PriceReadOutOfGas.selector);
        g.recordSequencerState{gas: 30_000}();
        (, uint64 failedAt,) = g.sequencerEpisode();
        assertEq(failedAt, 0, "a starved read is not a failure");
    }

    function test_EveryFailedShapeOpensOneEpisode() public {
        for (uint256 m = 1; m <= uint256(type(MisbehavingPriceSource.Mode).max); ++m) {
            seq.setModes(MisbehavingPriceSource.Mode(m), MisbehavingPriceSource.Mode.Good, MisbehavingPriceSource.Mode.Good);
            assertEq(g.recordSequencerState(), uint8(PriceGuardState.SequencerFinding.Unreadable));
        }
        (address feed, uint64 failedAt, uint64 recoveredAt) = g.sequencerEpisode();
        assertEq(feed, address(seq));
        assertEq(failedAt, vm.getBlockTimestamp());
        assertEq(recoveredAt, 0);
    }

    function test_TheFirstFailureIsKeptWhileTheEpisodeIsOpen() public {
        _break();
        uint256 t0 = vm.getBlockTimestamp();
        vm.expectEmit(address(g));
        emit SequencerFault(address(seq), PriceGuardState.SequencerFinding.Unreadable, t0);
        g.recordSequencerState();
        vm.warp(vm.getBlockTimestamp() + 3 hours);
        vm.expectEmit(address(g));
        emit SequencerFault(address(seq), PriceGuardState.SequencerFinding.Unreadable, t0);
        g.recordSequencerState();
        (, uint64 failedAt,) = g.sequencerEpisode();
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
        assertTrue(g.sequencerHealthy(), "a good read vouches again");
        assertTrue(g.sequencerRecoveryPending());
        _assertWindow(t0, vm.getBlockTimestamp() + grace, "recovered but not recorded: still to now plus the grace");

        uint256 t1 = vm.getBlockTimestamp();
        vm.expectEmit(address(g));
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
        (, uint64 failedAt, uint64 recoveredAt) = g.sequencerEpisode();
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
        vm.expectEmit(address(g));
        emit SequencerFault(address(seq), PriceGuardState.SequencerFinding.Down, vm.getBlockTimestamp());
        assertEq(g.recordSequencerState(), uint8(PriceGuardState.SequencerFinding.Down));
        (, uint64 failedAt,) = g.sequencerEpisode();
        assertEq(failedAt, 0, "the feed's own times carry it");
    }

    // ─── 5. A new feed ends the episode ──────────────────────────────────

    function test_ChangingTheFeedEndsTheEpisode() public {
        _break();
        g.recordSequencerState();
        MisbehavingPriceSource next = new MisbehavingPriceSource(0, vm.getBlockTimestamp() - 1 days, 0);
        next.setRound(0, vm.getBlockTimestamp() - 1 days);
        LibTestPriceGuard.setAddressOn(g, PriceGuardState.Kind.SequencerFeed, address(next));
        assertTrue(g.sequencerHealthy());
        assertFalse(g.sequencerRecoveryPending());
        _assertWindow(vm.getBlockTimestamp() - 1 days, vm.getBlockTimestamp() - 1 days + grace, "only the new feed's own window");
    }

    // ─── Helpers ─────────────────────────────────────────────────────────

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
