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

    /// @dev The least a sale within `limitBps` must be paid, as
    ///      {LibPoolRange.leastPayment} works it out, at a given price.
    function _least(uint256 amountIn, uint256 sqrtP, bool down, uint256 limitBps) internal pure returns (uint256) {
        uint256 q96 = 1 << 96;
        uint256 given = down
            ? Math.mulDiv(Math.mulDiv(amountIn, sqrtP, q96), sqrtP, q96)
            : Math.mulDiv(Math.mulDiv(amountIn, q96, sqrtP), q96, sqrtP);
        return Math.mulDiv(given, 10_000 - limitBps, 10_000);
    }

    /// @notice The quote-balance cutoff (a pool that holds less than the
    ///         least payment fails the size exactly) moves with the tick
    ///         price, by the same few parts in 10^30, and toward the exact
    ///         value. At tick 800,000 the earlier computation is about 2 parts
    ///         in 10^33 below the exact square root of 1.0001^tick (in Q96)
    ///         and the table about 1 part in 10^38, so a pool's balance
    ///         between the two least payments passed the earlier gate and
    ///         fails this one: the earlier figure was low.
    function test_leastPayment_cutoffMovesTowardTheExactPrice() public pure {
        int24 tick = 800_000;
        // floor(sqrt(1.0001^800000) * 2^96), worked out to 80 digits.
        uint256 exact = 18611883644907511909590716264544095187055148385;
        uint256 table = LibPoolRange.sqrtPriceX96AtTick(tick);
        uint256 earlier = LegacyTickPrice.sqrtPriceX96AtTick(tick);
        assertLt(exact - table, exact / 1e38, "the table is within 1 part in 10^38");
        assertGt(exact - earlier, exact / 1e33, "the earlier figure is over 1 part in 10^33 low");
        uint256 lt = LibPoolRange.leastPayment(1e12, uint160(table), true, 200);
        uint256 le = _least(1e12, earlier, true, 200);
        assertEq(lt, 54081355196393355335110007637785717379572252842);
        assertEq(le, 54081355196393355335110007637785598363150869186);
        assertEq(lt, _least(1e12, table, true, 200), "the reference formula is leastPayment's");
    }

    /// @notice Everywhere a pool can sit, the cutoff moves by no more than
    ///         the tick price's own rounding: a few parts in 10^30, plus one
    ///         unit of the first rounding step carried through the price.
    function testFuzz_leastPaymentMovesOnlyByTheRounding(int24 tick, uint256 amountIn, bool down, uint256 limitBps)
        public
        pure
    {
        tick = int24(bound(tick, -400_000, 400_000));
        amountIn = bound(amountIn, 1, 1e30);
        limitBps = bound(limitBps, 1, 9_999);
        uint160 t = LibPoolRange.sqrtPriceX96AtTick(tick);
        uint256 lt = LibPoolRange.leastPayment(amountIn, t, down, limitBps);
        uint256 le = _least(amountIn, LegacyTickPrice.sqrtPriceX96AtTick(tick), down, limitBps);
        uint256 d = lt > le ? lt - le : le - lt;
        assertLe(d, _moveBound(le, t, down), "the cutoff moves only by the rounding");
    }

    /// @dev The most the cutoff can move: a few parts in 10^30 of it, plus
    ///      one unit of the first rounding step, which the tiny price change
    ///      can carry across an integer and the second step multiplies by the
    ///      price (rounded up).
    function _moveBound(uint256 least, uint256 sqrtP, bool down) internal pure returns (uint256) {
        uint256 q96 = 1 << 96;
        uint256 step = down ? Math.mulDiv(sqrtP, 1, q96, Math.Rounding.Ceil) : Math.mulDiv(q96, 1, sqrtP, Math.Rounding.Ceil);
        return least / 1e29 + step + 2;
    }

    /// @notice A first rounding step carried across an integer: the reviewed
    ///         case, where the cutoff moves by about one unit of that step
    ///         times the price (474,986,699 raw units), within the bound.
    function test_leastPayment_firstRoundingCarriedAcrossAnInteger() public pure {
        int24 tick = 400_000;
        uint256 amountIn = 1_194_452_994_646;
        uint160 t = LibPoolRange.sqrtPriceX96AtTick(tick);
        uint256 lt = LibPoolRange.leastPayment(amountIn, t, true, 200);
        uint256 le = _least(amountIn, LegacyTickPrice.sqrtPriceX96AtTick(tick), true, 200);
        assertEq(le, 274983024484847579906526924746);
        assertEq(lt, 274983024484847579907001911445);
        assertEq(lt - le, 474_986_699);
        assertLe(lt - le, _moveBound(le, t, true));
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
