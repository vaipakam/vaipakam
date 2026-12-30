// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {LibChangeLapse} from "../src/libraries/LibChangeLapse.sol";

/// @title LibChangeLapseTest
/// @notice The one lapse rule: 14 days after the wait, last second included.
contract LibChangeLapseTest is Test {
    uint256 private constant READY = 1_000_000;

    function requireOpen(uint256 readyAt) external view {
        LibChangeLapse.requireOpen(readyAt);
    }

    // External, so each read sees the time the test set last: a block's time is
    // one figure for the compiler, and inlined reads may share it.
    function waiting(uint256 readyAt) external view returns (bool) {
        return LibChangeLapse.waiting(readyAt);
    }

    function lapsed(uint256 readyAt) external view returns (bool) {
        return LibChangeLapse.lapsed(readyAt);
    }

    function test_nothingPending_neverWaitingNeverLapsed() public {
        vm.warp(READY);
        assertEq(LibChangeLapse.lapsesAt(0), 0);
        assertFalse(this.lapsed(0));
        assertFalse(this.waiting(0));
        this.requireOpen(0);
    }

    function test_openUntilTheLastSecondOfDay14() public {
        assertEq(LibChangeLapse.LIFETIME, 14 days);
        assertEq(LibChangeLapse.lapsesAt(READY), READY + 14 days);
        vm.warp(READY - 1);
        assertTrue(this.waiting(READY), "still in its wait");
        vm.warp(READY + 14 days);
        assertTrue(this.waiting(READY), "last second");
        this.requireOpen(READY);
        vm.warp(READY + 14 days + 1);
        assertTrue(this.lapsed(READY));
        assertFalse(this.waiting(READY));
        vm.expectRevert(abi.encodeWithSelector(LibChangeLapse.ChangeLapsed.selector, READY + 14 days));
        this.requireOpen(READY);
    }
}
