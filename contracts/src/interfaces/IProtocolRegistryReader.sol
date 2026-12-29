// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.29;

/**
 * @title  IProtocolRegistryReader
 * @author Vaipakam Developer Team
 * @notice The read surface of {ProtocolRegistry} (#3272): what the Diamond's
 *         facets and every vault import to resolve a pointer. Governance's
 *         write surface stays on the contract itself.
 */
interface IProtocolRegistryReader {
    /// @notice `requirePointer` found pointer `key` never set.
    error PointerUnset(bytes32 key);

    /// @notice The value of pointer `key`, or `address(0)` when it was never set.
    function pointer(bytes32 key) external view returns (address);

    /// @notice The value of pointer `key`; reverts {PointerUnset} when unset.
    function requirePointer(bytes32 key) external view returns (address value);
}
