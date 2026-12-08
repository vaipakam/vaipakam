// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibLenderSide} from "../src/libraries/LibLenderSide.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";

/// @dev Runs the one final-claim step on its own storage.
contract FinalClaimHarness {
    function setOpenRecords(uint256 loanId, uint256 count) external {
        LibVaipakam.storageSlot().parkedHeldCount[loanId] = count;
    }

    function finalize(uint256 loanId) external {
        LibLenderSide.markFinalClaimed(LibVaipakam.storageSlot(), loanId);
    }

    function claimed(uint256 loanId) external view returns (bool) {
        return LibVaipakam.storageSlot().lenderClaims[loanId].claimed;
    }
}

/**
 * @title  FinalClaimWaitsForHeldRecordsTest
 * @notice #3396 — the lender side's claim becomes final in one step, and that
 *         step refuses while an open-loan record parked on the loan is not yet
 *         released, whatever terminal reaches it. Once none is open it marks
 *         the claim final.
 */
contract FinalClaimWaitsForHeldRecordsTest is Test {
    FinalClaimHarness internal h;

    function setUp() public {
        h = new FinalClaimHarness();
    }

    function test_refusedWhileAHeldRecordIsOpen() public {
        h.setOpenRecords(1, 2);
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.HeldLenderLegsParked.selector, 1, 2));
        h.finalize(1);
        assertFalse(h.claimed(1), "not final");
    }

    function test_finalOnceNoneIsOpen() public {
        h.finalize(1);
        assertTrue(h.claimed(1), "final");
    }
}
