// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {PriceGuard} from "../src/oracle/PriceGuard.sol";
import {PriceGuardState} from "../src/oracle/PriceGuardState.sol";
import {TestnetSequencerFeed} from "../src/oracle/TestnetSequencerFeed.sol";
import {LibTestPriceGuard} from "./helpers/LibTestPriceGuard.sol";

/**
 * @title  TestnetSequencerFeedTest
 * @notice The testnet's switchable sequencer uptime feed: who may switch it,
 *         where it can exist, that it answers in the published feed's shape,
 *         and that the price guard and the outage record read it as one.
 */
contract TestnetSequencerFeedTest is Test {
    TestnetSequencerFeed internal feed;
    address internal admin = makeAddr("admin");
    uint256 internal start;

    function setUp() public {
        vm.chainId(421614);
        vm.warp(1_000_000);
        start = vm.getBlockTimestamp();
        feed = new TestnetSequencerFeed(admin);
    }

    function test_refusesEveryMainnet() public {
        uint256[6] memory ids = [uint256(1), 8453, 42161, 10, 137, 56];
        for (uint256 i; i < ids.length; ++i) {
            vm.chainId(ids[i]);
            vm.expectRevert(abi.encodeWithSelector(TestnetSequencerFeed.NotATestnet.selector, ids[i]));
            new TestnetSequencerFeed(admin);
        }
    }

    function test_onlyTheAdminSwitchesIt() public {
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, address(this)));
        feed.setDown(true);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, address(this)));
        feed.setReadable(false);
    }

    function test_everyRoundStaysReadable() public {
        vm.warp(start + 1 days);
        vm.prank(admin);
        feed.setDown(true);
        vm.warp(start + 1 days + 3 hours);
        vm.prank(admin);
        feed.setDown(false);
        uint80 p = feed.PHASE();
        _assertRound(p | 1, 0, start);
        _assertRound(p | 2, 1, start + 1 days);
        _assertRound(p | 3, 0, start + 1 days + 3 hours);
        (uint80 id,,,,) = feed.latestRoundData();
        assertEq(id, p | 3);
        uint80[4] memory none = [uint80(0), 1, p, p | 4];
        for (uint256 i; i < none.length; ++i) {
            vm.expectRevert(TestnetSequencerFeed.NoDataPresent.selector);
            feed.getRoundData(none[i]);
        }
    }

    function test_aRoundIsAChangeOfStatus() public {
        vm.startPrank(admin);
        vm.expectRevert(TestnetSequencerFeed.StatusUnchanged.selector);
        feed.setDown(false);
        vm.expectRevert(TestnetSequencerFeed.StatusUnchanged.selector);
        feed.setReadable(true);
        feed.setReadable(false);
        vm.stopPrank();
        vm.expectRevert(TestnetSequencerFeed.NotReadable.selector);
        feed.latestRoundData();
        vm.expectRevert(TestnetSequencerFeed.NotReadable.selector);
        feed.getRoundData(1 << 64 | 1);
    }

    /// @dev Up, down and up, then not readable and readable, through the
    ///      guard and the record that a deployment runs.
    /// @custom:spec PRC-136 functional
    function test_theGuardAndTheRecordReadIt() public {
        PriceGuard g = LibTestPriceGuard.deployGuard(address(this));
        LibTestPriceGuard.setAddressOn(g, PriceGuardState.Kind.SequencerFeed, address(feed));
        uint256 grace = g.SEQUENCER_GRACE_PERIOD();
        vm.warp(start + 1 days);
        assertTrue(g.sequencerHealthy());

        vm.prank(admin);
        feed.setDown(true);
        assertFalse(g.sequencerHealthy(), "down");
        vm.warp(start + 1 days + 2 hours);
        vm.prank(admin);
        feed.setDown(false);
        vm.warp(start + 1 days + 2 hours + grace);
        assertTrue(g.sequencerHealthy(), "up, and the grace is over");
        g.SEQUENCER_RECORD().record();
        assertEq(
            g.sequencerOutageBetween(start + 12 hours, vm.getBlockTimestamp()), 2 hours + grace, "the recorded outage"
        );

        vm.warp(start + 3 days);
        vm.prank(admin);
        feed.setReadable(false);
        g.SEQUENCER_RECORD().record();
        vm.warp(start + 3 days + 1 hours);
        vm.prank(admin);
        feed.setReadable(true);
        assertFalse(g.sequencerHealthy(), "answers again, not recorded yet");
        g.SEQUENCER_RECORD().record();
        vm.warp(start + 3 days + 1 hours + grace);
        assertTrue(g.sequencerHealthy());
    }

    function _assertRound(uint80 id, int256 answer, uint256 at) internal view {
        (uint80 r, int256 a, uint256 s, uint256 u, uint80 ans) = feed.getRoundData(id);
        assertEq(r, id);
        assertEq(a, answer);
        assertEq(s, at);
        assertEq(u, at);
        assertEq(ans, id);
    }
}
