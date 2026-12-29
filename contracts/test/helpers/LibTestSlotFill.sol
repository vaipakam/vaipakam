// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Vm} from "forge-std/Vm.sol";
import {LibLendingBalance} from "../../src/libraries/LibLendingBalance.sol";

/// @title  LibTestSlotFill
/// @notice Counts the waiting times recorded logs state for a slot's loans:
///         one for each loan a slot lends, none for any other step.
library LibTestSlotFill {
    function statedFor(Vm.Log[] memory logs, uint256 loanId) internal pure returns (uint256 n) {
        for (uint256 i; i < logs.length; ++i) {
            if (
                logs[i].topics[0] == LibLendingBalance.SlotFillWaitingSince.selector
                    && uint256(logs[i].topics[1]) == loanId
            ) ++n;
        }
    }
}
