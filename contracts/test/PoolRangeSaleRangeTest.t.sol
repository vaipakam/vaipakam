// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {LibPoolRange} from "../src/libraries/LibPoolRange.sol";

/// @title  PoolRangeSaleRangeTest
/// @notice #4083 — the range a reading walks toward the sale
///         (`LibPoolRange.saleRangeTicks`) reaches every price a sale within
///         the slippage bound can reach on one level, up to the 10% ceiling.
///         The first-order range (`2 * slippageBps + 1` ticks) fell short near
///         the ceiling: a sale with 992 bps of impact on a full-range level ran
///         past the walk and read as failing.
contract PoolRangeSaleRangeTest is Test {
    uint256 private constant Q96 = 1 << 96;
    uint256 private constant MIN_SLIPPAGE = 25;
    uint256 private constant MAX_SLIPPAGE = 1000;

    /// @custom:spec PRC-544 extra
    /// @notice At the range's end the price has moved further than any sale
    ///         within the bound can move it, in both directions, at every
    ///         setting the setter admits (fee left out: a fee only shortens
    ///         the move a passing sale makes).
    function testFuzz_rangeReachesPastTheBound(uint256 slippageBps) public pure {
        slippageBps = bound(slippageBps, MIN_SLIPPAGE, MAX_SLIPPAGE);
        uint256 ticks = LibPoolRange.saleRangeTicks(slippageBps);
        // forge-lint: disable-next-line(unsafe-typecast)
        int24 t = int24(int256(ticks));
        // Selling token0: the average price got is sqrt(P_end / P_mean) of it.
        uint256 down = LibPoolRange.sqrtPriceX96AtTick(-t);
        assertLt(down * 10_000, (10_000 - slippageBps) * Q96, "down: range ends inside the bound");
        // Selling token1: sqrt(P_mean / P_end).
        uint256 up = LibPoolRange.sqrtPriceX96AtTick(t);
        assertLt(Q96 * 10_000, (10_000 - slippageBps) * up, "up: range ends inside the bound");
    }

    /// @custom:spec PRC-544 extra
    function test_rangeAtTheCeilingAndFloor() public pure {
        assertEq(LibPoolRange.saleRangeTicks(MAX_SLIPPAGE), 2224);
        assertEq(LibPoolRange.saleRangeTicks(MIN_SLIPPAGE), 52);
    }

    /// @custom:spec PRC-544 extra
    /// @notice The review's case: a full-range level at the average tick 0, a
    ///         0.3% pool, selling 0.107 of the level in token0 has about
    ///         992 bps of impact. It passes over the new range, and the old
    ///         first-order range would have cut it off.
    function test_saleNearTheCeilingPassesOnOneLevel() public pure {
        uint256 level = 1e24;
        uint160 sqrtMean = LibPoolRange.sqrtPriceX96AtTick(0);
        uint256 amountIn = (level * 107) / 1000;

        (bool passed, uint256 impact) =
            LibPoolRange.saleImpactBps(_oneLevel(level, LibPoolRange.saleRangeTicks(MAX_SLIPPAGE)), sqrtMean, amountIn, 3000, true);
        assertTrue(passed, "within the bound, the sale is read whole");
        assertGt(impact, 980);
        assertLe(impact, MAX_SLIPPAGE);

        (bool oldPassed,) = LibPoolRange.saleImpactBps(_oneLevel(level, 2 * MAX_SLIPPAGE + 1), sqrtMean, amountIn, 3000, true);
        assertFalse(oldPassed, "the first-order range cut this sale off");
    }

    function _oneLevel(uint256 level, uint256 ticks) private pure returns (LibPoolRange.Path memory p) {
        p.edges = new uint160[](1);
        p.levels = new uint256[](1);
        // forge-lint: disable-next-line(unsafe-typecast)
        p.edges[0] = LibPoolRange.sqrtPriceX96AtTick(-int24(int256(ticks)));
        p.levels[0] = level;
        p.n = 1;
    }
}
