// src/libraries/LibDepositoryLedger.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibBatchCredit} from "./LibBatchCredit.sol";
import {LibEncumbrance} from "./LibEncumbrance.sol";
import {IReadyTrim} from "../interfaces/IReadyTrim.sol";

/**
 * @title LibDepositoryLedger
 * @notice The depository ledger: what of each asset in a user's vault is the
 *         user's to take out through `VaultDepositoryFacet.withdrawFromVault`.
 * @dev    A vault holds two kinds of balance side by side. One is the
 *         owner's: what they deposited or adopted, and payments the protocol
 *         made to them that stayed in the vault (credited to a protected
 *         account's vault, kept there while it is locked, or a queued payout
 *         that was cancelled). The other is purpose-bound: an offer's escrow,
 *         a loan's collateral or rental prepayment, the NFT a lender has lent
 *         out, a claim owed to whoever now holds a position NFT, a reserve.
 *         The tracked ledger counts both, so it cannot by itself say which
 *         part the owner may take.
 *
 *         This ledger counts only the first kind, and the depository withdraw
 *         is bounded by `min(this ledger, tracked − liens − earmark)`. A
 *         purpose-bound balance never enters it, so it stays out of the
 *         withdraw's reach, and out of every other spend the owner asks for,
 *         as well as under the lien or reservation its own record keeps: two
 *         independent guards on the same money.
 *
 *         Credits: a depository deposit, an adoption, a payment credited to
 *         a protected account's vault, a payout kept in a locked vault, a
 *         cancelled queued payout. Debits: a depository withdraw (paid now
 *         or queued), and the owner spending free vault balance through
 *         another route (a vault-backed signed offer, the part of an
 *         auto-extension charge drawn beyond its reserve), which this ledger
 *         must cover. An unstake is a depository withdraw, and a perk is an
 *         owner's spend like any other. The two fees in the platform's token
 *         the payer agreed to (the Full tariff, the notification fee) are not
 *         refused by this ledger: each calls {capAtFree} after its payment,
 *         so it never says more than what is left. A fee the platform takes out of
 *         a loan's own money was never credited here and touches nothing here.
 *
 *         Written only through this library; storage is
 *         `LibVaipakam.Storage.depositoryHolding`, with the per-owner asset
 *         list `depositoryAssets` / `depositoryAssetListed`.
 */
library LibDepositoryLedger {
    /// @notice A withdraw or a spend asked for more than the ledger holds.
    ///         `holding` is what of the asset is the owner's own.
    error DepositoryHoldingExceeded(uint256 requested, uint256 holding);

    /// @notice The owner's depository holding of `asset` / `tokenId`.
    function holding(address user, address asset, uint256 tokenId) internal view returns (uint256) {
        return LibVaipakam.storageSlot().depositoryHolding[user][asset][tokenId];
    }

    /// @notice What the depository withdraw may take now: the depository
    ///         holding, never more than `free` (the tracked holding minus
    ///         liens minus earmark, capped at what the vault holds).
    function withdrawable(address user, address asset, uint256 tokenId, uint256 free)
        internal
        view
        returns (uint256)
    {
        uint256 h = holding(user, asset, tokenId);
        return h < free ? h : free;
    }

    /// @notice Credit `amount` to the owner's depository holding.
    ///         The first credit of `asset` for `user` also lists it in
    ///         `depositoryAssets`, so a deposited asset no loan or offer
    ///         names can still be found.
    /// @dev    The one place an account's own balance rises. A Ready balance
    ///         is lowered to what is recorded until now first
    ///         (`ReadyBalanceFacet.trimReady`), so what a fee or a missing
    ///         cover took from it never comes back with later money. Asked
    ///         only where a Ready record was ever used for the token.
    function credit(address user, address asset, uint256 tokenId, uint256 amount) internal {
        if (amount == 0) return;
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (tokenId == 0) {
            LibVaipakam.ReadyAsset storage x = s.readyAsset[user][asset];
            if (x.touched | x.epoch | x.pendingAskedAt != 0) {
                IReadyTrim(address(this)).trimReady(user, asset);
            }
        }
        s.depositoryHolding[user][asset][tokenId] += amount;
        // "And withdraw": counted for the open batch's caller (#3745).
        LibBatchCredit.onCredit(user, asset, tokenId, amount);
        if (!s.depositoryAssetListed[user][asset]) {
            s.depositoryAssetListed[user][asset] = true;
            s.depositoryAssets[user].push(asset);
        }
    }

    /// @notice A page of the asset contracts ever credited to `user`'s
    ///         depository holding, in first-credit order, and the list's
    ///         length. An asset stays listed after its holding returns to
    ///         zero.
    function assets(address user, uint256 offset, uint256 limit)
        internal
        view
        returns (address[] memory page, uint256 total)
    {
        address[] storage all = LibVaipakam.storageSlot().depositoryAssets[user];
        total = all.length;
        if (offset >= total) return (new address[](0), total);
        uint256 end = total - offset < limit ? total : offset + limit;
        page = new address[](end - offset);
        for (uint256 i = offset; i < end; ++i) {
            page[i - offset] = all[i];
        }
    }

    /// @notice Debit `amount` the owner takes or spends: a depository
    ///         withdraw, or any use of vault balance they already hold (an
    ///         advance repaid, a signed offer's stake, a lending balance, an
    ///         auction hold). The one debit, and it refuses above what the
    ///         ledger records as theirs, so money that rests in the vault for
    ///         somebody else can never be spent by its owner, whichever step
    ///         asks. The caller bounds `amount` by {withdrawable} first where
    ///         it can take the rest from the wallet.
    function debit(address user, address asset, uint256 tokenId, uint256 amount) internal {
        mapping(uint256 => uint256) storage m = LibVaipakam.storageSlot().depositoryHolding[user][asset];
        uint256 h = m[tokenId];
        if (amount > h) revert DepositoryHoldingExceeded(amount, h);
        unchecked {
            m[tokenId] = h - amount;
        }
        LibBatchCredit.onDebit(user, asset, tokenId, amount);
    }

    /// @notice After a payment that this ledger does not refuse, lower the
    ///         owner's holding of the ERC-20 `asset` to what is free in their
    ///         vault, when it says more.
    function capAtFree(address user, address asset) internal {
        uint256 h = holding(user, asset, 0);
        if (h == 0) return;
        uint256 free = LibEncumbrance.vaultFree(user, true, asset, 0);
        if (h > free) debit(user, asset, 0, h - free);
    }
}
