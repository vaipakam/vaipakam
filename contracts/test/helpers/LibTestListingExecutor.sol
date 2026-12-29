// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Vm} from "forge-std/Vm.sol";
import {LibTestStorageSlots} from "./LibTestStorageSlots.sol";

interface IListingExecutorRead {
    function getCollateralListingExecutor() external view returns (address);
}

/// @title  LibTestListingExecutor
/// @notice `PrepayListingFacet.setCollateralListingExecutor` refuses an
///         address that is not a contract bound to this Diamond (it reads
///         `vaipakamDiamond()` back). Suites that stand a mock or a plain
///         address in for the executor bind it first, so the setter sees what
///         a real executor initialized for this Diamond would answer.
library LibTestListingExecutor {
    Vm private constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    /// @notice Make `executor` answer `vaipakamDiamond()` with `diamond`.
    ///         An address with no code gets a one-byte stub first, so the
    ///         setter's code check passes.
    function bindTo(address executor, address diamond) internal {
        if (executor.code.length == 0) VM.etch(executor, hex"00");
        VM.mockCall(executor, abi.encodeWithSignature("vaipakamDiamond()"), abi.encode(diamond));
    }

    /// @notice Clear the Diamond's executor slot. The setter no longer takes
    ///         the zero address, so a suite that needs the "no executor" state
    ///         writes it directly, at the slot its own getter reads
    ///         (`Storage.collateralListingExecutor`, found by name, not by a
    ///         member number).
    function clear(address diamond) internal {
        address current = IListingExecutorRead(diamond).getCollateralListingExecutor();
        if (current == address(0)) return;
        LibTestStorageSlots.startRecording();
        IListingExecutorRead(diamond).getCollateralListingExecutor();
        bytes32 slot = LibTestStorageSlots.readSlot(diamond, 0, 160, uint160(current));
        uint256 word = uint256(VM.load(diamond, slot));
        VM.store(diamond, slot, bytes32(word & ~uint256(type(uint160).max)));
    }
}
