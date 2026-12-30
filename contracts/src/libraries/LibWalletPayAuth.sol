// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

/**
 * @title  LibWalletPayAuth
 * @author Vaipakam Developer Team
 * @notice The one-use permission every payment from a vault to its owner's
 *         wallet, an address on the account's list or its recovery address
 *         needs (the `Owner`, `OwnerAllowlisted` and `Recovery` classes of
 *         the vault outflow policy). It names exactly one account, asset, token id and amount, and is held in transient
 *         storage for the rest of the transaction, as the permissions of
 *         `LibSellerPayAuth` and `LibAdvancePayAuth` are.
 *
 *         Two permissions exist, and one never stands in for the other:
 *         - COUNTED, written only by the withdrawal limit
 *           (`OutflowLimitFacet`) for a payment it let go now, so a payment
 *           the policy makes under it has asked the limit;
 *         - RECOVERY, written only by the clawback and the recovered
 *           account's sweep (`RecoveryClawbackFacet`), which pay the recovery
 *           address the vault's own record names and which the limit does not
 *           count (VLT-056). It serves the `Recovery` class alone.
 *
 *         The policy host (`VaultOutflowFacet`) is the only reader. Which
 *         function may write either is held by `check-wallet-payouts.mjs`.
 * @dev    The stored amount is not a balance: a use takes the whole
 *         permission, and an amount that differs in either
 *         direction is refused.
 */
library LibWalletPayAuth {
    bytes32 private constant COUNTED = keccak256("vaipakam.walletpay.counted");
    bytes32 private constant RECOVERY = keccak256("vaipakam.walletpay.recovery");

    /// @notice A payment to an owner's wallet, an address on the account's
    ///         list or its recovery address that no permission of this
    ///         transaction names. Internal: every step that pays one asks for
    ///         its permission first.
    error WalletPaymentWithoutLimit(address account, address asset, uint256 tokenId, uint256 amount);

    /// @notice Permit one payment of exactly `amount` that the withdrawal
    ///         limit let go now. `id` is the waiting withdrawal it pays, 0 for
    ///         one that didn't wait; the vault checks it on its own record.
    function authorizeCounted(
        address account,
        uint8 kind,
        address asset,
        uint256 tokenId,
        uint256 amount,
        uint256 id
    ) internal {
        bytes32 key = _key(COUNTED, account, kind, asset, tokenId);
        _write(key, amount);
        _write(_rowKey(key), id);
    }

    /// @notice Permit one payment of exactly `amount` to the account's
    ///         recovery address, which the limit does not count.
    function authorizeRecovery(address account, uint8 kind, address asset, uint256 tokenId, uint256 amount) internal {
        _write(_key(RECOVERY, account, kind, asset, tokenId), amount);
    }

    /// @notice Use the permission for exactly this payment; refuses when
    ///         there is none, or when it is for another amount. Returns the
    ///         waiting withdrawal it pays (0 = none).
    function consume(bool recovery, address account, uint8 kind, address asset, uint256 tokenId, uint256 amount)
        internal
        returns (uint256 id)
    {
        bytes32 key = _key(recovery ? RECOVERY : COUNTED, account, kind, asset, tokenId);
        bytes32 rowKey = _rowKey(key);
        uint256 permitted;
        assembly ("memory-safe") {
            permitted := tload(key)
            id := tload(rowKey)
        }
        if (amount == 0 || permitted != amount) {
            revert WalletPaymentWithoutLimit(account, asset, tokenId, amount);
        }
        _write(key, 0);
        _write(rowKey, 0);
    }

    function _rowKey(bytes32 key) private pure returns (bytes32) {
        return bytes32(uint256(key) + 1);
    }

    function _key(bytes32 base, address account, uint8 kind, address asset, uint256 tokenId)
        private
        pure
        returns (bytes32)
    {
        return keccak256(abi.encode(base, account, kind, asset, tokenId));
    }

    function _write(bytes32 key, uint256 amount) private {
        assembly ("memory-safe") {
            tstore(key, amount)
        }
    }
}
