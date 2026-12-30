// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.29;

/// @title  IVaultListingLockers
/// @notice What the Diamond asks a vault about its listing lockers; the vault
///         answers with the code of `VaultListingLockers`.
interface IVaultListingLockers {
    function listingEscrowAddress(bytes32 key) external view returns (address);
    function openListingEscrow(bytes32 key, address asset, uint256 tokenId, address conduit)
        external
        returns (address escrow);
    function closeListingEscrow(bytes32 key) external returns (uint256 returned, uint256 kept);
    function bringBackLot(bytes32 key) external returns (uint256 returned);
    function listingLot(bytes32 key)
        external
        view
        returns (address locker, bool open, address asset, uint256 tokenId, uint256 units);
    function lotHeld(bytes32 key, address asset, uint256 tokenId) external view returns (uint256);
    function unitsHeld(address asset, uint256 tokenId) external view returns (uint256);
}
