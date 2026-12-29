// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibPriceDays} from "../src/libraries/LibPriceDays.sol";
import {LibPastPrice} from "../src/libraries/LibPastPrice.sol";
import {LibSafeRead} from "../src/oracle/LibSafeRead.sol";
import {PriceRecordFacet} from "../src/facets/PriceRecordFacet.sol";
import {IPastFeeds} from "../src/interfaces/IPastFeeds.sol";
import {PriceGuardState} from "../src/oracle/PriceGuardState.sol";
import {VaipakamFeedRegistry} from "../src/oracle/VaipakamFeedRegistry.sol";
import {LibTestPriceGuard} from "./helpers/LibTestPriceGuard.sol";
import {LibTestStorageSlots} from "./helpers/LibTestStorageSlots.sol";
import {MockPhasedFeed} from "./mocks/MockPhasedFeed.sol";

/**
 * @title  PastPriceDaysTest
 * @notice Days before the platform's own price record, filled from the price
 *         source's own past answers (PRC-664), and what they count for
 *         (PRC-665). Runs on the real price guard and feed registry, so the
 *         feeds and their limits are the ones the guard prices by.
 */
contract PastPriceDaysTest is SetupTest {
    address internal constant USD = 0x0000000000000000000000000000000000000348;
    address internal constant ETH = 0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE;
    int256 internal constant P = 1_000e8;

    PriceRecordFacet internal rec;
    VaipakamFeedRegistry internal reg;
    MockPhasedFeed internal feed;
    address internal asset;
    address[] internal list;
    /// @dev The day filled, five days before the platform's first own day.
    uint256 internal day;
    uint256 internal firstOwn;
    /// @dev The answer in force at `day`'s first midnight.
    uint80 internal r0;

    function setUp() public {
        setupHelper();
        rec = PriceRecordFacet(address(diamond));
        asset = mockCollateralERC20;
        list.push(asset);
        day = vm.getBlockTimestamp() / 1 days + 400;
        firstOwn = day + 5;

        vm.warp(day * 1 days - 90 minutes);
        reg = new VaipakamFeedRegistry(address(this), address(this));
        reg.setDelay(0);
        feed = new MockPhasedFeed("AST / USD", 8, P);
        _register(asset, USD, address(feed), "AST / USD", 8);
        LibTestPriceGuard.setAddress(address(diamond), PriceGuardState.Kind.FeedRegistry, address(reg));

        // Answers half an hour before each full hour, a day and a bit of them.
        feed.push(P, day * 1 days - 30 minutes);
        r0 = feed.last();
        _hourly(feed, P, 25);

        _firstOwnPrice();
    }

    // ─── Helpers ──────────────────────────────────────────────────────────

    function _register(address base, address quote, address f, string memory pair, uint8 dec) internal {
        VaipakamFeedRegistry.Change[] memory cs = new VaipakamFeedRegistry.Change[](1);
        cs[0] = VaipakamFeedRegistry.Change({
            base: base,
            quote: quote,
            kind: VaipakamFeedRegistry.EntryKind.Price,
            expectedFeed: address(0),
            feed: f,
            feedDecimals: dec,
            category: VaipakamFeedRegistry.Category.Low,
            heartbeat: 3600,
            pair: pair
        });
        reg.execute(reg.propose(cs, keccak256("directory"), 20261115), cs);
    }

    function _hourly(MockPhasedFeed f, int256 price, uint256 n) internal {
        for (uint256 h; h < n; ++h) f.push(price, day * 1 days + h * 1 hours + 30 minutes);
    }

    function _firstOwnPrice() internal {
        vm.warp(firstOwn * 1 days + 10 minutes);
        mockOraclePrice(asset, uint256(P), 8);
        rec.checkpointHourlyPrices(list);
    }

    /// @dev The answer in force at full hour `hour` of `day`.
    function _r(uint256 hour) internal view returns (uint80) {
        return r0 + uint80(hour);
    }

    /// @dev The answers `from` to `to`, both included.
    function _seq(uint80 from, uint80 to) internal pure returns (uint80[] memory a) {
        a = new uint80[](to - from + 1);
        for (uint256 i; i < a.length; ++i) a[i] = from + uint80(i);
    }

    function _whole() internal view returns (uint80[] memory) {
        return _seq(r0, _r(24));
    }

    function _without(uint80[] memory a, uint256 k) internal pure returns (uint80[] memory b) {
        b = new uint80[](a.length - 1);
        for (uint256 i; i < b.length; ++i) b[i] = a[i < k ? i : i + 1];
    }

    function _none() internal pure returns (uint80[] memory) {
        return new uint80[](0);
    }

    function _fill() internal {
        rec.fillPriceDay(asset, day, _whole(), _none());
    }

    function _refused(uint256 d) internal {
        uint80[] memory whole = _whole();
        vm.expectRevert(abi.encodeWithSelector(PriceRecordFacet.PastDayRefused.selector, asset, d));
        rec.fillPriceDay(asset, d, whole, _none());
    }

    function _swingOf(uint256 d) internal view returns (bool found, uint256 swingBps, bool filled) {
        PriceRecordFacet.FinishedDay[] memory l = rec.getFinishedPriceDays(asset);
        for (uint256 i; i < l.length; ++i) {
            if (l[i].day == d) return (true, l[i].swingBps, l[i].filled);
        }
    }

    // ─── Filling a day ────────────────────────────────────────────────────

    function test_fillsAWholeDayAndSaysSo() public {
        feed.setAnswer(_r(5), P * 90 / 100);
        feed.setAnswer(_r(9), P * 120 / 100);
        uint80[] memory whole = _whole();
        vm.expectEmit(address(diamond));
        emit PriceRecordFacet.PriceDayFilled(asset, day, 900e18, 1_200e18, 24, 0, 2_500, address(feed), address(0));
        vm.prank(makeAddr("anyone"));
        rec.fillPriceDay(asset, day, whole, _none());

        LibVaipakam.FilledPriceDay memory d = rec.getFilledPriceDay(asset, day);
        assertEq(d.low, 900e18);
        assertEq(d.high, 1_200e18);
        (bool found, uint256 swingBps, bool filled) = _swingOf(day);
        assertTrue(found && filled, "listed as filled");
        assertEq(swingBps, 2_500);
        LibPriceDays.Swing memory s = rec.priceSwing(asset);
        assertEq(s.daysOnRecord, 1);
        assertEq(s.daysFilled, 1);
        assertEq(s.daysMissing, 0);
        assertEq(s.level, 0, "a single wide day");
    }

    /// @dev Leaving out any answer that was in force at a full hour refuses
    ///      the call and names the hour: the worst hour can't be omitted.
    function test_anHourLeftOutRefuses() public {
        feed.setAnswer(_r(7), P / 2);
        uint80[] memory whole = _whole();
        for (uint256 h; h < 25; ++h) {
            vm.expectRevert(abi.encodeWithSelector(LibPastPrice.PastHourNotCovered.selector, address(feed), h));
            rec.fillPriceDay(asset, day, _without(whole, h), _none());
        }
        vm.expectRevert(abi.encodeWithSelector(LibPastPrice.PastHourNotCovered.selector, address(feed), 0));
        rec.fillPriceDay(asset, day, _none(), _none());
        _fill();
        (, uint256 swingBps,) = _swingOf(day);
        assertEq(swingBps, 5_000);
    }

    /// @dev Out of order is the same as left out.
    function test_answersOutOfOrderRefuse() public {
        uint80[] memory a = _whole();
        (a[3], a[4]) = (a[4], a[3]);
        vm.expectRevert(abi.encodeWithSelector(LibPastPrice.PastHourNotCovered.selector, address(feed), 3));
        rec.fillPriceDay(asset, day, a, _none());
    }

    function test_anAnswerInForceAtNoFullHourMayBeLeftOut() public {
        // The answers of 03:30 and 04:30 become 04:05 and 04:10.
        feed.setTime(_r(4), day * 1 days + 4 hours + 5 minutes);
        feed.setTime(_r(5), day * 1 days + 4 hours + 10 minutes);
        rec.fillPriceDay(asset, day, _without(_whole(), 4), _none());
        assertEq(rec.priceSwing(asset).daysFilled, 1);
    }

    function test_fourHoursWithoutAPriceAreTheMost() public {
        for (uint256 h = 10; h < 14; ++h) feed.setAnswer(_r(h), 0);
        uint256 snap = vm.snapshotState();
        uint80[] memory whole = _whole();
        vm.expectEmit(address(diamond));
        emit PriceRecordFacet.PriceDayFilled(asset, day, 1_000e18, 1_000e18, 20, 4, 0, address(feed), address(0));
        rec.fillPriceDay(asset, day, whole, _none());
        vm.revertToState(snap);

        feed.setAnswer(_r(20), -1);
        vm.expectRevert(abi.encodeWithSelector(PriceRecordFacet.PastHoursTooFew.selector, asset, day, 19));
        rec.fillPriceDay(asset, day, whole, _none());
    }

    /// @dev An answer older than two hours at a full hour gave no price there.
    function test_anAnswerTooOldAtTheHourGaveNone() public {
        // The answer of 09:30 stays in force until 15:30: too old at 12, 13,
        // 14 and 15.
        uint80[] memory a = new uint80[](20);
        for (uint256 i; i < 10; ++i) a[i] = _r(i);
        _quietAfter(_r(10), 16);
        a[10] = _r(10);
        for (uint256 i = 11; i < 20; ++i) a[i] = _r(i);
        rec.fillPriceDay(asset, day, a, _none());
        LibPriceDays.Swing memory s = rec.priceSwing(asset);
        assertEq(s.daysFilled, 1);
    }

    /// @dev Move every answer after `id` so that the next comes half an hour
    ///      before full hour `hour`, and the rest hourly after it.
    function _quietAfter(uint80 id, uint256 hour) internal {
        uint80 last = feed.last();
        for (uint80 i = id + 1; i <= last; ++i) {
            feed.setTime(i, day * 1 days + (hour + (i - id - 1)) * 1 hours - 30 minutes);
        }
    }

    function test_oneHourMoreOfSilenceIsTooMany() public {
        _quietAfter(_r(10), 17);
        uint80[] memory a = _seq(r0, _r(18));
        vm.expectRevert(abi.encodeWithSelector(PriceRecordFacet.PastHoursTooFew.selector, asset, day, 19));
        rec.fillPriceDay(asset, day, a, _none());
    }

    /// @dev The guard's own limits hold: a shorter age and a floor.
    function test_theGuardsLimitsForTheFeedHold() public {
        LibTestPriceGuard.setFeedOverride(address(diamond), address(feed), 0, P);
        feed.setAnswer(_r(4), P - 1);
        uint80[] memory whole = _whole();
        vm.expectEmit(address(diamond));
        emit PriceRecordFacet.PriceDayFilled(asset, day, 1_000e18, 1_000e18, 23, 1, 0, address(feed), address(0));
        rec.fillPriceDay(asset, day, whole, _none());
    }

    function test_aShorterAgeLimitOfTheFeedHolds() public {
        LibTestPriceGuard.setFeedOverride(address(diamond), address(feed), 29 minutes, 0);
        uint80[] memory whole = _whole();
        vm.expectRevert(abi.encodeWithSelector(PriceRecordFacet.PastHoursTooFew.selector, asset, day, 0));
        rec.fillPriceDay(asset, day, whole, _none());
    }

    /// @dev An answer at the peg of 1 counts for 25 hours, as in a live read;
    ///      one off it counts for two.
    function test_aStableAssetsDailyAnswer() public {
        MockPhasedFeed daily = _otherFeed("STB / USD", 1e8);
        uint80 a = daily.push(0.971e8, day * 1 days - 1 hours);
        uint80 b = daily.push(1.03e8, day * 1 days + 23 hours);
        daily.push(1e8, day * 1 days + 47 hours);
        _firstOwnPrice();
        address stable = list[1];
        rec.fillPriceDay(stable, day, _seq(a, b), _none());
        LibVaipakam.FilledPriceDay memory d = rec.getFilledPriceDay(stable, day);
        assertEq(d.low, 0.971e18);
        assertEq(d.high, 1.03e18);
        assertEq(rec.getFilledPriceDay(asset, day).low, 0, "each asset its own");
    }

    function test_offThePegTheShortAgeHolds() public {
        MockPhasedFeed daily = _otherFeed("STB / USD", 1e8);
        uint80 a = daily.push(0.96e8, day * 1 days - 1 hours);
        uint80 b = daily.push(1e8, day * 1 days + 23 hours);
        daily.push(1e8, day * 1 days + 47 hours);
        _firstOwnPrice();
        // The first answer counts at 00:00 and 01:00 only, the second at 23:00.
        vm.expectRevert(abi.encodeWithSelector(PriceRecordFacet.PastHoursTooFew.selector, list[1], day, 3));
        rec.fillPriceDay(list[1], day, _seq(a, b), _none());
    }

    /// @dev A second asset with a feed of its own, registered as of the day
    ///      before `day`; the caller records the first own price after.
    function _otherFeed(string memory pair, int256 first) internal returns (MockPhasedFeed f) {
        address other = mockERC20;
        vm.warp(day * 1 days - 2 hours);
        f = new MockPhasedFeed(pair, 8, first);
        _register(other, USD, address(f), pair, 8);
        list.push(other);
        mockOraclePrice(other, uint256(first), 8);
    }

    // ─── What the source must prove ───────────────────────────────────────

    function test_onlyTheCurrentInnerContractAnswers() public {
        uint80[] memory whole = _whole();
        feed.nextPhase();
        feed.push(P, vm.getBlockTimestamp());
        vm.expectRevert(abi.encodeWithSelector(LibPastPrice.PastAnswerNotCurrent.selector, address(feed), r0));
        rec.fillPriceDay(asset, day, whole, _none());
    }

    function test_theOldInnerContractDoesNotWidenEither() public {
        _fill();
        uint80 r = _r(3);
        feed.nextPhase();
        feed.push(P, vm.getBlockTimestamp());
        vm.expectRevert(abi.encodeWithSelector(LibPastPrice.PastAnswerNotCurrent.selector, address(feed), r));
        rec.widenPriceDay(asset, day, r, 0);
    }

    function test_theLastAnswerProvesNothingYet() public {
        uint80 last = feed.last();
        assertEq(last, _r(25));
        uint80[] memory a = _seq(_r(1), last);
        // Nothing after it says how long it was in force.
        vm.warp(day * 1 days + 26 hours);
        vm.expectRevert(abi.encodeWithSelector(PriceRecordFacet.PastDayRefused.selector, asset, day + 1));
        rec.widenPriceDay(asset, day + 1, last, 0);
        vm.warp(firstOwn * 1 days + 10 minutes);
        vm.expectRevert(abi.encodeWithSelector(LibPastPrice.PastHourNotCovered.selector, address(feed), 0));
        rec.fillPriceDay(asset, day, a, _none());
        feed.setTime(last, day * 1 days + 23 hours + 45 minutes);
        a = _seq(r0, last);
        vm.expectRevert(abi.encodeWithSelector(LibPastPrice.PastAnswerUnreadable.selector, address(feed), last + 1));
        rec.fillPriceDay(asset, day, a, _none());
    }

    function test_twoAnswersWithOneTimeRefuse() public {
        feed.setTime(_r(8), day * 1 days + 6 hours + 30 minutes);
        uint80[] memory whole = _whole();
        vm.expectRevert(abi.encodeWithSelector(LibPastPrice.PastAnswerUnreadable.selector, address(feed), _r(7)));
        rec.fillPriceDay(asset, day, whole, _none());
    }

    function test_anAnswerFromTheFutureOrWithoutATimeRefuses() public {
        uint80[] memory whole = _whole();
        uint80 last = _r(25);
        feed.setTime(last, vm.getBlockTimestamp() + 1);
        vm.expectRevert(abi.encodeWithSelector(LibPastPrice.PastAnswerUnreadable.selector, address(feed), last));
        rec.fillPriceDay(asset, day, whole, _none());
        feed.setTime(last, 0);
        vm.expectRevert(abi.encodeWithSelector(LibPastPrice.PastAnswerUnreadable.selector, address(feed), last));
        rec.fillPriceDay(asset, day, whole, _none());
    }

    /// @dev A read that fails is never an hour without a price.
    function test_aReadThatFailsRefuses() public {
        uint80 r = _r(12);
        feed.setGreedy(r);
        uint80[] memory whole = _whole();
        vm.expectRevert(abi.encodeWithSelector(LibPastPrice.PastAnswerUnreadable.selector, address(feed), r));
        rec.fillPriceDay(asset, day, whole, _none());
    }

    /// @dev Whatever gas a caller sends, the call either fills the same day
    ///      or fails: a starved read is never an hour without a price.
    function test_tooLittleGasNeverChangesTheResult() public {
        feed.setAnswer(_r(12), P / 2);
        bytes memory call = abi.encodeCall(rec.fillPriceDay, (asset, day, _whole(), _none()));
        uint256 byName;
        uint256 done;
        for (uint256 gasSent = 60_000; gasSent < 900_000; gasSent += 9_000) {
            uint256 snap = vm.snapshotState();
            (bool ok, bytes memory why) = address(diamond).call{gas: gasSent}(call);
            if (ok) {
                ++done;
                assertEq(rec.getFilledPriceDay(asset, day).low, 500e18);
            } else if (why.length >= 4 && bytes4(why) == LibSafeRead.PriceReadOutOfGas.selector) {
                ++byName;
            }
            vm.revertToState(snap);
        }
        assertGt(byName, 0, "refused by name");
        assertGt(done, 0, "enough gas fills it");
    }

    function test_anAssetWhoseSourceKeepsNoAnswersIsNotFilled() public {
        uint80[] memory whole = _whole();
        vm.expectRevert(abi.encodeWithSelector(PriceRecordFacet.PastDayRefused.selector, mockERC20, day));
        rec.fillPriceDay(mockERC20, day, whole, _none()); // no own price yet
        list.push(mockERC20);
        mockOraclePrice(mockERC20, 1e8, 8);
        rec.checkpointHourlyPrices(list);
        vm.expectRevert(abi.encodeWithSelector(LibPastPrice.NoPastAnswers.selector, mockERC20));
        rec.fillPriceDay(mockERC20, day, whole, _none()); // no feed

        vm.mockCall(address(feed), abi.encodeWithSignature("phaseId()"), "");
        vm.expectRevert(abi.encodeWithSelector(LibPastPrice.NoPastAnswers.selector, asset));
        rec.fillPriceDay(asset, day, whole, _none()); // a feed without inner contracts
    }

    // ─── Which days ───────────────────────────────────────────────────────

    function test_onlyAnEmptyDayBeforeThePlatformsOwn() public {
        // Own days: `firstOwn` finished (missing: one hour only), then a gap.
        vm.warp((firstOwn + 3) * 1 days + 1);
        rec.checkpointHourlyPrices(list);
        _refused(firstOwn);
        _refused(firstOwn + 1); // entered as missing
        _refused(firstOwn + 2);
        _refused(firstOwn + 3); // running
        _refused(firstOwn + 4);
        _refused(type(uint256).max);
        _fill();
        _refused(day); // filled already
        assertEq(rec.priceSwing(asset).daysOnRecord, 4);
    }

    /// @dev Own days that nothing has written yet count the same.
    function test_anOwnDayNotYetEnteredIsNotFilled() public {
        vm.warp((firstOwn + 9) * 1 days + 1);
        _refused(firstOwn);
        _refused(firstOwn + 4);
    }

    function test_onlyTheLastNinetyDays() public {
        uint256 snap = vm.snapshotState();
        vm.warp((day + 91) * 1 days);
        _refused(day);
        vm.revertToState(snap);
        vm.warp((day + 91) * 1 days - 1);
        _fill();
        assertEq(rec.priceSwing(asset).daysFilled, 1);
        vm.warp((day + 91) * 1 days);
        assertEq(rec.priceSwing(asset).daysFilled, 0, "no longer counted");
        uint80 r = _r(3);
        vm.expectRevert(abi.encodeWithSelector(PriceRecordFacet.PastDayRefused.selector, asset, day));
        rec.widenPriceDay(asset, day, r, 0);
    }

    /// @dev A fall in force at midnight belongs to both days.
    function test_aFallAcrossMidnightCountsInBothDays() public {
        for (uint256 h = 25; h < 49; ++h) feed.push(P, day * 1 days + h * 1 hours + 30 minutes);
        feed.setAnswer(_r(24), P * 70 / 100); // in force 23:30 to 00:30
        _fill();
        rec.fillPriceDay(asset, day + 1, _seq(_r(24), _r(48)), _none());
        (, uint256 first,) = _swingOf(day);
        (, uint256 second,) = _swingOf(day + 1);
        assertEq(first, 3_000);
        assertEq(second, 3_000);
    }

    // ─── Widening ─────────────────────────────────────────────────────────

    function test_anotherAnswerOfTheDayOnlyWidensIt() public {
        // An answer in force from 04:05 to 04:10, at no full hour.
        feed.setTime(_r(4), day * 1 days + 4 hours + 5 minutes);
        feed.setTime(_r(5), day * 1 days + 4 hours + 10 minutes);
        uint80 r = _r(4);
        feed.setAnswer(r, P * 80 / 100);
        rec.fillPriceDay(asset, day, _without(_whole(), 4), _none());
        (, uint256 swingBps,) = _swingOf(day);
        assertEq(swingBps, 0);

        vm.expectEmit(address(diamond));
        emit PriceRecordFacet.PriceDayWidened(asset, day, 800e18, 800e18, 1_000e18, 2_000);
        vm.prank(makeAddr("anyone"));
        rec.widenPriceDay(asset, day, r, 0);
        bool filled;
        (, swingBps, filled) = _swingOf(day);
        assertEq(swingBps, 2_000);
        assertTrue(filled);

        // An answer inside the range changes nothing, and none narrows it.
        vm.recordLogs();
        rec.widenPriceDay(asset, day, _r(9), 0);
        rec.widenPriceDay(asset, day, r, 0);
        assertEq(vm.getRecordedLogs().length, 0);
        assertEq(rec.getFilledPriceDay(asset, day).low, 800e18);
    }

    function test_onlyAnAnswerOfThatDayWidensIt() public {
        _fill();
        uint80 before = r0 - 1; // ended before the day
        vm.expectRevert(abi.encodeWithSelector(LibPastPrice.PastAnswerNotOfThatDay.selector, address(feed), before));
        rec.widenPriceDay(asset, day, before, 0);
        feed.push(P / 2, day * 1 days + 26 hours);
        uint80 later = _r(25); // began after the day's last midnight
        vm.expectRevert(abi.encodeWithSelector(LibPastPrice.PastAnswerNotOfThatDay.selector, address(feed), later));
        rec.widenPriceDay(asset, day, later, 0);
        uint80 nil = _r(6);
        feed.setAnswer(nil, 0);
        vm.expectRevert(abi.encodeWithSelector(LibPastPrice.PastAnswerNotOfThatDay.selector, address(feed), nil));
        rec.widenPriceDay(asset, day, nil, 0);
    }

    function test_onlyAFilledDayIsWidened() public {
        uint80 r = _r(3);
        uint256[3] memory days_ = [day, firstOwn, firstOwn + 1];
        vm.warp((firstOwn + 2) * 1 days);
        rec.checkpointHourlyPrices(list);
        for (uint256 i; i < 3; ++i) {
            vm.expectRevert(abi.encodeWithSelector(PriceRecordFacet.PastDayRefused.selector, asset, days_[i]));
            rec.widenPriceDay(asset, days_[i], r, 0);
        }
    }

    // ─── An asset priced in ETH ───────────────────────────────────────────

    MockPhasedFeed internal perEth;
    MockPhasedFeed internal ethUsd;
    uint80 internal e0;
    uint80 internal u0;

    /// @dev `mockERC20`, priced at 0.5 ETH, with ETH at $2,000.
    function _inEth() internal returns (address token) {
        token = mockERC20;
        vm.warp(day * 1 days - 2 hours);
        perEth = new MockPhasedFeed("AST / ETH", 18, 0.5e18);
        ethUsd = new MockPhasedFeed("ETH / USD", 8, 2_000e8);
        _register(token, ETH, address(perEth), "AST / ETH", 18);
        LibTestPriceGuard.setAddress(address(diamond), PriceGuardState.Kind.EthNumeraireFeed, address(ethUsd));
        e0 = perEth.push(0.5e18, day * 1 days - 30 minutes);
        u0 = ethUsd.push(2_000e8, day * 1 days - 30 minutes);
        _hourly(perEth, 0.5e18, 25);
        _hourly(ethUsd, 2_000e8, 25);
        list.push(token);
        mockOraclePrice(token, 1_000e8, 8);
        _firstOwnPrice();
    }

    function test_anAssetPricedInEth() public {
        address token = _inEth();
        // Down together at 03:00, apart at 10:00 and 11:00.
        perEth.setAnswer(e0 + 3, 0.4e18);
        ethUsd.setAnswer(u0 + 3, 1_500e8);
        perEth.setAnswer(e0 + 10, 0.6e18);
        ethUsd.setAnswer(u0 + 11, 2_100e8);
        rec.fillPriceDay(token, day, _seq(e0, e0 + 24), _seq(u0, u0 + 24));
        LibVaipakam.FilledPriceDay memory d = rec.getFilledPriceDay(token, day);
        assertEq(d.low, 600e18);
        assertEq(d.high, 1_200e18);
    }

    function test_bothFeedsMustCoverTheDay() public {
        address token = _inEth();
        uint80[] memory own = _seq(e0, e0 + 24);
        uint80[] memory short_ = _seq(u0, u0 + 23);
        vm.expectRevert(abi.encodeWithSelector(LibPastPrice.PastHourNotCovered.selector, address(ethUsd), 24));
        rec.fillPriceDay(token, day, own, short_);

        // Two hours dead on one feed and three others on the other: five.
        for (uint80 i = 2; i < 4; ++i) perEth.setAnswer(e0 + i, 0);
        for (uint80 i = 6; i < 9; ++i) ethUsd.setAnswer(u0 + i, 0);
        uint80[] memory usd = _seq(u0, u0 + 24);
        vm.expectRevert(abi.encodeWithSelector(PriceRecordFacet.PastHoursTooFew.selector, token, day, 19));
        rec.fillPriceDay(token, day, own, usd);
    }

    function test_wideningNeedsTwoAnswersInForceTogether() public {
        address token = _inEth();
        perEth.setAnswer(e0 + 3, 0.4e18);
        rec.fillPriceDay(token, day, _seq(e0, e0 + 24), _seq(u0, u0 + 24));
        ethUsd.setAnswer(u0 + 3, 1_000e8);
        vm.expectRevert(abi.encodeWithSelector(LibPastPrice.PastAnswerNotOfThatDay.selector, address(perEth), e0 + 3));
        rec.widenPriceDay(token, day, e0 + 3, u0 + 5);
        vm.expectRevert(abi.encodeWithSelector(LibPastPrice.PastAnswerNotOfThatDay.selector, address(ethUsd), u0 + 1));
        rec.widenPriceDay(token, day, e0 + 3, u0 + 1);
        rec.widenPriceDay(token, day, e0 + 3, u0 + 3);
        assertEq(rec.getFilledPriceDay(token, day).low, 400e18);
    }

    // ─── The feeds the guard names ────────────────────────────────────────

    function test_theGuardNamesTheFeedsItPricesBy() public {
        IPastFeeds g = IPastFeeds(LibTestPriceGuard.guardOf(address(diamond)));
        (IPastFeeds.PastFeed memory own, IPastFeeds.PastFeed memory eth) = g.pastFeeds(asset);
        assertEq(own.feed, address(feed));
        assertEq(own.decimals, 8);
        assertEq(own.maxAge, 25 hours);
        assertEq(own.maxAgeOffPeg, 2 hours);
        assertEq(own.minAnswer, 0);
        assertEq(own.pegLow, 1e8 - 3_009_999);
        assertEq(own.pegHigh, 1e8 + 3_009_999);
        assertEq(eth.feed, address(0));

        LibTestPriceGuard.setFeedOverride(address(diamond), address(feed), 1 hours, 77);
        (own,) = g.pastFeeds(asset);
        assertEq(own.maxAge, 1 hours);
        assertEq(own.maxAgeOffPeg, 1 hours);
        assertEq(own.minAnswer, 77);

        address token = _inEth();
        (own, eth) = g.pastFeeds(token);
        assertEq(own.feed, address(perEth));
        assertEq(own.decimals, 18);
        assertEq(own.pegHigh, 0, "no peg on a feed in ETH");
        assertEq(eth.feed, address(ethUsd));
        assertEq(eth.pegHigh, 0);

        LibTestPriceGuard.setAddress(address(diamond), PriceGuardState.Kind.Weth, token);
        (own, eth) = g.pastFeeds(token);
        assertEq(own.feed, address(ethUsd), "WETH is priced as ETH");
        assertEq(eth.feed, address(0));

        (own, eth) = g.pastFeeds(address(0));
        assertEq(own.feed, address(0));
        (own, eth) = g.pastFeeds(makeAddr("no feed"));
        assertEq(own.feed, address(0));
    }

    // ─── What filled days count for ───────────────────────────────────────

    /// @dev Write `asset`'s finished days, newest first (yesterday at 0): an
    ///      entry is the swing in bps plus one, with 0x4000 for a filled day.
    function _ring(uint256[] memory entries) internal {
        uint256 today = vm.getBlockTimestamp() / 1 days;
        uint256[6] memory w;
        for (uint256 i; i < entries.length; ++i) {
            uint256 k = (today - 1 - i) % 96;
            w[k / 16] |= entries[i] << ((k % 16) * 16);
        }
        uint256 slot = uint256(LibTestStorageSlots.finishedPriceDays(asset));
        for (uint256 i; i < 6; ++i) vm.store(address(diamond), bytes32(slot + i), bytes32(w[i]));
    }

    /// @dev `own` days with a swing of `ownBps`, before them `filled` ones
    ///      with `filledBps`.
    function _record(uint256 own, uint256 ownBps, uint256 filled, uint256 filledBps)
        internal
        pure
        returns (uint256[] memory e)
    {
        e = new uint256[](own + filled);
        for (uint256 i; i < e.length; ++i) e[i] = i < own ? ownBps + 1 : 0x4000 | (filledBps + 1);
    }

    function _assertLevel(uint256 level, uint256 swingBps) internal view {
        LibPriceDays.Swing memory s = rec.priceSwing(asset);
        assertEq(s.swingBps, swingBps, "deciding swing");
        assertEq(s.level, level, "level");
    }

    function test_filledDaysReachTheSecondTierAndNoFurther() public {
        _ring(_record(0, 0, 29, 100));
        _assertLevel(1, 100);
        _ring(_record(0, 0, 30, 100));
        _assertLevel(2, 100);
        _ring(_record(29, 100, 61, 100));
        _assertLevel(2, 100);
        _ring(_record(30, 100, 60, 100));
        _assertLevel(3, 100);
        LibPriceDays.Swing memory s = rec.priceSwing(asset);
        assertEq(s.daysOnRecord, 90);
        assertEq(s.daysFilled, 60);
    }

    /// @dev Calm filled days never make wide own days look calm.
    function test_wideOwnDaysDecideOverCalmFilledOnes() public {
        _ring(_record(1, 3_000, 60, 100));
        _assertLevel(0, 3_000);
        uint256[] memory e = _record(20, 100, 60, 100);
        (e[0], e[1]) = (1_801, 1_701);
        _ring(e);
        _assertLevel(1, 1_700);
    }

    function test_wideFilledDaysDecideOverCalmOwnOnes() public {
        uint256[] memory e = _record(40, 100, 20, 100);
        (e[45], e[46]) = (0x4000 | 3_001, 0x4000 | 2_201);
        _ring(e);
        _assertLevel(0, 2_200);
    }

    /// @dev The fifth widest decides only over 90 days of the platform's own.
    function test_ninetyDaysMeanNinetyOwnDays() public {
        uint256[] memory e = _record(89, 100, 1, 100);
        for (uint256 i; i < 4; ++i) e[i] = 1_301;
        _ring(e);
        _assertLevel(2, 1_300);
        e[89] = 101;
        _ring(e);
        _assertLevel(3, 100);
    }

    /// @dev Over any record, adding filled days never narrows the figure that
    ///      the platform's own days give, and never raises the level above the
    ///      second tier before 30 own days.
    function testFuzz_filledDaysNeverNarrow(uint256 seed, uint8 ownDays, uint8 filledDays) public {
        uint256 own = bound(ownDays, 0, 90);
        uint256 filled = bound(filledDays, 0, 90 - own);
        uint256[] memory e = _record(own, 0, filled, 0);
        uint256[] memory alone = new uint256[](own);
        for (uint256 i; i < e.length; ++i) {
            uint256 x = uint256(keccak256(abi.encode(seed, i)));
            uint256 entry = x % 7 == 0 && i < own ? 0x3FFF : (x >> 8) % 3_000 + 1;
            if (i < own) alone[i] = e[i] = entry;
            else e[i] = 0x4000 | entry;
        }
        _ring(alone);
        LibPriceDays.Swing memory a = rec.priceSwing(asset);
        _ring(e);
        LibPriceDays.Swing memory b = rec.priceSwing(asset);
        assertGe(b.swingBps, a.swingBps, "never narrower");
        assertEq(b.daysFilled, filled);
        if (own < 30) assertLe(b.level, 2);
        else assertLe(b.level, a.level);
    }

    /// @dev A change of the price's source starts the running day again and
    ///      leaves every finished day, filled ones and wide own ones alike.
    function test_aNewSourceLeavesTheFinishedDays() public {
        uint256[] memory e = _record(35, 100, 10, 100);
        for (uint256 i; i < 5; ++i) e[i] = 1_301;
        _ring(e);
        _assertLevel(2, 1_300);
        (uint64 ge, uint64 re) = _version();
        LibTestPriceGuard.setFeedOverride(address(diamond), address(new MockPhasedFeed("AST / USD", 8, 2 * P)), 600, 0);
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSignature("getAssetPriceAt(address,uint64,uint64)", asset, ge, re),
            abi.encode(uint256(P) * 2, uint8(8))
        );
        rec.checkpointHourlyPrices(list);
        _assertLevel(2, 1_300);
        assertEq(rec.priceSwing(asset).daysFilled, 10);
    }

    function _version() internal view returns (uint64 ge, uint64 re) {
        LibVaipakam.PriceDay memory d = rec.getRunningPriceDay(asset);
        return (d.guardEpoch, d.registryEpoch);
    }

    /// @dev Many days of an asset in one block: what one costs.
    function test_costOfFillingADay() public {
        uint80[] memory whole = _whole();
        uint256 g = gasleft();
        rec.fillPriceDay(asset, day, whole, _none());
        g -= gasleft();
        emit log_named_uint("fill a day, one feed, 25 answers", g);
        assertLt(g, 900_000);
    }
}
