// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IProtocolRegistryReader} from "../../src/interfaces/IProtocolRegistryReader.sol";
import {RegistryKeys} from "../../src/governance/RegistryKeys.sol";
import {MockOutflowLimitConfig} from "./MockOutflowLimitConfig.sol";

/// @title  MockProtocolRegistry
/// @notice TEST CONVENIENCE ONLY — it must never back a deploy. A stand-in
///         for the Timelock-owned protocol registry the Diamond reads
///         (`IProtocolRegistryReader`) that anyone may set. `requirePointer`
///         reverts for an unset key, as the real registry does. The real
///         registry's delays and roles are tested against a real
///         ProtocolRegistry (ProtocolRegistryTest).
contract MockProtocolRegistry is IProtocolRegistryReader {
    address public immutable diamond;

    /// @notice #3206 — the withdrawal limit settings OUTFLOW_LIMIT answers
    ///         with while unset: open limits, so a suite not about the limit
    ///         withdraws as before.
    address public immutable defaultOutflowLimit;

    /// @param diamond_ kept for the callers that name their Diamond; the mock
    ///        reads nothing from it.
    constructor(address diamond_) {
        diamond = diamond_;
        defaultOutflowLimit = address(new MockOutflowLimitConfig());
    }

    mapping(bytes32 => address) private _pointer;

    function setPointer(bytes32 key, address value) external {
        _pointer[key] = value;
    }

    function pointer(bytes32 key) public view returns (address a) {
        a = _pointer[key];
        if (a == address(0) && key == RegistryKeys.OUTFLOW_LIMIT) return defaultOutflowLimit;
    }

    function requirePointer(bytes32 key) external view returns (address) {
        address a = pointer(key);
        if (a == address(0)) revert PointerUnset(key);
        return a;
    }
}
