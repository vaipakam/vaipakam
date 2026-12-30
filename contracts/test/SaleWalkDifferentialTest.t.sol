// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {LibPoolRange} from "../src/libraries/LibPoolRange.sol";

/// @dev A Uniswap-V3-shaped pool holding only what the walks read: the tick
///      bitmap and each initialized tick's gross and net liquidity.
contract SyntheticTickPool {
    mapping(int16 => uint256) public tickBitmap;
    mapping(int24 => int128) private _net;
    mapping(int24 => bool) private _init;

    function setTick(int24 tick, int24 spacing, int128 net) external {
        int24 compressed = tick / spacing;
        if (tick < 0 && tick % spacing != 0) --compressed;
        // forge-lint: disable-next-line(unsafe-typecast)
        int16 wordPos = int16(compressed >> 8);
        // forge-lint: disable-next-line(unsafe-typecast)
        uint8 bitPos = uint8(uint24(compressed) & 0xff);
        tickBitmap[wordPos] |= uint256(1) << bitPos;
        _net[tick] = net;
        _init[tick] = true;
    }

    function ticks(int24 tick)
        external
        view
        returns (uint128, int128, uint256, uint256, int56, uint160, uint32, bool)
    {
        bool i = _init[tick];
        return (i ? 1 : 0, _net[tick], 0, 0, 0, 0, 0, i);
    }
}

/// @dev Runs both sale walks on one pool: the earlier one (the path, then
///      {LibPoolRange.saleImpactBps} per size and figure) and the #4510 one
///      ({LibPoolRange.walkSale}). Each verdict is 1 = passes, 2 = fails,
///      3 = undecided (a budget stop with the least impact within the bound).
contract SaleWalkHarness {
    struct Case {
        address pool;
        int24 spacing;
        int24 meanTick;
        uint256 level;
        uint256 cap;
        bool down;
        uint256 range;
        uint256 bound;
        uint24 fee;
        uint256 limit;
        uint256[4] amounts;
    }

    function earlier(Case memory c)
        external
        view
        returns (uint8[8] memory verdict, uint256[8] memory impact, uint256 left)
    {
        LibPoolRange.Reads memory r = LibPoolRange.reads(c.bound);
        LibPoolRange.Path memory p = LibPoolRange.salePath(
            c.pool, LibPoolRange.LAYOUT_UNISWAP_V3, c.spacing, c.meanTick, c.level, c.cap, c.down, c.range, r
        );
        uint160 sqrtMean = LibPoolRange.sqrtPriceX96AtTick(c.meanTick);
        for (uint256 f; f < 2; ++f) {
            for (uint256 k; k < 4; ++k) {
                if (c.amounts[k] == 0) continue;
                (bool passed, uint256 imp) =
                    LibPoolRange.saleImpactBps(p, sqrtMean, c.amounts[k], c.fee, c.down, f == 1);
                verdict[4 * f + k] = _verdict(passed, imp, p.budget, c.limit);
                impact[4 * f + k] = imp;
            }
        }
        left = r.left;
    }

    function walked(Case memory c)
        external
        view
        returns (uint8[8] memory verdict, uint256[8] memory impact, uint256 left)
    {
        LibPoolRange.Reads memory r = LibPoolRange.reads(c.bound);
        uint160 sqrtMean = LibPoolRange.sqrtPriceX96AtTick(c.meanTick);
        LibPoolRange.Sale memory w =
            LibPoolRange.openSale(sqrtMean, c.amounts, 0x0f, c.fee, c.cap, c.limit, c.down, c.meanTick, c.range);
        LibPoolRange.walkSale(c.pool, LibPoolRange.LAYOUT_UNISWAP_V3, c.spacing, c.meanTick, c.level, c.range, r, w);
        for (uint256 bit; bit < 8; ++bit) {
            if (c.amounts[bit & 3] == 0) continue;
            verdict[bit] = _verdict(w.passed & (uint256(1) << bit) != 0, w.impact[bit], w.budget, c.limit);
            impact[bit] = w.impact[bit];
        }
        left = r.left;
    }

    function _verdict(bool passed, uint256 imp, bool budget, uint256 limit) private pure returns (uint8) {
        if (passed) return imp <= limit ? 1 : 2;
        return budget && imp <= limit ? 3 : 2;
    }
}

/// @title SaleWalkDifferentialTest
/// @notice #4510 items 1 and 2: the walk that works out each stretch once and
///         stops once every size is decided gives the same verdict as the
///         earlier walk for every size the earlier walk decides, the same
///         impact for every size it passes, and for a size the earlier walk
///         leaves undecided at its read bound either undecided again or the
///         verdict the earlier walk gives once it completes. Run on synthetic pools with
///         random ticks, levels, sizes, fees, bounds and directions.
contract SaleWalkDifferentialTest is Test {
    SaleWalkHarness private h;

    function setUp() public {
        h = new SaleWalkHarness();
    }

    function _pool(uint256 seed, int24 spacing, int24 meanTick, uint256 level, bool down, uint256 range)
        private
        returns (address)
    {
        SyntheticTickPool pool = new SyntheticTickPool();
        uint256 n = seed % 40;
        int256 lv = int256(level);
        for (uint256 i; i < n; ++i) {
            seed = uint256(keccak256(abi.encode(seed, i)));
            // Ticks on the sale's side of the average, within the range and a
            // little past it, each a multiple of the spacing.
            int256 dist = int256((seed % (range + 200)) / uint256(int256(spacing)) + 1) * spacing;
            int256 t = down ? int256(meanTick) - dist : int256(meanTick) + dist;
            if (t < LibPoolRange.MIN_TICK || t > LibPoolRange.MAX_TICK) continue;
            t = (t / spacing) * spacing;
            // A net that mostly keeps the level positive, now and then not.
            int256 net = int256(seed >> 128) % (lv / 2 + 1);
            if ((seed >> 64) % 3 == 0) net = -net;
            // forge-lint: disable-next-line(unsafe-typecast)
            pool.setTick(int24(t), spacing, int128(net));
        }
        return address(pool);
    }

    function _case(uint256 seed) private returns (SaleWalkHarness.Case memory c) {
        int24[4] memory spacings = [int24(1), int24(10), int24(60), int24(200)];
        uint24[4] memory fees = [uint24(100), uint24(500), uint24(3000), uint24(10000)];
        c.spacing = spacings[seed % 4];
        c.fee = fees[(seed >> 8) % 4];
        c.down = (seed >> 16) & 1 == 1;
        c.limit = 25 + (seed >> 24) % 976;
        c.range = LibPoolRange.saleRangeTicks(c.limit);
        // forge-lint: disable-next-line(unsafe-typecast)
        c.meanTick = int24(int256((seed >> 40) % 4001) - 2000);
        c.level = 1e15 + (seed >> 64) % 1e24;
        c.cap = (seed >> 104) % 3 == 0 ? c.level : 1e15 + (seed >> 112) % 1e24;
        c.bound = (seed >> 160) % 4 == 0 ? LibPoolRange.READ_CEILING : (seed >> 168) % 60;
        uint256 base = c.level < c.cap ? c.level : c.cap;
        for (uint256 k; k < 4; ++k) {
            // Ascending sizes from a hundredth of a basis point to a few
            // percent of the shallower liquidity.
            c.amounts[k] = (base * (1 + (uint256(keccak256(abi.encode(seed, k))) % 50_000)) / 1e6) * (k + 1);
        }
        c.pool = _pool(seed, c.spacing, c.meanTick, c.level, c.down, c.range);
    }

    function _compare(SaleWalkHarness.Case memory c) private view {
        (uint8[8] memory v0, uint256[8] memory i0, uint256 left0) = h.earlier(c);
        (uint8[8] memory v1, uint256[8] memory i1, uint256 left1) = h.walked(c);
        assertGe(left1, left0, "the walk never reads more");
        uint8[8] memory vFree;
        bool freeRun;
        for (uint256 bit; bit < 8; ++bit) {
            if (v0[bit] == 3) {
                if (v1[bit] == 3) continue;
                if (!freeRun) {
                    // The reference: the earlier walk with a whole per-pool
                    // bound, which this fixture never reaches (at most 39
                    // crossings plus the bitmap words over the range and 200
                    // ticks past it; see test_referenceBoundCoversTheFixture).
                    SaleWalkHarness.Case memory u = c;
                    u.bound = LibPoolRange.READ_CEILING;
                    uint256 leftFree;
                    (vFree,, leftFree) = h.earlier(u);
                    assertGt(leftFree, 0, "the reference walk completed");
                    freeRun = true;
                }
                assertTrue(vFree[bit] != 3, "the reference walk decides the size");
                assertEq(v1[bit], vFree[bit], "an undecided size decided as a walk that completes decides it");
                continue;
            }
            assertEq(v1[bit], v0[bit], "a decided size decided the same way");
            if (v0[bit] == 1) assertEq(i1[bit], i0[bit], "a passing size's impact unchanged");
        }
    }

    /// @notice The reference walk's bound covers every fixture: the most
    ///         crossings a pool is given, plus one bitmap word per 256
    ///         spacings over the widest range and 200 ticks past it at the
    ///         finest spacing, and a word at each end.
    function test_referenceBoundCoversTheFixture() public pure {
        uint256 widest = LibPoolRange.saleRangeTicks(1000) + 200;
        assertLt(39 + widest / 256 + 2, LibPoolRange.READ_CEILING);
    }

    function testFuzz_sameVerdicts(uint256 seed) public {
        _compare(_case(seed));
    }

    /// @notice A size shown to fail early also fails on the earlier full
    ///         walk; a size absorbed early has the same impact. One deep
    ///         level, where the walk stops after a few stretches.
    function test_earlyStopsAgreeWithTheFullWalk() public {
        SaleWalkHarness.Case memory c;
        c.spacing = 10;
        c.fee = 500;
        c.down = true;
        c.limit = 200;
        c.range = LibPoolRange.saleRangeTicks(c.limit);
        c.level = 1e24;
        c.cap = 1e24;
        c.bound = LibPoolRange.READ_CEILING;
        // The first two pass, the last two fail far past the bound.
        c.amounts = [uint256(1e20), 1e21, 5e22, 1e23];
        SyntheticTickPool pool = new SyntheticTickPool();
        for (int24 t = -10; t >= -2000; t -= 10) {
            pool.setTick(t, 10, int128(0));
        }
        c.pool = address(pool);
        (uint8[8] memory v0, uint256[8] memory i0, uint256 left0) = h.earlier(c);
        (uint8[8] memory v1, uint256[8] memory i1, uint256 left1) = h.walked(c);
        for (uint256 bit; bit < 8; ++bit) {
            assertEq(v1[bit], v0[bit], "same verdict");
            if (v0[bit] == 1) assertEq(i1[bit], i0[bit], "same impact");
        }
        assertEq(v0[0], 1);
        assertEq(v0[3], 2);
        assertGt(left1, left0, "the walk stopped once every size was decided");
    }

    /// @notice Raw-unit sizes at any price, on thin pools, where a rounding is
    ///         the largest share of a stretch it can be: the early-fail rule
    ///         still decides a size only as the whole walk does (Codex #4596
    ///         r1).
    function testFuzz_sameVerdicts_rawUnitSizesAnyPrice(uint256 seed) public {
        SaleWalkHarness.Case memory c = _case(seed);
        // forge-lint: disable-next-line(unsafe-typecast)
        c.meanTick = int24(int256((seed >> 176) % 1_700_001) - 850_000);
        c.meanTick = (c.meanTick / c.spacing) * c.spacing;
        c.level = (seed >> 200) % 1e12;
        c.cap = 1 + (seed >> 216) % 1e12;
        for (uint256 k; k < 4; ++k) {
            c.amounts[k] = 1 + uint256(keccak256(abi.encode(seed, k, "raw"))) % 1000;
        }
        c.pool = _pool(seed, c.spacing, c.meanTick, c.cap, c.down, c.range);
        _compare(c);
    }

    /// @notice Codex #4596 r1: two raw units at tick 250,000 on a pool whose
    ///         liquidity starts 220 ticks below the average, which is past the
    ///         200 basis points allowed. No rounding in the thin stretches
    ///         gives the size away: both walks fail it.
    function test_thinStretchesPayARawUnitRest() public {
        SaleWalkHarness.Case memory c;
        c.spacing = 1;
        c.fee = 100;
        c.down = true;
        c.limit = 200;
        c.range = 410;
        c.meanTick = 250_000;
        c.level = 0;
        c.cap = 265_236_084;
        c.bound = LibPoolRange.READ_CEILING;
        c.amounts = [uint256(2), 0, 0, 0];
        SyntheticTickPool pool = new SyntheticTickPool();
        // Crossing down subtracts the net: this one adds the liquidity.
        pool.setTick(249_780, 1, -int128(265_236_084));
        for (int24 t = 249_779; t >= 249_740; --t) {
            pool.setTick(t, 1, int128(0));
        }
        c.pool = address(pool);
        (uint8[8] memory v0, uint256[8] memory i0,) = h.earlier(c);
        (uint8[8] memory v1, uint256[8] memory i1,) = h.walked(c);
        assertEq(v0[0], 2, "the earlier walk fails it");
        assertGt(i0[0], c.limit, "past the bound");
        assertGt(i1[0], c.limit, "in both walks");
        assertEq(v1[0], v0[0], "same verdict, capped figure");
        assertEq(v1[4], v0[4], "same verdict, live figure");
    }

    /// @dev The size at the bound: 0.05% fee, 200 bps allowed, one level all
    ///      the way, and one unit of liquidity more over [-10, 10] when `added`.
    function _atTheBound(bool added) private returns (SaleWalkHarness.Case memory c) {
        c.spacing = 10;
        c.fee = 500;
        c.down = true;
        c.limit = 200;
        c.range = LibPoolRange.saleRangeTicks(c.limit);
        c.level = 2_511_564_102_566 + (added ? 1 : 0);
        c.cap = type(uint128).max;
        c.bound = LibPoolRange.READ_CEILING;
        c.amounts = [uint256(50_000_000_000), 0, 0, 0];
        SyntheticTickPool pool = new SyntheticTickPool();
        if (added) pool.setTick(-10, 10, int128(1));
        c.pool = address(pool);
    }

    /// @notice One unit of liquidity added beside the mean does not turn a
    ///         size that passes at the bound into one that fails.
    /// @custom:spec PRC-544 functional
    function test_addedLiquidityAtTheBoundKeepsTheSizePassing() public {
        for (uint256 i; i < 2; ++i) {
            SaleWalkHarness.Case memory c = _atTheBound(i == 1);
            (uint8[8] memory v0,,) = h.earlier(c);
            (uint8[8] memory v1,,) = h.walked(c);
            assertEq(v0[0], 1, "the earlier walk passes it");
            assertEq(v1[0], 1, "the capped figure passes it");
            assertEq(v1[4], 1, "the live figure passes it");
        }
    }

    /// @notice Liquidity added over any stretch of a sale's path never turns
    ///         a passing size into a failing one, at sizes near the bound,
    ///         where a rounding shows.
    /// @custom:spec PRC-544 functional
    function testFuzz_addedLiquidityNeverLowersAReading(uint256 seed) public {
        SaleWalkHarness.Case memory c;
        c.spacing = 10;
        c.fee = 500;
        c.down = seed & 1 == 1;
        c.limit = 200;
        c.range = LibPoolRange.saleRangeTicks(c.limit);
        c.level = 1e9 + (seed >> 8) % 1e15;
        c.cap = type(uint128).max;
        c.bound = LibPoolRange.READ_CEILING;
        SyntheticTickPool bare = new SyntheticTickPool();
        c.pool = address(bare);
        // The largest size that passes on the bare level, found by halving.
        (uint256 lo, uint256 hi) = (0, c.level);
        while (hi - lo > 1) {
            uint256 mid = (lo + hi) / 2;
            c.amounts = [mid, 0, 0, 0];
            (uint8[8] memory v,,) = h.walked(c);
            if (v[4] == 1) lo = mid;
            else hi = mid;
        }
        if (lo == 0) return;
        c.amounts = [lo, 0, 0, 0];
        // One more position over a stretch of the path.
        int24 near = int24(int256((seed >> 72) % 15)) * 10;
        int24 far = near + 10 + int24(int256((seed >> 104) % 10)) * 10;
        int128 more = int128(int256(1 + (seed >> 136) % 1000));
        SyntheticTickPool pool = new SyntheticTickPool();
        if (near == 0) c.level += uint128(more);
        else pool.setTick(c.down ? -near : near, 10, c.down ? -more : more);
        pool.setTick(c.down ? -far : far, 10, c.down ? more : -more);
        c.pool = address(pool);
        (uint8[8] memory w,,) = h.walked(c);
        assertEq(w[0], 1, "still passes, capped figure");
        assertEq(w[4], 1, "still passes, live figure");
    }

    /// @notice A read bound of zero: both walks stop at once, and every size
    ///         ends the same way.
    function test_boundZeroAgrees() public {
        SaleWalkHarness.Case memory c = _case(42);
        c.bound = 0;
        _compare(c);
    }
}
