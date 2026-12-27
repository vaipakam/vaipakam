// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Vm} from "forge-std/Vm.sol";
import {IVaipakamErrors} from "../../src/interfaces/IVaipakamErrors.sol";
import {LibAutoRefinanceCheck} from "../../src/libraries/LibAutoRefinanceCheck.sol";
import {LibRefinanceNetting} from "../../src/libraries/LibRefinanceNetting.sol";
import {LibRefinancePayoff} from "../../src/libraries/LibRefinancePayoff.sol";

/**
 * @title  LibRevertName
 * @notice Names the refusal a fuzz handler caught, so a scripted test that expected the step to
 *         succeed can say why it did not. A text revert (a require, or a forge cheatcode's own
 *         refusal) is returned as its text, a refinance refusal by its error name, and anything
 *         else as its selector.
 */
library LibRevertName {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    /// @dev What a forge cheatcode reverts with when it refuses.
    bytes4 private constant CHEATCODE_ERROR = bytes4(keccak256("CheatcodeError(string)"));
    bytes4 private constant TEXT_ERROR = bytes4(keccak256("Error(string)"));

    function nameOf(bytes memory err) internal pure returns (string memory) {
        if (err.length < 4) return "no reason given";
        bytes4 sel = bytes4(err);
        if (sel == CHEATCODE_ERROR || sel == TEXT_ERROR) {
            bytes memory body = new bytes(err.length - 4);
            for (uint256 i = 0; i < body.length; i++) {
                body[i] = err[i + 4];
            }
            return abi.decode(body, (string));
        }
        if (sel == LibAutoRefinanceCheck.RefinanceTargetNotActive.selector) return "RefinanceTargetNotActive";
        if (sel == LibAutoRefinanceCheck.RefinanceTargetPastGrace.selector) return "RefinanceTargetPastGrace";
        if (sel == LibAutoRefinanceCheck.RefinanceTargetNotBorrower.selector) return "RefinanceTargetNotBorrower";
        if (sel == LibAutoRefinanceCheck.RefinanceTargetIncompatible.selector) return "RefinanceTargetIncompatible";
        if (sel == LibAutoRefinanceCheck.RefinanceCapsRequired.selector) return "RefinanceCapsRequired";
        if (sel == LibAutoRefinanceCheck.RefinanceRateExceedsCap.selector) return "RefinanceRateExceedsCap";
        if (sel == LibAutoRefinanceCheck.RefinanceExpiryExceedsCap.selector) return "RefinanceExpiryExceedsCap";
        if (sel == LibRefinancePayoff.RefinancePayoffPermitMissing.selector) return "RefinancePayoffPermitMissing";
        if (sel == LibRefinancePayoff.RefinancePayoffAboveSigned.selector) return "RefinancePayoffAboveSigned";
        if (sel == LibRefinancePayoff.RefinancePayoffPermitExpired.selector) return "RefinancePayoffPermitExpired";
        if (sel == LibRefinanceNetting.RefinanceNetPrincipalMissing.selector) return "RefinanceNetPrincipalMissing";
        if (sel == IVaipakamErrors.RefinanceRequiresPeriodSettle.selector) return "RefinanceRequiresPeriodSettle";
        if (sel == IVaipakamErrors.RefinanceRequestOpen.selector) return "RefinanceRequestOpen";
        if (sel == IVaipakamErrors.RefinanceRequestNotCancelled.selector) return "RefinanceRequestNotCancelled";
        if (sel == IVaipakamErrors.RefinanceRequestNotRecorded.selector) return "RefinanceRequestNotRecorded";
        if (sel == IVaipakamErrors.RefinanceBlockedByOffset.selector) return "RefinanceBlockedByOffset";
        return vm.toString(bytes.concat(sel));
    }
}
