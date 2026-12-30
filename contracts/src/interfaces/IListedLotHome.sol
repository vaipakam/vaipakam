// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.29;

/// @title  IListedLotHome
/// @notice The Diamond's one step that brings a listed lot back into its vault
///         (`VaultDepositoryFacet`). Everything in the Diamond that needs a lot
///         home reaches it by self-call, through `LibListingEscrow`.
interface IListedLotHome {
    /// @notice Bring home what the ended listing `key` of `vault` left behind,
    ///         and settle what the vault's owner is owed of it. Nothing where
    ///         nothing stayed behind; reverts with the token's reason while the
    ///         token still refuses.
    /// @return returned The units that came home, measured at the vault.
    function bringListedLotHome(address vault, bytes32 key) external returns (uint256 returned);
}
