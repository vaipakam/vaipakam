// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {VaultOutflowTypes} from "../../src/vault/VaultOutflowTypes.sol";
import {VaultCodeSet} from "../../src/vault/VaultCodeSet.sol";
import {VaultLoanLiens} from "../../src/vault/VaultLoanLiens.sol";
import {ArtifactDeploy} from "../../script/lib/ArtifactDeploy.sol";

/// @title  LibTestVaultEndpoints
/// @notice #3431 — endpoint records for a test-built vault implementation.
library LibTestVaultEndpoints {
    /// @notice The treasury {treasuryOnly} names.
    address internal constant TEST_TREASURY = address(uint160(uint256(keccak256("vaipakam.test.treasury"))));

    /// @notice Only a treasury is set, the one endpoint vault code can't be
    ///         built without: every other endpoint class of that vault code is
    ///         closed (a suite that never reaches a marketplace or a guard).
    function treasuryOnly() internal pure returns (VaultOutflowTypes.VaultEndpoints memory e) {
        e.treasury = TEST_TREASURY;
    }

    /// @notice #3379 B3 part 2c-2 — a fresh code set (the vault's
    ///         balance-record and commitments code) for a test-built vault implementation.
    function codeSet() internal returns (address) {
        return ArtifactDeploy.deploy(
            type(VaultCodeSet).name, abi.encode(ArtifactDeploy.deploy(type(VaultLoanLiens).name))
        );
    }
}
