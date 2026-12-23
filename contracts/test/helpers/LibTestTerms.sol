// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Vm} from "forge-std/Vm.sol";
import {LegalFacet} from "../../src/facets/LegalFacet.sol";

/// @title  LibTestTerms
/// @notice The Terms step a new wallet takes on a DEPLOYED Diamond before it
///         opens anything. A deployment has a Terms version in force and
///         refuses a wallet that has not accepted it (`TermsNotAccepted`); a
///         Diamond a test builds for itself has none, and nothing is done.
library LibTestTerms {
    Vm private constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    /// @notice `who` accepts the latest Terms in force, if there are any and
    ///         it has not accepted them yet.
    function accept(address diamond, address who) internal {
        (uint32 version, bytes32 hash) = LegalFacet(diamond).getCurrentTos();
        if (version == 0 || LegalFacet(diamond).hasAcceptedCurrentTerms(who)) return;
        VM.prank(who);
        LegalFacet(diamond).acceptTerms(version, hash);
    }
}
