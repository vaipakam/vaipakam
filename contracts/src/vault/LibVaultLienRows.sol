// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaultLedgerStorage as L} from "./LibVaultLedgerStorage.sol";
import {LibVaultLienTypes as LT} from "./LibVaultLienTypes.sol";

/**
 * @title  LibVaultLienRows
 * @author Vaipakam Developer Team
 * @notice #3379 Stage B3 part 2 — the one rule for changing a vault's lien
 *         rows and the liened figure with them. Both vault code contracts
 *         that write rows run it: `VaultLedger` (the Diamond's changes to a
 *         lien it holds) and `VaultCommitments` (a lien opened under the
 *         owner's commitment), so there is one rule however a row moves.
 * @dev    Runs in the vault's own storage (both callers are delegatecalled).
 */
library LibVaultLienRows {
    /// @notice The lien `key` (class `class_`, `ref`) now holds `amount` of
    ///         `asset` #`tokenId` in this vault; 0 = released.
    event LienChanged(
        bytes32 indexed key, uint8 class_, uint256 ref, address asset, uint256 tokenId, uint256 amount
    );
    /// @notice The lien `key` opened under the owner's commitment `commitment`.
    event LienCommitted(bytes32 indexed key, bytes32 indexed commitment);

    /// @notice A lien class this record does not keep.
    error LienClassUnknown(uint8 class_);
    /// @notice A change that names another asset or id than the lien holds.
    error LienMismatch(bytes32 key, address asset, uint256 tokenId);
    /// @notice A decrease larger than the lien holds.
    error LienUnderflow(bytes32 key, uint256 requested, uint256 amount);
    /// @notice A change to a lien this vault does not hold.
    error LienMissing(bytes32 key);
    /// @notice An opening or a move onto a key that already holds a lien.
    error LienExists(bytes32 key);
    /// @notice A decrease of the liened figure below zero: the bookings
    ///         upstream have drifted (the same error as the ledger's).
    error LedgerUnderflow(uint8 figure, address asset, uint256 tokenId, uint256 requested, uint256 available);

    uint8 private constant LIENED = 1;

    /// @notice Raise or lower the lien of `class_` for `ref` by `amount`, and
    ///         the liened figure with it. The first raise opens the row; a
    ///         lowering to zero deletes it.
    function adjust(
        L.Layout storage l,
        uint8 class_,
        uint256 ref,
        address asset,
        uint256 tokenId,
        uint256 amount,
        bool up
    ) internal returns (bytes32 k) {
        if (class_ == LT.NONE || class_ > LT.RESERVE) revert LienClassUnknown(class_);
        k = LT.key(class_, ref);
        if (amount == 0) return k;
        LT.Lien storage r = l.liens[k];
        if (r.class_ == LT.NONE) {
            if (!up) revert LienMissing(k);
            r.class_ = class_;
            r.asset = asset;
            r.tokenId = tokenId;
            r.openedAt = uint64(block.timestamp);
            r.stampedAt = uint64(block.timestamp);
        } else if (r.asset != asset || r.tokenId != tokenId) {
            revert LienMismatch(k, asset, tokenId);
        }
        uint256 cur = r.amount;
        uint256 next;
        if (up) {
            next = cur + amount;
            l.liened[asset][tokenId] += amount;
        } else {
            if (amount > cur) revert LienUnderflow(k, amount, cur);
            next = cur - amount;
            uint256 agg = l.liened[asset][tokenId];
            if (amount > agg) revert LedgerUnderflow(LIENED, asset, tokenId, amount, agg);
            l.liened[asset][tokenId] = agg - amount;
        }
        if (next == 0) delete l.liens[k];
        else r.amount = next;
        emit LienChanged(k, class_, ref, asset, tokenId, next);
    }

    /// @notice Open a new lien of `class_` for `ref` holding `amount` of
    ///         `asset` #`tokenId`, under the owner's `commitment`. Refuses a
    ///         key that already holds a lien: an opening is never a top-up.
    function open(
        L.Layout storage l,
        uint8 class_,
        uint256 ref,
        address asset,
        uint256 tokenId,
        uint256 amount,
        bytes32 commitment
    ) internal {
        bytes32 k = LT.key(class_, ref);
        if (l.liens[k].class_ != LT.NONE) revert LienExists(k);
        adjust(l, class_, ref, asset, tokenId, amount, true);
        if (amount == 0) return;
        l.liens[k].commitment = commitment;
        emit LienCommitted(k, commitment);
    }
}
