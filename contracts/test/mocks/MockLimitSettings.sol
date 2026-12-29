// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IOutflowLimitConfig} from "../../src/interfaces/IOutflowLimitConfig.sol";
import {RegistryKeys} from "../../src/governance/RegistryKeys.sol";

interface IPointer {
    function pointer(bytes32 key) external view returns (address);
}

/// @notice The settings a test vault's own line of the withdrawal limit reads:
///         whatever the test registry names now, so both lines read one
///         figure when a suite sets it. On a chain the two name one contract
///         (`OutflowLimitConfig`), which the launch list checks. {set} gives
///         the vault's line figures of its own.
contract MockLimitSettings is IOutflowLimitConfig {
    address private immutable REGISTRY;
    address public own;

    constructor(address registry) {
        REGISTRY = registry;
    }

    function limits() external view returns (Limits memory) {
        return IOutflowLimitConfig(_at()).limits();
    }

    function trustedMost() external view returns (uint64) {
        return IOutflowLimitConfig(_at()).trustedMost();
    }

    function unitRoom(address asset) external view returns (UnitRoom memory) {
        return IOutflowLimitConfig(_at()).unitRoom(asset);
    }

    function _at() private view returns (address) {
        return own == address(0) ? IPointer(REGISTRY).pointer(RegistryKeys.OUTFLOW_LIMIT) : own;
    }

    function set(address config) external {
        own = config;
    }
}
