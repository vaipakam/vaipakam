// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {VaipakamVaultImplementation} from "../src/VaipakamVaultImplementation.sol";
import {VaultCodeSet} from "../src/vault/VaultCodeSet.sol";
import {LibTestVaultEndpoints} from "./helpers/LibTestVaultEndpoints.sol";

/// @dev A code set naming the real ledger and commitments code, and no
///      outside-calls code.
contract CodeSetMissingOutsideCalls {
    address public immutable LEDGER;
    address public immutable COMMITMENTS;
    address public constant OUTSIDE_CALLS = address(0);

    constructor(VaultCodeSet real) {
        LEDGER = real.LEDGER();
        COMMITMENTS = real.COMMITMENTS();
    }
}

/// @title  VaultCodeSetTest
/// @notice #3379 B3 part 2c-2 — the vault code takes its three code contracts
///         from one code set, and refuses a set missing any of them.
contract VaultCodeSetTest is Test {
    address internal constant POSITION_NFT = address(0xBEEF);

    function _create(address codeSet) internal returns (address deployed) {
        bytes memory code = abi.encodePacked(
            vm.getCode("VaipakamVaultImplementation.sol:VaipakamVaultImplementation"),
            abi.encode(POSITION_NFT, LibTestVaultEndpoints.none(), codeSet)
        );
        assembly ("memory-safe") {
            deployed := create(0, add(code, 0x20), mload(code))
        }
    }

    function test_codeSetWithoutOutsideCalls_refused() public {
        VaultCodeSet real = VaultCodeSet(LibTestVaultEndpoints.codeSet());
        address incomplete = address(new CodeSetMissingOutsideCalls(real));
        vm.expectRevert(
            abi.encodeWithSelector(VaipakamVaultImplementation.VaultCodeSetIncomplete.selector, incomplete)
        );
        _create(incomplete);
    }

    function test_fullCodeSet_namesEachCodeContract() public {
        VaultCodeSet set = VaultCodeSet(LibTestVaultEndpoints.codeSet());
        VaipakamVaultImplementation impl = VaipakamVaultImplementation(payable(_create(address(set))));
        assertTrue(address(impl) != address(0), "a full code set deploys");
        assertEq(impl.OUTSIDE_CALLS(), set.OUTSIDE_CALLS(), "outside calls from the code set");
        assertEq(impl.LEDGER(), set.LEDGER(), "ledger from the code set");
        assertEq(impl.COMMITMENTS(), set.COMMITMENTS(), "commitments from the code set");
    }
}
