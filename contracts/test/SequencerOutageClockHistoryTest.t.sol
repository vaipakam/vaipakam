// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {SequencerOutageClock} from "../src/oracle/SequencerOutageClock.sol";
import {PriceGuardState} from "../src/oracle/PriceGuardState.sol";
import {MockSequencerUptimeFeed} from "./mocks/MockSequencerUptimeFeed.sol";

/// @title SequencerOutageClockHistoryTest
/// @notice #4404 (PLT-091, PLT-090): where the sequencer's record is not read
///         back as far as the span's start, the time it does not reach counts
///         as outage, by one rule whether the walk reached its bound or an
///         earlier round could not be read (a missing round, the first round
///         of a phase), and for at most the unreadable-state cap. Drives the
///         stateless clock directly, with no episode recorded.
contract SequencerOutageClockHistoryTest is Test {
    uint256 internal constant GRACE = 1 hours;
    uint256 internal constant CAP = 7 days;

    SequencerOutageClock internal clock;
    MockSequencerUptimeFeed internal feed;
    PriceGuardState.SequencerEpisode internal noEpisode;
    uint256 internal since;

    function setUp() public {
        vm.warp(400 days);
        clock = new SequencerOutageClock();
        // Up since long before the span.
        feed = new MockSequencerUptimeFeed(0, 1 days);
        since = 300 days;
    }

    function _between(uint256 cap, uint256 until) internal view returns (uint256) {
        return clock.outageBetween(address(feed), noEpisode, cap, since, until);
    }

    /// @dev An up round whose previous round cannot be read: the time from
    ///      the span's start to that round counts as down, then its recovery
    ///      grace. Before #4404's fix only the grace counted.
    /// @custom:spec PLT-091 functional
    function test_upRound_previousRoundMissing_countsTheUnreadTime() public {
        uint256 down = since + 1 days;
        uint256 up = down + 1 minutes;
        feed.setStatus(1, down); // round 2
        feed.setStatus(0, up); // round 3
        feed.setRoundMissing(2, true);
        uint256 until = up + GRACE + 1 days;
        assertEq(_between(CAP, until), (up - since) + GRACE, "unread time + recovery");
        // With round 2 readable, the walk reads the outage itself.
        feed.setRoundMissing(2, false);
        assertEq(_between(CAP, until), (up - down) + GRACE, "the outage as recorded");
    }

    /// @dev A down round whose previous round cannot be read: the unread time
    ///      before it joins its window. Before the fix only the window counted.
    /// @custom:spec PLT-091 functional
    function test_downRound_previousRoundMissing_countsTheUnreadTime() public {
        uint256 down = since + 2 days;
        feed.setStatus(1, down); // round 2
        feed.setRoundMissing(1, true);
        assertEq(_between(CAP, block.timestamp), block.timestamp - since, "all of it, from the span's start");
        feed.setRoundMissing(1, false);
        assertEq(_between(CAP, block.timestamp), block.timestamp - down, "only the outage when round 1 reads");
    }

    /// @dev The first round of a new phase has no readable round before it
    ///      (phase boundary): the same rule.
    /// @custom:spec PLT-091 functional
    function test_phaseBoundary_firstRoundOfAPhase_countsTheUnreadTime() public {
        uint256 up = since + 1 days;
        feed.setStatusAtRound(uint80((uint256(1) << 64) | 1), 0, up);
        uint256 until = up + GRACE + 1 days;
        assertEq(_between(CAP, until), (up - since) + GRACE, "unread before the phase + recovery");
    }

    /// @dev The round just after a phase's first: it reads the first round of
    ///      the phase, then stops there, counting the time before it.
    /// @custom:spec PLT-091 functional
    function test_phaseBoundary_secondRoundOfAPhase_readsBackToTheFirst() public {
        uint256 base = uint256(2) << 64;
        uint256 down = since + 1 days;
        uint256 up = down + 1 hours;
        feed.setStatusAtRound(uint80(base | 1), 1, down);
        feed.setStatusAtRound(uint80(base | 2), 0, up);
        uint256 until = up + GRACE + 1 days;
        // The down round's window [down, up + grace], joined by the unread
        // time [since, down] before the phase began.
        assertEq(_between(CAP, until), (up - since) + GRACE);
    }

    /// @dev PLT-091 (#4409 owner-account review): unread history longer
    ///      than PRM-106's cap counts in full on the missing-round branch;
    ///      the cap bounds only the current unreadable episode.
    /// @custom:spec PLT-091 functional
    function test_unreadHistory_longerThanTheCap_countsInFull_missingRound() public {
        uint256 down = since + 10 days; // ten days unread: past a 7-day cap
        uint256 up = down + 1 minutes;
        feed.setStatus(1, down);
        feed.setStatus(0, up);
        feed.setRoundMissing(2, true);
        uint256 until = up + GRACE + 1 days;
        uint256 whole = (up - since) + GRACE;
        assertEq(_between(CAP, until), whole, "all ten days, not the cap");
        assertEq(_between(1 days, until), whole, "a smaller cap changes nothing");
    }

    /// @dev The same at the walk's bound: more rounds after the span's
    ///      start than the walk reads, the unread part longer than the cap.
    /// @custom:spec PLT-091 functional
    function test_unreadHistory_longerThanTheCap_countsInFull_atTheWalksBound() public {
        uint256[4] memory down;
        for (uint256 k; k < 4; ++k) {
            down[k] = since + 9 days + k * 2 days;
            feed.setStatus(1, down[k]);
            feed.setStatus(0, down[k] + 1 minutes);
        }
        uint256 until = down[3] + 1 minutes + GRACE + 1 days;
        // The walk stops at the second outage's down round.
        uint256 recorded = (1 minutes + GRACE) + 2 * (1 minutes + GRACE);
        uint256 whole = (down[1] - since) + recorded;
        assertGt(down[1] - since, CAP, "the unread part is longer than the cap");
        assertEq(_between(CAP, until), whole);
        assertEq(_between(1 days, until), whole);
    }

    /// @dev Unread history wholly before the span counts for nothing.
    function test_unreadTime_beforeTheSpan_countsNothing() public {
        uint256 down = since - 2 days;
        uint256 up = down + 1 minutes;
        feed.setStatus(1, down);
        feed.setStatus(0, up);
        feed.setRoundMissing(2, true);
        assertEq(_between(CAP, block.timestamp), 0);
    }
}
