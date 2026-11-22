// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {RateReference} from "../src/oracle/reference/RateReference.sol";
import {RateReferenceReads} from "../src/oracle/reference/RateReferenceReads.sol";
import {IRateReference} from "../src/interfaces/IRateReference.sol";
import {MockRateSource} from "../src/oracle/reference/MockRateSource.sol";
import {ConfigureRateReference} from "../script/ConfigureRateReference.s.sol";

/// @notice The testnet rate-reference configuration (#3337): one series per
///         liquid mock asset at the design defaults, opened at once under a
///         zero delay, the standard level list, and a harmless re-run.
contract ConfigureRateReferenceTest is Test, ConfigureRateReference {
    address internal admin = makeAddr("admin");
    RateReference internal rr;
    address[3] internal assets;

    function setUp() public {
        rr = new RateReference(admin, makeAddr("guardian"), makeAddr("diamond"), 0);
        assets[0] = makeAddr("mUSDC");
        assets[1] = makeAddr("mWETH");
        assets[2] = makeAddr("tLIQ");
    }

    function _run(address[SOURCE_COUNT] memory recorded) internal returns (address[SOURCE_COUNT] memory s) {
        vm.startPrank(admin);
        s = configure(rr, admin, assets, recorded);
        vm.stopPrank();
    }

    function _rates(address asset) internal view returns (uint16[] memory caps, uint16[] memory floors) {
        uint32[] memory ids = rr.trackedLevels(asset);
        uint256 nc;
        uint256 nf;
        for (uint256 i; i < ids.length; ++i) {
            IRateReference.Level memory l = rr.levelOf(ids[i]);
            if (l.isCap) ++nc;
            else ++nf;
        }
        caps = new uint16[](nc);
        floors = new uint16[](nf);
        nc = 0;
        nf = 0;
        for (uint256 i; i < ids.length; ++i) {
            IRateReference.Level memory l = rr.levelOf(ids[i]);
            if (l.isCap) caps[nc++] = l.rateBps;
            else floors[nf++] = l.rateBps;
        }
    }

    function test_opensOneSeriesPerAsset_atTheBase() public {
        address[SOURCE_COUNT] memory none;
        address[SOURCE_COUNT] memory s = _run(none);
        uint16[3] memory base = [uint16(500), uint16(250), uint16(800)];
        for (uint256 i; i < 3; ++i) {
            assertTrue(rr.newestSeries(assets[i]) != 0, "series open");
            assertEq(rr.pendingSeries(assets[i]), 0, "nothing pending");
            IRateReference.Status memory st = RateReferenceReads(rr.READS()).status(assets[i]);
            // The median of base-20, base, base+10, base+30 is between the
            // middle two: the reference starts within 10 bps above the base.
            assertGe(st.referenceRate, uint256(base[i]) * 1e14);
            assertLe(st.referenceRate, uint256(base[i] + 10) * 1e14);
            assertFalse(st.stale, "fresh");
        }
        for (uint256 i; i < SOURCE_COUNT; ++i) {
            assertEq(MockRateSource(s[i]).owner(), admin, "the admin sets rates later");
        }
    }

    function test_setsTheStandardLevels() public {
        address[SOURCE_COUNT] memory none;
        _run(none);
        (uint16[] memory caps, uint16[] memory floors) = _rates(assets[0]);
        assertEq(caps.length, 3);
        assertEq(caps[0], 700);
        assertEq(caps[1], 1000);
        assertEq(caps[2], 1500);
        assertEq(floors.length, 2);
        assertEq(floors[0], 300);
        assertEq(floors[1], 50);
        // mWETH at 2.5%: base - 2 is the low floor itself, so only one floor.
        (caps, floors) = _rates(assets[1]);
        assertEq(caps.length, 3);
        assertEq(caps[0], 450);
        assertEq(floors.length, 1);
        assertEq(floors[0], 50);
    }

    function test_rerun_reusesSources_addsNothing() public {
        address[SOURCE_COUNT] memory none;
        address[SOURCE_COUNT] memory s = _run(none);
        uint32 series = rr.seriesCount();
        uint32 levels = rr.levelCount();
        address[SOURCE_COUNT] memory again = _run(s);
        for (uint256 i; i < SOURCE_COUNT; ++i) {
            assertEq(again[i], s[i]);
        }
        assertEq(rr.seriesCount(), series, "no second series");
        assertEq(rr.levelCount(), levels, "no second level list");
    }

    function test_skipsAnAssetTheRigLacks() public {
        assets[2] = address(0);
        address[SOURCE_COUNT] memory none;
        _run(none);
        assertTrue(rr.newestSeries(assets[0]) != 0);
        assertEq(rr.seriesCount(), 2);
    }

    function test_withADelay_proposesOnly() public {
        rr = new RateReference(admin, makeAddr("guardian"), makeAddr("diamond"), 1 days);
        assertEq(rr.delay(), 1 days);
        address[SOURCE_COUNT] memory none;
        _run(none);
        assertEq(rr.newestSeries(assets[0]), 0, "not opened before the delay");
        assertTrue(rr.pendingSeries(assets[0]) != 0, "proposed");
        assertEq(rr.trackedLevels(assets[0]).length, 0, "levels wait for the series");
    }
}
