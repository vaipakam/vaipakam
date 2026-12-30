// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test, console2} from "forge-std/Test.sol";
import {AggregatorV3Interface} from "@chainlink/contracts/src/v0.8/shared/interfaces/AggregatorV3Interface.sol";
import {LibLaunchReadiness} from "../../src/governance/LibLaunchReadiness.sol";
import {SequencerOutageRecord} from "../../src/oracle/SequencerOutageRecord.sol";
import {PriceGuard} from "../../src/oracle/PriceGuard.sol";
import {PriceGuardState} from "../../src/oracle/PriceGuardState.sol";
import {LibTestPriceGuard} from "../helpers/LibTestPriceGuard.sol";

/**
 * @title  SequencerFeedLiveForkTest
 * @notice The outage record against the three published sequencer uptime
 *         feeds: Arbitrum One, Base and OP Mainnet (PRC-135, PLT-091). A gate
 *         before a mainnet, not before a testnet.
 *           1. A cold read of the newest round and of an older one each fit
 *              the record's gas bound.
 *           2. The first record takes in the feed's latest rounds, and the
 *              outages it holds are the feed's own, read here round by round.
 *           3. Whether prices may be used is what the feed's newest round says.
 *         Gated on FORK_URL_ARBITRUM_ONE, FORK_URL_BASE and FORK_URL_OPTIMISM;
 *         a network whose URL is unset is skipped.
 */
contract SequencerFeedLiveForkTest is Test {
    function test_fork_arbitrumOne() public {
        _check("FORK_URL_ARBITRUM_ONE", 42161);
    }

    function test_fork_base() public {
        _check("FORK_URL_BASE", 8453);
    }

    function test_fork_optimism() public {
        _check("FORK_URL_OPTIMISM", 10);
    }

    function _check(string memory env, uint256 chainId) internal {
        string memory url = vm.envOr(env, string(""));
        if (bytes(url).length == 0) vm.skip(true, string.concat(env, " is not set"));
        vm.createSelectFork(url);
        assertEq(block.chainid, chainId, "the URL is of this network");
        (, address feed) = LibLaunchReadiness.publishedSequencerFeed(chainId);

        (uint80 latest, int256 answer, uint256 startedAt,,) = AggregatorV3Interface(feed).latestRoundData();
        // The guard, its reader, clock and record as a deployment builds them.
        // Its change delay is zero, which a guard takes only on a test
        // network, so it is created under a local chain id.
        vm.chainId(31337);
        PriceGuard g = LibTestPriceGuard.deployGuard(address(this));
        vm.chainId(chainId);
        SequencerOutageRecord rec = g.SEQUENCER_RECORD();
        _assertReadFits(rec.FEED_ROUND_GAS(), feed, latest);

        LibTestPriceGuard.setAddressOn(g, PriceGuardState.Kind.SequencerFeed, feed);
        (, bool changed) = rec.record();
        assertTrue(changed, "the first record takes in the feed's rounds");
        SequencerOutageRecord.State memory s = rec.state();
        assertEq(s.roundId, latest);
        assertEq(s.down, answer != 0);
        _assertSameOutages(rec, feed, latest, s.oldestStart);

        assertEq(
            g.sequencerHealthy(), answer == 0 && block.timestamp >= startedAt + rec.SEQUENCER_GRACE_PERIOD()
        );
    }

    /// @dev Both reads the record makes, each cold, under its bound.
    function _assertReadFits(uint256 bound, address feed, uint80 latest) internal {
        bytes[2] memory calls = [
            abi.encodeCall(AggregatorV3Interface.latestRoundData, ()),
            abi.encodeCall(AggregatorV3Interface.getRoundData, (latest - 1))
        ];
        address aggregator = _aggregatorOf(feed);
        for (uint256 i; i < calls.length; ++i) {
            vm.cool(feed);
            if (aggregator != address(0)) vm.cool(aggregator);
            console2.log(i == 0 ? "newest round, cold gas" : "older round, cold gas", _coldGas(feed, calls[i], bound));
        }
    }

    function _coldGas(address feed, bytes memory call_, uint256 bound) internal view returns (uint256 used) {
        used = gasleft();
        (bool ok,) = feed.staticcall{gas: bound}(call_);
        used -= gasleft();
        assertTrue(ok, "a cold read fits the bound");
    }

    function _aggregatorOf(address feed) internal view returns (address a) {
        (bool ok, bytes memory ret) = feed.staticcall(abi.encodeWithSignature("aggregator()"));
        if (ok && ret.length == 32) a = abi.decode(ret, (address));
    }

    /// @dev What the feed's own rounds say of the time since the oldest one the
    ///      record read.
    struct Walk {
        uint256 grace;
        uint256 seconds_; // Each outage through its recovery grace, none twice.
        uint256 outages;
        uint256 upTo; // The start of the span counted last.
        uint256 next; // The start of the round after the one read.
    }

    /// @dev The record holds the outages the feed's rounds add up to, read
    ///      here one by one.
    function _assertSameOutages(SequencerOutageRecord rec, address feed, uint80 latest, uint256 oldest) internal view {
        Walk memory w;
        w.grace = rec.SEQUENCER_GRACE_PERIOD();
        w.upTo = type(uint256).max;
        for (uint80 id = latest; uint64(id) > 0; --id) {
            (int256 answer, uint256 at) = _round(feed, id);
            if (at < oldest) break;
            _take(w, answer, at);
        }
        console2.log("past outages read back", w.outages);
        assertGt(w.outages, 0, "the feed's own history has an outage");
        // From the oldest round, whose own recovery grace is not the rounds'
        // outage, to past every stored span.
        assertEq(rec.outageIn(oldest, block.timestamp + 2 * w.grace), w.seconds_, "the record holds the feed's outages");
    }

    function _take(Walk memory w, int256 answer, uint256 at) internal pure {
        if (answer != 0 && w.next != 0) {
            uint256 hi = w.next + w.grace;
            if (hi > w.upTo) hi = w.upTo;
            w.seconds_ += hi - at;
            w.upTo = at;
            ++w.outages;
        }
        w.next = at;
    }

    function _round(address feed, uint80 id) internal view returns (int256 answer, uint256 at) {
        (, answer, at,,) = AggregatorV3Interface(feed).getRoundData(id);
    }
}
