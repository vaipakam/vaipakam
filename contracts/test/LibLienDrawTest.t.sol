// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {LibLienDraw} from "../src/libraries/LibLienDraw.sol";

/// @notice A lien's pass covers the one delivery it was opened for and ends
///         with it. Each case runs inside one call, since the pass is
///         transient.
contract LibLienDrawTest is Test {
    address internal constant OWNER = address(0xA1);
    address internal constant ASSET = address(0xB2);

    function test_usedWhole_leavesNothing() public {
        uint256 before = LibLienDraw.open(OWNER, ASSET, 10);
        assertTrue(LibLienDraw.consume(OWNER, ASSET, 10));
        LibLienDraw.close(OWNER, ASSET, before);
        assertFalse(LibLienDraw.consume(OWNER, ASSET, 1), "nothing left");
    }

    function test_unused_endsWithTheStep() public {
        uint256 before = LibLienDraw.open(OWNER, ASSET, 10);
        assertEq(LibLienDraw.available(OWNER, ASSET), 10);
        LibLienDraw.close(OWNER, ASSET, before);
        assertEq(LibLienDraw.available(OWNER, ASSET), 0, "ended");
        assertFalse(LibLienDraw.consume(OWNER, ASSET, 1), "a later step has no pass");
    }

    function test_partlyUsed_theRestEnds() public {
        uint256 before = LibLienDraw.open(OWNER, ASSET, 10);
        assertTrue(LibLienDraw.consume(OWNER, ASSET, 4));
        LibLienDraw.close(OWNER, ASSET, before);
        assertEq(LibLienDraw.available(OWNER, ASSET), 0, "the rest ended");
    }

    function test_nested_theOuterPassStands() public {
        uint256 outer = LibLienDraw.open(OWNER, ASSET, 10);
        uint256 inner = LibLienDraw.open(OWNER, ASSET, 5);
        LibLienDraw.close(OWNER, ASSET, inner);
        assertEq(LibLienDraw.available(OWNER, ASSET), 10, "the outer pass is untouched");
        LibLienDraw.close(OWNER, ASSET, outer);
        assertEq(LibLienDraw.available(OWNER, ASSET), 0);
    }

    function test_zero_opensNothing() public {
        uint256 before = LibLienDraw.open(OWNER, ASSET, 0);
        assertEq(before, 0);
        assertEq(LibLienDraw.available(OWNER, ASSET), 0);
        LibLienDraw.close(OWNER, ASSET, before);
    }
}
