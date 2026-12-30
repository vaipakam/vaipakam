// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibPriceDays} from "../src/libraries/LibPriceDays.sol";
import {PriceRecordFacet} from "../src/facets/PriceRecordFacet.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {OracleAdminFacet} from "../src/facets/OracleAdminFacet.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {IPriceGuard} from "../src/interfaces/IPriceGuard.sol";
import {PriceGuard} from "../src/oracle/PriceGuard.sol";
import {PriceGuardState} from "../src/oracle/PriceGuardState.sol";
import {RegistryKeys} from "../src/governance/RegistryKeys.sol";
import {MockProtocolRegistry} from "./mocks/MockProtocolRegistry.sol";
import {LibTestPriceGuard} from "./helpers/LibTestPriceGuard.sol";

/**
 * @title  PriceRecordTest
 * @notice The price record ({PriceRecordFacet}): the hour ring the calm test
 *         reads, the running day and its 90 finished days (PRC-664), and the
 *         highest tier they allow a new loan to read (PRC-665, PRM-165..168).
 */
contract PriceRecordTest is SetupTest {
    uint256 internal constant BASE = 1_000 * 1e8;
    /// @dev Hours recorded in an ordinary test day: just enough to count.
    uint256 internal constant ENOUGH = 20;

    PriceRecordFacet internal rec;
    address internal asset;
    address[] internal list;
    /// @dev The first test day; `setUp` leaves the clock at its start.
    uint256 internal day0;

    function setUp() public {
        setupHelper();
        rec = PriceRecordFacet(address(diamond));
        asset = mockCollateralERC20;
        list.push(asset);
        day0 = vm.getBlockTimestamp() / 1 days + 400;
        vm.warp(day0 * 1 days);
        _price(BASE);
    }

    // ─── Helpers ──────────────────────────────────────────────────────────

    function _price(uint256 price8) internal {
        mockOraclePrice(asset, price8, 8);
    }

    function _write() internal {
        rec.checkpointHourlyPrices(list);
    }

    /// @dev Record in each hour of day `d` whose bit is set in `mask`, the
    ///      second recorded one at a price `swingBps` under the base, and
    ///      leave the clock at the start of the next day.
    function _day(uint256 d, uint256 mask, uint256 swingBps) internal {
        uint256 seen;
        for (uint256 h; h < 24; ++h) {
            if ((mask >> h) & 1 == 0) continue;
            vm.warp(d * 1 days + h * 1 hours + 7 minutes);
            if (++seen == 2 && swingBps != 0) {
                _price(BASE * (10_000 - swingBps) / 10_000);
                _write();
                _price(BASE);
            } else {
                _write();
            }
        }
        vm.warp((d + 1) * 1 days);
    }

    function _first(uint256 hours_) internal pure returns (uint256) {
        return (1 << hours_) - 1;
    }

    /// @dev `n` whole days from `d`, each with a swing of `swingBps`.
    function _days(uint256 d, uint256 n, uint256 swingBps) internal returns (uint256) {
        for (uint256 i; i < n; ++i) _day(d + i, _first(ENOUGH), swingBps);
        return d + n;
    }

    function _swing() internal view returns (LibPriceDays.Swing memory) {
        return rec.priceSwing(asset);
    }

    function _assertSwing(uint256 level, uint256 swingBps, uint256 onRecord, uint256 missing) internal view {
        LibPriceDays.Swing memory s = _swing();
        assertEq(s.daysOnRecord, onRecord, "days on record");
        assertEq(s.daysMissing, missing, "days missing");
        assertEq(s.swingBps, swingBps, "deciding swing");
        assertEq(s.level, level, "level");
    }

    function _guard() internal view returns (address) {
        return LibTestPriceGuard.guardOf(address(diamond));
    }

    function _outage(uint256 fromHour, uint256 toHour, uint256 secs) internal {
        vm.mockCall(
            _guard(),
            abi.encodeWithSelector(
                IPriceGuard.sequencerOutageBetween.selector,
                day0 * 1 days + fromHour * 1 hours,
                day0 * 1 days + toHour * 1 hours
            ),
            abi.encode(secs)
        );
    }

    /// @dev Move the guard to a newer settings version; `priceThen8` is what
    ///      the version before still answers now.
    function _newVersion(uint256 priceThen8) internal {
        PriceGuard g = PriceGuard(_guard());
        (uint64 ge, uint64 re) = g.priceVersion();
        LibTestPriceGuard.set(
            address(diamond),
            PriceGuardState.Kind.FeedMaxStaleness,
            bytes32(uint256(uint160(mockERC20))),
            bytes32(uint256(600))
        );
        (uint64 geNow, uint64 reNow) = g.priceVersion();
        assertTrue(geNow != ge || reNow != re, "the version moved");
        vm.mockCall(
            address(g),
            abi.encodeWithSelector(IPriceGuard.getAssetPriceAt.selector, asset, ge, re),
            abi.encode(priceThen8, uint8(8))
        );
    }

    // ─── The hours ────────────────────────────────────────────────────────

    function test_theHoursFirstCallerSetsItsCheckpoint() public {
        uint256 hour = vm.getBlockTimestamp() / 1 hours;
        _write();
        _price(BASE * 12 / 10);
        _write();
        _price(BASE * 9 / 10);
        _write();
        assertEq(rec.getHourlyPriceCheckpoint(asset, hour), 1_000e18, "the first price stays");

        LibVaipakam.PriceDay memory d = rec.getRunningPriceDay(asset);
        assertEq(d.low, 900e18, "a later price widens the day down");
        assertEq(d.high, 1_200e18, "and up");
        assertEq(d.last, 900e18);
        assertEq(d.day, day0);
        assertEq(d.hoursSeen, 1, "one hour, however many callers");
    }

    /// @dev A caller cannot narrow what an earlier one widened.
    function test_aLaterPriceInsideTheRangeChangesNothing() public {
        _price(BASE * 9 / 10);
        _write();
        _price(BASE);
        _write();
        _price(BASE * 95 / 100);
        vm.recordLogs();
        _write();
        assertEq(vm.getRecordedLogs().length, 0);
        LibVaipakam.PriceDay memory d = rec.getRunningPriceDay(asset);
        assertEq(d.low, 900e18);
        assertEq(d.high, 1_000e18);
    }

    function test_onlyTheLastFourHoursAreKept() public {
        uint256 hour = vm.getBlockTimestamp() / 1 hours;
        for (uint256 i; i < 5; ++i) {
            vm.warp((hour + i) * 1 hours);
            _price(BASE + i * 1e8);
            _write();
        }
        assertEq(rec.getHourlyPriceCheckpoint(asset, hour), 0, "overwritten");
        (address g,,) = rec.getHourlyPriceCheckpointVersion(asset, hour);
        assertEq(g, address(0));
        for (uint256 i = 1; i < 5; ++i) {
            assertEq(rec.getHourlyPriceCheckpoint(asset, hour + i), (1_000 + i) * 1e18);
        }
        assertEq(rec.getHourlyPriceCheckpoint(asset, hour + 5), 0, "an hour to come reads none");
    }

    function test_anUnreadablePriceLeavesTheHourOpen() public {
        uint256 hour = vm.getBlockTimestamp() / 1 hours;
        vm.mockCallRevert(
            _guard(),
            abi.encodeWithSelector(OracleFacet.getAssetPrice.selector, asset),
            abi.encodeWithSelector(IPriceGuard.NoPriceFeed.selector)
        );
        address[] memory two = new address[](2);
        (two[0], two[1]) = (asset, mockERC20);
        mockOraclePrice(mockERC20, 7 * 1e8, 8);
        rec.checkpointHourlyPrices(two);
        assertEq(rec.getHourlyPriceCheckpoint(asset, hour), 0);
        assertEq(rec.getRunningPriceDay(asset).day, 0);
        assertEq(rec.getHourlyPriceCheckpoint(mockERC20, hour), 7e18, "the rest of the list is recorded");
        vm.clearMockedCalls();
        _price(BASE);
        _write();
        assertEq(rec.getHourlyPriceCheckpoint(asset, hour), 1_000e18, "a later caller records it");
    }

    // ─── A day ────────────────────────────────────────────────────────────

    /// @dev A day starts at the last price before it, so a jump at midnight
    ///      is in the day it lands on.
    function test_aDayIncludesTheLastPriceBeforeIt() public {
        _days(day0, 1, 0);
        _price(BASE * 8 / 10);
        for (uint256 h; h < ENOUGH; ++h) {
            vm.warp((day0 + 1) * 1 days + h * 1 hours);
            _write();
        }
        LibVaipakam.PriceDay memory d = rec.getRunningPriceDay(asset);
        assertEq(d.high, 1_000e18);
        assertEq(d.low, 800e18);
        vm.warp((day0 + 2) * 1 days);
        PriceRecordFacet.FinishedDay[] memory f = rec.getFinishedPriceDays(asset);
        assertEq(f.length, 2);
        assertEq(f[1].swingBps, 2_000);
    }

    function test_theNextPriceClosesTheDayAndStatesIt() public {
        _day(day0, _first(ENOUGH), 1_000);
        vm.expectEmit(true, true, false, true, address(diamond));
        emit PriceRecordFacet.PriceDayFinished(asset, day0, 900e18, 1_000e18, 1_000e18, ENOUGH, 0, 1_000, false);
        _write();
    }

    /// @dev The reads close a day by the same rule, before anyone writes.
    function test_readsAreTheSameBeforeAndAfterTheWrite() public {
        _day(day0, _first(ENOUGH), 700);
        _day(day0 + 1, _first(3), 300);
        vm.warp((day0 + 5) * 1 days);
        bytes memory swingBefore = abi.encode(rec.priceSwing(asset));
        PriceRecordFacet.FinishedDay[] memory f = rec.getFinishedPriceDays(asset);
        assertEq(f.length, 5);
        assertEq(f[0].day, day0);
        assertEq(f[0].swingBps, 700);
        assertFalse(f[0].missing);
        for (uint256 i = 1; i < 5; ++i) {
            assertEq(f[i].day, day0 + i);
            assertTrue(f[i].missing, "too few hours, or nobody recorded");
            assertEq(f[i].swingBps, 0, "a missing day states no swing");
        }
        vm.expectEmit(true, true, false, true, address(diamond));
        emit PriceRecordFacet.PriceDaysMissing(asset, day0 + 2, day0 + 4);
        _write();
        assertEq(abi.encode(rec.getFinishedPriceDays(asset)), abi.encode(f));
        assertEq(abi.encode(rec.priceSwing(asset)), swingBefore);
    }

    function test_nineteenHoursAreTooFew() public {
        _day(day0, _first(19), 0);
        assertTrue(rec.getFinishedPriceDays(asset)[0].missing);
        _day(day0 + 1, _first(20) << 4, 0);
        assertFalse(rec.getFinishedPriceDays(asset)[1].missing);
    }

    function test_theSwingRoundsUp() public {
        _write();
        _price(BASE - 1); // one part in 10^11
        for (uint256 h = 1; h < ENOUGH; ++h) {
            vm.warp(day0 * 1 days + h * 1 hours);
            _write();
        }
        vm.warp((day0 + 1) * 1 days);
        assertEq(rec.getFinishedPriceDays(asset)[0].swingBps, 1);
    }

    /// @dev Longer than one whole turn of the ring: nothing old shows.
    function test_aLongSilenceIsAllMissing() public {
        _days(day0, 3, 2_500);
        vm.warp((day0 + 500) * 1 days);
        _assertSwing(1, 2_000, 90, 90);
        _write();
        _assertSwing(1, 2_000, 90, 90);
    }

    // ─── A recorded outage ────────────────────────────────────────────────

    function test_anOutageIsNotHeldAgainstTheDay() public {
        _outage(12, 24, 8 hours);
        _day(day0, _first(12), 400);
        PriceRecordFacet.FinishedDay[] memory f = rec.getFinishedPriceDays(asset);
        assertFalse(f[0].missing);
        assertEq(f[0].swingBps, 400);
        vm.expectEmit(true, true, false, true, address(diamond));
        emit PriceRecordFacet.PriceDayFinished(asset, day0, 960e18, 1_000e18, 1_000e18, 12, 8, 400, false);
        _write();
    }

    function test_onlyWholeOutageHoursCount() public {
        _outage(12, 24, 8 hours - 1);
        _day(day0, _first(12), 0);
        assertTrue(rec.getFinishedPriceDays(asset)[0].missing);
    }

    /// @dev Each unbroken run of missing hours is asked about by itself, so
    ///      half hours of two runs never add up to one.
    function test_outageRunsDoNotAddUp() public {
        // 19 hours: all but 2, 5, 8, 11 and 14.
        uint256 mask = _first(24) & ~uint256((1 << 2) | (1 << 5) | (1 << 8) | (1 << 11) | (1 << 14));
        _outage(2, 3, 30 minutes);
        _outage(5, 6, 30 minutes);
        _outage(8, 9, 0);
        _outage(11, 12, 0);
        _outage(14, 15, 0);
        _day(day0, mask, 0);
        assertTrue(rec.getFinishedPriceDays(asset)[0].missing);
        _outage(5, 6, 1 hours);
        assertFalse(rec.getFinishedPriceDays(asset)[0].missing);
    }

    /// @dev Two days on, the guard may no longer be able to vouch for the
    ///      outage, so the day gets no credit from it.
    function test_anOutageIsCreditedOnlyTheDayAfter() public {
        _outage(12, 24, 12 hours);
        _day(day0, _first(12), 0);
        vm.warp((day0 + 2) * 1 days);
        assertTrue(rec.getFinishedPriceDays(asset)[0].missing);
    }

    // ─── A change of source ───────────────────────────────────────────────

    function test_aSettingsChangeWithTheSamePriceIsTheSameSource() public {
        _day(day0, _first(2), 1_000);
        vm.warp(day0 * 1 days + 3 hours);
        _newVersion(BASE);
        _write();
        LibVaipakam.PriceDay memory d = rec.getRunningPriceDay(asset);
        assertEq(d.low, 900e18, "the day goes on");
        assertEq(d.hoursSeen, 11, "hours 0, 1 and 3");
        (uint64 ge,) = PriceGuard(_guard()).priceVersion();
        assertEq(d.guardEpoch, ge, "at the newest version");
    }

    function test_aSettingsChangeWithAnotherPriceStartsTheDayAgain() public {
        _day(day0, _first(ENOUGH), 1_500);
        _day(day0 + 1, _first(2), 1_000);
        vm.warp((day0 + 1) * 1 days + 3 hours);
        _newVersion(BASE);
        _price(BASE / 2);
        PriceGuard g = PriceGuard(_guard());
        (uint64 ge, uint64 re) = g.priceVersion();
        vm.expectEmit(true, true, false, true, address(diamond));
        emit PriceRecordFacet.PriceDayRestarted(asset, day0 + 1, 500e18, address(g), ge, re);
        _write();
        LibVaipakam.PriceDay memory d = rec.getRunningPriceDay(asset);
        assertEq(d.low, 500e18);
        assertEq(d.high, 500e18, "the old source's prices are out");
        assertEq(d.hoursSeen, 1 << 3, "and its hours");
        PriceRecordFacet.FinishedDay[] memory f = rec.getFinishedPriceDays(asset);
        assertEq(f.length, 1);
        assertEq(f[0].swingBps, 1_500, "a finished day stays as it is");
    }

    function test_aNewGuardStartsTheDayAgain() public {
        _write();
        PriceGuard next = LibTestPriceGuard.deployGuard(address(this));
        MockProtocolRegistry(OracleAdminFacet(address(diamond)).getProtocolRegistry()).setPointer(
            RegistryKeys.PRICE_GUARD, address(next)
        );
        _price(BASE * 11 / 10);
        vm.warp(day0 * 1 days + 1 hours);
        _write();
        LibVaipakam.PriceDay memory d = rec.getRunningPriceDay(asset);
        assertEq(d.guard, address(next));
        assertEq(d.low, 1_100e18);
        assertEq(d.hoursSeen, 2);
    }

    /// @dev Across midnight: the finished day keeps its figures, and the new
    ///      one does not start at the old source's last price.
    function test_aNewSourceOnANewDayDoesNotReadTheOldPrice() public {
        _day(day0, _first(ENOUGH), 600);
        _newVersion(BASE);
        _price(BASE * 2);
        _write();
        LibVaipakam.PriceDay memory d = rec.getRunningPriceDay(asset);
        assertEq(d.low, 2_000e18);
        assertEq(d.high, 2_000e18);
        _assertSwing(1, 600, 1, 0);
    }

    // ─── The level ────────────────────────────────────────────────────────

    function test_noRecordIsTheFirstTier() public view {
        _assertSwing(1, 0, 0, 0);
    }

    /// @dev Under 30 days: at most the first tier, and none once the second
    ///      widest measured day (the widest, if it is the only one) is over
    ///      the third step.
    function test_underThirtyDays() public {
        uint256 d = _days(day0, 1, 2_001);
        _assertSwing(0, 2_001, 1, 0);
        d = _days(d, 1, 100);
        _assertSwing(1, 100, 2, 0);
        d = _days(d, 1, 2_100);
        _assertSwing(0, 2_001, 3, 0);
        d = _days(d, 26, 0);
        _assertSwing(0, 2_001, 29, 0);
    }

    function test_atThirtyDaysTheSecondWidestDecides() public {
        uint256 d = _days(day0, 29, 50);
        _assertSwing(1, 50, 29, 0);
        d = _days(d, 1, 2_500);
        _assertSwing(3, 50, 30, 0);
        d = _days(d, 1, 1_000);
        _assertSwing(3, 1_000, 31, 0);
        d = _days(d, 1, 1_001);
        _assertSwing(2, 1_001, 32, 0);
        d = _days(d, 1, 1_500);
        _assertSwing(2, 1_500, 33, 0);
        d = _days(d, 1, 1_501);
        _assertSwing(1, 1_501, 34, 0);
        d = _days(d, 1, 2_000);
        _assertSwing(1, 2_000, 35, 0);
        d = _days(d, 1, 2_001);
        _assertSwing(0, 2_001, 36, 0);
    }

    /// @dev A missing day counts toward the 30, at the third step.
    function test_missingDaysCountAtTheThirdStep() public {
        uint256 d = _days(day0, 14, 50);
        d += 1;
        d = _days(d, 14, 50);
        vm.warp(d * 1 days);
        _assertSwing(1, 50, 29, 1);
        d = _days(d, 1, 50);
        _assertSwing(3, 50, 30, 1);
        d += 1;
        vm.warp(d * 1 days);
        _assertSwing(1, 2_000, 31, 2);
    }

    /// @dev With all 90 on record the fifth widest decides, and a day older
    ///      than that counts no longer.
    function test_atNinetyDaysTheFifthWidestDecides() public {
        uint256 d = _days(day0, 5, 2_400);
        d = _days(d, 84, 80);
        _assertSwing(0, 2_400, 89, 0);
        d = _days(d, 1, 80);
        _assertSwing(0, 2_400, 90, 0);
        d = _days(d, 1, 80);
        _assertSwing(3, 80, 90, 0);
        d = _days(d, 1, 1_200);
        _assertSwing(3, 80, 90, 0);
        d = _days(d, 10, 80);
        _assertSwing(3, 80, 90, 0);
    }

    /// @dev The packed record against a plain list of days, over any mix of
    ///      whole, short and empty days, past the ring's turn.
    /// forge-config: default.fuzz.runs = 12
    function testFuzz_theRecordAgainstAPlainList(uint256 seed) public {
        uint256 n = 95 + (seed % 12);
        uint256[] memory swings = new uint256[](n);
        bool[] memory missing = new bool[](n);
        for (uint256 i; i < n; ++i) {
            uint256 r = uint256(keccak256(abi.encode(seed, i)));
            uint256 kind = i == 0 ? 0 : r % 8;
            swings[i] = (r >> 8) % 2_500;
            if (kind == 1) {
                missing[i] = true;
                vm.warp((day0 + i + 1) * 1 days);
            } else {
                missing[i] = kind == 2;
                _day(day0 + i, _first(kind == 2 ? 5 : ENOUGH), swings[i]);
            }
        }
        PriceRecordFacet.FinishedDay[] memory f = rec.getFinishedPriceDays(asset);
        assertEq(f.length, 90);
        for (uint256 i; i < 90; ++i) {
            uint256 at = n - 90 + i;
            assertEq(f[i].day, day0 + at);
            assertEq(f[i].missing, missing[at]);
            assertEq(f[i].swingBps, missing[at] ? 0 : swings[at]);
            for (uint256 j; j < i; ++j) {
                // Widest first, by plain exchange, over the same 90 days.
                uint256 x = n - 90 + j;
                uint256 wx = missing[x] ? 2_000 : swings[x];
                uint256 wa = missing[at] ? 2_000 : swings[at];
                if (wa > wx) {
                    (swings[x], swings[at]) = (swings[at], swings[x]);
                    (missing[x], missing[at]) = (missing[at], missing[x]);
                }
            }
        }
        uint256 fifth = missing[n - 86] ? 2_000 : swings[n - 86];
        assertEq(_swing().swingBps, fifth);
        assertEq(_swing().level, fifth <= 1_000 ? 3 : fifth <= 1_500 ? 2 : fifth <= 2_000 ? 1 : 0);
    }

    // ─── The steps ────────────────────────────────────────────────────────

    function test_theStepsAreGovernancesWithinBounds() public {
        LibVaipakam.PriceSwingSteps memory c = rec.getPriceSwingSteps();
        assertEq(c.step1Bps, 1_000);
        assertEq(c.step2Bps, 1_500);
        assertEq(c.step3Bps, 2_000);

        vm.expectEmit(address(diamond));
        emit PriceRecordFacet.PriceSwingStepsSet(500, 1_500, 2_500);
        rec.setPriceSwingSteps(500, 0, 2_500);

        _refused("priceSwingStep1Bps", 499, 500, 499, 0, 0);
        _refused("priceSwingStep2Bps", 1_500, 1_501, 1_500, 0, 0);
        _refused("priceSwingStep3Bps", 1_500, 1_501, 0, 0, 1_500);
        _refused("priceSwingStep3Bps", 2_501, 1_501, 0, 0, 2_501);
        c = rec.getPriceSwingSteps();
        assertEq(c.step1Bps, 500, "a refused change writes nothing");
        assertEq(c.step3Bps, 2_500);
    }

    function _refused(bytes32 name, uint256 value, uint256 lo, uint16 a, uint16 b, uint16 c) internal {
        vm.expectRevert(
            abi.encodeWithSelector(IVaipakamErrors.ParameterOutOfRange.selector, name, value, lo, uint256(2_500))
        );
        rec.setPriceSwingSteps(a, b, c);
    }

    function test_onlyAnAdminSetsTheSteps() public {
        vm.prank(borrower);
        vm.expectPartialRevert(IAccessControl.AccessControlUnauthorizedAccount.selector);
        rec.setPriceSwingSteps(600, 0, 0);
    }

    function test_theStepsInForceDecide() public {
        _days(day0, 30, 1_200);
        assertEq(_swing().level, 2);
        rec.setPriceSwingSteps(1_200, 0, 0);
        assertEq(_swing().level, 3);
    }

    // ─── Cost ─────────────────────────────────────────────────────────────

    /// @dev What one hour of one asset costs once its rows exist, and what a
    ///      read of its level costs.
    function test_costOfAnOrdinaryHour() public {
        _days(day0, 2, 100);
        uint256 t = vm.getBlockTimestamp();
        _write();
        vm.warp(t + 1 hours);
        vm.cool(address(diamond));
        uint256 g = gasleft();
        _write();
        emit log_named_uint("one ordinary hour", g - gasleft());
        vm.warp(t + 1 days);
        vm.cool(address(diamond));
        g = gasleft();
        _write();
        emit log_named_uint("first price of a day", g - gasleft());
        vm.cool(address(diamond));
        g = gasleft();
        rec.priceSwing(asset);
        emit log_named_uint("reading the level", g - gasleft());
    }
}
