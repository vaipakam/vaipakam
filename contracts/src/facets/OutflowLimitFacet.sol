// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibOutflowLimiter} from "../libraries/LibOutflowLimiter.sol";
import {IOutflowLimitConfig} from "../interfaces/IOutflowLimitConfig.sol";

/**
 * @title  OutflowLimitFacet
 * @author Vaipakam Developer Team
 * @notice The one runtime host of the withdrawal limit (#3206,
 *         `LibOutflowLimiter`): the two `address(this)`-gated entries the
 *         wallet-paying steps self-call (the owner's Withdraw in
 *         `LibVaultWithdraw`, the release and the escape in
 *         `VaultPayoutFacet`), and the reads the app shows before a
 *         withdrawal is signed: the threshold, the account's 24-hour total,
 *         the wait, and the vault's and the platform's room.
 * @dev    Holds no state of its own; the limit's state is in the Diamond's
 *         storage, written only by `LibOutflowLimiter`, and its settings are
 *         in the standalone `OutflowLimitConfig` the protocol registry names.
 */
contract OutflowLimitFacet {
    modifier onlySelf() {
        if (msg.sender != address(this)) revert LibOutflowLimiter.OutflowLimitOnlyDiamondInternal(msg.sender);
        _;
    }

    // ─── Self-call entries ───────────────────────────────────────────────

    /**
     * @notice Apply the limit to a new withdrawal of `amount` of `asset` by
     *         `account`. Diamond only.
     * @param queued   The withdrawal is queued whatever the limit says (a
     *                 protected account's): its value is reserved, nothing
     *                 is counted yet.
     * @param escaping The escape withdrawal: counted, never made to wait.
     * @return reason   Why it waits (`LibOutflowLimiter.REASON_*`, 0 = pays now).
     * @return recorded Its value in whole units, reserved while it is queued.
     * @return delay    The limit's wait (0 when the limit does not hold it).
     */
    function limitWithdraw(address account, uint8 kind, address asset, uint256 amount, bool queued, bool escaping)
        external
        onlySelf
        returns (uint8 reason, uint128 recorded, uint64 delay)
    {
        return LibOutflowLimiter.onWithdraw(account, kind, asset, amount, queued, escaping);
    }

    /**
     * @notice Apply the limit to the release of a queued row. Diamond only.
     *         Reverts while the asset's price is not vouched for, while the
     *         settings are in another unit of account, or while either room
     *         is empty; the row then stays queued.
     * @return payNow   The whole row, or the part the rooms allow now.
     * @return released The share of the row's recorded value released.
     */
    function limitRelease(address account, uint8 kind, address asset, uint256 amount, uint128 recorded, bool escaping)
        external
        onlySelf
        returns (uint256 payNow, uint128 released)
    {
        return LibOutflowLimiter.onRelease(account, kind, asset, amount, recorded, escaping);
    }

    // ─── Reads ───────────────────────────────────────────────────────────

    /// @notice The settings contract and its live settings.
    function outflowLimits() external view returns (address config, IOutflowLimitConfig.Limits memory limits) {
        config = LibOutflowLimiter.configAddress();
        limits = IOutflowLimitConfig(config).limits();
    }

    /// @notice All vaults' room for `asset` now, its capacity and refill time
    ///         (unit of account, 1e18). An asset with no price has no room.
    function withdrawRoom(address asset) external view returns (uint256 capacity, uint256 roomNow, uint256 refill) {
        IOutflowLimitConfig.Limits memory l = LibOutflowLimiter.config();
        roomNow = LibOutflowLimiter.room(
            LibVaipakam.storageSlot().outflowPlatformRoom[asset], l.platformCap, l.platformRefill
        );
        return (l.platformCap, roomNow, l.platformRefill);
    }

    /// @notice `account`'s vault's room for `asset` now, its capacity and
    ///         refill time (unit of account, 1e18).
    function vaultWithdrawRoom(address account, address asset)
        external
        view
        returns (uint256 capacity, uint256 roomNow, uint256 refill)
    {
        IOutflowLimitConfig.Limits memory l = LibOutflowLimiter.config();
        roomNow = LibOutflowLimiter.room(
            LibVaipakam.storageSlot().outflowVaultRoom[account][asset], l.vaultCap, l.vaultRefill
        );
        return (l.vaultCap, roomNow, l.vaultRefill);
    }

    /**
     * @notice `account`'s standing against the threshold: what it paid to a
     *         wallet over the current hour and the 24 before it, and what it
     *         has queued, both in whole units of the unit of account, with
     *         the threshold (1e18) and the wait in force.
     */
    function withdrawWindow(address account)
        external
        view
        returns (uint256 windowTotal, uint256 reserved, uint256 threshold, uint64 delay)
    {
        IOutflowLimitConfig.Limits memory l = LibOutflowLimiter.config();
        LibVaipakam.OutflowMeter storage m = LibVaipakam.storageSlot().outflowMeter[account];
        return (LibOutflowLimiter.windowTotal(m), m.reserved, l.threshold, l.delay);
    }

    /**
     * @notice Whether `account` withdrawing `amount` of `asset` to a wallet
     *         now would wait, why (`LibOutflowLimiter.REASON_*`, 0 = it pays
     *         now), its value (1e18, 0 when there is no vouched price) and
     *         the wait. A protected account's withdrawal also waits its own
     *         delay, which this does not report.
     */
    function wouldWait(address account, uint8 kind, address asset, uint256 amount)
        external
        view
        returns (uint8 reason, uint256 value, uint64 delay)
    {
        LibOutflowLimiter.Verdict memory v = LibOutflowLimiter.assess(account, kind, asset, amount);
        return (v.reason, v.value, v.reason == 0 ? 0 : v.delay);
    }
}
