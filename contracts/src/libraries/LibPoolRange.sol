// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {LibPriceGuard} from "./LibPriceGuard.sol";

/**
 * @title LibPoolRange — how far a sale can move a concentrated-liquidity
 *        pool before it leaves the range its depth was measured in (#4083).
 * @notice A reading of an asset's tier (PRC-544) measures each pool's depth
 *         as if the pool's average liquidity held at every price. That is
 *         true only up to the next tick where some position starts or ends;
 *         past it the pool's depth is different, and the measurement cannot
 *         say how. So a size whose sale would carry the price past that tick
 *         is not passed (design `OnChainConfidenceTierDesign.md`, open
 *         question 1: until following a sale across ranges is measured to be
 *         worth its gas, the refusal stands).
 *
 *         The search starts at the pool's average tick over the reading
 *         window and reads the pool's tick bitmap toward the sale, at most
 *         {SEARCH_WORDS} words. Where no initialized tick is found inside
 *         them, the far edge of the searched span stands in for one. Both
 *         answers can only make the range shorter than it is, never longer:
 *         a pool whose bitmap cannot be read has no range at all, and the
 *         swap fee, which reduces how far a sale moves the price, is left
 *         out.
 * @dev    Pure arithmetic and bounded reads through
 *         {LibPriceGuard.venueRead}; nothing here writes.
 */
library LibPoolRange {
    /// @notice The bitmap words read in each direction. 2 words span 512
    ///         tick spacings: about 5% of price on a 1-spacing pool, far
    ///         more on wider ones.
    uint256 internal constant SEARCH_WORDS = 2;

    /// @dev The tick bounds of a Uniswap-V3-style pool.
    int24 internal constant MIN_TICK = -887272;
    int24 internal constant MAX_TICK = 887272;

    /// @dev sqrt(1.0001) in 128-bit fixed point, rounded down.
    uint256 private constant SQRT_BASE_X128 = 340299380613952818054172298683778356828;
    uint256 private constant Q128 = 1 << 128;
    uint256 private constant Q96 = 1 << 96;

    /// @notice The price at `tick`, as a square root in 96-bit fixed point:
    ///         sqrt(1.0001^tick) * 2^96, by repeated squaring of
    ///         sqrt(1.0001). Each product rounds down; the error is far
    ///         below one part in 10^30 at any tick a pool can reach.
    function sqrtPriceX96AtTick(int24 tick) internal pure returns (uint160) {
        if (tick < MIN_TICK) tick = MIN_TICK;
        if (tick > MAX_TICK) tick = MAX_TICK;
        uint256 n = tick < 0 ? uint256(-int256(tick)) : uint256(int256(tick));
        uint256 r = Q128;
        uint256 b = SQRT_BASE_X128;
        while (n != 0) {
            if (n & 1 != 0) r = Math.mulDiv(r, b, Q128);
            n >>= 1;
            if (n != 0) b = Math.mulDiv(b, b, Q128);
        }
        if (tick < 0) r = Math.mulDiv(Q128, Q128, r);
        // forge-lint: disable-next-line(unsafe-typecast)
        return uint160(r >> 32);
    }

    /// @notice The largest amount of the asset, in its base units, that can
    ///         be sold into `pool` from its average tick `meanTick` without
    ///         the price leaving the range `liquidity` was measured in.
    ///         Zero when the pool's spacing or bitmap cannot be read, or the
    ///         average tick sits on the range's edge.
    /// @param  assetIsToken0 Whether the asset is the pool's token0. Selling
    ///         token0 lowers the price, so the search runs down; selling
    ///         token1 raises it, so the search runs up.
    function saleCapacity(address pool, int24 meanTick, uint256 liquidity, bool assetIsToken0)
        internal
        view
        returns (uint256)
    {
        (bool ok, bytes memory ret) = LibPriceGuard.venueRead(pool, abi.encodeWithSignature("tickSpacing()"));
        if (!ok || ret.length < 32) return 0;
        int256 spacing = abi.decode(ret, (int24));
        if (spacing <= 0) return 0;
        int256 compressed = int256(meanTick) / spacing;
        if (meanTick < 0 && int256(meanTick) % spacing != 0) --compressed;
        (bool found, int256 edge) = _nextInitialized(pool, assetIsToken0 ? compressed : compressed + 1, assetIsToken0);
        int256 edgeTick = edge * spacing;
        if (!found && edgeTick < MIN_TICK) edgeTick = MIN_TICK;
        if (!found && edgeTick > MAX_TICK) edgeTick = MAX_TICK;
        // forge-lint: disable-next-line(unsafe-typecast)
        uint256 sqrtB = sqrtPriceX96AtTick(int24(edgeTick));
        uint256 sqrtP = sqrtPriceX96AtTick(meanTick);
        if (assetIsToken0) {
            if (sqrtB >= sqrtP) return 0;
            // token0 in: L * (sqrtP - sqrtB) / (sqrtP * sqrtB), in 96-bit terms.
            return Math.mulDiv(Math.mulDiv(liquidity, Q96, sqrtB), sqrtP - sqrtB, sqrtP);
        }
        if (sqrtB <= sqrtP) return 0;
        // token1 in: L * (sqrtB - sqrtP).
        return Math.mulDiv(liquidity, sqrtB - sqrtP, Q96);
    }

    /// @dev The next initialized tick (in tick-spacing units) from
    ///      `compressed` toward the sale: at or below it when `down`, at or
    ///      above it otherwise. Reads at most {SEARCH_WORDS} bitmap words;
    ///      when none holds one, returns `found = false` and the far edge of
    ///      the span read. An unreadable word ends the search where it
    ///      stood, so the range reaches no further than the ticks read.
    function _nextInitialized(address pool, int256 compressed, bool down)
        private
        view
        returns (bool found, int256 edge)
    {
        for (uint256 i; i < SEARCH_WORDS; ++i) {
            int256 wordPos = compressed >> 8;
            uint256 bitPos = uint256(compressed & 0xff);
            (bool ok, bytes memory ret) = LibPriceGuard.venueRead(
                pool,
                // forge-lint: disable-next-line(unsafe-typecast)
                abi.encodeWithSignature("tickBitmap(int16)", int16(wordPos))
            );
            // An unreadable word ends the search at the last tick known to
            // lie inside the range: on the first word, the start itself.
            if (!ok || ret.length < 32) return (false, down ? compressed + 1 : compressed - 1);
            uint256 word = abi.decode(ret, (uint256));
            if (down) {
                // Bits at or below `bitPos`.
                uint256 masked = word & (bitPos == 255 ? type(uint256).max : (uint256(1) << (bitPos + 1)) - 1);
                if (masked != 0) return (true, (wordPos << 8) + int256(Math.log2(masked)));
                compressed = (wordPos << 8) - 1;
                edge = wordPos << 8;
            } else {
                // Bits at or above `bitPos`.
                uint256 masked = word & ~((uint256(1) << bitPos) - 1);
                if (masked != 0) return (true, (wordPos << 8) + int256(Math.log2(masked & (~masked + 1))));
                compressed = (wordPos + 1) << 8;
                edge = compressed;
            }
        }
        return (false, edge);
    }
}
