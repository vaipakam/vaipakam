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
            pool,
            LibPoolRange.LAYOUT_UNISWAP_V3,
            1,
            meanTick,
            1e24,
            1e24,
            down,
            rangeTicks,
            LibPoolRange.reads(LibPoolRange.READ_CEILING)
        );
        return (p.stopped, p.budget);
    }

    function mean(address pool, int24 curTick, int24 meanTick, uint256 band)
        external
        view
        returns (bool ok, bool budget)
    {
        (ok, budget,) = LibPoolRange.levelAtMean(
            pool,
            LibPoolRange.LAYOUT_UNISWAP_V3,
            1,
            curTick,
            1e24,
            meanTick,
            band,
            LibPoolRange.reads(LibPoolRange.READ_CEILING)
        );
    }

    /// @dev Both walks of one pool, sharing its bound, as a reading runs
    ///      them: from `curTick` to the average tick 0, then the sale.
    function both(address pool, int24 spacing, int24 curTick, uint256 band, bool down, uint256 rangeTicks)
        external
        view
        returns (bool meanOk, bool meanBudget, bool saleStopped, uint256 left)
    {
        LibPoolRange.Reads memory r = LibPoolRange.reads(LibPoolRange.readBound(spacing, band, rangeTicks));
        uint256 level;
        (meanOk, meanBudget, level) =
            LibPoolRange.levelAtMean(pool, LibPoolRange.LAYOUT_UNISWAP_V3, spacing, curTick, 1e24, 0, band, r);
        if (!meanOk) return (meanOk, meanBudget, true, r.left);
        LibPoolRange.Path memory p = LibPoolRange.salePath(
            pool, LibPoolRange.LAYOUT_UNISWAP_V3, spacing, 0, level, 1e24, down, rangeTicks, r
        );
        return (meanOk, meanBudget, p.stopped, r.left);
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

    /// @custom:spec PRC-544 extra
    /// @notice total-bound ruling: a sale that passes within the bound is paid at least
    ///         {LibPoolRange.leastPayment}, so a pool holding less of the
    ///         other token fails the size exactly, with no walk. Just under
    ///         it fails; at it a payout can pass.
    function testFuzz_passingSaleIsPaidAtLeastTheLeastPayment(uint256 level, uint256 amountIn, bool down)
        public
        pure
    {
        level = bound(level, 1e12, 1e30);
        amountIn = bound(amountIn, 1, level / 5);
        uint160 sqrtMean = LibPoolRange.sqrtPriceX96AtTick(0);
        uint256 limit = 200;
        LibPoolRange.Path memory p = _oneLevel(level, LibPoolRange.saleRangeTicks(limit));
        if (!down) p.edges[0] = LibPoolRange.sqrtPriceX96AtTick(int24(int256(LibPoolRange.saleRangeTicks(limit))));
        (bool passed, uint256 impact) = LibPoolRange.saleImpactBps(p, sqrtMean, amountIn, 3000, down, false);
        if (!passed || impact > limit) return;
        uint256 given = amountIn; // at tick 0 the average price is one
        uint256 least = LibPoolRange.leastPayment(amountIn, sqrtMean, down, limit);
        assertEq(least, (given * (10_000 - limit)) / 10_000);
        // The payout the impact stands for is at least the least payment.
        assertGe(given * (10_000 - impact), least * 10_000);
    }

    function test_leastPaymentEdges() public pure {
        uint160 one = LibPoolRange.sqrtPriceX96AtTick(0);
        assertEq(LibPoolRange.leastPayment(1e18, one, true, 200), 98e16);
        assertEq(LibPoolRange.leastPayment(1e18, one, false, 200), 98e16);
        assertEq(LibPoolRange.leastPayment(1e18, 0, true, 200), 0, "no average price: no skip");
        assertEq(LibPoolRange.leastPayment(1e18, one, true, 10_000), 0, "no bound: no skip");
    }

    /// @custom:spec PRC-544 extra
    /// @notice What a payout is compared with is rounded up, so a sale whose
    ///         worth rounds to nothing is never read as fairly paid.
    function test_saleWorthLessThanAUnitIsNotReadAsFairlyPaid() public pure {
        uint160 mean = LibPoolRange.sqrtPriceX96AtTick(-800_000);
        LibPoolRange.Path memory p = _oneLevel(1e24, 0);
        p.edges[0] = LibPoolRange.sqrtPriceX96AtTick(-800_410);
        (, uint256 impact) = LibPoolRange.saleImpactBps(p, mean, 1, 0, true, false);
        assertEq(impact, 10_000, "nothing paid for a unit that is worth something");
    }

    /// @custom:spec PRC-544 extra
    /// @notice A long run of thin stretches takes in no less than it pays
    ///         for: the sale through them is paid no more than through one
    ///         stretch of the same liquidity.
    function testFuzz_thinStretchesNeverPayMoreThanOne(uint256 level, uint256 amountIn, bool down) public pure {
        level = bound(level, 1, 1e12);
        amountIn = bound(amountIn, 1, 1e6);
        uint160 mean = LibPoolRange.sqrtPriceX96AtTick(200_000);
        LibPoolRange.Path memory one = _oneLevel(level, 0);
        LibPoolRange.Path memory many;
        many.edges = new uint160[](40);
        many.levels = new uint256[](40);
        (many.cap, many.n) = (level, 40);
        for (uint256 i; i < 40; ++i) {
            int24 far = int24(int256(i + 1));
            many.edges[i] = LibPoolRange.sqrtPriceX96AtTick(200_000 + (down ? -far : far));
            many.levels[i] = level;
        }
        one.edges[0] = many.edges[39];
        (bool passedMany, uint256 impactMany) = LibPoolRange.saleImpactBps(many, mean, amountIn, 500, down, false);
        (bool passedOne, uint256 impactOne) = LibPoolRange.saleImpactBps(one, mean, amountIn, 500, down, false);
        if (passedMany) assertTrue(passedOne && impactMany >= impactOne, "cut up, it is paid no more");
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
    /// @notice With nothing initialized, the bound never binds before the
    ///         probed range's edge on a spacing-1 pool at the widest setting,
    ///         from any start in a word, either way; nor on the walk to the
    ///         average across the widest band. Past the range it stops and
    ///         says the stop was the bound.
    function test_emptyWordsFitTheBoundOnEveryConfiguredRange() public {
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
        assertTrue(s2 && b2, "past the range: a stop at the bound");
        (bool ok2, bool mb2) = h.mean(pool, 50_000, 0, 100_000);
        assertTrue(!ok2 && mb2, "the walk to the average: a stop at the bound");
    }

    /// @custom:spec PRC-544 extra
    /// @custom:spec PRC-553 extra
    /// @notice The admission band is a percentage of the price, either way:
    ///         at 3% the price may be 304 ticks from the average, not 300.
    function test_bandIsAPercentageOfThePrice() public pure {
        for (int24 side = -1; side <= 1; side += 2) {
            assertTrue(LibPoolRange.withinBand(side * 304, 0, 300));
            assertFalse(LibPoolRange.withinBand(side * 305, 0, 300));
            // 10%: ln(1 / 0.9) is 1,053.6 ticks.
            assertTrue(LibPoolRange.withinBand(70_000 + side * 1_053, 70_000, 1_000));
            assertFalse(LibPoolRange.withinBand(70_000 + side * 1_054, 70_000, 1_000));
        }
        assertTrue(LibPoolRange.withinBand(-5, -5, 0), "the average itself");
        assertFalse(LibPoolRange.withinBand(LibPoolRange.MIN_TICK, LibPoolRange.MAX_TICK, 9_999), "no range left");
    }

    /// @custom:spec PRC-544 extra
    /// @custom:spec PRC-553 extra
    /// @notice The read reach covers every tick the band admits.
    function testFuzz_readReachCoversTheBand(uint256 bandBps, uint256 d) public pure {
        bandBps = bound(bandBps, 1, 9_000);
        d = bound(d, 0, 30_000);
        // forge-lint: disable-next-line(unsafe-typecast)
        if (!LibPoolRange.withinBand(int24(int256(d)), 0, bandBps)) return;
        // At spacing one a walk of `d` ticks reads each of them once.
        assertGe(LibPoolRange.readBound(1, bandBps, 0), d);
    }

    /// @custom:spec PRC-544 extra
    /// @custom:spec PRC-553 extra
    /// @notice Walk-bound ruling: the ceiling covers a 0.05% pool's whole
    ///         reach at the default band and a probe slippage up to 5.5%.
    function test_ceilingCoversTheFiveBasisPointTier() public pure {
        assertLe(LibPoolRange.readBound(10, 300, LibPoolRange.saleRangeTicks(550)), LibPoolRange.READ_CEILING);
        assertEq(LibPoolRange.fiveBpReach(300, 550), 156);
        assertEq(LibPoolRange.fiveBpReach(300, 200), 80);
        assertEq(2 * LibPoolRange.READ_CEILING, LibPoolRange.TOTAL_READ_CEILING, "a share for each direction");
    }

    /// @custom:spec PRC-544 extra
    /// @custom:spec PRC-553 extra
    /// @notice Every tick initialized (dust filling the range): a pool whose
    ///         reach fits the ceiling is read whole, both walks on one
    ///         bound, from the band's edge either side and selling either
    ///         way, at the default slippage and at 5.5%. Dust makes the walk
    ///         read more, never stop sooner.
    function test_dustFillingTheReachIsReadWhole() public {
        PoolRangeWalkHarness h = new PoolRangeWalkHarness();
        address pool = address(0xD057);
        vm.etch(pool, hex"6080");
        vm.mockCall(pool, abi.encodeWithSignature("tickBitmap(int16)"), abi.encode(type(uint256).max));
        vm.mockCall(
            pool,
            abi.encodeWithSignature("ticks(int24)"),
            abi.encode(uint128(1), int128(0), uint256(0), uint256(0), int56(0), uint160(0), uint32(0), true)
        );
        int24[3] memory spacings = [int24(10), int24(60), int24(200)];
        uint256[2] memory slips = [uint256(200), uint256(550)];
        for (uint256 i; i < spacings.length; ++i) {
            for (uint256 j; j < slips.length; ++j) {
                uint256 range = LibPoolRange.saleRangeTicks(slips[j]);
                for (uint256 d; d < 2; ++d) {
                    for (int24 side = -1; side <= 1; side += 2) {
                        (bool ok, bool mb, bool stopped,) = h.both(pool, spacings[i], side * 300, 300, d == 0, range);
                        assertTrue(ok && !mb, "the average reached");
                        assertFalse(stopped, "the range's edge reached");
                    }
                }
            }
        }
    }

    /// @custom:spec PRC-544 extra
    /// @custom:spec PRC-553 extra
    /// @notice The 0.01% tier's reach is wider than the ceiling: filled with
    ///         dust, its walk stops at the bound and says so.
    function test_dustOnASpacingOnePoolStopsAtTheBound() public {
        PoolRangeWalkHarness h = new PoolRangeWalkHarness();
        address pool = address(0xD058);
        vm.etch(pool, hex"6080");
        vm.mockCall(pool, abi.encodeWithSignature("tickBitmap(int16)"), abi.encode(type(uint256).max));
        vm.mockCall(
            pool,
            abi.encodeWithSignature("ticks(int24)"),
            abi.encode(uint128(1), int128(0), uint256(0), uint256(0), int56(0), uint160(0), uint32(0), true)
        );
        uint256 range = LibPoolRange.saleRangeTicks(200);
        assertGt(LibPoolRange.readBound(1, 300, range), LibPoolRange.READ_CEILING);
        (bool ok, bool mb,, uint256 left) = h.both(pool, 1, 300, 300, true, range);
        assertTrue(!ok && mb, "the walk to the average stops at the bound");
        assertEq(left, 0);
        (ok, mb,,) = h.both(pool, 1, 0, 300, true, range);
        assertTrue(ok, "no walk to the average");
        (,, bool stopped,) = h.both(pool, 1, 0, 300, true, range);
        assertTrue(stopped, "the sale walk stops at the bound");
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
