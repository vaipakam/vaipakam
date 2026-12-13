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
/// @dev Runs the library's walks against a mocked pool.
contract PoolRangeWalkHarness {
    function sale(address pool, int24 meanTick, bool down, uint256 rangeTicks)
        external
        view
        returns (bool stopped, bool budget)
    {
        LibPoolRange.Path memory p = LibPoolRange.salePath(
            pool, LibPoolRange.LAYOUT_UNISWAP_V3, 1, meanTick, 1e24, 1e24, down, rangeTicks
        );
        return (p.stopped, p.budget);
    }

    function mean(address pool, int24 curTick, int24 meanTick, uint256 band)
        external
        view
        returns (bool ok, bool budget)
    {
        (ok, budget,) = LibPoolRange.levelAtMean(pool, LibPoolRange.LAYOUT_UNISWAP_V3, 1, curTick, 1e24, meanTick, band);
    }
}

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
            LibPoolRange.saleImpactBps(_oneLevel(level, LibPoolRange.saleRangeTicks(MAX_SLIPPAGE)), sqrtMean, amountIn, 3000, true, false);
        assertTrue(passed, "within the bound, the sale is read whole");
        assertGt(impact, 980);
        assertLe(impact, MAX_SLIPPAGE);

        (bool oldPassed,) = LibPoolRange.saleImpactBps(_oneLevel(level, 2 * MAX_SLIPPAGE + 1), sqrtMean, amountIn, 3000, true, false);
        assertFalse(oldPassed, "the first-order range cut this sale off");
    }

    function _oneLevel(uint256 level, uint256 ticks) private pure returns (LibPoolRange.Path memory p) {
        p.edges = new uint160[](1);
        p.levels = new uint256[](1);
        // forge-lint: disable-next-line(unsafe-typecast)
        p.edges[0] = LibPoolRange.sqrtPriceX96AtTick(-int24(int256(ticks)));
        p.levels[0] = level;
        p.cap = level;
        p.n = 1;
    }

    /// @custom:spec PRC-544 extra
    /// @notice #4083 r5: the empty-word budget never binds before the probed
    ///         range's edge on a spacing-1 pool at the widest setting, from
    ///         any start in a word, either way; nor on the walk to the
    ///         average across the widest band. Past the range it stops and
    ///         says the stop was a budget.
    function test_wordBudgetCoversEveryConfiguredRange() public {
        PoolRangeWalkHarness h = new PoolRangeWalkHarness();
        address pool = address(0xB00C);
        vm.etch(pool, hex"6080");
        vm.mockCall(pool, abi.encodeWithSignature("tickBitmap(int16)"), abi.encode(uint256(0)));
        uint256 widest = LibPoolRange.saleRangeTicks(MAX_SLIPPAGE);
        int24[4] memory starts = [int24(0), int24(255), int24(-1), int24(-256)];
        for (uint256 i; i < starts.length; ++i) {
            (bool stopped, bool budget) = h.sale(pool, starts[i], true, widest);
            assertFalse(stopped || budget, "down: reached the edge");
            (stopped, budget) = h.sale(pool, starts[i], false, widest);
            assertFalse(stopped || budget, "up: reached the edge");
            (bool ok, bool meanBudget) = h.mean(pool, starts[i] + 1000, starts[i], 1000);
            assertTrue(ok && !meanBudget, "down to the average");
            (ok, meanBudget) = h.mean(pool, starts[i] - 1000, starts[i], 1000);
            assertTrue(ok && !meanBudget, "up to the average");
        }
        (bool s2, bool b2) = h.sale(pool, 0, true, 100_000);
        assertTrue(s2 && b2, "past the range: a budget stop");
        (bool ok2, bool mb2) = h.mean(pool, 50_000, 0, 100_000);
        assertTrue(!ok2 && mb2, "the walk to the average: a budget stop");
    }

    /// @custom:spec PRC-544 extra
    /// @notice #4083 r5: a sale the path cannot absorb reports the least
    ///         impact it can have, valuing the rest at the path's end price.
    function test_unabsorbedSaleReportsItsLeastImpact() public pure {
        uint160 sqrtMean = LibPoolRange.sqrtPriceX96AtTick(0);
        // 100 ticks on a thin level; the sale is far larger than it holds.
        (bool passed, uint256 least) = LibPoolRange.saleImpactBps(_oneLevel(1e18, 100), sqrtMean, 1e24, 3000, true, false);
        assertFalse(passed);
        // At least the fee and most of the 100 ticks' move (~1%), and no more
        // than what the end price alone gives.
        assertGt(least, 30 + 90);
        assertLe(least, 30 + 100);
    }

    /// @custom:spec PRC-544 extra
    /// @notice #4083 r5: a path stopped short says a size fails when the rest
    ///         of the range could not carry what is left even at the average
    ///         depth, and otherwise gives only its least impact.
    function test_restOfTheRangeAtTheAverageBoundsTheSale() public pure {
        uint160 sqrtMean = LibPoolRange.sqrtPriceX96AtTick(0);
        LibPoolRange.Path memory p = _oneLevel(1e18, 100);
        p.end = LibPoolRange.sqrtPriceX96AtTick(-2224);
        p.cap = 1e18;
        (bool passed, uint256 impact) = LibPoolRange.saleImpactBps(p, sqrtMean, 1e24, 3000, true, false);
        assertFalse(passed);
        assertEq(impact, 10_000, "cannot fit even at the average depth");
        p.cap = 1e30;
        (passed, impact) = LibPoolRange.saleImpactBps(p, sqrtMean, 1e24, 3000, true, false);
        assertFalse(passed);
        assertLe(impact, 30 + 100, "could fit: only the least impact");
    }
}
