// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

/// @notice The reads of `VaultCodeSet`, for the vault code's constructor: an
///         interface, so the vault code does not carry the set's creation code.
interface IVaultCodeSet {
    function LEDGER() external view returns (address);
    function OUTSIDE_CALLS() external view returns (address);
    function COMMITMENTS() external view returns (address);
}
