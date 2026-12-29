// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Vm} from "forge-std/Vm.sol";

/**
 * @title  RefusingReceiver
 * @notice A contract account that refuses every ERC-721 it is asked about
 *         and signs like a contract wallet.
 */
contract RefusingReceiver {
    error Refused();

    /// @notice The ERC-721 receiver question: always refused.
    function onERC721Received(address, address, uint256, bytes calldata) external pure returns (bytes4) {
        revert Refused();
    }

    /// @notice ERC-1271: every signature is good, so a party under test signs as before.
    function isValidSignature(bytes32, bytes calldata) external pure returns (bytes4) {
        return this.isValidSignature.selector;
    }
}

/**
 * @title  LibTestRefuse
 * @notice Turns a test's party into a {RefusingReceiver} at its own address.
 */
library LibTestRefuse {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    /// @notice `who` refuses every ERC-721 from now on.
    function refuse(address who) internal {
        vm.etch(who, type(RefusingReceiver).runtimeCode);
    }
}
