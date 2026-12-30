// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {ConfidenceTierFacet} from "../src/facets/ConfidenceTierFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {AggregatorAdapterFactoryFacet} from "../src/facets/AggregatorAdapterFactoryFacet.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {AccessControlFacet} from "../src/facets/AccessControlFacet.sol";
import {LibAccessControl} from "../src/libraries/LibAccessControl.sol";
import {LibFeatureSwitch} from "../src/libraries/LibFeatureSwitch.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";

/**
 * @title  AdminKillSwitchTest
 * @notice #633 — admin/governance kill-switches over currently-ON features.
 *         Verifies the PAUSE semantics (default false = active, so no behaviour
 *         change), the gates, and admin-only authorization.
 */
contract AdminKillSwitchTest is SetupTest {
    function setUp() public {
        setupHelper();
    }

    address internal constant STRANGER = address(0xBEEF);

    // ─── Flag 1: aggregator adapters ────────────────────────────────────────

    function test_aggregatorAdaptersPaused_blocksCreate() public {
        vm.prank(owner);
        AdminFacet(address(diamond)).setAggregatorAdaptersPaused(true);
        // The pause gate runs BEFORE the template check, so this reverts with the
        // pause error even though no template is set.
        vm.prank(owner);
        vm.expectRevert(AggregatorAdapterFactoryFacet.AggregatorAdaptersPaused.selector);
        AggregatorAdapterFactoryFacet(address(diamond)).createAggregatorAdapter(
            STRANGER, mockERC20, mockCollateralERC20, 100, STRANGER,
            "n", "s", 1e18, 500, 5000, 30, 1e18
        );
    }

    function test_aggregatorAdaptersUnpaused_gateCleared() public {
        // Unpaused (default) ⇒ the pause gate is cleared, so create reaches the
        // template check and reverts with AdapterTemplateNotSet instead — proving
        // the pause gate is no longer the blocker.
        vm.prank(owner);
        vm.expectRevert(AggregatorAdapterFactoryFacet.AdapterTemplateNotSet.selector);
        AggregatorAdapterFactoryFacet(address(diamond)).createAggregatorAdapter(
            STRANGER, mockERC20, mockCollateralERC20, 100, STRANGER,
            "n", "s", 1e18, 500, 5000, 30, 1e18
        );
    }

    // ─── Flag 2: keeper pause (#1638 — every KEEPER_ROLE entry) ─────────────

    /// #4325 — a stopped address keeps KEEPER_ROLE but every keeper entry
    /// refuses it by name, until the admin lifts the stop.
    function test_4325_stoppedKeeperRoleHolderIsRefused() public {
        address asset = makeAddr("tierAsset");
        vm.prank(owner);
        AdminFacet(address(diamond)).stopKeeper(owner);
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.KeeperStopped.selector, owner));
        ConfidenceTierFacet(address(diamond)).holdTier(asset, 1, ConfidenceTierFacet.HoldReason.SaleRouteShort);
        vm.prank(owner);
        AdminFacet(address(diamond)).unstopKeeper(owner);
        vm.prank(owner);
        ConfidenceTierFacet(address(diamond)).holdTier(asset, 1, ConfidenceTierFacet.HoldReason.SaleRouteShort);
        assertTrue(ConfidenceTierFacet(address(diamond)).getConfidenceTier(asset).holdInForce);
    }

    function test_keepersPaused_blocksConfidenceHold() public {
        address asset = makeAddr("tierAsset");
        vm.prank(owner);
        AdminFacet(address(diamond)).setKeepersPaused(true);
        // owner holds KEEPER_ROLE: the pause, not the role, refuses it.
        vm.prank(owner);
        vm.expectRevert(IVaipakamErrors.KeepersPaused.selector);
        ConfidenceTierFacet(address(diamond)).holdTier(asset, 1, ConfidenceTierFacet.HoldReason.SaleRouteShort);
        // A non-keeper still sees the role error while paused.
        vm.prank(STRANGER);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibAccessControl.AccessControlUnauthorizedAccount.selector,
                STRANGER,
                LibAccessControl.KEEPER_ROLE
            )
        );
        ConfidenceTierFacet(address(diamond)).holdTier(asset, 1, ConfidenceTierFacet.HoldReason.SaleRouteShort);
        // Unpaused, the keeper's hold goes through.
        vm.prank(owner);
        AdminFacet(address(diamond)).setKeepersPaused(false);
        vm.prank(owner);
        ConfidenceTierFacet(address(diamond)).holdTier(asset, 1, ConfidenceTierFacet.HoldReason.SaleRouteShort);
        ConfidenceTierFacet.ConfidenceView memory v = ConfidenceTierFacet(address(diamond)).getConfidenceTier(asset);
        assertTrue(v.holdInForce);
        assertEq(v.holdTier, 1);
    }

    // ─── Flag 3: swap-venue pause ───────────────────────────────────────────

    function test_swapAdapterDisabled_roundTrip() public {
        address venue = makeAddr("venue");
        // Must be a REGISTERED adapter (the setter rejects unknown addresses).
        vm.prank(owner);
        AdminFacet(address(diamond)).addSwapAdapter(venue);
        assertFalse(AdminFacet(address(diamond)).isSwapAdapterDisabled(venue), "default active");
        vm.prank(owner);
        AdminFacet(address(diamond)).setSwapAdapterDisabled(venue, true);
        assertTrue(AdminFacet(address(diamond)).isSwapAdapterDisabled(venue), "paused");
        vm.prank(owner);
        AdminFacet(address(diamond)).setSwapAdapterDisabled(venue, false);
        assertFalse(AdminFacet(address(diamond)).isSwapAdapterDisabled(venue), "re-activated");
    }

    // ─── Flag 4: peer-LTV reads ─────────────────────────────────────────────

    function test_peerLtvReadsPaused_blocksRefresh() public {
        vm.prank(owner);
        AdminFacet(address(diamond)).setPeerLtvReadsPaused(true);
        vm.expectRevert(OracleFacet.PeerLtvReadsPaused.selector);
        OracleFacet(address(diamond)).refreshTierLtvCache();
    }

    function test_peerLtvReadsUnpaused_refreshRuns() public {
        // Default (unpaused) ⇒ refreshTierLtvCache runs without the pause revert
        // (it emits per-tier rejections when no reference assets are configured,
        // but does not revert PeerLtvReadsPaused).
        OracleFacet(address(diamond)).refreshTierLtvCache();
    }

    // ─── The one rule: a fast stop, a slow start (#3824 rule 4) ─────────────

    uint256 internal constant SWITCHES = 6;

    function _admin() internal view returns (AdminFacet) {
        return AdminFacet(address(diamond));
    }

    /// @dev One registered venue, the subject of the SwapVenue switch.
    function _venue() internal returns (address venue) {
        venue = makeAddr("switchVenue");
        vm.prank(owner);
        _admin().addSwapAdapter(venue);
    }

    function _subject(LibVaipakam.FeatureSwitch f, address venue) internal pure returns (address) {
        return f == LibVaipakam.FeatureSwitch.SwapVenue ? venue : address(0);
    }

    /// @dev Turns `f` on or off through its own setter, as the pranked caller.
    function _set(LibVaipakam.FeatureSwitch f, address venue, bool running) internal {
        if (f == LibVaipakam.FeatureSwitch.Keepers) _admin().setKeepersPaused(!running);
        else if (f == LibVaipakam.FeatureSwitch.SwapVenue) _admin().setSwapAdapterDisabled(venue, !running);
        else if (f == LibVaipakam.FeatureSwitch.AggregatorAdapters) _admin().setAggregatorAdaptersPaused(!running);
        else if (f == LibVaipakam.FeatureSwitch.PeerLtvReads) _admin().setPeerLtvReadsPaused(!running);
        else if (f == LibVaipakam.FeatureSwitch.AutoExtend) _admin().setAutoExtendEnabled(running);
        else _admin().setAutoRefinanceEnabled(running);
    }

    function _runs(LibVaipakam.FeatureSwitch f, address venue) internal view returns (bool) {
        if (f == LibVaipakam.FeatureSwitch.Keepers) return !_admin().keepersPaused();
        if (f == LibVaipakam.FeatureSwitch.SwapVenue) return !_admin().isSwapAdapterDisabled(venue);
        if (f == LibVaipakam.FeatureSwitch.AggregatorAdapters) return !_admin().aggregatorAdaptersPaused();
        if (f == LibVaipakam.FeatureSwitch.PeerLtvReads) return !_admin().peerLtvReadsPaused();
        if (f == LibVaipakam.FeatureSwitch.AutoExtend) return _admin().getAutoExtendEnabled();
        return _admin().getAutoRefinanceEnabled();
    }

    function _unauthorized(address who, bytes32 role) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(LibAccessControl.AccessControlUnauthorizedAccount.selector, who, role);
    }

    /// @dev Every switch: the pause wallet stops it and can't start it; a
    ///      stranger and a keeper can do neither.
    function test_everySwitch_pauserOnlyStops() public {
        address venue = _venue();
        address pauser = makeAddr("pauserOnly");
        address keeper = makeAddr("keeperOnly");
        vm.startPrank(owner);
        AccessControlFacet(address(diamond)).grantRole(LibAccessControl.PAUSER_ROLE, pauser);
        AccessControlFacet(address(diamond)).grantRole(LibAccessControl.KEEPER_ROLE, keeper);
        vm.stopPrank();
        for (uint256 i; i < SWITCHES; ++i) {
            LibVaipakam.FeatureSwitch f = LibVaipakam.FeatureSwitch(i);
            address subject = _subject(f, venue);
            vm.prank(owner);
            _set(f, venue, true);

            address[2] memory outsiders = [STRANGER, keeper];
            for (uint256 k; k < 2; ++k) {
                vm.startPrank(outsiders[k]);
                vm.expectRevert(_unauthorized(outsiders[k], LibAccessControl.PAUSER_ROLE));
                _set(f, venue, false);
                vm.expectRevert(_unauthorized(outsiders[k], LibAccessControl.ADMIN_ROLE));
                _set(f, venue, true);
                vm.stopPrank();
            }

            vm.prank(pauser);
            _set(f, venue, false);
            assertFalse(_runs(f, venue), "the pause wallet stops it");
            (bool restartable, uint64 stops) = _admin().featureStopState(f, subject);
            assertTrue(restartable);
            assertEq(stops, 1);

            vm.startPrank(pauser);
            vm.expectRevert(_unauthorized(pauser, LibAccessControl.ADMIN_ROLE));
            _set(f, venue, true);
            vm.expectRevert(_unauthorized(pauser, LibAccessControl.ADMIN_ROLE));
            _admin().restartFeature(f, subject, 1);
            vm.stopPrank();
            assertFalse(_runs(f, venue));

            vm.prank(owner);
            _admin().restartFeature(f, subject, 1);
            assertTrue(_runs(f, venue), "the admin restarts it");
        }
    }

    /// @dev A restart names the stop it ends. One decided before a later stop,
    ///      a repeated one included, changes nothing.
    function test_everySwitch_restartNamesItsStop() public {
        address venue = _venue();
        for (uint256 i; i < SWITCHES; ++i) {
            LibVaipakam.FeatureSwitch f = LibVaipakam.FeatureSwitch(i);
            address subject = _subject(f, venue);
            vm.startPrank(owner);
            _set(f, venue, true);
            vm.expectRevert(abi.encodeWithSelector(LibFeatureSwitch.FeatureNotStopped.selector, f, subject));
            _admin().restartFeature(f, subject, 0);
            _set(f, venue, false);
            _set(f, venue, false); // said again: a later stop
            vm.expectRevert(
                abi.encodeWithSelector(LibFeatureSwitch.FeatureStopCountMoved.selector, f, subject, uint64(1), uint64(2))
            );
            _admin().restartFeature(f, subject, 1);
            assertFalse(_runs(f, venue), "still stopped");
            _admin().restartFeature(f, subject, 2);
            assertTrue(_runs(f, venue));
            (bool restartable, uint64 stops) = _admin().featureStopState(f, subject);
            assertFalse(restartable, "nothing to restart while it runs");
            assertEq(stops, 2);
            vm.stopPrank();
        }
    }

    /// @dev A feature that never ran has no short way on: its first start is
    ///      its own setter's.
    function test_restart_refusesAFeatureThatNeverRan() public {
        vm.startPrank(owner);
        LibVaipakam.FeatureSwitch f = LibVaipakam.FeatureSwitch.AutoRefinance;
        assertFalse(_admin().getAutoRefinanceEnabled(), "ships off");
        _admin().setAutoRefinanceEnabled(false);
        (bool restartable, uint64 stops) = _admin().featureStopState(f, address(0));
        assertFalse(restartable);
        assertEq(stops, 1);
        vm.expectRevert(abi.encodeWithSelector(LibFeatureSwitch.FeatureNeverRan.selector, f, address(0)));
        _admin().restartFeature(f, address(0), 1);
        _admin().setAutoRefinanceEnabled(true);
        assertTrue(_admin().getAutoRefinanceEnabled());
        vm.stopPrank();
    }

    /// @dev A venue is named; the switches that cover a whole feature take no
    ///      subject.
    function test_restart_subjectMustFitTheSwitch() public {
        address venue = _venue();
        vm.startPrank(owner);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibFeatureSwitch.FeatureSubjectUnexpected.selector, LibVaipakam.FeatureSwitch.Keepers, venue
            )
        );
        _admin().restartFeature(LibVaipakam.FeatureSwitch.Keepers, venue, 0);
        vm.expectRevert(LibFeatureSwitch.SwapAdapterNotRegistered.selector);
        _admin().restartFeature(LibVaipakam.FeatureSwitch.SwapVenue, STRANGER, 0);
        vm.expectRevert(IVaipakamErrors.InvalidAddress.selector);
        _admin().restartFeature(LibVaipakam.FeatureSwitch.SwapVenue, address(0), 0);
        vm.expectRevert(LibFeatureSwitch.SwapAdapterNotRegistered.selector);
        _admin().setSwapAdapterDisabled(STRANGER, true);
        vm.stopPrank();
    }

    /// @dev Each venue stops by itself, and the read says how many are left.
    function test_swapVenues_stopOneByOne() public {
        address a = _venue();
        address b = makeAddr("secondVenue");
        vm.startPrank(owner);
        (uint256 on0, uint256 registered0) = _admin().swapVenuesOn();
        _admin().addSwapAdapter(b);
        _admin().setSwapAdapterDisabled(a, true);
        (uint256 on, uint256 registered) = _admin().swapVenuesOn();
        assertEq(registered, registered0 + 1);
        assertEq(on, on0, "one more registered, one stopped");
        assertFalse(_admin().isSwapAdapterDisabled(b), "the other keeps selling");
        (, uint64 stopsB) = _admin().featureStopState(LibVaipakam.FeatureSwitch.SwapVenue, b);
        assertEq(stopsB, 0, "each venue counts its own stops");
        vm.stopPrank();
    }

    /// @dev Each event states the count of stops and who acted.
    function test_events_stateTheStopCountAndTheActor() public {
        address venue = _venue();
        vm.startPrank(owner);
        vm.expectEmit(true, true, false, true, address(diamond));
        emit LibFeatureSwitch.SwapAdapterDisabledSet(venue, true, 1, owner);
        _admin().setSwapAdapterDisabled(venue, true);
        vm.expectEmit(true, true, false, true, address(diamond));
        emit LibFeatureSwitch.SwapAdapterDisabledSet(venue, false, 1, owner);
        _admin().restartFeature(LibVaipakam.FeatureSwitch.SwapVenue, venue, 1);
        vm.expectEmit(true, false, false, true, address(diamond));
        emit LibFeatureSwitch.KeepersPausedSet(true, 1, owner);
        _admin().setKeepersPaused(true);
        vm.stopPrank();
    }
}
