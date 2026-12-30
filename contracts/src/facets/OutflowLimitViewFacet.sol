// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibOwnAdditions} from "../libraries/LibOwnAdditions.sol";
import {LibVaultLimit} from "../libraries/LibVaultLimit.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibOutflowLimiter} from "../libraries/LibOutflowLimiter.sol";
import {LibOutflowRule} from "../libraries/LibOutflowRule.sol";
import {LibOwnLimits} from "../libraries/LibOwnLimits.sol";
import {LibProtectedAccount} from "../libraries/LibProtectedAccount.sol";
import {IOutflowLimitConfig} from "../interfaces/IOutflowLimitConfig.sol";

/**
 * @title  OutflowLimitViewFacet
 * @author Vaipakam Developer Team
 * @notice The reads of the withdrawal limit (#3206, #4230): the settings, an
 *         account's standing against the threshold, the vault's and the
 *         platform's room, and what a withdrawal asked for now, or one already
 *         queued, would be told. An app shows them before a withdrawal is
 *         signed.
 * @dev    Split off `OutflowLimitFacet`, which applies the limit, along its
 *         read / write seam (EIP-170). Both ask the same rule in
 *         `LibOutflowLimiter` and `LibOutflowRule`, so the two are replaced
 *         together. The limit itself reads `withdrawRoom` here through the
 *         Diamond. Holds no state and writes none.
 */
contract OutflowLimitViewFacet {
    /// @notice The settings contract and its live settings.
    function outflowLimits() external view returns (address config, IOutflowLimitConfig.Limits memory limits) {
        config = LibOutflowLimiter.configAddress();
        limits = IOutflowLimitConfig(config).limits();
    }

    /// @notice All vaults' room for `asset` now, its capacity and refill time
    ///         (unit of account, 1e18), and whether such a room applies to the
    ///         asset at all ({LibOutflowRule.RoomState}). The three figures
    ///         are 0 where none does. While the price is not vouched for, or
    ///         the settings are in another unit, they state the room as it
    ///         stands, and a withdrawal waits for that reason first.
    function withdrawRoom(address asset)
        external
        view
        returns (uint256 capacity, uint256 roomNow, uint256 refill, LibOutflowRule.RoomState state)
    {
        IOutflowLimitConfig.Limits memory l = LibOutflowLimiter.config();
        state = LibOutflowLimiter.roomState(asset, l.numeraire);
        if (state == LibOutflowRule.RoomState.None) return (0, 0, 0, state);
        roomNow = LibOutflowRule.room(
            LibVaipakam.storageSlot().outflowPlatformRoom[asset], l.platformCap, l.platformRefill
        );
        return (l.platformCap, roomNow, l.platformRefill, state);
    }

    /// @notice `account`'s vault's room for `asset` now, its capacity and
    ///         refill time (unit of account, 1e18), and whether such a room
    ///         applies to the asset, as {withdrawRoom} states it.
    function vaultWithdrawRoom(address account, address asset)
        external
        view
        returns (uint256 capacity, uint256 roomNow, uint256 refill, LibOutflowRule.RoomState state)
    {
        IOutflowLimitConfig.Limits memory l = LibOutflowLimiter.configFor(account);
        state = LibOutflowLimiter.roomState(asset, l.numeraire);
        if (state == LibOutflowRule.RoomState.None) return (0, 0, 0, state);
        roomNow = LibOutflowRule.room(
            LibOutflowLimiter.line(account).rooms[asset], l.vaultCap, l.vaultRefill
        );
        return (l.vaultCap, roomNow, l.vaultRefill, state);
    }

    /**
     * @notice `account`'s standing against the threshold: what it paid to a
     *         wallet over the current hour and the 24 before it, and what it
     *         has queued, both in whole units of the unit of account, with
     *         the threshold (1e18) and the wait in force for it, the owner's
     *         own where they set one.
     */
    function withdrawWindow(address account)
        external
        view
        returns (uint256 windowTotal, uint256 reserved, uint256 threshold, uint64 delay)
    {
        IOutflowLimitConfig.Limits memory l = LibOutflowLimiter.configFor(account);
        LibOutflowRule.Meter storage m = LibOutflowLimiter.line(account).meter;
        return (LibOutflowRule.windowTotal(m), m.reserved, l.threshold, l.delay);
    }

    /**
     * @notice Whether `account` withdrawing `amount` of `asset` to `payee`
     *         now would wait, why (`LibOutflowRule.REASON_*`, 0 = it pays
     *         now), its value (1e18, 0 when there is no vouched price) and
     *         the wait. A protected account's withdrawal also waits its own
     *         delay, which this does not report.
     */
    function wouldWait(address account, uint8 kind, address asset, uint256 amount, address payee)
        external
        view
        returns (uint8 reason, uint256 value, uint64 delay)
    {
        LibOutflowRule.Verdict memory v = LibOutflowLimiter.assess(account, kind, asset, amount, payee);
        if (v.reason != 0) return (v.reason, v.value, v.delay);
        // #4230 — the vault's own line may hold it where the platform's
        // doesn't; the withdrawal asks both.
        (reason,, delay) = LibVaultLimit.verdict(account, kind, asset, amount, payee);
        value = v.value;
    }

    /**
     * @notice What the withdrawal limit says of queued payout `id` now, and
     *         until when it may hold it: the platform's line and the vault's
     *         own together.
     * @dev    The limit's part only: a lock, a co-signature still missing, a
     *         destination removed or a flagged recipient are read from the
     *         payout views. The dates move with a pause and with a raise of
     *         the account's delay. Refused for a payout that no longer waits.
     * @return reason    Why nothing can be paid now
     *                   (`LibOutflowRule.REASON_*`, 0 = something can).
     * @return payNow    What a release would pay now; 0 before `releaseAt`.
     * @return releaseAt The row's own time: nothing is paid before it.
     * @return nextAt    When to look again: the release time, the time the
     *                   rooms that hold it cover it or are full, or its next
     *                   date, whichever is first.
     * @return lastDate  From here only the vault's own room in the unit of
     *                   account holds the row.
     * @return endDate   From here nothing of the limit holds what is left.
     */
    function payoutWait(uint256 id)
        external
        view
        returns (uint8 reason, uint256 payNow, uint256 releaseAt, uint256 nextAt, uint256 lastDate, uint256 endDate)
    {
        LibVaipakam.PendingPayout storage row = LibVaipakam.storageSlot().pendingPayouts[id];
        if (row.state != LibProtectedAccount.ROW_QUEUED) revert LibProtectedAccount.RowNotQueued(id);
        releaseAt = LibProtectedAccount.releaseTime(id);
        (lastDate, endDate) = LibProtectedAccount.releaseDates(id);
        uint256 ownNext = lastDate;
        uint256 ownEnd = endDate;
        {
            uint256 vaultLast;
            uint256 vaultEnd;
            (reason, payNow, nextAt, vaultLast, vaultEnd) = LibVaultLimit.waitOf(row.user, id);
            if (vaultLast > lastDate) lastDate = vaultLast;
            if (vaultEnd > endDate) endDate = vaultEnd;
        }
        if (block.timestamp < releaseAt) return (0, 0, releaseAt, releaseAt, lastDate, endDate);
        // The vault's own line lets nothing go: the platform's isn't asked.
        if (payNow == 0) return (reason, 0, releaseAt, nextAt, lastDate, endDate);
        uint8 stage = LibProtectedAccount.releaseStage(id, LibProtectedAccount.escapeOpen());
        (LibOutflowRule.Ask memory a, LibOutflowRule.Release memory r,,,) = LibOutflowLimiter.planRow(
            LibProtectedAccount.heldRow(id, stage, payNow), LibOutflowLimiter.configFor(row.user)
        );
        if (r.payNow == payNow) return (0, payNow, releaseAt, nextAt, lastDate, endDate);
        if (stage != LibOutflowRule.STAGE_ORDINARY) ownNext = ownEnd;
        uint256 at = LibOutflowLimiter.sharedRoomAt(a, r);
        if (r.roomAt > at) at = r.roomAt;
        if (at != 0 && at < ownNext) ownNext = at;
        if (ownNext > nextAt) nextAt = ownNext;
        return (r.reason, r.payNow, releaseAt, nextAt, lastDate, endDate);
    }

    /**
     * @notice How much of `upTo` of the ERC-20 `asset` is `account`'s own
     *         addition from its wallet within the last 24 hours, not yet
     *         withdrawn: that part draws nothing from all vaults' room.
     */
    function ownAddition(address account, address asset, uint256 upTo) external view returns (uint256) {
        return LibOwnAdditions.available(account, asset, upTo);
    }

    /// @notice The rooms the ERC-20 `asset` has in its own units, where the
    ///         settings name them: what all vaults together have left, and what
    ///         `account`'s vault has left on the platform's record, with each
    ///         one's capacity. All zero for an asset that has none.
    function unitRooms(address account, address asset)
        external
        view
        returns (uint256 platformCap, uint256 platformLeft, uint256 vaultCap, uint256 vaultLeft)
    {
        IOutflowLimitConfig.UnitRoom memory u =
            IOutflowLimitConfig(LibOutflowLimiter.configAddress()).unitRoom(asset);
        if (u.vaultCap == 0) return (0, 0, 0, 0);
        platformLeft = LibOutflowRule.room(
            LibVaipakam.storageSlot().outflowPlatformUnitRoom[asset], u.platformCap, u.platformRefill
        );
        vaultLeft = LibOutflowRule.room(LibOutflowLimiter.line(account).unitRooms[asset], u.vaultCap, u.vaultRefill);
        return (u.platformCap, platformLeft, u.vaultCap, vaultLeft);
    }

    /**
     * @notice The most of `upTo` of the ERC-20 `asset` that `account` could
     *         withdraw to its own wallet now without waiting for this limit,
     *         on the platform's records and the vault's own;
     *         0 while the asset's price is not vouched for. A protected
     *         account's own delay is not reported here.
     */
    function payableNow(address account, address asset, uint256 upTo) external view returns (uint256) {
        address payee = LibProtectedAccount.manager(account);
        return LibVaultLimit.payableNow(
            account, asset, LibOutflowLimiter.payableNow(account, asset, upTo, payee), payee
        );
    }

    /// @notice When the platform's line counts change `number` of value `kind`,
    ///         or of the trusted address `who`; 0 when it was never told.
    function ownLimitNotedFrom(address account, uint8 kind, address who, uint64 number) external view returns (uint64) {
        return LibOwnLimits.notedFrom(account, kind, who, number);
    }
}
