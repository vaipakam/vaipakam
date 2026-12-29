// test/AssetAutoPauseTest.t.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {VaipakamDiamond} from "../src/VaipakamDiamond.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {DiamondCutFacet} from "../src/facets/DiamondCutFacet.sol";
import {AccessControlFacet} from "../src/facets/AccessControlFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibAccessControl} from "../src/libraries/LibAccessControl.sol";
import {LibAssetPause} from "../src/libraries/LibAssetPause.sol";
import {LibPausable} from "../src/libraries/LibPausable.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {HelperTest} from "./HelperTest.sol";
import {ArtifactDeploy} from "../script/lib/ArtifactDeploy.sol";

/// @title AssetAutoPauseTest
/// @notice #4498 — the watcher's timed pause of one asset: WATCHER_ROLE only,
///         names a listed signal, ends by itself, is lifted early by the
///         holders of the unpause and never by the watcher, and is bounded by
///         a per-period ceiling and a cooldown per asset. It stands beside
///         governance's own pause and moves the asset's pause count, so a lift
///         waiting on an older count no longer runs. That a window blocks
///         creation is in PerAssetPauseTest.
contract AssetAutoPauseTest is Test {
    AdminFacet internal admin;
    AccessControlFacet internal roles;
    address internal diamond;
    address internal assetA = address(0xAAA1);
    address internal watcher = address(0x7A7C);

    LibVaipakam.AssetPauseSignal internal constant PRICES = LibVaipakam.AssetPauseSignal.PricesDisagree;
    LibVaipakam.AssetPauseSignal internal constant RUSH = LibVaipakam.AssetPauseSignal.WithdrawalsTooFast;
    LibVaipakam.AssetPauseGround internal constant HOSTILE = LibVaipakam.AssetPauseGround.HostileTokenCode;
    string internal constant WHY = "1: gap 700 bps, block 100";
    bytes32 internal constant LIFT = keccak256("lift notice");

    function setUp() public {
        vm.warp(1_800_000_000);
        diamond = address(
            new VaipakamDiamond(address(this), ArtifactDeploy.deploy(type(DiamondCutFacet).name))
        );
        HelperTest helper = new HelperTest();
        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](3);
        cuts[0] = _cut(ArtifactDeploy.deploy(type(AccessControlFacet).name), helper.getAccessControlFacetSelectors());
        cuts[1] = _cut(ArtifactDeploy.deploy(type(AdminFacet).name), helper.getAdminFacetSelectors());
        bytes4[] memory configSel = new bytes4[](1);
        configSel[0] = ConfigFacet.setAutoPauseDurationSeconds.selector;
        cuts[2] = _cut(ArtifactDeploy.deploy(type(ConfigFacet).name), configSel);
        IDiamondCut(diamond).diamondCut(cuts, address(0), "");
        roles = AccessControlFacet(diamond);
        roles.initializeAccessControl();
        admin = AdminFacet(diamond);
        admin.unpause();
        roles.grantRole(LibAccessControl.WATCHER_ROLE, watcher);
    }

    function _cut(address facet, bytes4[] memory selectors) internal pure returns (IDiamondCut.FacetCut memory) {
        return IDiamondCut.FacetCut(facet, IDiamondCut.FacetCutAction.Add, selectors);
    }

    function _window(address asset) internal {
        vm.prank(watcher);
        admin.autoPauseAsset(asset, PRICES, WHY);
    }

    function _rush(address asset) internal {
        vm.prank(watcher);
        admin.autoPauseAsset(asset, RUSH, WHY);
    }

    function _until(address asset) internal view returns (uint64) {
        return admin.getAssetPause(asset).windowUntil;
    }

    function _expectNoRole(address who, bytes32 role) internal {
        vm.expectRevert(
            abi.encodeWithSelector(LibAccessControl.AccessControlUnauthorizedAccount.selector, who, role)
        );
    }

    function test_onlyTheWatcherOpensAWindow() public {
        address pauser = address(0xBABE);
        roles.grantRole(LibAccessControl.PAUSER_ROLE, pauser);
        vm.prank(pauser);
        _expectNoRole(pauser, LibAccessControl.WATCHER_ROLE);
        admin.autoPauseAsset(assetA, PRICES, WHY);
    }

    function test_theWatcherNeitherPausesForGoodNorLifts() public {
        _window(assetA);
        vm.prank(watcher);
        _expectNoRole(watcher, LibAccessControl.UNPAUSER_ROLE);
        admin.unpauseAsset(assetA, LIFT);
        vm.prank(watcher);
        _expectNoRole(watcher, LibAccessControl.PAUSER_ROLE);
        admin.pauseAsset(assetA, HOSTILE, bytes32(0));
    }

    function test_refusesAZeroAssetNoSignalAndABadReason() public {
        vm.startPrank(watcher);
        vm.expectRevert(IVaipakamErrors.InvalidAddress.selector);
        admin.autoPauseAsset(address(0), PRICES, WHY);
        vm.expectRevert(LibAssetPause.AssetPauseSignalMissing.selector);
        admin.autoPauseAsset(assetA, LibVaipakam.AssetPauseSignal.None, WHY);
        vm.expectRevert(abi.encodeWithSelector(LibAssetPause.AssetPauseReasonLength.selector, 0, 160));
        admin.autoPauseAsset(assetA, PRICES, "");
        vm.expectRevert(abi.encodeWithSelector(LibAssetPause.AssetPauseReasonLength.selector, 161, 160));
        admin.autoPauseAsset(assetA, PRICES, string(new bytes(161)));
        admin.autoPauseAsset(assetA, PRICES, string(new bytes(160)));
        vm.stopPrank();
        assertTrue(admin.isAssetPaused(assetA));
    }

    function test_statesItsSignalEndCountAndReason() public {
        uint64 until = uint64(vm.getBlockTimestamp() + LibVaipakam.AUTO_PAUSE_DURATION_DEFAULT);
        vm.expectEmit(true, true, false, true, diamond);
        emit LibAssetPause.AssetAutoPaused(watcher, assetA, RUSH, until, 1, WHY);
        vm.prank(watcher);
        admin.autoPauseAsset(assetA, RUSH, WHY);
        LibVaipakam.AssetPauseView memory v = admin.getAssetPause(assetA);
        assertFalse(v.standing);
        assertEq(uint8(v.ground), 0);
        assertEq(uint8(v.signal), uint8(RUSH));
        assertEq(v.windowUntil, until);
        assertEq(v.count, 1);
        assertFalse(admin.isAssetPaused(address(0xCCC1)));
    }

    function test_endsByItself() public {
        _window(assetA);
        uint64 until = _until(assetA);
        vm.warp(until - 1);
        assertTrue(admin.isAssetPaused(assetA), "last paused second");
        vm.warp(until);
        assertFalse(admin.isAssetPaused(assetA), "first open second");
        LibVaipakam.AssetPauseView memory v = admin.getAssetPause(assetA);
        assertEq(v.windowUntil, 0);
        assertEq(uint8(v.signal), 0);
        vm.expectRevert(abi.encodeWithSelector(LibAssetPause.AssetNotPaused.selector, assetA));
        admin.unpauseAsset(assetA, LIFT);
    }

    function test_aRepeatedSignalMovesNothing() public {
        _window(assetA);
        uint64 until = _until(assetA);
        vm.warp(vm.getBlockTimestamp() + 60);
        _window(assetA);
        assertEq(_until(assetA), until, "not extended");
        assertEq(admin.getAssetPause(assetA).count, 1, "counted once");
        (,, uint256 used,) = admin.assetAutoPauseLimits(assetA);
        assertEq(used, 1);
    }

    function test_theCeilingBoundsWindowsPerPeriod() public {
        _window(address(0x1001));
        _window(address(0x1002));
        _window(address(0x1003));
        (, uint256 ceiling, uint256 used, uint256 periodEndsAt) = admin.assetAutoPauseLimits(assetA);
        assertEq(ceiling, LibVaipakam.ASSET_AUTO_PAUSE_CEILING_DEFAULT);
        assertEq(used, 3);
        assertEq(periodEndsAt, vm.getBlockTimestamp() + LibPausable.AUTO_PAUSE_COOLDOWN_DEFAULT);
        bytes memory full = abi.encodeWithSelector(
            LibAssetPause.AssetAutoPauseCeilingReached.selector, ceiling, uint64(periodEndsAt)
        );
        vm.expectRevert(full);
        _window(assetA);
        vm.warp(periodEndsAt - 1);
        vm.expectRevert(full);
        _window(assetA);
        vm.warp(periodEndsAt);
        _window(assetA);
        assertTrue(admin.isAssetPaused(assetA));
    }

    /// @dev The period's last place is kept for a price signal: withdrawal
    ///      signals stop one short of the ceiling, and the price still pauses.
    function test_withdrawalSignalsLeaveAPlaceForAPrice() public {
        _rush(address(0x1001));
        _rush(address(0x1002));
        (, uint256 ceiling, uint256 used, uint256 periodEndsAt) = admin.assetAutoPauseLimits(assetA);
        bytes memory full = abi.encodeWithSelector(
            LibAssetPause.AssetAutoPauseCeilingReached.selector, ceiling - 1, uint64(periodEndsAt)
        );
        vm.expectRevert(full);
        _rush(address(0x1003));
        assertFalse(admin.isAssetPaused(address(0x1003)), "the third withdrawal signal opens nothing");

        _window(assetA);
        assertTrue(admin.isAssetPaused(assetA), "the price takes the kept place");
        (,, used,) = admin.assetAutoPauseLimits(assetA);
        assertEq(used, ceiling);

        // Both signals start again with the next period.
        vm.warp(periodEndsAt);
        _rush(address(0x1003));
        assertTrue(admin.isAssetPaused(address(0x1003)));
    }

    /// @dev The place is kept whatever opened the earlier windows, so a price
    ///      signal that already paused one asset can still pause another.
    function test_aPlaceStaysFreeAfterAPriceSignalToo() public {
        _window(address(0x1001));
        _rush(address(0x1002));
        vm.expectRevert();
        _rush(address(0x1003));
        _window(assetA);
        assertTrue(admin.isAssetPaused(assetA));
    }

    /// @dev With a ceiling of 1 only a price can pause.
    function test_withACeilingOfOneOnlyAPricePauses() public {
        admin.setAssetAutoPauseCeiling(1);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibAssetPause.AssetAutoPauseCeilingReached.selector,
                uint256(0),
                uint64(vm.getBlockTimestamp() + LibPausable.AUTO_PAUSE_COOLDOWN_DEFAULT)
            )
        );
        _rush(assetA);
        assertFalse(admin.isAssetPaused(assetA));
        _window(assetA);
        assertTrue(admin.isAssetPaused(assetA));
    }

    /// @dev Beside a standing pause a withdrawal signal is recorded and takes
    ///      no place, so the kept place changes nothing there.
    function test_besideAStandingPauseAWithdrawalSignalIsStillRecorded() public {
        admin.setAssetAutoPauseCeiling(1);
        admin.pauseAsset(assetA, HOSTILE, bytes32(0));
        _rush(assetA);
        (,, uint256 used,) = admin.assetAutoPauseLimits(assetA);
        assertEq(used, 0);
    }

    /// @dev The loosest settings the ADMIN may choose still leave a full
    ///      cooldown between one asset's windows.
    function test_oneAssetIsNeverPausedBackToBack() public {
        admin.setAutoPauseCooldownSeconds(1 hours);
        ConfigFacet(diamond).setAutoPauseDurationSeconds(2 hours);
        admin.setAssetAutoPauseCeiling(10);
        _window(assetA);
        uint64 availableAt = _until(assetA) + 1 hours;
        vm.warp(availableAt - 1);
        vm.expectRevert(
            abi.encodeWithSelector(LibAssetPause.AssetAutoPauseCoolingDown.selector, assetA, availableAt)
        );
        _window(assetA);
        vm.warp(availableAt);
        _window(assetA);
        assertTrue(admin.isAssetPaused(assetA));
    }

    /// @dev A lift ends the window at once; the cooldown still runs from the
    ///      window's stated end.
    function test_aLiftEndsTheWindowAndKeepsItsCooldown() public {
        _window(assetA);
        uint64 availableAt = _until(assetA) + uint64(LibPausable.AUTO_PAUSE_COOLDOWN_DEFAULT);
        vm.expectEmit(true, false, false, true, diamond);
        emit LibAssetPause.AssetPauseDisabled(assetA, LibVaipakam.AssetPauseGround.None, 0, LIFT, 1);
        admin.unpauseAsset(assetA, LIFT);
        assertFalse(admin.isAssetPaused(assetA));
        (uint64 at,,,) = admin.assetAutoPauseLimits(assetA);
        assertEq(at, availableAt);
        vm.expectRevert(
            abi.encodeWithSelector(LibAssetPause.AssetAutoPauseCoolingDown.selector, assetA, availableAt)
        );
        _window(assetA);
    }

    /// @dev Under governance's own pause a window is recorded and counted, but
    ///      stops nothing that was open: no cooldown and no ceiling place.
    function test_besideAStandingPauseItIsRecordedAndCounted() public {
        admin.pauseAsset(assetA, HOSTILE, bytes32(0));
        _window(assetA);
        LibVaipakam.AssetPauseView memory v = admin.getAssetPause(assetA);
        assertTrue(v.standing);
        assertEq(uint8(v.ground), uint8(HOSTILE));
        assertEq(uint8(v.signal), uint8(PRICES));
        assertGt(v.windowUntil, vm.getBlockTimestamp());
        assertEq(v.count, 2);
        (uint64 at,, uint256 used,) = admin.assetAutoPauseLimits(assetA);
        assertEq(at, 0);
        assertEq(used, 0);
        // The window's end leaves the standing pause as it is.
        vm.warp(v.windowUntil);
        assertTrue(admin.isAssetPaused(assetA));
    }

    function test_underAPlatformPauseItIsRecordedAndCounted() public {
        admin.pause();
        _window(assetA);
        assertEq(admin.getAssetPause(assetA).count, 1);
        (uint64 at,, uint256 used,) = admin.assetAutoPauseLimits(assetA);
        assertEq(at, 0);
        assertEq(used, 0);
    }

    /// @dev A lift that waits on an older count dies when a window opens.
    function test_aWaitingLiftDiesWhenAWindowOpens() public {
        admin.pauseAsset(assetA, HOSTILE, bytes32(0));
        (, uint64 named) = admin.assetPauseState(assetA);
        _window(assetA);
        vm.expectRevert(
            abi.encodeWithSelector(IVaipakamErrors.AssetPauseCountMoved.selector, assetA, named, named + 1)
        );
        admin.unpauseAssetIfPauseCount(assetA, named, LIFT);
        admin.unpauseAssetIfPauseCount(assetA, named + 1, LIFT);
        assertFalse(admin.isAssetPaused(assetA), "the lift ends both");
    }

    function test_theCeilingIsAdminSetAndBounded() public {
        vm.prank(watcher);
        _expectNoRole(watcher, LibAccessControl.ADMIN_ROLE);
        admin.setAssetAutoPauseCeiling(5);
        vm.expectRevert(
            abi.encodeWithSelector(LibAssetPause.InvalidAssetAutoPauseCeiling.selector, uint8(11), 1, 10)
        );
        admin.setAssetAutoPauseCeiling(11);
        vm.expectEmit(false, false, false, true, diamond);
        emit LibAssetPause.AssetAutoPauseCeilingSet(1);
        admin.setAssetAutoPauseCeiling(1);
        _window(address(0x1001));
        vm.expectRevert();
        _window(address(0x1002));
        admin.setAssetAutoPauseCeiling(0);
        (, uint256 ceiling,,) = admin.assetAutoPauseLimits(assetA);
        assertEq(ceiling, LibVaipakam.ASSET_AUTO_PAUSE_CEILING_DEFAULT);
    }
}
