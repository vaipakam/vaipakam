// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {LaunchGrace} from "../../script/lib/LaunchGrace.sol";
import {LaunchSettings} from "../../script/lib/LaunchSettings.sol";
import {ArtifactDeploy} from "../../script/lib/ArtifactDeploy.sol";
import {ConfigFacet} from "../../src/facets/ConfigFacet.sol";
import {LibVaipakam} from "../../src/libraries/LibVaipakam.sol";
import {LibGraceSchedule} from "../../src/libraries/LibGraceSchedule.sol";

/// @dev The two grace reads {LaunchGrace} makes, answered by the protocol's
///      own rule ({LibGraceSchedule}) over rows a test writes, so the
///      comparison runs against the real lookup.
contract LaunchGraceStubDiamond {
    bool public readable = true;

    function setRows(uint256[] memory maxDays, uint256[] memory graceSeconds) external {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        s.graceScheduleCurrent = 1;
        LibVaipakam.GraceBucket[] storage b = s.graceSchedules[1];
        while (b.length != 0) b.pop();
        for (uint256 i; i < maxDays.length; ++i) {
            b.push(LibVaipakam.GraceBucket({maxDurationDays: maxDays[i], graceSeconds: graceSeconds[i]}));
        }
    }

    function setReadable(bool r) external {
        readable = r;
    }

    function getGraceBuckets() external view returns (LibVaipakam.GraceBucket[] memory) {
        require(readable, "FunctionDoesNotExist");
        uint32 number = LibGraceSchedule.current();
        return number == 0 ? new LibVaipakam.GraceBucket[](0) : LibGraceSchedule.rows(number);
    }

    function getEffectiveGraceSeconds(uint256 durationDays) external view returns (uint256) {
        return LibGraceSchedule.period(durationDays, LibGraceSchedule.current());
    }
}

/// @dev External wrapper so a library revert is a call revert.
contract LaunchGraceSettingsHarness {
    function graceSchedule(string memory json, bool production)
        external
        view
        returns (uint256[] memory, uint256[] memory)
    {
        return LaunchSettings.graceSchedule(json, production);
    }
}

/**
 * @title LaunchGraceTest
 * @notice The launch check's grace schedule comparison (#4423, owner decision
 *         2026-12-13: loans under 7 days get 6 hours of grace). The expected
 *         rows come from the committed launch settings for both classes; a
 *         network on the compiled 1-hour default, or with any row changed,
 *         differs; an unreadable schedule is unknown.
 */
contract LaunchGraceTest is Test {
    LaunchGraceStubDiamond internal d;
    LaunchGraceSettingsHarness internal h;
    uint256[] internal maxDays;
    uint256[] internal graceSeconds;

    function setUp() public {
        d = new LaunchGraceStubDiamond();
        h = new LaunchGraceSettingsHarness();
        (maxDays, graceSeconds) = h.graceSchedule(LaunchSettings.load(), true);
    }

    // ── The settings file ───────────────────────────────────────────────

    function test_Settings_SixHoursUnderSevenDaysOnBothClasses() public view {
        string memory json = LaunchSettings.load();
        for (uint256 c; c < 2; ++c) {
            (uint256[] memory dd, uint256[] memory gs) = h.graceSchedule(json, c == 0);
            assertEq(dd.length, 6);
            assertEq(dd[0], 7);
            assertEq(gs[0], 6 hours, "under 7 days: 6 hours");
            // The longer rows keep the compiled defaults.
            assertEq(dd[1], 30);
            assertEq(gs[1], 1 days);
            assertEq(dd[2], 90);
            assertEq(gs[2], 3 days);
            assertEq(dd[3], 180);
            assertEq(gs[3], 1 weeks);
            assertEq(dd[4], 365);
            assertEq(gs[4], 2 weeks);
            assertEq(dd[5], 0);
            assertEq(gs[5], 30 days);
        }
    }

    /// @dev Every expected row is one `setGraceBuckets` accepts.
    function test_Settings_RowsWithinTheSettersSlotBounds() public view {
        for (uint256 i; i < maxDays.length; ++i) {
            (uint256 minD, uint256 maxD, uint256 minG, uint256 maxG) = LibVaipakam.graceSlotBounds(i);
            assertGe(maxDays[i], minD);
            assertLe(maxDays[i], maxD);
            assertGe(graceSeconds[i], minG);
            assertLe(graceSeconds[i], maxG);
        }
    }

    function test_Settings_RefusesAMalformedSchedule() public {
        string memory five = '{"schema":1,"settings":[{"id":"grace-schedule","expected":{"mainnet":'
            '{"maxDurationDays":[7,30,90,180,0],"graceSeconds":[21600,86400,259200,604800,2592000]}}}]}';
        vm.expectRevert("LaunchSettings: grace-schedule does not have six rows");
        h.graceSchedule(five, true);
        string memory noCatchAll = '{"schema":1,"settings":[{"id":"grace-schedule","expected":{"mainnet":'
            '{"maxDurationDays":[7,30,90,180,365,400],"graceSeconds":[21600,86400,259200,604800,1209600,2592000]}}}]}';
        vm.expectRevert("LaunchSettings: grace-schedule's last row is not the catch-all");
        h.graceSchedule(noCatchAll, true);
        vm.expectRevert("LaunchSettings: grace-schedule has no expected value for this class");
        h.graceSchedule(five, false);
    }

    // ── The comparison ──────────────────────────────────────────────────

    function test_Check_TheSixRowsHold() public {
        d.setRows(maxDays, graceSeconds);
        (LaunchGrace.Outcome o, string memory text) = LaunchGrace.check(address(d), maxDays, graceSeconds);
        assertEq(uint8(o), uint8(LaunchGrace.Outcome.Holds));
        assertEq(text, "grace 1d 21600s, 6d 21600s, 7d 86400s; 6 rows, 0 differ");
    }

    /// @dev A network still on the compiled defaults: no rows, 1 hour under
    ///      7 days. The real ConfigFacet, unconfigured, is that network.
    function test_Check_CompiledDefaultDiffers() public {
        address facet = ArtifactDeploy.deploy(type(ConfigFacet).name);
        assertEq(ConfigFacet(facet).getEffectiveGraceSeconds(1), 1 hours);
        (LaunchGrace.Outcome o, string memory text) = LaunchGrace.check(facet, maxDays, graceSeconds);
        assertEq(uint8(o), uint8(LaunchGrace.Outcome.Differs));
        assertEq(text, "grace 1d 3600s, 6d 3600s, 7d 86400s; 0 rows, 6 differ");
    }

    /// @dev A 1-day or 6-day loan whose grace is not 6 hours differs, even
    ///      when only that row changed.
    function test_Check_UnderSevenDaysNotSixHoursDiffers() public {
        uint256[] memory gs = graceSeconds;
        uint256[] memory other = new uint256[](6);
        for (uint256 i; i < 6; ++i) {
            other[i] = gs[i];
        }
        other[0] = 1 days;
        d.setRows(maxDays, other);
        (LaunchGrace.Outcome o, string memory text) = LaunchGrace.check(address(d), maxDays, graceSeconds);
        assertEq(uint8(o), uint8(LaunchGrace.Outcome.Differs));
        assertEq(text, "grace 1d 86400s, 6d 86400s, 7d 86400s; 6 rows, 1 differ");
    }

    /// @dev A changed longer row differs too, though the probed lengths agree.
    function test_Check_ALongerRowChangedDiffers() public {
        uint256[] memory other = new uint256[](6);
        for (uint256 i; i < 6; ++i) {
            other[i] = graceSeconds[i];
        }
        other[4] = 3 weeks;
        d.setRows(maxDays, other);
        (LaunchGrace.Outcome o,) = LaunchGrace.check(address(d), maxDays, graceSeconds);
        assertEq(uint8(o), uint8(LaunchGrace.Outcome.Differs));
    }

    /// @dev A schedule that cannot be read is unknown, never a pass.
    function test_Check_UnreadableIsUnknown() public {
        d.setRows(maxDays, graceSeconds);
        d.setReadable(false);
        (LaunchGrace.Outcome o, string memory text) = LaunchGrace.check(address(d), maxDays, graceSeconds);
        assertEq(uint8(o), uint8(LaunchGrace.Outcome.Unknown));
        assertEq(text, "the grace rows are unreadable");
        (o,) = LaunchGrace.check(address(0xdead), maxDays, graceSeconds);
        assertEq(uint8(o), uint8(LaunchGrace.Outcome.Unknown));
    }

    function test_ExpectedFor_FollowsTheContractsRule() public view {
        uint256[9] memory lengths = [uint256(0), 1, 6, 7, 29, 30, 364, 365, 1000];
        for (uint256 i; i < lengths.length; ++i) {
            assertEq(LaunchGrace.expectedFor(maxDays, graceSeconds, lengths[i]), _rule(lengths[i]));
        }
    }

    function _rule(uint256 days_) private view returns (uint256) {
        for (uint256 i; i < maxDays.length; ++i) {
            if (maxDays[i] == 0 || days_ < maxDays[i]) return graceSeconds[i];
        }
        return 0;
    }
}
