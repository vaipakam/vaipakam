// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Vm} from "forge-std/Vm.sol";
import {LibVaipakam} from "../../src/libraries/LibVaipakam.sol";

/// @title  LibTestListingExecutor
/// @notice `PrepayListingFacet.setCollateralListingExecutor` refuses an
///         address that is not a contract bound to this Diamond (it reads
///         `vaipakamDiamond()` back). Suites that stand a mock or a plain
///         address in for the executor bind it first, so the setter sees what
///         a real executor initialized for this Diamond would answer.
library LibTestListingExecutor {
    Vm private constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    /// @dev Slot of `Storage.collateralListingExecutor` inside the Diamond's
    ///      namespace, as recorded in `storage-layout/layout.golden.json`
    ///      ("L|vaipakam|173|0|address|collateralListingExecutor").
    uint256 private constant EXECUTOR_SLOT_OFFSET = 173;

    /// @notice Make `executor` answer `vaipakamDiamond()` with `diamond`.
    ///         An address with no code gets a one-byte stub first, so the
    ///         setter's code check passes.
    function bindTo(address executor, address diamond) internal {
        if (executor.code.length == 0) VM.etch(executor, hex"00");
        VM.mockCall(executor, abi.encodeWithSignature("vaipakamDiamond()"), abi.encode(diamond));
    }

    /// @notice Clear the Diamond's executor slot. The setter no longer takes
    ///         the zero address, so a suite that needs the "no executor" state
    ///         writes it directly.
    function clear(address diamond) internal {
        VM.store(
            diamond,
            bytes32(uint256(LibVaipakam.VANGKI_STORAGE_POSITION) + EXECUTOR_SLOT_OFFSET),
            bytes32(0)
        );
    }
}
