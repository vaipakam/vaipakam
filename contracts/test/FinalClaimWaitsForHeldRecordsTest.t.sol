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

    function prepare(uint256 loanId) external {
        LibLenderSide.prepareFinalClaim(LibVaipakam.storageSlot(), loanId);
    }

    function claimed(uint256 loanId) external view returns (bool) {
        return LibVaipakam.storageSlot().lenderClaims[loanId].claimed;
    }
}

/**
 * @title  FinalClaimWaitsForHeldRecordsTest
 * @notice Marking the lender side's claim taken in one step, as the re-lend of
 *         a repaid loan's money does, refuses while a payment made on the open
 *         loan still waits: that step ends the claim, so nothing may come after
 *         it. The holder's own claim does not wait: the step it runs first pays
 *         what is there and leaves the claim open for the rest.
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

    function test_holdersClaimDoesNotWait() public {
        h.setOpenRecords(1, 2);
        h.prepare(1);
        assertFalse(h.claimed(1), "still open for what comes later");
    }

    function test_finalOnceNoneIsOpen() public {
        h.finalize(1);
        assertTrue(h.claimed(1), "final");
    }
}
