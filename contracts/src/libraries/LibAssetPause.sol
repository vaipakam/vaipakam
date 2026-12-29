// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {LibVaipakam} from "./LibVaipakam.sol";
import {LibPausable} from "./LibPausable.sol";

/**
 * @title LibAssetPause
 * @author Vaipakam Developer Team
 * @notice The pause of ONE asset (#3978, #4498): the one writer and the one
 *         reader of `Storage.assetPause`.
 * @dev Two pauses share the asset's one record and never overwrite each
 *      other's part of it:
 *
 *      - The STANDING pause, placed by the pausing roles on one of three
 *        listed grounds with a public notice. It stands until it is lifted.
 *      - The timed WINDOW, opened by the watcher role on one of two listed
 *        signals, for the platform auto-pause's bounded duration. It ends by
 *        itself.
 *
 *      The asset is paused while either holds ({isPaused}). Every pause of
 *      either kind, a repeated one included, moves the record's `count`; a
 *      lift may name that count, so one decided for an earlier pause can't
 *      lift a later one. A pause of an asset moves no loan deadline.
 *
 *      A lost watcher key is bounded three times: a window ends by itself; one
 *      asset's next window opens only one auto-pause cooldown after the last
 *      one's end; and at most {ceiling} windows open per period, the period
 *      being that same cooldown. A window opened while the asset's standing
 *      pause or the platform's manual pause holds is recorded, moves the
 *      count, and neither waits for a cooldown, starts one nor spends the
 *      ceiling: it stops nothing more (the platform auto-pause's own rule).
 *
 *      The period's last place is kept for `PricesDisagree`: a window on any
 *      other signal opens only while fewer than {ceiling} - 1 have opened, so
 *      a run of withdrawals can't use up what a price signal needs. With a
 *      ceiling of 1 only `PricesDisagree` opens a window.
 */
library LibAssetPause {
    /// @dev The longest reason a window may carry, in bytes.
    uint256 internal constant MAX_REASON_BYTES = 160;

    /// @notice An asset was paused on a listed ground, or paused again. Steps
    ///         that open exposure through it revert `AssetPaused`; every
    ///         close-out stays open.
    /// @param asset  The asset (ERC-20, ERC-721 or ERC-1155).
    /// @param ground The listed ground this pause names.
    /// @param notice keccak-256 of the public notice exactly as committed to
    ///        the pause log; zero when the notice is to follow (never for
    ///        `WrongReading`).
    /// @param count  The asset's pause count with this pause included.
    /// @custom:event-category informational/admin
    event AssetPauseEnabled(
        address indexed asset, LibVaipakam.AssetPauseGround ground, bytes32 notice, uint64 count
    );

    /// @notice The notice of a pause placed without one was attached. Once
    ///         per pause.
    /// @param asset  The paused asset.
    /// @param ground The ground the pause names.
    /// @param notice keccak-256 of the notice exactly as committed to the log.
    /// @custom:event-category informational/admin
    event AssetPauseNoticeAttached(address indexed asset, LibVaipakam.AssetPauseGround ground, bytes32 notice);

    /// @notice Every pause of an asset was lifted: its standing pause and any
    ///         open window.
    /// @param asset      The asset.
    /// @param ground     The ground of the standing pause lifted, `None` when
    ///        only a window was open.
    /// @param pausedAt   When the standing pause was first placed, zero when
    ///        only a window was open.
    /// @param liftNotice keccak-256 of the lift's public notice exactly as
    ///        committed to the pause log.
    /// @param count      The pause count at the lift.
    /// @custom:event-category informational/admin
    event AssetPauseDisabled(
        address indexed asset,
        LibVaipakam.AssetPauseGround ground,
        uint64 pausedAt,
        bytes32 liftNotice,
        uint64 count
    );

    /// @notice The watcher opened a timed pause of one asset.
    /// @param watcher The `WATCHER_ROLE` holder that opened it.
    /// @param asset   The asset.
    /// @param signal  The listed signal.
    /// @param until   When the window ends by itself.
    /// @param count   The asset's pause count with this window included.
    /// @param reason  The figures and the block behind the signal.
    /// @custom:event-category informational/admin
    event AssetAutoPaused(
        address indexed watcher,
        address indexed asset,
        LibVaipakam.AssetPauseSignal signal,
        uint64 until,
        uint64 count,
        string reason
    );

    /// @notice How many timed asset pauses may open per period was set.
    /// @param ceiling The new ceiling (0 = the default).
    /// @custom:event-category informational/config
    event AssetAutoPauseCeilingSet(uint8 ceiling);

    /// @notice A pause named no listed ground.
    error AssetPauseGroundMissing();
    /// @notice The asset is not paused: nothing to lift, or no standing pause
    ///         to attach a notice to.
    error AssetNotPaused(address asset);
    /// @notice A notice hash is required here and was zero: at a pause on
    ///         `WrongReading`, at an attach, and at every lift.
    error AssetPauseNoticeMissing(address asset);
    /// @notice The pause already carries its notice.
    error AssetPauseNoticeAlreadySet(address asset, bytes32 notice);
    /// @notice A timed pause named no listed signal.
    error AssetPauseSignalMissing();
    /// @notice A timed pause's reason is empty or longer than `max` bytes.
    error AssetPauseReasonLength(uint256 provided, uint256 max);
    /// @notice As many timed pauses as this signal may use in the period have
    ///         opened; its next may open at `availableAt`. `ceiling` is that
    ///         signal's own: the full ceiling for `PricesDisagree`, one less
    ///         for any other, whose last place is kept for it.
    error AssetAutoPauseCeilingReached(uint256 ceiling, uint64 availableAt);
    /// @notice `asset`'s last timed pause ended less than one cooldown ago;
    ///         the next may open at `availableAt`.
    error AssetAutoPauseCoolingDown(address asset, uint64 availableAt);
    /// @notice A ceiling outside [`min`, `max`] (0 is allowed: the default).
    error InvalidAssetAutoPauseCeiling(uint8 provided, uint256 min, uint256 max);

    // ─── The one read ───────────────────────────────────────────────────

    /// @dev True while `asset` is paused, by its standing pause or by an open
    ///      window. False for the zero address, which no writer accepts, so it
    ///      never has a record.
    function isPaused(address asset) internal view returns (bool) {
        LibVaipakam.AssetPauseRecord storage r = LibVaipakam.storageSlot().assetPause[asset];
        return r.pausedAt != 0 || r.windowUntil > block.timestamp;
    }

    // ─── The standing pause ─────────────────────────────────────────────

    /// @dev Places a standing pause, or a further one on an asset that
    ///      already has one. A repeat records its own ground and notice and
    ///      moves the count; the time the asset was first paused stays.
    function pause(address asset, LibVaipakam.AssetPauseGround ground, bytes32 notice) internal {
        if (asset == address(0)) revert IVaipakamErrors.InvalidAddress();
        if (ground == LibVaipakam.AssetPauseGround.None) revert AssetPauseGroundMissing();
        if (ground == LibVaipakam.AssetPauseGround.WrongReading && notice == bytes32(0)) {
            revert AssetPauseNoticeMissing(asset);
        }
        LibVaipakam.AssetPauseRecord storage r = LibVaipakam.storageSlot().assetPause[asset];
        if (r.pausedAt == 0) r.pausedAt = SafeCast.toUint40(block.timestamp);
        r.ground = ground;
        r.notice = notice;
        uint64 count = ++r.count;
        emit AssetPauseEnabled(asset, ground, notice, count);
    }

    /// @dev Attaches the notice of the standing pause in force. Once.
    function attachNotice(address asset, bytes32 notice) internal {
        LibVaipakam.AssetPauseRecord storage r = LibVaipakam.storageSlot().assetPause[asset];
        if (r.pausedAt == 0) revert AssetNotPaused(asset);
        if (notice == bytes32(0)) revert AssetPauseNoticeMissing(asset);
        if (r.notice != bytes32(0)) revert AssetPauseNoticeAlreadySet(asset, r.notice);
        r.notice = notice;
        emit AssetPauseNoticeAttached(asset, r.ground, notice);
    }

    /// @dev {lift}, refused unless the asset's count is still
    ///      `expectedCount`.
    function liftIfCount(address asset, uint64 expectedCount, bytes32 liftNotice) internal {
        uint64 live = LibVaipakam.storageSlot().assetPause[asset].count;
        if (live != expectedCount) revert IVaipakamErrors.AssetPauseCountMoved(asset, expectedCount, live);
        lift(asset, liftNotice);
    }

    /// @dev Lifts every pause of `asset`: the standing one and an open
    ///      window. A window cut short leaves its cooldown running from its
    ///      stated end, as the platform's does.
    function lift(address asset, bytes32 liftNotice) internal {
        if (!isPaused(asset)) revert AssetNotPaused(asset);
        if (liftNotice == bytes32(0)) revert AssetPauseNoticeMissing(asset);
        LibVaipakam.AssetPauseRecord storage r = LibVaipakam.storageSlot().assetPause[asset];
        emit AssetPauseDisabled(asset, r.ground, r.pausedAt, liftNotice, r.count);
        r.ground = LibVaipakam.AssetPauseGround.None;
        r.pausedAt = 0;
        r.notice = bytes32(0);
        r.signal = LibVaipakam.AssetPauseSignal.None;
        r.windowUntil = 0;
    }

    // ─── The timed window ───────────────────────────────────────────────

    /// @dev Opens a timed pause of `asset`. Does nothing while one is open,
    ///      so a repeated signal neither extends a window nor moves the
    ///      count. See the library's note for the bounds.
    function openWindow(address asset, LibVaipakam.AssetPauseSignal signal, string calldata reason) internal {
        if (asset == address(0)) revert IVaipakamErrors.InvalidAddress();
        if (signal == LibVaipakam.AssetPauseSignal.None) revert AssetPauseSignalMissing();
        uint256 len = bytes(reason).length;
        if (len == 0 || len > MAX_REASON_BYTES) revert AssetPauseReasonLength(len, MAX_REASON_BYTES);

        LibVaipakam.AssetPauseRecord storage r = LibVaipakam.storageSlot().assetPause[asset];
        if (r.windowUntil > block.timestamp) return;
        uint40 until = SafeCast.toUint40(block.timestamp + LibVaipakam.cfgAutoPauseDurationSeconds());
        if (r.pausedAt == 0 && !LibPausable.manuallyPaused()) {
            uint64 availableAt = _windowAvailableAt(r);
            if (block.timestamp < availableAt) revert AssetAutoPauseCoolingDown(asset, availableAt);
            _spendCeiling(signal);
            r.lastWindowEnd = until;
        }
        r.signal = signal;
        r.windowUntil = until;
        uint64 count = ++r.count;
        emit AssetAutoPaused(msg.sender, asset, signal, until, count, reason);
    }

    /// @dev Counts one more window in the current period, opening a new
    ///      period when the last one has ended. Only `PricesDisagree` may take
    ///      the period's last place.
    function _spendCeiling(LibVaipakam.AssetPauseSignal signal) private {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 period = LibPausable.autoPauseCooldownSeconds();
        uint256 start = s.assetAutoPausePeriodStart;
        if (start == 0 || block.timestamp >= start + period) {
            start = block.timestamp;
            s.assetAutoPausePeriodStart = SafeCast.toUint64(start);
            s.assetAutoPausesInPeriod = 0;
        }
        // Never below zero: the ceiling is at least 1.
        uint256 cap = signal == LibVaipakam.AssetPauseSignal.PricesDisagree ? ceiling() : ceiling() - 1;
        if (s.assetAutoPausesInPeriod >= cap) {
            revert AssetAutoPauseCeilingReached(cap, SafeCast.toUint64(start + period));
        }
        ++s.assetAutoPausesInPeriod;
    }

    /// @dev Zero when no window has ever stopped a live asset.
    function _windowAvailableAt(LibVaipakam.AssetPauseRecord storage r) private view returns (uint64) {
        uint256 last = r.lastWindowEnd;
        return last == 0 ? 0 : SafeCast.toUint64(last + LibPausable.autoPauseCooldownSeconds());
    }

    /// @dev The ceiling in force.
    function ceiling() internal view returns (uint256) {
        uint8 v = LibVaipakam.storageSlot().assetAutoPauseCeiling;
        return v == 0 ? LibVaipakam.ASSET_AUTO_PAUSE_CEILING_DEFAULT : uint256(v);
    }

    /// @dev Sets the ceiling, inside its bounds (0 restores the default).
    function setCeiling(uint8 newCeiling) internal {
        if (
            newCeiling != 0
                && (newCeiling < LibVaipakam.ASSET_AUTO_PAUSE_CEILING_MIN
                    || newCeiling > LibVaipakam.ASSET_AUTO_PAUSE_CEILING_MAX)
        ) {
            revert InvalidAssetAutoPauseCeiling(
                newCeiling, LibVaipakam.ASSET_AUTO_PAUSE_CEILING_MIN, LibVaipakam.ASSET_AUTO_PAUSE_CEILING_MAX
            );
        }
        LibVaipakam.storageSlot().assetAutoPauseCeiling = newCeiling;
        emit AssetAutoPauseCeilingSet(newCeiling);
    }

    // ─── Reads ──────────────────────────────────────────────────────────

    /// @dev The two pauses side by side. A window past its end reads as none.
    function read(address asset) internal view returns (LibVaipakam.AssetPauseView memory v) {
        LibVaipakam.AssetPauseRecord memory r = LibVaipakam.storageSlot().assetPause[asset];
        v.count = r.count;
        v.standing = r.pausedAt != 0;
        v.ground = r.ground;
        v.pausedAt = r.pausedAt;
        v.notice = r.notice;
        if (r.windowUntil > block.timestamp) {
            v.signal = r.signal;
            v.windowUntil = r.windowUntil;
        }
    }

    /// @dev What bounds the next window: when `asset`'s may open (0 = no
    ///      cooldown on it), the ceiling, how many opened this period and when
    ///      the period ends (0 = none runs).
    function windowLimits(address asset)
        internal
        view
        returns (uint64 availableAt, uint256 cap, uint256 usedInPeriod, uint256 periodEndsAt)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        availableAt = _windowAvailableAt(s.assetPause[asset]);
        cap = ceiling();
        uint256 start = s.assetAutoPausePeriodStart;
        uint256 end = start + LibPausable.autoPauseCooldownSeconds();
        if (start != 0 && block.timestamp < end) {
            usedInPeriod = s.assetAutoPausesInPeriod;
            periodEndsAt = end;
        }
    }
}
