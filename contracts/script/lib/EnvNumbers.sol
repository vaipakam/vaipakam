// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Vm} from "forge-std/Vm.sol";

/**
 * @title EnvNumbers
 * @notice The one reader of an environment number that a deploy script needs
 *         in a type narrower than uint256. A value the type cannot hold is
 *         refused, naming the variable.
 * @dev A plain cast keeps the low bits and says nothing: a chain id, a wait or
 *      a rate limit with one digit too many becomes another valid looking
 *      figure, and every later check, call and record sees only that one.
 *      `check-env-numbers.mjs` refuses a plain cast of an environment number
 *      in the scripts, so a new variable comes through here.
 *
 *      `VM.envOr` returns the default only for a variable that is not set.
 */
library EnvNumbers {
    Vm private constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    /// @param name  The environment variable.
    /// @param value What it holds.
    /// @param max   The largest figure its use can hold.
    error EnvNumberTooLarge(string name, uint256 value, uint256 max);

    /// @notice `name`, which must be set.
    function u32(string memory name) internal view returns (uint32) {
        return uint32(_fit(name, VM.envUint(name), type(uint32).max));
    }

    /// @notice `name`, or `fallbackValue` where it is not set.
    function u32Or(string memory name, uint256 fallbackValue) internal view returns (uint32) {
        return uint32(_fit(name, VM.envOr(name, fallbackValue), type(uint32).max));
    }

    /// @notice `name`, which must be set.
    function u64(string memory name) internal view returns (uint64) {
        return uint64(_fit(name, VM.envUint(name), type(uint64).max));
    }

    /// @notice `name`, or `fallbackValue` where it is not set.
    function u64Or(string memory name, uint256 fallbackValue) internal view returns (uint64) {
        return uint64(_fit(name, VM.envOr(name, fallbackValue), type(uint64).max));
    }

    /// @notice `name`, or `fallbackValue` where it is not set.
    function u128Or(string memory name, uint256 fallbackValue) internal view returns (uint128) {
        return uint128(_fit(name, VM.envOr(name, fallbackValue), type(uint128).max));
    }

    /// @notice `name`, which must be set.
    function u160(string memory name) internal view returns (uint160) {
        return uint160(_fit(name, VM.envUint(name), type(uint160).max));
    }

    function _fit(string memory name, uint256 value, uint256 max) private pure returns (uint256) {
        if (value > max) revert EnvNumberTooLarge(name, value, max);
        return value;
    }
}
