// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {VaipakamVaultImplementation} from "../src/VaipakamVaultImplementation.sol";
import {VaultCodeSet} from "../src/vault/VaultCodeSet.sol";
import {VaultLedger} from "../src/vault/VaultLedger.sol";
import {LibTestVaultEndpoints} from "./helpers/LibTestVaultEndpoints.sol";

/// @dev A code set naming the real ledger code, and no commitments code.
contract CodeSetMissingCommitments {
    address public immutable LEDGER;
    address public constant COMMITMENTS = address(0);

    constructor(VaultCodeSet real) {
        LEDGER = real.LEDGER();
    }
}

/// @dev A code set naming the real commitments code, and no ledger code.
contract CodeSetMissingLedger {
    address public constant LEDGER = address(0);
    address public immutable COMMITMENTS;

    constructor(VaultCodeSet real) {
        COMMITMENTS = real.COMMITMENTS();
    }
}

/// @dev A loan-lien code of another revision.
contract OtherLoanLiensRevision {
    uint8 public constant LOAN_LIENS_RULE = 2;
}

/// @title  VaultCodeSetTest
/// @notice #3379 B3 part 2c-2 — the vault code takes its two large code
///         contracts from one code set, refuses a set missing either, and
///         creates its outside-calls code itself.
contract VaultCodeSetTest is Test {
    address internal constant POSITION_NFT = address(0xBEEF);

    function _create(address codeSet) internal returns (address deployed) {
        bytes memory code = abi.encodePacked(
            vm.getCode("VaipakamVaultImplementation.sol:VaipakamVaultImplementation"),
            abi.encode(POSITION_NFT, LibTestVaultEndpoints.treasuryOnly(), codeSet)
        );
        assembly ("memory-safe") {
            deployed := create(0, add(code, 0x20), mload(code))
        }
    }

    function test_codeSetMissingEither_refused() public {
        VaultCodeSet real = VaultCodeSet(LibTestVaultEndpoints.codeSet());
        address[2] memory incomplete =
            [address(new CodeSetMissingCommitments(real)), address(new CodeSetMissingLedger(real))];
        for (uint256 i; i < 2; ++i) {
            vm.expectRevert(
                abi.encodeWithSelector(VaipakamVaultImplementation.VaultCodeSetIncomplete.selector, incomplete[i])
            );
            _create(incomplete[i]);
        }
    }

    /// @notice The ledger code runs only a loan-lien code that states the rule
    ///         it was written for: an address with no code, with another
    ///         revision, or with code that states no rule at all is refused at
    ///         deployment.
    function test_unknownLoanLiensCode_refused() public {
        address[2] memory wrong = [makeAddr("noCode"), address(new OtherLoanLiensRevision())];
        for (uint256 i; i < 2; ++i) {
            vm.expectRevert(abi.encodeWithSelector(VaultLedger.LoanLiensUnknown.selector, wrong[i]));
            new VaultCodeSet(wrong[i]);
        }
        // Code without the question refuses it itself, so there is no name.
        vm.expectRevert();
        new VaultCodeSet(address(this));
        VaultLedger ledger = VaultLedger(VaultCodeSet(LibTestVaultEndpoints.codeSet()).LEDGER());
        assertGt(ledger.LOAN_LIENS().code.length, 0);
    }

    function test_fullCodeSet_namesEachCodeContract() public {
        VaultCodeSet set = VaultCodeSet(LibTestVaultEndpoints.codeSet());
        VaipakamVaultImplementation impl = VaipakamVaultImplementation(payable(_create(address(set))));
        assertTrue(address(impl) != address(0), "a full code set deploys");
        assertEq(
            impl.OUTSIDE_CALLS(), vm.computeCreateAddress(address(impl), 1), "outside calls created by the vault code"
        );
        assertGt(impl.OUTSIDE_CALLS().code.length, 0);
        assertEq(
            impl.PROTECTION_READS(), vm.computeCreateAddress(address(impl), 2), "reads created by the vault code"
        );
        assertGt(impl.PROTECTION_READS().code.length, 0);
        assertEq(
            impl.NFT_ARRIVAL(), vm.computeCreateAddress(address(impl), 3), "receive hooks created by the vault code"
        );
        assertGt(impl.NFT_ARRIVAL().code.length, 0);
        assertEq(impl.LEDGER(), set.LEDGER(), "ledger from the code set");
        assertEq(impl.COMMITMENTS(), set.COMMITMENTS(), "commitments from the code set");
    }
}
