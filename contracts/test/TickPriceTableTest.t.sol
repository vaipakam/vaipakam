// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {console} from "forge-std/console.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {LibPoolRange} from "../src/libraries/LibPoolRange.sol";

/// @dev The tick price as it was computed before #4510: repeated squaring of
///      sqrt(1.0001), a full multiply-divide per step, and a division for a
///      negative tick. Kept here only as the reference the table is checked
///      against.
library LegacyTickPrice {
    uint256 private constant SQRT_BASE_X128 = 340299380613952818054172298683778356828;
    uint256 private constant Q128 = 1 << 128;

    function sqrtPriceX96AtTick(int24 tick) internal pure returns (uint160) {
        if (tick < LibPoolRange.MIN_TICK) tick = LibPoolRange.MIN_TICK;
        if (tick > LibPoolRange.MAX_TICK) tick = LibPoolRange.MAX_TICK;
        uint256 n = tick < 0 ? uint256(-int256(tick)) : uint256(int256(tick));
        uint256 r = Q128;
        uint256 b = SQRT_BASE_X128;
        while (n != 0) {
            if (n & 1 != 0) r = Math.mulDiv(r, b, Q128);
            n >>= 1;
            if (n != 0) b = Math.mulDiv(b, b, Q128);
        }
        if (tick < 0) r = Math.mulDiv(Q128, Q128, r);
        return uint160(r >> 32);
    }
}

/// @title TickPriceTableTest
/// @notice #4510 item 3: the tick price comes from a fixed factor table, one
///         multiply and shift per set bit. It agrees with the earlier
///         computation to one part in 10^30 (plus one unit) at every tick a pool can
///         reach, is exact at tick 0, rises with the tick, and costs less.
contract TickPriceTableTest is Test {
    /// @dev Both answers within one part in 10^30 of each other (plus one unit
    ///      for the final shift): they round in different steps, so they need
    ///      not be equal.
    function _close(int24 tick) internal pure {
        uint256 a = LibPoolRange.sqrtPriceX96AtTick(tick);
        uint256 b = LegacyTickPrice.sqrtPriceX96AtTick(tick);
        uint256 d = a > b ? a - b : b - a;
        assertLe(d, b / 1e30 + 1, "table and earlier computation disagree");
    }

    function test_tickZero_isExactlyQ96() public pure {
        assertEq(LibPoolRange.sqrtPriceX96AtTick(0), uint160(1 << 96));
    }

    function test_bounds_matchTheEarlierComputation() public pure {
        _close(LibPoolRange.MIN_TICK);
        _close(LibPoolRange.MAX_TICK);
        _close(LibPoolRange.MIN_TICK - 1);
        _close(LibPoolRange.MAX_TICK + 1);
        _close(1);
        _close(-1);
        // Every power of two, both signs: each single factor of the table.
        for (uint256 i; i < 20; ++i) {
            int24 t = int24(int256(1 << i));
            if (t > LibPoolRange.MAX_TICK) break;
            _close(t);
            _close(-t);
        }
    }

    /// @dev The well-known bounds of a Uniswap-V3-style pool's price: the
    ///      table's answer is never above them. At the top tick the pool's own
    ///      figure is divided out of a number with only about 64 bits left, so
    ///      it sits a few parts in 10^20 above the exact value; the table, built
    ///      up at full precision, is within one part in 10^18 of it.
    function test_bounds_againstTheKnownPoolBounds() public pure {
        uint256 minRatio = 4295128739;
        uint256 maxRatio = 1461446703485210103287273052203988822378723970342;
        uint256 lo = LibPoolRange.sqrtPriceX96AtTick(LibPoolRange.MIN_TICK);
        uint256 hi = LibPoolRange.sqrtPriceX96AtTick(LibPoolRange.MAX_TICK);
        assertLe(lo, minRatio);
        assertGe(lo + 1, minRatio);
        assertLe(hi, maxRatio);
        assertGe(hi + maxRatio / 1e18, maxRatio);
    }

    function testFuzz_matchesTheEarlierComputation(int24 tick) public pure {
        _close(tick);
    }

    function testFuzz_risesWithTheTick(int24 tick) public pure {
        tick = int24(bound(tick, LibPoolRange.MIN_TICK, LibPoolRange.MAX_TICK - 1));
        assertLt(LibPoolRange.sqrtPriceX96AtTick(tick), LibPoolRange.sqrtPriceX96AtTick(tick + 1));
    }

    function test_gas_tableAgainstTheEarlierComputation() public view {
        int24[4] memory ticks = [int24(-887272), int24(-60), int24(60), int24(887272)];
        for (uint256 i; i < ticks.length; ++i) {
            uint256 g0 = gasleft();
            LibPoolRange.sqrtPriceX96AtTick(ticks[i]);
            uint256 g1 = gasleft();
            LegacyTickPrice.sqrtPriceX96AtTick(ticks[i]);
            uint256 g2 = gasleft();
            console.log("tick", vm.toString(ticks[i]));
            console.log("  table gas", g0 - g1, "earlier gas", g1 - g2);
            assertLt(g0 - g1, g1 - g2, "the table costs less");
        }
    }
}
