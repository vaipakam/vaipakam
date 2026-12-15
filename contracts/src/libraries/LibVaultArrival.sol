// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {IERC1155} from "@openzeppelin/contracts/token/ERC1155/IERC1155.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {LibVaipakam} from "./LibVaipakam.sol";
import {LibDelivery} from "./LibDelivery.sol";
import {LibDepositoryLedger} from "./LibDepositoryLedger.sol";
import {LibFacet} from "./LibFacet.sol";

/// @title LibVaultArrival
/// @notice #2624 — the one way the Diamond puts an asset into a user's vault
///         and books it. Every arrival here does three things together: it
///         checks that the vault named is `owner`'s own vault, it moves the
///         asset, and it raises `owner`'s tracked holding by what the vault
///         received (and, for a FREE arrival, the depository holding too, so
///         the owner may withdraw it).
/// @dev Before this library, each site that pushed into a vault from the
///      Diamond's own balance wrote the tracked holding by hand, next to the
///      push. A site that pushed and forgot the record left the claim or lien
///      it funds naming tokens the ledger did not hold, and a site that
///      recorded the requested amount after a measured push named tokens the
///      vault did not hold. Here the record is always the figure the push
///      returns.
///
///      The other places that raise the tracked holding are not Diamond
///      pushes and stay where they are, each listed with its reason in
///      `contracts/script/check-vault-arrival.mjs`: the vault outflow
///      policy (both sides of a vault-to-vault move), the vault deposit
///      entries (the owner's own deposit), the protected-account payment
///      writer, and the few that book what a vault measured itself.
///
///      Most arrivals take the vault the caller resolved, so a caller that
///      must resolve it under a sanctions exemption window keeps that window
///      around the resolution only, never around the token transfer. Those
///      arrivals refuse a vault that is not `owner`'s
///      ({IVaipakamErrors.VaultArrivalNotOwnersVault}), so the asset and the
///      record can never name different accounts. The two RECEIVING arrivals
///      resolve the vault themselves, under the close-out receive window, so
///      they need no such check: they serve the sanctioned-lock deposits,
///      which are inlined in facets with no room for it.
///
///      HELD arrivals back a claim, a lien or a custody row the caller writes
///      beside them, and add to the tracked holding only. FREE arrivals are
///      paid outright and add to the depository holding as well.
library LibVaultArrival {
    /// @dev Refuse a vault that is not `owner`'s own.
    function _requireOwnersVault(address owner, address vault) private view {
        if (owner == address(0) || LibVaipakam.storageSlot().userVaipakamVaults[owner] != vault) {
            revert IVaipakamErrors.VaultArrivalNotOwnersVault(owner, vault);
        }
    }

    /// @notice A FORCED arrival backing a ledger row: pushes `amount` of the
    ///         Diamond-held ERC-20 `asset` into `owner`'s `vault` and books
    ///         what arrived, which it returns (never more than `amount`). The
    ///         caller writes the returned figure into its own row. Zero is a
    ///         no-op.
    function heldMeasured(address owner, address vault, address asset, uint256 amount)
        internal
        returns (uint256 arrived)
    {
        if (amount == 0) return 0;
        _requireOwnersVault(owner, vault);
        arrived = LibDelivery.pushMeasured(asset, vault, amount);
        LibVaipakam.recordVaultDeposit(owner, asset, arrived);
    }

    /// @notice A VOLUNTARY arrival backing a ledger row: as {heldMeasured},
    ///         but refused unless the vault received all of `amount`.
    function heldExact(address owner, address vault, address asset, uint256 amount) internal {
        if (amount == 0) return;
        _requireOwnersVault(owner, vault);
        LibDelivery.pushExact(asset, vault, amount);
        LibVaipakam.recordVaultDeposit(owner, asset, amount);
    }

    /// @notice A VOLUNTARY arrival backing a ledger row that a third-party
    ///         `payer` funds straight into the vault (the Diamond stays out of
    ///         the path): refused unless all of `amount` arrived.
    function heldPulledExact(address payer, address owner, address vault, address asset, uint256 amount)
        internal
    {
        if (amount == 0) return;
        _requireOwnersVault(owner, vault);
        LibDelivery.pullExact(asset, payer, vault, amount);
        LibVaipakam.recordVaultDeposit(owner, asset, amount);
    }

    /// @dev `owner`'s vault, resolved under the close-out RECEIVE window: a
    ///      party flagged since the loan began is still paid into their
    ///      existing vault (the payment is claim-gated), and no vault is ever
    ///      created for a flagged wallet. The window covers the resolution
    ///      only, never the token transfer.
    function _receivingVault(address owner) private returns (address vault) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        s.sanctionedDepositExemptUser = owner;
        vault = LibFacet.getOrCreateVault(owner);
        s.sanctionedDepositExemptUser = address(0);
    }

    /// @notice {heldMeasured} into `owner`'s own vault, resolved here under
    ///         the close-out receive window (a FORCED close-out paying a party
    ///         who may have been flagged since).
    function heldMeasuredReceiving(address owner, address asset, uint256 amount)
        internal
        returns (uint256 arrived)
    {
        if (amount == 0) return 0;
        address vault = _receivingVault(owner);
        arrived = LibDelivery.pushMeasured(asset, vault, amount);
        LibVaipakam.recordVaultDeposit(owner, asset, arrived);
    }

    /// @notice {heldPulledExact} into `owner`'s own vault, resolved here under
    ///         the close-out receive window (a payer-funded close-out paying a
    ///         party who may have been flagged since).
    function heldPulledExactReceiving(address payer, address owner, address asset, uint256 amount) internal {
        if (amount == 0) return;
        address vault = _receivingVault(owner);
        LibDelivery.pullExact(asset, payer, vault, amount);
        LibVaipakam.recordVaultDeposit(owner, asset, amount);
    }

    /// @notice A FORCED arrival paid outright: as {heldMeasured}, and the
    ///         depository holding rises by what arrived, so it leaves only
    ///         through the owner's own withdrawal.
    function freeMeasured(address owner, address vault, address asset, uint256 amount)
        internal
        returns (uint256 arrived)
    {
        arrived = heldMeasured(owner, vault, asset, amount);
        LibDepositoryLedger.credit(owner, asset, 0, arrived);
    }

    /// @notice A VOLUNTARY arrival paid outright: as {heldExact}, and the
    ///         depository holding rises by `amount`.
    function freeExact(address owner, address vault, address asset, uint256 amount) internal {
        heldExact(owner, vault, asset, amount);
        LibDepositoryLedger.credit(owner, asset, 0, amount);
    }

    /// @notice An NFT arrival backing a ledger row: moves the Diamond-held
    ///         ERC-721 `tokenId` (`is721`, `amount` 1) or `amount` of the
    ///         ERC-1155 `tokenId` into `owner`'s `vault` and books it. The
    ///         vault's receive hook refuses a delivery it was not told to
    ///         expect, so a delivery that returns has arrived whole.
    function heldNFT(
        address owner,
        address vault,
        address asset,
        uint256 tokenId,
        uint256 amount,
        bool is721
    ) internal {
        _requireOwnersVault(owner, vault);
        if (is721) {
            IERC721(asset).safeTransferFrom(address(this), vault, tokenId);
            LibVaipakam.recordVaultDeposit(owner, asset, tokenId, 1);
        } else {
            IERC1155(asset).safeTransferFrom(address(this), vault, tokenId, amount, "");
            LibVaipakam.recordVaultDeposit(owner, asset, tokenId, amount);
        }
    }
}
