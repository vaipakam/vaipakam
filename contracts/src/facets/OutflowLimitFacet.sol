// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {LibWithdrawalDelay} from "../libraries/LibWithdrawalDelay.sol";
import {LibOutflowLimiter} from "../libraries/LibOutflowLimiter.sol";
import {LibOutflowRule} from "../libraries/LibOutflowRule.sol";
import {LibOwnLimits} from "../libraries/LibOwnLimits.sol";
import {LibWalletPayAuth} from "../libraries/LibWalletPayAuth.sol";

/**
 * @title  OutflowLimitFacet
 * @author Vaipakam Developer Team
 * @notice The one runtime host of the withdrawal limit (#3206,
 *         `LibOutflowLimiter`): the `address(this)`-gated entries the
 *         wallet-paying steps self-call (the owner's Withdraw in
 *         `LibVaultWithdraw`, the release and the escape in
 *         `VaultPayoutFacet`), the entry that counts what the platform itself
 *         pays out (`VaultOutflowFacet`, `TreasuryFeeFacet`), and the step
 *         that tells the platform's line of an owner's own setting. It also
 *         hosts the read of the withdrawal delay in force. Every other read
 *         of the limit is on `OutflowLimitViewFacet`.
 * @dev    Holds no state of its own; the limit's state is in the Diamond's
 *         storage, written only by `LibOutflowLimiter`, and its settings are
 *         in the standalone `OutflowLimitConfig` the protocol registry names.
 */
contract OutflowLimitFacet is IVaipakamErrors {
    modifier onlySelf() {
        if (msg.sender != address(this)) revert LibOutflowLimiter.OutflowLimitOnlyDiamondInternal(msg.sender);
        _;
    }

    // ─── Self-call entries ───────────────────────────────────────────────

    /**
     * @notice Apply the limit to a new withdrawal of `amount` of `asset` by
     *         `account`. Diamond only.
     * @dev    A withdrawal it lets go now is permitted at the payment host
     *         (`VaultOutflowFacet`), for exactly this account, asset, id and
     *         amount and once ({LibWalletPayAuth}). A queued one is permitted
     *         by its release.
     * @param payee    The wallet it is asked to: one the owner trusts isn't
     *                 held by the threshold (VLT-095).
     * @param queued   The withdrawal is queued whatever the limit says (a
     *                 protected account's): its value is reserved, nothing
     *                 is counted yet.
     * @param escaping The escape withdrawal: counted, never made to wait.
     * @return h        What the limit answers and the row keeps
     *                  ({LibOutflowLimiter.Hold}).
     */
    function limitWithdraw(
        address account,
        uint8 kind,
        address asset,
        uint256 tokenId,
        uint256 amount,
        address payee,
        bool queued,
        bool escaping
    ) external onlySelf returns (LibOutflowLimiter.Hold memory h) {
        h = LibOutflowLimiter.onWithdraw(account, kind, asset, amount, payee, queued, escaping);
        if (!queued && h.reason == LibOutflowRule.REASON_NONE) {
            LibWalletPayAuth.authorizeCounted(account, kind, asset, tokenId, amount, 0);
        }
    }

    /**
     * @notice Apply the limit to the release of a queued row. Diamond only.
     *         Before the row's last date it reverts while the asset's price
     *         is not vouched for, unless its source has ended (then the row
     *         is paid whole), while the settings are in another unit of
     *         account, or while a room is empty; from that date only while
     *         the vault's own room is empty, and from the end never. The row
     *         stays queued on a refusal. What it lets go is permitted at the
     *         payment host, once and exactly ({LibWalletPayAuth}), for the
     *         row's number, which the vault checks on its own record when it
     *         pays.
     * @param h         The row, and how far the limit still binds it
     *                  ({LibOutflowLimiter.Held}).
     * @return payNow   The whole row, or the part the rooms allow now.
     * @return released The share of the row's recorded value released.
     */
    function limitRelease(LibOutflowLimiter.Held calldata h)
        external
        onlySelf
        returns (uint256 payNow, uint128 released)
    {
        (payNow, released) = LibOutflowLimiter.onRelease(h);
        LibWalletPayAuth.authorizeCounted(h.account, h.kind, h.asset, h.tokenId, payNow, h.id);
    }

    /**
     * @notice Count a payment that is no withdrawal and has just left the
     *         platform (a fee, a bonus, a share of one) in the rooms all
     *         vaults share ({LibOutflowLimiter.onPlatformOutflow}).
     */
    function countPlatformOutflow(address asset, uint256 amount) external onlySelf {
        LibOutflowLimiter.onPlatformOutflow(asset, amount);
    }

    // ─── The owner's own settings ────────────────────────────────────────

    /**
     * @notice Tell the platform's line of the limit of a looser value the
     *         owner of `account`'s vault set (`kind` 0 threshold, 1 delay, 2
     *         room), or of the trusted address `who` (3). Open to anyone: it
     *         takes nothing from the caller and reads the vault. The vault
     *         runs it as the last thing in the owner's step; it is needed again
     *         only where that failed, or where a lock ended the platform's date.
     * @return from When the platform's line counts the newest one; 0 when
     *              there is none that loosens.
     */
    function noteOwnLimit(address account, uint8 kind, address who) external returns (uint64 from) {
        return LibOwnLimits.note(account, kind, who, LibOutflowLimiter.config());
    }

    // ─── The withdrawal delay ────────────────────────────────────────────

    /**
     * @notice #4211 — the withdrawal delay in force for `account` now, in
     *         seconds: its own where protected mode is on and a delay is in
     *         force, else the every-account delay of the limit's settings
     *         contract, kept within 12 to 72 hours (24 hours while none is
     *         named, 72 while the one named does not answer). `account` 0
     *         reads the every-account delay.
     * @dev    The one host of `LibWithdrawalDelay`; a step a holder chooses
     *         asks it by self-call (`LibHolderStepGuard`).
     */
    function withdrawalDelayOf(address account) external view returns (uint256) {
        return LibWithdrawalDelay.inForce(account);
    }
}
