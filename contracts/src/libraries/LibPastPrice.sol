// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {AggregatorV3Interface} from "@chainlink/contracts/src/v0.8/shared/interfaces/AggregatorV3Interface.sol";
import {IPastFeeds} from "../interfaces/IPastFeeds.sol";
import {LibPriceGuard} from "./LibPriceGuard.sol";
import {LibSafeRead} from "../oracle/LibSafeRead.sol";

/// @notice A feed that says which of its inner contracts answers now. Its
///         answer numbers carry that number in their top 16 bits.
interface IPhasedFeed {
    function phaseId() external view returns (uint16);
}

/**
 * @title  LibPastPrice
 * @author Vaipakam Developer Team
 * @notice An asset's price at a past moment, read back from the answers its
 *         price source keeps (PRC-664).
 *
 *         An answer was in force from its own time to the time of the next
 *         one. The caller names answers by number; both times are read from
 *         the source, so the caller can choose which answers are looked at
 *         and nothing about what they say.
 *
 * @dev    Every refusal is by name. A read that fails, and one that could not
 *         be handed its gas, refuses the call ({PastAnswerUnreadable},
 *         {LibSafeRead.PriceReadOutOfGas}): neither ever counts as an answer
 *         that was not there.
 */
library LibPastPrice {
    /// @dev The full hours of a day, the midnight that starts it and the one
    ///      that ends it both included.
    uint256 internal constant MARKS = 25;

    /// @dev One read of a feed's round, its inner contract's number or its
    ///      decimals: the price guard's own bound for a round.
    uint256 private constant FEED_READ_GAS = 25_000;

    /// @notice The price of `asset` at a past moment can't be read back: it
    ///         has no feed, rests on an exchange rate, or its source doesn't
    ///         keep its answers.
    error NoPastAnswers(address asset);

    /// @notice Answer `round` of `feed` could not be read, has no time, or
    ///         does not end after it began.
    error PastAnswerUnreadable(address feed, uint80 round);

    /// @notice Answer `round` is not one of the inner contract `feed` reads
    ///         from now.
    error PastAnswerNotCurrent(address feed, uint80 round);

    /// @notice No answer named covers the full hour `hour` of the day (24 =
    ///         the midnight that ends it), or more than one does.
    error PastHourNotCovered(address feed, uint256 hour);

    /// @notice The answer named was not in force during the day, or did not
    ///         count then.
    error PastAnswerNotOfThatDay(address feed, uint80 round);

    /// @notice An answer and the time it was in force: from `from` up to, not
    ///         including, `until`.
    struct Interval {
        int256 answer;
        uint256 from;
        uint256 until;
    }

    /// @notice `asset`'s feeds, as the price guard names them. Refused when
    ///         there are none.
    function feedsOf(address asset)
        internal
        view
        returns (IPastFeeds.PastFeed memory own, IPastFeeds.PastFeed memory eth)
    {
        (own, eth) = IPastFeeds(address(LibPriceGuard.guard())).pastFeeds(asset);
        if (own.feed == address(0) || own.decimals > 36 || eth.decimals > 36) revert NoPastAnswers(asset);
    }

    /**
     * @notice The prices of `f` at each full hour of the day that starts at
     *         `dayStart`, 1e18-scaled, from the answers `rounds`.
     * @dev    Zero where the answer in force is proven not to have counted:
     *         too old at that hour, nil or less, or under the feed's floor.
     *         An hour that no answer named covers refuses the call, so a
     *         caller can't leave out an hour without saying so.
     * @param rounds The answers, each later than the one before it.
     */
    function atEachHour(address asset, IPastFeeds.PastFeed memory f, uint80[] calldata rounds, uint256 dayStart)
        internal
        view
        returns (uint256[MARKS] memory prices)
    {
        uint16 phase = _phase(asset, f.feed);
        uint256 hour;
        LibSafeRead.Round memory next;
        for (uint256 i; i < rounds.length && hour < MARKS; ++i) {
            Interval memory a;
            (a, next) = _interval(f.feed, phase, rounds[i], next);
            // Each answer goes on where the one before it ended.
            if (a.from > dayStart + hour * 1 hours) revert PastHourNotCovered(f.feed, hour);
            for (; hour < MARKS; ++hour) {
                uint256 at = dayStart + hour * 1 hours;
                if (at >= a.until) break;
                if (_counts(f, a.answer, at - a.from)) prices[hour] = _scaled(f, a.answer);
            }
        }
        if (hour != MARKS) revert PastHourNotCovered(f.feed, hour);
    }

    /**
     * @notice The price, 1e18-scaled, that answer `ownRound` of `own` gave,
     *         with answer `ethRound` of `eth` when the asset has that feed,
     *         at a moment of the day that starts at `dayStart`. Refused when
     *         the answers were not in force together that day, or did not
     *         count at the first moment they were.
     */
    function once(
        address asset,
        IPastFeeds.PastFeed memory own,
        IPastFeeds.PastFeed memory eth,
        uint80 ownRound,
        uint80 ethRound,
        uint256 dayStart
    ) internal view returns (uint256) {
        LibSafeRead.Round memory none;
        (Interval memory a,) = _interval(own.feed, _phase(asset, own.feed), ownRound, none);
        uint256 at = Math.max(a.from, dayStart);
        Interval memory b;
        if (eth.feed != address(0)) {
            (b,) = _interval(eth.feed, _phase(asset, eth.feed), ethRound, none);
            at = Math.max(at, b.from);
            if (at >= b.until || !_counts(eth, b.answer, at - b.from)) revert PastAnswerNotOfThatDay(eth.feed, ethRound);
        }
        // The midnight that ends the day still belongs to it.
        if (at > dayStart + 1 days || at >= a.until || !_counts(own, a.answer, at - a.from)) {
            revert PastAnswerNotOfThatDay(own.feed, ownRound);
        }
        uint256 p = _scaled(own, a.answer);
        return eth.feed == address(0) ? p : inEth(p, _scaled(eth, b.answer));
    }

    /// @notice A price in ETH times the price of ETH, all 1e18-scaled.
    function inEth(uint256 perEth, uint256 ethPrice) internal pure returns (uint256) {
        return Math.mulDiv(perEth, ethPrice, 1e18);
    }

    // ─── Internals ───────────────────────────────────────────────────────

    /// @dev The number of the inner contract `feed` reads from now. A feed
    ///      without one doesn't say which contract gave an answer.
    function _phase(address asset, address feed) private view returns (uint16) {
        (bool ok, uint256 p) = LibSafeRead.uintWord(feed, abi.encodeCall(IPhasedFeed.phaseId, ()), FEED_READ_GAS, 16);
        if (!ok || p == 0) revert NoPastAnswers(asset);
        // safe: `p` fits 16 bits, checked by the read.
        // forge-lint: disable-next-line(unsafe-typecast)
        return uint16(p);
    }

    /// @dev Answer `id` of `feed` and when it was in force. `known` is a round
    ///      read already, used when it is the one asked for; the answer after
    ///      `id` is returned to be handed in the same way.
    function _interval(address feed, uint16 phase, uint80 id, LibSafeRead.Round memory known)
        private
        view
        returns (Interval memory a, LibSafeRead.Round memory next)
    {
        // The last number of an inner contract has none after it.
        if (id >> 64 != phase || uint64(id) == type(uint64).max) revert PastAnswerNotCurrent(feed, id);
        LibSafeRead.Round memory r = known.roundId == id ? known : _read(feed, id);
        next = _read(feed, id + 1);
        if (next.updatedAt <= r.updatedAt) revert PastAnswerUnreadable(feed, id);
        a = Interval(r.answer, r.updatedAt, next.updatedAt);
    }

    /// @dev Answer `id` of `feed`, dated and not in the future.
    function _read(address feed, uint80 id) private view returns (LibSafeRead.Round memory r) {
        bool ok;
        (ok, r) = LibSafeRead.round(feed, abi.encodeCall(AggregatorV3Interface.getRoundData, (id)), FEED_READ_GAS);
        if (!ok || r.roundId != id || r.updatedAt == 0 || r.updatedAt > block.timestamp) {
            revert PastAnswerUnreadable(feed, id);
        }
    }

    /// @dev Whether `answer` counted when it was `age` seconds old, under the
    ///      limits the price guard holds the feed to.
    function _counts(IPastFeeds.PastFeed memory f, int256 answer, uint256 age) private pure returns (bool) {
        if (answer <= 0 || answer < f.minAnswer || age > f.maxAge) return false;
        return age <= f.maxAgeOffPeg || (answer >= f.pegLow && answer <= f.pegHigh);
    }

    function _scaled(IPastFeeds.PastFeed memory f, int256 answer) private pure returns (uint256) {
        // safe: only an answer {_counts} took, above zero, comes here.
        // forge-lint: disable-next-line(unsafe-typecast)
        uint256 a = uint256(answer);
        return f.decimals <= 18 ? a * 10 ** (18 - f.decimals) : a / 10 ** (f.decimals - 18);
    }
}
