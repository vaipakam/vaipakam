// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {VaultOutflowTypes} from "../../src/vault/VaultOutflowTypes.sol";
import {VaultCodeSet} from "../../src/vault/VaultCodeSet.sol";
import {ArtifactDeploy} from "../../script/lib/ArtifactDeploy.sol";

/// @title  LibTestVaultEndpoints
/// @notice #3431 — endpoint records for a test-built vault implementation.
library LibTestVaultEndpoints {
    /// @notice No endpoint set: every endpoint class of that vault code is
    ///         closed (a suite that never pays the treasury, a backstop, or a
    ///         marketplace).
    function none() internal pure returns (VaultOutflowTypes.VaultEndpoints memory e) {}

    /// @notice #3379 B3 part 2c-2 — a fresh code set (the vault's
    ///         balance-record and commitments code) for a test-built vault implementation.
    function codeSet() internal returns (address) {
        return ArtifactDeploy.deploy(type(VaultCodeSet).name);
    }
}
