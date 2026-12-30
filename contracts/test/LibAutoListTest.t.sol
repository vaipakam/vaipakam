// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {LibAutoList} from "../src/libraries/LibAutoList.sol";

/**
 * @title  LibAutoListTest
 * @notice The arithmetic of the grace-period NFT sale: the least it ends at,
 *         and what a recorded marketplace order asks at a given second.
 */
contract LibAutoListTest is Test {
    function test_askAtFloor_addsTheBuffer() public pure {
        assertEq(LibAutoList.askAtFloor(1000, 200), 1020);
        assertEq(LibAutoList.askAtFloor(750, 0), 750, "no buffer, what is owed");
    }

    /// @dev A falling leg is read where it is now, not where it started
    ///      (#2876), and one fixed price has no window at all.
    function test_proceedsAt_followsTheFall() public pure {
        assertEq(LibAutoList.proceedsAt(2000, 1000, 100, 1100, 50), 2000, "not started");
        assertEq(LibAutoList.proceedsAt(2000, 1000, 100, 1100, 600), 1500, "half way");
        assertEq(LibAutoList.proceedsAt(2000, 1000, 100, 1100, 1100), 1000, "over");
        assertEq(LibAutoList.proceedsAt(2000, 2000, 100, 0, 600), 2000, "one fixed price");
    }

    /// @dev Seaport rounds what a buyer pays UP between the endpoints, so the
    ///      reading does too.
    function test_proceedsAt_roundsUpAsSeaportDoes() public pure {
        assertEq(LibAutoList.proceedsAt(3, 0, 0, 1000, 1), 3);
        assertEq(LibAutoList.proceedsAt(3, 0, 0, 1000, 334), 2);
    }
}
