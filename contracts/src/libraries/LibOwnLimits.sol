// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibSettingsVersion} from "./LibSettingsVersion.sol";
import {LibVaipakam} from "./LibVaipakam.sol";
import {LibPriceGuard} from "./LibPriceGuard.sol";
import {LibOwnLimitRule as R} from "./LibOwnLimitRule.sol";
import {IOutflowLimitConfig} from "../interfaces/IOutflowLimitConfig.sol";
import {VaultLimit} from "../vault/VaultLimit.sol";

/**
 * @title  LibOwnLimits
 * @author Vaipakam Developer Team
 * @notice #4230 — the platform's side of an owner's own withdrawal settings
 *         and trusted addresses (VLT-094, VLT-095). The vault keeps them; the
 *         platform keeps only WHEN it learned of what loosens, so a fault in
 *         either line alone never skips a wait (VLT-730):
 *         - a value no looser than the platform's own applies at once;
 *         - a looser one, or a trusted address, only when the vault says it
 *           counts AND the platform has known this very change for the delay,
 *           by the date it wrote down when it learned of it;
 *         - every value is held inside the platform's bounds;
 *         - a vault that can't be read leaves the platform's own values.
 *         A lock that ends the vault's epoch before the platform's date ends
 *         that date too; one that had passed stays.
 */
library LibOwnLimits {
    /// @dev The most gas one read of a vault's own settings may take.
    uint256 private constant OWN_READ_GAS = 250_000;

    /// @notice The platform learned of a change that loosens `account`'s
    ///         withdrawal limit, and its line counts it from `from`. `kind` 0
    ///         threshold, 1 delay, 2 room (`value` the figure, 0 = the
    ///         platform's own), 3 the trusted address `who` (`value` its
    ///         generation as a destination).
    event OwnLimitNoted(
        address indexed account, uint8 indexed kind, address indexed who, uint64 number, uint256 value, uint64 from
    );

    /// @notice There is no value of this kind.
    error OwnLimitKindUnknown(uint8 kind);
    /// @notice The vault did not state its settings, so nothing was noted.
    error OwnLimitUnread(address account);
    /// @notice The account is locked: the platform's clock starts after it.
    error OwnLimitWhileLocked(address account);

    /**
     * @notice `l` as it binds `account` paying `payee` on the platform's
     *         line, and whether the payment skips the threshold's wait.
     */
    function applied(address account, address payee, IOutflowLimitConfig.Limits memory l)
        internal
        view
        returns (IOutflowLimitConfig.Limits memory, bool trusted)
    {
        address vault = LibVaipakam.storageSlot().userVaipakamVaults[account];
        if (vault == address(0)) return (l, false);
        (bool ok, uint256[11] memory w) = _read(vault, payee);
        if (!ok) return (l, false);
        uint256 t = _value(account, vault, R.THRESHOLD, w, l);
        uint256 d = _value(account, vault, R.DELAY, w, l);
        uint256 r = _value(account, vault, R.ROOM, w, l);
        trusted = w[R.W_TRUST] & R.COUNTS != 0 && _known(account, vault, R.TRUST, payee, w[R.W_TRUST], w[R.W_EPOCH]);
        return (R.set(l, t, d, r), trusted);
    }

    /**
     * @notice Note what `account`'s vault states now of value `kind`, or of
     *         the trusted address `who`, and start the platform's clock for
     *         each change it did not know. Nothing is taken from the caller:
     *         the vault is read.
     * @return from When the newest of them counts on the platform's line; 0
     *              when there is none that loosens.
     */
    function note(address account, uint8 kind, address who, IOutflowLimitConfig.Limits memory l)
        internal
        returns (uint64 from)
    {
        if (kind > R.TRUST) revert OwnLimitKindUnknown(kind);
        address vault = LibVaipakam.storageSlot().userVaipakamVaults[account];
        if (vault == address(0)) revert OwnLimitUnread(account);
        (bool ok, uint256[11] memory w) = _read(vault, who);
        if (!ok) revert OwnLimitUnread(account);
        if (w[R.W_EPOCH] & R.VAULT_LOCKED != 0) revert OwnLimitWhileLocked(account);
        uint256 wait = _value(account, vault, R.DELAY, w, l);
        {
            uint256 own = _protectedDelay(vault);
            if (own > wait) wait = own;
        }
        uint64 at = uint64(block.timestamp + wait);
        if (kind == R.TRUST) return _note(account, vault, kind, who, w[R.W_TRUST], w[R.W_EPOCH], at);
        // The oldest first, so the newest one's date is returned.
        for (uint256 j = 3; j != 0; --j) {
            uint256 item = w[uint256(kind) * 3 + j - 1];
            if (item == 0 || !R.looser(kind, R.effective(kind, R.valueOf(item), l), R.platformValue(kind, l))) continue;
            from = _note(account, vault, kind, address(0), item, w[R.W_EPOCH], at);
        }
    }

    /// @notice When the platform's line counts change `number` of `kind`, or
    ///         of the trusted address `who` (0 = it was never told of it).
    function notedFrom(address account, uint8 kind, address who, uint64 number) internal view returns (uint64) {
        return LibVaipakam.storageSlot().ownLimitStamp[account][_key(kind, who, number)].from;
    }

    // ─── Internals ───────────────────────────────────────────────────────

    /// @dev The figure of `kind` on the platform's line: the vault's newest
    ///      statement that counts and that the platform takes, else its own.
    function _value(
        address account,
        address vault,
        uint8 kind,
        uint256[11] memory w,
        IOutflowLimitConfig.Limits memory l
    ) private view returns (uint256) {
        uint256 ours = R.platformValue(kind, l);
        for (uint256 j; j < 3; ++j) {
            uint256 item = w[uint256(kind) * 3 + j];
            if (item & R.COUNTS == 0) continue;
            uint256 v = R.effective(kind, R.valueOf(item), l);
            if (!R.looser(kind, v, ours) || _known(account, vault, kind, address(0), item, w[R.W_EPOCH])) return v;
        }
        return ours;
    }

    /// @dev Whether the platform has known the change `item` for its delay.
    function _known(address account, address vault, uint8 kind, address who, uint256 item, uint256 epoch)
        private
        view
        returns (bool)
    {
        LibVaipakam.OwnLimitStamp storage st =
            LibVaipakam.storageSlot().ownLimitStamp[account][_key(kind, who, R.numberOf(item))];
        return st.from != 0 && block.timestamp >= st.from && st.value == R.valueOf(item)
            && _alive(vault, st, epoch);
    }

    /// @dev Whether the epoch a date was written in runs, or ended strictly
    ///      later than the date; one that can't be read did not.
    function _alive(address vault, LibVaipakam.OwnLimitStamp storage st, uint256 epoch) private view returns (bool) {
        uint64 noted = st.epoch;
        if (noted == uint64(epoch)) return true;
        return epochEnd(vault, noted) > st.from;
    }

    /// @notice When `vault`'s protection epoch `epoch` ended, by the vault's
    ///         own record; 0 while it runs, and where it can't be read.
    function epochEnd(address vault, uint64 epoch) internal view returns (uint256) {
        (bool ok, bytes memory ret) = _vaultRead(vault, abi.encodeCall(VaultLimit.limitEpochEnd, (epoch)));
        return ok && ret.length == 32 ? uint256(bytes32(ret)) : 0;
    }

    function _note(
        address account,
        address vault,
        uint8 kind,
        address who,
        uint256 item,
        uint256 epoch,
        uint64 at
    ) private returns (uint64) {
        if (item & R.STATED == 0) return 0;
        uint64 number = R.numberOf(item);
        LibVaipakam.OwnLimitStamp storage st =
            LibVaipakam.storageSlot().ownLimitStamp[account][_key(kind, who, number)];
        uint128 value = R.valueOf(item);
        // Known already: its date never moves.
        if (st.from != 0 && st.value == value && _alive(vault, st, epoch)) return st.from;
        // VLT-751 — a new vault's first higher threshold, and its first trusted
        // address, apply at once: only what the vault itself counts already,
        // while the platform, by its own record, knows the vault as new.
        if (
            item & R.COUNTS != 0 && (kind == R.THRESHOLD || kind == R.TRUST)
                && LibSettingsVersion.takeFirstChoice(account, kind)
        ) at = uint64(block.timestamp);
        st.value = value;
        st.from = at;
        st.epoch = uint64(epoch);
        emit OwnLimitNoted(account, kind, who, number, value, at);
        return at;
    }

    function _key(uint8 kind, address who, uint64 number) private pure returns (bytes32) {
        return bytes32((uint256(kind) << 248) | (uint256(number) << 160) | uint256(uint160(who)));
    }

    /// @dev A protected account's own delay by its vault, 0 without one. One
    ///      that can't be read reverts: the date would be too early.
    function _protectedDelay(address vault) private view returns (uint256) {
        (bool enabled,, uint32 delay) = IOwnLimitVault(vault).protectionCore();
        return enabled ? delay : 0;
    }

    /// @dev What the vault states, as plain words: every figure is held in
    ///      its bounds where it is used.
    function _read(address vault, address who) private view returns (bool ok, uint256[11] memory w) {
        bytes memory ret;
        (ok, ret) = _vaultRead(vault, abi.encodeCall(VaultLimit.limitOwn, (who)));
        if (!ok || ret.length != 32 * R.WORDS) return (false, w);
        return (true, abi.decode(ret, (uint256[11])));
    }

    /// @dev One read of the vault's line with a bound on its gas. Too little
    ///      gas for the whole of it reverts, so the caller's gas never picks
    ///      the platform's own, looser figure over the owner's tighter one.
    function _vaultRead(address vault, bytes memory data) private view returns (bool ok, bytes memory ret) {
        if (gasleft() < (OWN_READ_GAS * 64) / 63 + LibPriceGuard.CALL_OVERHEAD_GAS) {
            revert LibPriceGuard.PriceReadOutOfGas();
        }
        (ok, ret) = vault.staticcall{gas: OWN_READ_GAS}(abi.encodeCall(IOwnLimitVault.limit, (data)));
        if (!ok || ret.length < 64) return (false, "");
        // `limit(bytes)` answers with ABI bytes: offset 32, a length, the data.
        uint256 offset;
        uint256 length;
        assembly ("memory-safe") {
            offset := mload(add(ret, 0x20))
            length := mload(add(ret, 0x40))
        }
        if (offset != 32 || length > ret.length - 64) return (false, "");
        return (true, abi.decode(ret, (bytes)));
    }
}

/// @dev What the platform reads of a vault here.
interface IOwnLimitVault {
    function limit(bytes calldata data) external returns (bytes memory);
    function protectionCore() external view returns (bool enabled, bool locked, uint32 delay);
}
