// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {LibAccessControl} from "../../src/libraries/LibAccessControl.sol";

/**
 * @title  ProofBase
 * @notice Shared harness for the symbolic proofs under `test/proofs/` (#4188).
 *         A proof contract stands in for the Diamond: the Diamond's storage
 *         lives at fixed namespaced slots, so library code run here reads and
 *         writes the same layout it does on a deployed Diamond, and a real
 *         facet reached by `delegatecall` runs its real code on that storage.
 * @dev    Run with halmos (`bash script/run-proofs.sh`), not with forge test:
 *         the `check_` functions are symbolic, and their arguments range over
 *         every value of their type unless a stated `vm.assume` narrows them.
 */
abstract contract ProofBase is Test {
    /// @dev Runs a real facet function on this contract's storage, as the
    ///      Diamond's fallback does. Returns whether it succeeded.
    function _delegate(address facet, bytes memory data) internal returns (bool ok) {
        (ok,) = facet.delegatecall(data);
    }

    /// @dev Grants the admin role to the caller of the symbolic run, so a
    ///      setter's own role gate passes and only its bounds decide.
    function _asAdmin() internal {
        LibAccessControl.grantRole(LibAccessControl.ADMIN_ROLE, msg.sender);
    }
}
