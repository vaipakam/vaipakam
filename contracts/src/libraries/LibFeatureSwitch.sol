// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {LibAccessControl} from "./LibAccessControl.sol";
import {LibVaipakam} from "./LibVaipakam.sol";

/**
 * @title LibFeatureSwitch
 * @author Vaipakam Developer Team
 * @notice The one rule for turning a single feature off and on (#3824 rule
 *         4), and the one writer of every switch it covers.
 * @dev Stopping is fast and starting is slow:
 *
 *      - STOP. The pause wallet (PAUSER_ROLE) or the admin turns a switch to
 *        its stopping value, at once. Which value stops is named per switch
 *        in {_write}, since it isn't always "off".
 *      - START. The admin alone, which after the handover is the Timelock,
 *        so a start waits the standard delay.
 *      - RESTART of a switch that ran before. The admin names the stop it
 *        ends by its count ({restart}). It lifts that stop and no later one,
 *        so the Timelock may give it the shorter restart wait. A switch that
 *        never ran has nothing to restart.
 *
 *      A switch may cover subjects that stop one by one (one sale venue, the
 *      others keep selling); the subject is zero for a switch that covers the
 *      whole feature. Every stop, a repeated one included, moves its count.
 *
 *      Stopping a feature stops new use only. Repaying, adding collateral,
 *      claiming and withdrawing read none of these switches.
 *
 *      A new switch is a member of `LibVaipakam.FeatureSwitch` and one branch
 *      each in {isRunning} and {_write}; its setter calls {set}.
 */
library LibFeatureSwitch {
    /// @notice The automated refinance route was turned on or off.
    /// @param enabled Whether it runs now.
    /// @param stops   How many times it has been stopped.
    /// @param by      Who set it.
    /// @custom:event-category informational/config
    event AutoRefinanceEnabledSet(bool enabled, uint64 stops, address indexed by);

    /// @notice The automated in-place extension was turned on or off.
    /// @param enabled Whether it runs now.
    /// @param stops   How many times it has been stopped.
    /// @param by      Who set it.
    /// @custom:event-category informational/config
    event AutoExtendEnabledSet(bool enabled, uint64 stops, address indexed by);

    /// @notice One sale venue was turned off or on.
    /// @param adapter  The venue's adapter.
    /// @param disabled Whether sales skip it now.
    /// @param stops    How many times it has been stopped.
    /// @param by       Who set it.
    /// @custom:event-category informational/config
    event SwapAdapterDisabledSet(address indexed adapter, bool disabled, uint64 stops, address indexed by);

    /// @notice The adapters of outside lending products were paused or
    ///         unpaused.
    /// @param paused Whether they are paused now.
    /// @param stops  How many times they have been paused.
    /// @param by     Who set it.
    /// @custom:event-category informational/config
    event AggregatorAdaptersPausedSet(bool paused, uint64 stops, address indexed by);

    /// @notice Every delegated keeper was paused or unpaused.
    /// @param paused Whether they are paused now.
    /// @param stops  How many times they have been paused.
    /// @param by     Who set it.
    /// @custom:event-category informational/config
    event KeepersPausedSet(bool paused, uint64 stops, address indexed by);

    /// @notice The readings of outside lending limits were paused or
    ///         unpaused.
    /// @param paused Whether they are paused now.
    /// @param stops  How many times they have been paused.
    /// @param by     Who set it.
    /// @custom:event-category informational/config
    event PeerLtvReadsPausedSet(bool paused, uint64 stops, address indexed by);

    /// @notice A swap venue named here is not registered.
    error SwapAdapterNotRegistered();
    /// @notice This switch covers no single subject, or needs one.
    error FeatureSubjectUnexpected(LibVaipakam.FeatureSwitch feature, address subject);
    /// @notice The feature is running: there is no stop to lift.
    error FeatureNotStopped(LibVaipakam.FeatureSwitch feature, address subject);
    /// @notice The feature never ran, so a restart does not apply. Its first
    ///         start is its own setter's, with the standard wait.
    error FeatureNeverRan(LibVaipakam.FeatureSwitch feature, address subject);
    /// @notice The feature was stopped again since the decision: this restart
    ///         does not lift the later stop.
    error FeatureStopCountMoved(LibVaipakam.FeatureSwitch feature, address subject, uint64 expected, uint64 live);

    // ─── Writes ─────────────────────────────────────────────────────────

    /// @dev Turns `feature` (for `subject`) on or off for `msg.sender`: the
    ///      pause wallet may only stop, the admin may do either.
    function set(LibVaipakam.FeatureSwitch feature, address subject, bool running) internal {
        if (running) {
            LibAccessControl.checkRole(LibAccessControl.ADMIN_ROLE, msg.sender);
        } else if (
            !LibAccessControl.hasRole(LibAccessControl.ADMIN_ROLE, msg.sender)
                && !LibAccessControl.hasRole(LibAccessControl.PAUSER_ROLE, msg.sender)
        ) {
            revert LibAccessControl.AccessControlUnauthorizedAccount(msg.sender, LibAccessControl.PAUSER_ROLE);
        }
        _checkSubject(feature, subject);
        LibVaipakam.FeatureStopRecord storage r = LibVaipakam.storageSlot().featureStops[feature][subject];
        if (!running) {
            if (isRunning(feature, subject)) r.ranBefore = true;
            ++r.stops;
        }
        _write(feature, subject, running, r.stops);
    }

    /// @dev Lifts the stop `expectedStops` names, of a feature that ran
    ///      before. The caller's gate is ADMIN_ROLE. Each refusal has its own
    ///      name, so an operation that came too late says why it did nothing.
    function restart(LibVaipakam.FeatureSwitch feature, address subject, uint64 expectedStops) internal {
        _checkSubject(feature, subject);
        if (isRunning(feature, subject)) revert FeatureNotStopped(feature, subject);
        LibVaipakam.FeatureStopRecord storage r = LibVaipakam.storageSlot().featureStops[feature][subject];
        if (!r.ranBefore) revert FeatureNeverRan(feature, subject);
        if (r.stops != expectedStops) revert FeatureStopCountMoved(feature, subject, expectedStops, r.stops);
        _write(feature, subject, true, expectedStops);
    }

    // ─── Reads ──────────────────────────────────────────────────────────

    /// @dev Whether `feature` runs now, for `subject`.
    function isRunning(LibVaipakam.FeatureSwitch feature, address subject) internal view returns (bool) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (feature == LibVaipakam.FeatureSwitch.Keepers) return !s.protocolCfg.keepersPaused;
        if (feature == LibVaipakam.FeatureSwitch.SwapVenue) return !s.swapAdapterDisabled[subject];
        if (feature == LibVaipakam.FeatureSwitch.AggregatorAdapters) return !s.protocolCfg.aggregatorAdaptersPaused;
        if (feature == LibVaipakam.FeatureSwitch.PeerLtvReads) return !s.protocolCfg.peerLtvReadsPaused;
        if (feature == LibVaipakam.FeatureSwitch.AutoExtend) return s.protocolCfg.cfgAutoExtendEnabled;
        return s.protocolCfg.cfgAutoRefinanceEnabled;
    }

    /// @dev Whether {restart} could lift a stop of `feature` now, and the
    ///      count it must name. Never reverts for a registered or removed
    ///      subject: one {restart} would refuse reads as not restartable.
    function stopState(LibVaipakam.FeatureSwitch feature, address subject)
        internal
        view
        returns (bool restartable, uint64 stops)
    {
        LibVaipakam.FeatureStopRecord storage r = LibVaipakam.storageSlot().featureStops[feature][subject];
        restartable = r.ranBefore && !isRunning(feature, subject) && _subjectFits(feature, subject);
        stops = r.stops;
    }

    /// @dev How many registered sale venues are on, of how many.
    function swapVenues() internal view returns (uint256 on, uint256 registered) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        registered = s.swapAdapters.length;
        for (uint256 i; i < registered; ++i) {
            if (!s.swapAdapterDisabled[s.swapAdapters[i]]) ++on;
        }
    }

    // ─── Internals ──────────────────────────────────────────────────────

    /// @dev Writes the value that runs or stops `feature`, and states it.
    function _write(LibVaipakam.FeatureSwitch feature, address subject, bool running, uint64 stops) private {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (feature == LibVaipakam.FeatureSwitch.Keepers) {
            s.protocolCfg.keepersPaused = !running;
            emit KeepersPausedSet(!running, stops, msg.sender);
        } else if (feature == LibVaipakam.FeatureSwitch.SwapVenue) {
            s.swapAdapterDisabled[subject] = !running;
            emit SwapAdapterDisabledSet(subject, !running, stops, msg.sender);
        } else if (feature == LibVaipakam.FeatureSwitch.AggregatorAdapters) {
            s.protocolCfg.aggregatorAdaptersPaused = !running;
            emit AggregatorAdaptersPausedSet(!running, stops, msg.sender);
        } else if (feature == LibVaipakam.FeatureSwitch.PeerLtvReads) {
            s.protocolCfg.peerLtvReadsPaused = !running;
            // The readings of before the pause are dropped when it ends
            // (#633): they are what it was meant to keep out. While it lasts
            // they stay, as an upper bound only
            // ({LibVaipakam.effectiveTierMaxInitLtvBps}).
            if (running) {
                for (uint8 t = 1; t <= LibVaipakam.MAX_LIQUIDITY_TIER; ++t) {
                    s.tierLtvCache[t].lastRefreshedAt = 0;
                }
            }
            emit PeerLtvReadsPausedSet(!running, stops, msg.sender);
        } else if (feature == LibVaipakam.FeatureSwitch.AutoExtend) {
            s.protocolCfg.cfgAutoExtendEnabled = running;
            emit AutoExtendEnabledSet(running, stops, msg.sender);
        } else {
            s.protocolCfg.cfgAutoRefinanceEnabled = running;
            emit AutoRefinanceEnabledSet(running, stops, msg.sender);
        }
    }

    /// @dev A venue must be registered (a typing slip would otherwise be a
    ///      silent no-op that leaves the meant venue selling); every other
    ///      switch covers its whole feature and takes no subject.
    function _checkSubject(LibVaipakam.FeatureSwitch feature, address subject) private view {
        if (_subjectFits(feature, subject)) return;
        if (feature != LibVaipakam.FeatureSwitch.SwapVenue) revert FeatureSubjectUnexpected(feature, subject);
        if (subject == address(0)) revert IVaipakamErrors.InvalidAddress();
        revert SwapAdapterNotRegistered();
    }

    function _subjectFits(LibVaipakam.FeatureSwitch feature, address subject) private view returns (bool) {
        if (feature != LibVaipakam.FeatureSwitch.SwapVenue) return subject == address(0);
        address[] storage adapters = LibVaipakam.storageSlot().swapAdapters;
        uint256 n = adapters.length;
        for (uint256 i; i < n; ++i) {
            if (adapters[i] == subject) return true;
        }
        return false;
    }
}
