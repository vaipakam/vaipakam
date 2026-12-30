// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibVaultLimitStorage} from "../vault/LibVaultLimitStorage.sol";
import {VaultLimit} from "../vault/VaultLimit.sol";

/// @dev The vault's one door to its own line of the withdrawal limit. The
///      same entry serves a read (staticcall) and a write (call).
interface IVaultLimitDoor {
    function limit(bytes calldata data) external returns (bytes memory);
}

interface IVaultLimitView {
    function limit(bytes calldata data) external view returns (bytes memory);
}

/**
 * @title  LibVaultLimit
 * @author Vaipakam Developer Team
 * @notice #4230 — how the platform speaks to a vault's own line of the
 *         withdrawal limit (`VaultLimit`): it asks what that line says before
 *         it pays, hands it every withdrawal that waits, and tells it of a
 *         cancel. The vault decides again, alone, at the payment itself.
 */
library LibVaultLimit {
    /// @notice What the vault's own line says of `account` withdrawing
    ///         `amount` to `to` now: why it would wait (0 = it would not) and the
    ///         wait. An account with no vault has nothing to withdraw.
    function verdict(address account, uint8 kind, address asset, uint256 amount, address to)
        internal
        view
        returns (uint8 reason, uint256 value, uint64 delay)
    {
        address vault = _vault(account);
        if (vault == address(0)) return (0, 0, 0);
        return abi.decode(
            IVaultLimitView(vault).limit(abi.encodeCall(VaultLimit.limitVerdict, (_erc20(kind), asset, amount, to))),
            (uint8, uint256, uint64)
        );
    }

    /// @notice The most of `upTo` of the ERC-20 `asset` the vault's own line
    ///         lets `account` withdraw at once.
    function payableNow(address account, address asset, uint256 upTo, address to) internal view returns (uint256) {
        address vault = _vault(account);
        if (vault == address(0) || upTo == 0) return upTo;
        return abi.decode(
            IVaultLimitView(vault).limit(abi.encodeCall(VaultLimit.limitPayableNow, (asset, upTo, to))), (uint256)
        );
    }

    /// @notice Hand a waiting withdrawal to the vault under the platform's
    ///         number `id`. The vault stamps and values it itself.
    function ask(
        address account,
        uint256 id,
        uint8 kind,
        address asset,
        uint256 tokenId,
        uint256 amount,
        address recipient
    ) internal {
        IVaultLimitDoor(_vault(account)).limit(
            abi.encodeCall(VaultLimit.limitAsk, (id, _erc20(kind), asset, tokenId, amount, recipient))
        );
    }

    /// @notice End withdrawal `id` in the vault, unless its owner, a signer or
    ///         a lock ended it there already.
    function end(address account, uint256 id) internal {
        (, bool waiting) = row(account, id);
        if (waiting) IVaultLimitDoor(_vault(account)).limit(abi.encodeCall(VaultLimit.limitEnd, (id)));
    }

    /// @notice When withdrawal `id` may be paid by the vault's own record, and
    ///         whether it still waits there.
    function row(address account, uint256 id) internal view returns (uint256 readyAt, bool waiting) {
        (, readyAt, waiting) = abi.decode(
            IVaultLimitView(_vault(account)).limit(abi.encodeCall(VaultLimit.limitRow, (id))),
            (LibVaultLimitStorage.Row, uint256, bool)
        );
    }

    /// @notice How much of withdrawal `id` the vault's own line lets go now.
    ///         Reverts with its reason where that is nothing.
    function releasable(address account, uint256 id) internal view returns (uint256) {
        return abi.decode(
            IVaultLimitView(_vault(account)).limit(abi.encodeCall(VaultLimit.limitReleasable, (id))), (uint256)
        );
    }

    /// @notice What the vault's own line says of withdrawal `id` now, for a
    ///         reader ({VaultLimit.limitWait}). Refused for one that no longer
    ///         waits there.
    function waitOf(address account, uint256 id)
        internal
        view
        returns (uint8 reason, uint256 payNow, uint256 nextAt, uint256 lastDate, uint256 endDate)
    {
        return abi.decode(
            IVaultLimitView(_vault(account)).limit(abi.encodeCall(VaultLimit.limitWait, (id))),
            (uint8, uint256, uint256, uint256, uint256)
        );
    }

    function _vault(address account) private view returns (address) {
        return LibVaipakam.storageSlot().userVaipakamVaults[account];
    }

    function _erc20(uint8 kind) private pure returns (bool) {
        return kind == uint8(LibVaipakam.AssetType.ERC20);
    }
}
