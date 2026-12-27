// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {EnvNumbers} from "../../script/lib/EnvNumbers.sol";

/// @title  EnvNumbersTest
/// @notice A script's environment number that its type can't hold is refused
///         by name, where a plain cast would keep the low bits.
/// @dev    Each variable name is used by one test only: the environment is
///         shared by every test of the run.
contract EnvNumbersTest is Test {
    function u32(string calldata n) external view returns (uint32) {
        return EnvNumbers.u32(n);
    }

    function u32Or(string calldata n, uint256 d) external view returns (uint32) {
        return EnvNumbers.u32Or(n, d);
    }

    function u64(string calldata n) external view returns (uint64) {
        return EnvNumbers.u64(n);
    }

    function u64Or(string calldata n, uint256 d) external view returns (uint64) {
        return EnvNumbers.u64Or(n, d);
    }

    function u128Or(string calldata n, uint256 d) external view returns (uint128) {
        return EnvNumbers.u128Or(n, d);
    }

    function u160(string calldata n) external view returns (uint160) {
        return EnvNumbers.u160(n);
    }

    function _refused(string memory n, uint256 max) internal {
        vm.setEnv(n, vm.toString(max + 1));
        vm.expectRevert(abi.encodeWithSelector(EnvNumbers.EnvNumberTooLarge.selector, n, max + 1, max));
    }

    function test_TheLargestFigureIsReadAndOneMoreIsRefused() public {
        string memory n = "ENV_NUMBERS_TEST_WIDTH";
        vm.setEnv(n, vm.toString(uint256(type(uint32).max)));
        assertEq(this.u32(n), type(uint32).max);
        assertEq(this.u32Or(n, 1), type(uint32).max);
        _refused(n, type(uint32).max);
        this.u32(n);
        _refused(n, type(uint32).max);
        this.u32Or(n, 1);
        // The same figure is fine for a wider use.
        assertEq(this.u64(n), uint256(type(uint32).max) + 1);
        _refused(n, type(uint64).max);
        this.u64(n);
        _refused(n, type(uint64).max);
        this.u64Or(n, 1);
        _refused(n, type(uint128).max);
        this.u128Or(n, 1);
        _refused(n, type(uint160).max);
        this.u160(n);
    }

    function test_TheDefaultIsForAnUnsetVariable() public view {
        assertEq(this.u32Or("ENV_NUMBERS_TEST_UNSET", 7), 7);
        assertEq(this.u64Or("ENV_NUMBERS_TEST_UNSET", 8), 8);
        assertEq(this.u128Or("ENV_NUMBERS_TEST_UNSET", 9), 9);
    }
}
