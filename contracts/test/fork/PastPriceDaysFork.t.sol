// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test, console2} from "forge-std/Test.sol";
import {AggregatorV3Interface} from "@chainlink/contracts/src/v0.8/shared/interfaces/AggregatorV3Interface.sol";
import {IPastFeeds} from "../../src/interfaces/IPastFeeds.sol";
import {LibPastPrice} from "../../src/libraries/LibPastPrice.sol";

/// @notice Runs {LibPastPrice} as a contract does: on chain, with its reads
///         cold and under their gas bound.
contract PastPriceReader {
    function atEachHour(IPastFeeds.PastFeed memory f, uint80[] calldata rounds, uint256 dayStart)
        external
        view
        returns (uint256[25] memory)
    {
        return LibPastPrice.atEachHour(f.feed, f, rounds, dayStart);
    }

    function once(IPastFeeds.PastFeed memory f, uint80 round, uint256 dayStart) external view returns (uint256) {
        IPastFeeds.PastFeed memory none;
        return LibPastPrice.once(f.feed, f, none, round, 0, dayStart);
    }
}

/**
 * @title  PastPriceDaysForkTest
 * @notice PRC-664 against published price feeds: a finished day is read back
 *         whole from a feed's own past answers, on Ethereum and on an L2.
 *           1. Each read fits its gas bound, and what a whole day costs is
 *              logged.
 *           2. The price at each full hour is the answer in force then,
 *              worked out here a second way.
 *           3. A day with one of its answers left out is refused.
 *         Gated on FORK_URL_MAINNET, FORK_URL_BASE and FORK_URL_ARBITRUM_ONE;
 *         a network whose URL is unset is skipped.
 */
contract PastPriceDaysForkTest is Test {
    function test_fork_ethereum() public {
        // ETH / USD, a new answer at least every hour.
        _check("FORK_URL_MAINNET", 1, 0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419, 3_600);
    }

    function test_fork_base() public {
        // ETH / USD, a new answer at least every 20 minutes.
        _check("FORK_URL_BASE", 8453, 0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70, 1_200);
    }

    function test_fork_arbitrumOne() public {
        // ETH / USD, a new answer at least every day.
        _check("FORK_URL_ARBITRUM_ONE", 42161, 0x639Fe6ab55C921f74e7fac1ee960C0B6293ba612, 86_400);
    }

    function _check(string memory env, uint256 chainId, address feed, uint256 heartbeat) private {
        string memory url = vm.envOr(env, string(""));
        if (bytes(url).length == 0) vm.skip(true, string.concat(env, " is not set"));
        vm.createSelectFork(url);
        assertEq(block.chainid, chainId, "the URL is of this network");

        uint256 dayStart = (block.timestamp / 1 days - 1) * 1 days;
        (uint80[] memory rounds, int256[25] memory expected) = _dayOf(feed, dayStart);
        IPastFeeds.PastFeed memory f;
        f.feed = feed;
        f.decimals = AggregatorV3Interface(feed).decimals();
        f.maxAge = uint32(heartbeat + 1 hours);
        f.maxAgeOffPeg = f.maxAge;

        PastPriceReader reader = new PastPriceReader();
        _coolFeed(feed);
        uint256 gasBefore = gasleft();
        uint256[25] memory prices = reader.atEachHour(f, rounds, dayStart);
        uint256 used = gasBefore - gasleft();
        for (uint256 h; h < 25; ++h) {
            assertEq(prices[h], uint256(expected[h]) * 10 ** (18 - f.decimals), "the answer in force");
        }
        console2.log("answers named", rounds.length);
        console2.log("gas, the whole day", used);
        assertLt(used, 5_000_000, "a day fits one transaction with room");

        assertEq(reader.once(f, rounds[rounds.length / 2], dayStart), prices[_hourOf(expected, feed, rounds)]);

        uint80[] memory short = new uint80[](rounds.length - 1);
        for (uint256 i; i < short.length; ++i) short[i] = rounds[i];
        vm.expectRevert(abi.encodeWithSelector(LibPastPrice.PastHourNotCovered.selector, feed, _firstHour(feed, rounds, dayStart)));
        reader.atEachHour(f, short, dayStart);
    }

    /// @dev The feed's inner contract too, so each read is a transaction's
    ///      first.
    function _coolFeed(address feed) private {
        vm.cool(feed);
        (bool ok, bytes memory ret) = feed.staticcall(abi.encodeWithSignature("aggregator()"));
        if (ok && ret.length == 32) vm.cool(abi.decode(ret, (address)));
    }

    /// @dev Walk back from the newest answer: at each full hour of the day,
    ///      the last answer given at or before it. `rounds` names each of
    ///      those once, in order.
    function _dayOf(address feed, uint256 dayStart)
        private
        view
        returns (uint80[] memory rounds, int256[25] memory expected)
    {
        (uint80 id,,,,) = AggregatorV3Interface(feed).latestRoundData();
        uint80[25] memory at;
        for (uint256 h = 25; h > 0;) {
            (, int256 answer,, uint256 updatedAt,) = AggregatorV3Interface(feed).getRoundData(id);
            while (h > 0 && updatedAt <= dayStart + (h - 1) * 1 hours) {
                --h;
                at[h] = id;
                expected[h] = answer;
            }
            --id;
        }
        uint256 n;
        rounds = new uint80[](25);
        for (uint256 h; h < 25; ++h) {
            if (h == 0 || at[h] != at[h - 1]) rounds[n++] = at[h];
        }
        assembly ("memory-safe") {
            mstore(rounds, n)
        }
    }

    /// @dev An hour at which the middle answer of `rounds` was in force.
    function _hourOf(int256[25] memory expected, address feed, uint80[] memory rounds) private view returns (uint256 h) {
        (, int256 answer,,,) = AggregatorV3Interface(feed).getRoundData(rounds[rounds.length / 2]);
        while (expected[h] != answer) ++h;
    }

    /// @dev The first full hour only the last answer of `rounds` covers.
    function _firstHour(address feed, uint80[] memory rounds, uint256 dayStart) private view returns (uint256) {
        (,,, uint256 updatedAt,) = AggregatorV3Interface(feed).getRoundData(rounds[rounds.length - 1]);
        return updatedAt <= dayStart ? 0 : (updatedAt - dayStart + 1 hours - 1) / 1 hours;
    }
}
