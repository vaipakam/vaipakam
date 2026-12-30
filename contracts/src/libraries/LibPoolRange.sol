// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {LibPriceGuard} from "./LibPriceGuard.sol";

/**
 * @title LibPoolRange — what a sale into a concentrated-liquidity pool
 *        meets, read from the pool's liquidity LEVELS (#4083, PRC-544,
 *        PRC-552).
 * @notice A reading of an asset's tier values each pool at its own average
 *         price over the reading window. The depth the reading may credit
 *         at a price is the LOWER of the liquidity actually in range there
 *         and the pool's window-average liquidity:
 *
 *         1. The level at the average tick is rebuilt from the pool's
 *            present `liquidity()`, adding the net of every initialized
 *            tick crossed between the present tick and the average one
 *            ({levelAtMean}). The walk is bounded; a pool whose present tick
 *            lies beyond it, or whose levels cannot be rebuilt, cannot be
 *            read at its average and is reported as such (the caller then
 *            applies PRC-552).
 *         2. From the average tick toward the sale, each initialized tick
 *            crossed changes the level by its net; each stretch between two
 *            of them is credited the lower of its level and the window
 *            average ({salePath}). The walk stops at the edge of the probed
 *            range (no size the reading tests can pass beyond it) or when
 *            the pool's read bound is spent, whichever is first. Nothing
 *            past where it stopped is credited, and a stop at the bound is
 *            reported, so the reading can name the pool.
 *
 *         Both walks share one bound per pool, counted in reads: every tick
 *         record and every bitmap word read spends one ({Reads}). It is
 *         sized per reading from the pool's spacing to fit the whole
 *         reachable range ({readBound}), under one fixed ceiling
 *         ({READ_CEILING}). So initialized dust can make a walk read more,
 *         never stop sooner, on any pool whose reach fits the ceiling.
 *
 *         So a position added and removed around one transaction adds at
 *         most the window average to any stretch (the average itself moves
 *         by one block's share), and a position whose edge sits in the path
 *         lowers the stretch past it by exactly what it held.
 *
 *         A level that would go below zero or past 128 bits, a tick the
 *         bitmap marks initialized but whose record shows no liquidity, or a
 *         record in an unknown shape ends the walk where it stands: nothing
 *         past it is credited (E-1, E-2). The three factories a reading asks
 *         (Uniswap v3, PancakeSwap v3, SushiSwap v3) keep Uniswap v3's tick
 *         record: `liquidityGross` (uint128) then `liquidityNet` (int128).
 * @dev    Pure arithmetic and bounded reads through
 *         {LibPriceGuard.venueRead}; nothing here writes.
 */
library LibPoolRange {
    /// @notice The most reads one pool's two walks may make together: every
    ///         tick record and every bitmap word read counts one (#4083
    ///         walk-bound ruling, 2026-12-13). Half of {TOTAL_READ_CEILING},
    ///         which is the share each direction of a reading, the sale and
    ///         the purchase, always has (row 60b), so one pool's whole reach
    ///         always fits a direction's own share. It covers a 0.05% pool
    ///         (spacing 10) at the default band and at a probe slippage up to
    ///         5.5% ({readBound}(10, 300, saleRangeTicks(550)) = 156; 80 at
    ///         the default 2%). ConfigFacet refuses a setting that pushes
    ///         that reach past it, and the launch check reports one.
    uint256 internal constant READ_CEILING = 160;

    /// @notice The most reads one READING may make over all its pools'
    ///         walks together (total-bound ruling and reading gas
    ///         ruling, 2026-12-14). One figure on every network, sized so the
    ///         worst reading stays under 75% of the 2^24 gas a transaction may
    ///         carry on Ethereum (about 12.6M): from the #4454 fork figures,
    ///         the most pools found for one asset (27) with their lookups,
    ///         state and quote balance read once, the record write and
    ///         each pool's walk set-up (about 1.9M together on the costliest
    ///         asset measured), plus 320 walk reads at the highest measured
    ///         cost of a read on this code (about 31k gas, the eight size
    ///         traversals of each pool's path included): about 11.8M. The
    ///         2026-12-15 fork figures put the line at about 346 reads on
    ///         the costliest asset (Arbitrum WBTC), so 320 keeps about 7%
    ///         margin, and still covers the 0.05% tier's whole reach
    ///         (80 reads at the default settings) once for a sale and once
    ///         for a purchase, each in its own pool. A cheaper read
    ///         lets it rise again only on new fork figures.
    ///         Reaching it never reverts and never refuses a reading:
    ///         each size is decided on what was read (PRC-553), and the pools
    ///         not reached are named.
    uint256 internal constant TOTAL_READ_CEILING = 320;

    /// @notice The tick spacing of the 0.05% fee tier, the finest tier a
    ///         walk must cover whole within {READ_CEILING}.
    int24 internal constant FIVE_BP_SPACING = 10;

    /// @notice The reads a 0.05% pool's whole reach needs at `bandBps` and
    ///         `slippageBps`. The settings must keep it within
    ///         {READ_CEILING} (ConfigFacet refuses one that does not, and the
    ///         launch check reports it).
    function fiveBpReach(uint256 bandBps, uint256 slippageBps) internal pure returns (uint256) {
        return readBound(FIVE_BP_SPACING, bandBps, saleRangeTicks(slippageBps));
    }

    /// @notice A pool's read bound as its walks spend it, and the bitmap
    ///         word last read (a walk reads each word once).
    struct Reads {
        uint256 left;
        int256 wordPos;
        uint256 word;
        bool cached;
    }

    /// @notice What one pool's part in a reading says: the mark
    ///         {ConfidenceReadingFacet} gives each pool. Its low sixteen bits
    ///         carry the note and three masks of the four tested sizes (bit
    ///         i for size i), the next four a fourth; the pool's depth sits
    ///         above them, from {DEPTH_SHIFT}.
    ///         - bits 0-3, the note (below);
    ///         - bits 4-7, the sizes left UNDECIDED in the figure credited
    ///           no more than the average depth (PRC-544, the figure that
    ///           can clear a step);
    ///         - bits 8-11, the sizes that PASS in the figure credited the
    ///           liquidity as it stands (the figure that can fail a step,
    ///           #4083 W9, PRC-545);
    ///         - bits 12-15, the sizes left UNDECIDED in that figure;
    ///         - bits 16-19, the sizes that PASS in the capped figure.
    /// @dev    COUNTED: read in full. STOPPED: read, and the walk toward the
    ///         sale stopped before the probed range's edge; nothing past it
    ///         was credited and the reading names the pool.
    ///         UNREAD: the level at the average tick could not be rebuilt
    ///         (the present tick is off the band, or the pool's own records
    ///         end the walk to it); the pool gives nothing (PRC-552).
    ///         UNDECIDED: the pool's read bound ({Reads}) ended a walk before
    ///         it could say whether the size passes in this pool. Dust can
    ///         make a walk read more, so an undecided size is never read as
    ///         failing (#4083 r5, PRC-553): where it decides the tier, the
    ///         keeper's reading says nothing on that step and anyone else's
    ///         is refused; where another pool already passes it, or a smaller
    ///         size fails, it cannot change the verdict. A pool with any
    ///         undecided size is noted STOPPED.
    uint8 internal constant NOTE_COUNTED = 0;
    uint8 internal constant NOTE_STOPPED = 1;
    uint8 internal constant NOTE_UNREAD = 2;
    uint8 internal constant NOTE_MASK = 0x0f;
    uint8 internal constant UNDECIDED_SHIFT = 4;
    uint8 internal constant LIVE_PASS_SHIFT = 8;
    uint8 internal constant LIVE_UNDECIDED_SHIFT = 12;
    uint8 internal constant CAPPED_PASS_SHIFT = 16;
    uint8 internal constant DEPTH_SHIFT = 20;

    /// @notice The tier a mask of passing sizes earns: every size up to the
    ///         tier's own must pass, the first two together (#1007, #2752).
    function tierOfPassing(uint256 passing) internal pure returns (uint8) {
        if (passing & 3 != 3) return 0;
        if (passing & 4 == 0) return 1;
        if (passing & 8 == 0) return 2;
        return 3;
    }

    /// @notice PRM-115: a pool is material when its depth is at least
    ///         1/MATERIAL_DIVISOR of the deepest pool's in the reading.
    ///         Fixed in code (PRC-552).
    uint256 internal constant MATERIAL_DIVISOR = 2;

    /// @notice The tick record layouts a walk can read. Only Uniswap v3's is
    ///         known; any other credits nothing past the average tick.
    uint8 internal constant LAYOUT_UNISWAP_V3 = 1;

    /// @dev The tick bounds of a Uniswap-V3-style pool.
    int24 internal constant MIN_TICK = -887272;
    int24 internal constant MAX_TICK = 887272;

    uint256 private constant Q128 = 1 << 128;
    uint256 private constant Q96 = 1 << 96;
    uint256 private constant BPS = 10_000;
    uint256 private constant FEE_DENOM = 1_000_000;
    /// @dev A sale is worked in units 2^32 times finer than the tokens' own.
    ///      Each stretch rounds its intake and payout down once, so with whole
    ///      units a tick added inside a stretch took up to a unit off the
    ///      payout and could turn a size at the bound into a failing one.
    ///      In these units the walk's hundreds of roundings stay far below
    ///      one unit together: liquidity added never lowers a reading (PRC-544).
    uint256 private constant SALE_FRACTION_BITS = 32;

    /// @notice The stretches a sale from the average tick meets, in order.
    /// @param  edges   `edges[i]` is the far end (as sqrt price, 96-bit) of
    ///                 stretch i; stretch 0 starts at the average tick.
    /// @param  levels  Each stretch's liquidity as it stands; the figure
    ///                 credited no more than the average takes the lower of
    ///                 it and {cap} ({saleImpactBps}).
    /// @param  n       How many stretches are filled.
    /// @param  stopped The walk stopped at the pool's read bound, or at a
    ///                 record it could not read, before the probed range's
    ///                 edge.
    /// @param  budget  Of those stops, one at the read bound ({Reads})
    ///                 rather than at the pool's own data. Dust can make a
    ///                 walk read more, so a stop at the bound never lowers a
    ///                 reading (#4083 r5).
    /// @param  end     The price at the probed range's edge.
    /// @param  cap     The average liquidity: in the capped figure no stretch
    ///                 is credited more.
    struct Path {
        uint160[] edges;
        uint256[] levels;
        uint256 n;
        bool stopped;
        bool budget;
        uint160 end;
        uint256 cap;
    }

    /// @dev The tick price factors in 128-bit fixed point, i = 0..19
    ///      (|tick| <= 887272 < 2^20), all rounded down: 1 / sqrt(1.0001)^(2^i)
    ///      (FLOOR) and sqrt(1.0001)^(2^i) (UP). Generated by `contracts/script/gen-tick-price-factors.py`
    ///      (#4510); `--check` compares this table with the generator.
    uint256 private constant TICK_FFLOOR_0 = 0xfffcb933bd6fad37aa2d162d1a594001;
    uint256 private constant TICK_FFLOOR_1 = 0xfff97272373d413259a46990580e2139;
    uint256 private constant TICK_FFLOOR_2 = 0xfff2e50f5f656932ef12357cf3c7fdcb;
    uint256 private constant TICK_FFLOOR_3 = 0xffe5caca7e10e4e61c3624eaa0941ccf;
    uint256 private constant TICK_FFLOOR_4 = 0xffcb9843d60f6159c9db58835c926643;
    uint256 private constant TICK_FFLOOR_5 = 0xff973b41fa98c081472e6896dfb254bf;
    uint256 private constant TICK_FFLOOR_6 = 0xff2ea16466c96a3843ec78b326b52860;
    uint256 private constant TICK_FFLOOR_7 = 0xfe5dee046a99a2a811c461f1969c3052;
    uint256 private constant TICK_FFLOOR_8 = 0xfcbe86c7900a88aedcffc83b479aa3a3;
    uint256 private constant TICK_FFLOOR_9 = 0xf987a7253ac413176f2b074cf7815e53;
    uint256 private constant TICK_FFLOOR_10 = 0xf3392b0822b70005940c7a398e4b70f2;
    uint256 private constant TICK_FFLOOR_11 = 0xe7159475a2c29b7443b29c7fa6e889d8;
    uint256 private constant TICK_FFLOOR_12 = 0xd097f3bdfd2022b8845ad8f792aa5825;
    uint256 private constant TICK_FFLOOR_13 = 0xa9f746462d870fdf8a65dc1f90e061e4;
    uint256 private constant TICK_FFLOOR_14 = 0x70d869a156d2a1b890bb3df62baf32f6;
    uint256 private constant TICK_FFLOOR_15 = 0x31be135f97d08fd981231505542fcfa5;
    uint256 private constant TICK_FFLOOR_16 = 0x9aa508b5b7a84e1c677de54f3e99bc8;
    uint256 private constant TICK_FFLOOR_17 = 0x5d6af8dedb81196699c329225ee604;
    uint256 private constant TICK_FFLOOR_18 = 0x2216e584f5fa1ea926041bedfe97;
    uint256 private constant TICK_FFLOOR_19 = 0x48a170391f7dc42444e8fa2;
    uint256 private constant TICK_FUP_0 = 0x1000346d6ff11672ae55ad00f5c38565c;
    uint256 private constant TICK_FUP_1 = 0x100068db8bac710cb295e9e1b089a0275;
    uint256 private constant TICK_FUP_2 = 0x1000d1b9c68abe5f76b30fb7581b74fb7;
    uint256 private constant TICK_FUP_3 = 0x1001a37e4a234cb0830516e519450a145;
    uint256 private constant TICK_FUP_4 = 0x100347278ab0e92ada25ab46019279f8f;
    uint256 private constant TICK_FUP_5 = 0x10068efb00a525480a5d7fdc2ccf5998f;
    uint256 private constant TICK_FUP_6 = 0x100d20a63b4173839df9daaa568442ce5;
    uint256 private constant TICK_FUP_7 = 0x101a4c11c742dd7729738df5e966396f0;
    uint256 private constant TICK_FUP_8 = 0x1034c35c31f64cfa6dc0d6de43d0881d3;
    uint256 private constant TICK_FUP_9 = 0x106a34b78c8aaffbf81bed5a32b0fce74;
    uint256 private constant TICK_FUP_10 = 0x10d72a6a46ccd8bce9ae771b16294a7ea;
    uint256 private constant TICK_FUP_11 = 0x11b9a258e63928596dc757faa33154df6;
    uint256 private constant TICK_FUP_12 = 0x13a2e2bda04f8379f3cd17be5c343d452;
    uint256 private constant TICK_FUP_13 = 0x181954be69e0da8fe77f2ab42e87cf511;
    uint256 private constant TICK_FUP_14 = 0x244c2655d185a02908025287709061f74;
    uint256 private constant TICK_FUP_15 = 0x525816eeb9f935b1c616779e807e264b2;
    uint256 private constant TICK_FUP_16 = 0x1a7c8d00b551684ff4d31ae06501b81fa7;
    uint256 private constant TICK_FUP_17 = 0x2bd893d0b2df7c97884590c66cde3d18ca0;
    uint256 private constant TICK_FUP_18 = 0x78278e1e19e448cf8b95d2152dccf4128f29d;
    uint256 private constant TICK_FUP_19 = 0x38651b58d457501416feade3193a21b785e9f303f7;

    /// @notice The price at `tick`, as a square root in 96-bit fixed point:
    ///         sqrt(1.0001^tick) * 2^96, from the fixed factor table, one
    ///         multiply per set bit of |tick| (#4510). A negative tick
    ///         multiplies the FLOOR factors; a positive tick multiplies the UP
    ///         factors, so its price is built up at full precision rather than
    ///         divided out of a small number. Every factor and product rounds
    ///         down, so the answer is never above the exact value. Tick 0 is
    ///         exactly 2^96.
    function sqrtPriceX96AtTick(int24 tick) internal pure returns (uint160) {
        if (tick < MIN_TICK) tick = MIN_TICK;
        if (tick > MAX_TICK) tick = MAX_TICK;
        if (tick == 0) return uint160(Q96);
        uint256 n = tick < 0 ? uint256(-int256(tick)) : uint256(int256(tick));
        uint256 r = Q128;
        if (tick < 0) {
            // A FLOOR factor is below 2^128 and r never exceeds 2^128, so no
            // product reaches 2^256.
            unchecked {
                if (n & 0x1 != 0) r = (r * TICK_FFLOOR_0) >> 128;
                if (n & 0x2 != 0) r = (r * TICK_FFLOOR_1) >> 128;
                if (n & 0x4 != 0) r = (r * TICK_FFLOOR_2) >> 128;
                if (n & 0x8 != 0) r = (r * TICK_FFLOOR_3) >> 128;
                if (n & 0x10 != 0) r = (r * TICK_FFLOOR_4) >> 128;
                if (n & 0x20 != 0) r = (r * TICK_FFLOOR_5) >> 128;
                if (n & 0x40 != 0) r = (r * TICK_FFLOOR_6) >> 128;
                if (n & 0x80 != 0) r = (r * TICK_FFLOOR_7) >> 128;
                if (n & 0x100 != 0) r = (r * TICK_FFLOOR_8) >> 128;
                if (n & 0x200 != 0) r = (r * TICK_FFLOOR_9) >> 128;
                if (n & 0x400 != 0) r = (r * TICK_FFLOOR_10) >> 128;
                if (n & 0x800 != 0) r = (r * TICK_FFLOOR_11) >> 128;
                if (n & 0x1000 != 0) r = (r * TICK_FFLOOR_12) >> 128;
                if (n & 0x2000 != 0) r = (r * TICK_FFLOOR_13) >> 128;
                if (n & 0x4000 != 0) r = (r * TICK_FFLOOR_14) >> 128;
                if (n & 0x8000 != 0) r = (r * TICK_FFLOOR_15) >> 128;
                if (n & 0x10000 != 0) r = (r * TICK_FFLOOR_16) >> 128;
                if (n & 0x20000 != 0) r = (r * TICK_FFLOOR_17) >> 128;
                if (n & 0x40000 != 0) r = (r * TICK_FFLOOR_18) >> 128;
                if (n & 0x80000 != 0) r = (r * TICK_FFLOOR_19) >> 128;
            }
        } else {
            // r reaches 2^192 at the top tick: a full multiply-divide.
            if (n & 0x1 != 0) r = Math.mulDiv(r, TICK_FUP_0, Q128);
            if (n & 0x2 != 0) r = Math.mulDiv(r, TICK_FUP_1, Q128);
            if (n & 0x4 != 0) r = Math.mulDiv(r, TICK_FUP_2, Q128);
            if (n & 0x8 != 0) r = Math.mulDiv(r, TICK_FUP_3, Q128);
            if (n & 0x10 != 0) r = Math.mulDiv(r, TICK_FUP_4, Q128);
            if (n & 0x20 != 0) r = Math.mulDiv(r, TICK_FUP_5, Q128);
            if (n & 0x40 != 0) r = Math.mulDiv(r, TICK_FUP_6, Q128);
            if (n & 0x80 != 0) r = Math.mulDiv(r, TICK_FUP_7, Q128);
            if (n & 0x100 != 0) r = Math.mulDiv(r, TICK_FUP_8, Q128);
            if (n & 0x200 != 0) r = Math.mulDiv(r, TICK_FUP_9, Q128);
            if (n & 0x400 != 0) r = Math.mulDiv(r, TICK_FUP_10, Q128);
            if (n & 0x800 != 0) r = Math.mulDiv(r, TICK_FUP_11, Q128);
            if (n & 0x1000 != 0) r = Math.mulDiv(r, TICK_FUP_12, Q128);
            if (n & 0x2000 != 0) r = Math.mulDiv(r, TICK_FUP_13, Q128);
            if (n & 0x4000 != 0) r = Math.mulDiv(r, TICK_FUP_14, Q128);
            if (n & 0x8000 != 0) r = Math.mulDiv(r, TICK_FUP_15, Q128);
            if (n & 0x10000 != 0) r = Math.mulDiv(r, TICK_FUP_16, Q128);
            if (n & 0x20000 != 0) r = Math.mulDiv(r, TICK_FUP_17, Q128);
            if (n & 0x40000 != 0) r = Math.mulDiv(r, TICK_FUP_18, Q128);
            if (n & 0x80000 != 0) r = Math.mulDiv(r, TICK_FUP_19, Q128);
        }
        // forge-lint: disable-next-line(unsafe-typecast)
        return uint160(r >> 32);
    }

    /// @notice `pool`'s tick spacing; zero when it cannot be read.
    function spacingOf(address pool) internal view returns (int24) {
        (bool ok, uint256 w) = LibPriceGuard.venueReadWord(pool, abi.encodeWithSignature("tickSpacing()"), 256);
        if (!ok) return 0;
        // forge-lint: disable-next-line(unsafe-typecast)
        int256 s = int256(w);
        if (s <= 0 || s > 16384) return 0;
        // forge-lint: disable-next-line(unsafe-typecast)
        return int24(s);
    }

    /// @notice The reads one pool's walks need to cover their whole reach:
    ///         the initializable ticks over the band (mean walk) and over
    ///         the probed range (sale walk), each plus the bitmap words over
    ///         it, with one word more at each end. Capped by the caller at
    ///         {READ_CEILING}.
    /// @param  bandBps The admission band ({withinBand}), in basis points.
    function readBound(int24 spacing, uint256 bandBps, uint256 rangeTicks) internal pure returns (uint256) {
        if (spacing <= 0) return 0;
        // forge-lint: disable-next-line(unsafe-typecast)
        uint256 sp = uint256(int256(spacing));
        return _walkReads(sp, _lnTicks(bandBps, BPS - Math.min(bandBps, BPS))) + _walkReads(sp, rangeTicks);
    }

    /// @notice Whether a pool's present price stands within `bandBps` of its
    ///         average: the lower of the two prices no less than that share
    ///         under the higher, the measure the feed comparison uses too.
    ///         A tick is a constant RATIO of prices, so a distance in ticks
    ///         is never compared with the percentage itself. The one rule of
    ///         every pool read; the ratio is rounded down, against the pool.
    /// @dev    The ratio is (10,000 / 10,001) to the distance, by repeated
    ///         squaring: the hosts that only compare (the oracle's own pool
    ///         probe) then need no table of tick prices. 21 squarings of a
    ///         96-bit fraction lose far less than a hundredth of a tick.
    function withinBand(int24 curTick, int24 meanTick, uint256 bandBps) internal pure returns (bool) {
        if (bandBps >= BPS) return true;
        // forge-lint: disable-next-line(unsafe-typecast)
        uint256 d = curTick > meanTick ? uint256(int256(curTick) - meanTick) : uint256(int256(meanTick) - curTick);
        uint256 ratio = Q96;
        uint256 step = (Q96 * BPS) / (BPS + 1);
        for (; d != 0; d >>= 1) {
            if (d & 1 == 1) ratio = (ratio * step) / Q96;
            step = (step * step) / Q96;
        }
        return ratio * BPS >= (BPS - bandBps) * Q96;
    }

    /// @dev At least the ticks a price moves over when it falls by
    ///      `part / (part + rest)`: -ln(1 - s) <= s / (1 - s), and one tick
    ///      is ln(1.0001) > 1 / 10,001. Without a logarithm; the whole tick
    ///      range when nothing is left.
    function _lnTicks(uint256 part, uint256 rest) private pure returns (uint256) {
        if (rest == 0) return uint256(int256(MAX_TICK)) * 2;
        return Math.mulDiv(part, 10_001, rest, Math.Rounding.Ceil);
    }

    /// @notice A fresh bound of `n` reads (at most {READ_CEILING}).
    function reads(uint256 n) internal pure returns (Reads memory r) {
        r.left = n > READ_CEILING ? READ_CEILING : n;
    }

    /// @notice The path of a sale from `meanTick` when the level there could
    ///         not be rebuilt because the read bound was spent: no stretch is
    ///         credited, it is stopped at the bound, and its end and cap are
    ///         set, so {saleImpactBps} still shows a size failing that the
    ///         whole probed range could not carry at the average liquidity
    ///         (the ceiling bound, PRC-553) and leaves every other size
    ///         undecided.
    function stoppedPath(int24 meanTick, uint256 meanLiquidity, bool down, uint256 rangeTicks)
        internal
        pure
        returns (Path memory p)
    {
        p.end = _rangeEnd(meanTick, down, rangeTicks);
        p.cap = meanLiquidity;
        p.stopped = true;
        p.budget = true;
    }

    /// @notice The liquidity in range at `meanTick`, rebuilt from the
    ///         present level `curLiquidity` at `curTick` by the nets of the
    ///         initialized ticks between (E-3).
    /// @param  bandBps The admission band ({withinBand}). Beyond it the pool
    ///         is not read at its average.
    /// @return ok     The level was rebuilt.
    /// @param  r    The pool's read bound, spent here and then by
    ///              {salePath}.
    /// @return budget Not rebuilt because the walk spent the read bound:
    ///                the caller then decides each size on the ceiling bound
    ///                alone ({stoppedPath}).
    /// @return level  The level at `meanTick`.
    function levelAtMean(
        address pool,
        uint8 poolLayout,
        int24 spacing,
        int24 curTick,
        uint256 curLiquidity,
        int24 meanTick,
        uint256 bandBps,
        Reads memory r
    ) internal view returns (bool ok, bool budget, uint256 level) {
        if (!withinBand(curTick, meanTick, bandBps)) return (false, false, 0);
        if (poolLayout != LAYOUT_UNISWAP_V3 || spacing <= 0) return (curTick == meanTick, false, curLiquidity);
        level = curLiquidity;
        bool down = meanTick < curTick;
        int24 t = curTick;
        while (true) {
            (bool read, bool spent, int24 next, bool init) = _nextInWord(pool, spacing, t, down, r);
            if (spent) return (false, true, 0);
            if (!read) return (false, false, 0);
            // Going down, every initialized k with mean < k <= cur is crossed;
            // going up, every k with cur < k <= mean.
            if (down ? next <= meanTick : next > meanTick) return (true, false, level);
            // A read that finds nothing initialized moves to the next word.
            if (init) {
                if (r.left == 0) return (false, true, 0);
                --r.left;
                bool moved;
                (moved, level) = _cross(pool, next, level, down);
                if (!moved) return (false, false, 0);
            }
            t = down ? next - 1 : next;
        }
    }

    /// @notice How far from the average tick a sale within `slippageBps` can
    ///         move the price: the probed range {salePath} walks.
    /// @dev    A sale's impact compares what it gets with the average price.
    ///         On one level that is (1 - fee) * sqrt(P_end / P_mean) (or its
    ///         inverse going up), so an impact of at most s needs
    ///         sqrt(r) >= (1 - s) / (1 - fee) >= 1 - s, that is
    ///         |ticks| <= 2 * -ln(1 - s) / ln(1.0001). That is exact for a
    ///         path on one level (a full-range position, the shape of the
    ///         deep pools the tiers test), and longer than needed where the
    ///         level thickens away from the average. A path that THINS away
    ///         from it can pass with a longer move; the walk then stops short
    ///         and that size reads as failing, which only ever lowers a tier
    ///         (no finite range covers every shape; the read bound limits
    ///         the walk in any case). It is bounded without a logarithm by
    ///         -ln(1 - s) <= s / (1 - s) and 1 / ln(1.0001) < 10001, then
    ///         rounded up, plus one tick for the end tick's rounding. At the
    ///         10% ceiling that is 2,224 ticks; `2 * slippageBps + 1` (the
    ///         first-order figure) fell short of 2 * -ln(0.9) / ln(1.0001)
    ///         = 2,107, so a sale near the ceiling that passed could run past
    ///         the walk and read as failing.
    function saleRangeTicks(uint256 slippageBps) internal pure returns (uint256) {
        if (slippageBps >= BPS) return uint256(int256(MAX_TICK)) * 2;
        return _lnTicks(2 * slippageBps, BPS - slippageBps) + 1;
    }

    /// @notice The stretches a sale from `meanTick` meets, each with its
    ///         level as it stands, out to `rangeTicks` from the average tick
    ///         (the probed range); `meanLiquidity` is kept as the cap the
    ///         average-capped figure applies.
    /// @param  down True when the sale lowers the price (the asset is the
    ///         pool's token0).
    function salePath(
        address pool,
        uint8 poolLayout,
        int24 spacing,
        int24 meanTick,
        uint256 levelAtMeanTick,
        uint256 meanLiquidity,
        bool down,
        uint256 rangeTicks,
        Reads memory r
    ) internal view returns (Path memory p) {
        // Every stretch but the last ends at a tick read, so the bound left
        // sizes the path.
        p.edges = new uint160[](r.left + 1);
        p.levels = new uint256[](r.left + 1);
        int24 end = _rangeEndTick(meanTick, down, rangeTicks);
        p.end = sqrtPriceX96AtTick(end);
        p.cap = meanLiquidity;
        uint256 level = levelAtMeanTick;
        if (poolLayout != LAYOUT_UNISWAP_V3 || spacing <= 0) {
            // Nothing past the average tick can be verified.
            p.stopped = true;
            return p;
        }
        int24 t = meanTick;
        while (true) {
            (bool read, bool spent, int24 next, bool init) = _nextInWord(pool, spacing, t, down, r);
            if (spent || !read) {
                p.stopped = true;
                p.budget = spent;
                return p;
            }
            if (down ? next <= end : next >= end) {
                _push(p, sqrtPriceX96AtTick(end), level);
                return p;
            }
            if (!init) {
                // Nothing initialized left in this word: on to the next one.
                t = down ? next - 1 : next;
                continue;
            }
            _push(p, sqrtPriceX96AtTick(next), level);
            if (r.left == 0) {
                p.stopped = true;
                p.budget = true;
                return p;
            }
            --r.left;
            bool moved;
            (moved, level) = _cross(pool, next, level, down);
            if (!moved) {
                p.stopped = true;
                return p;
            }
            t = down ? next - 1 : next;
        }
    }

    /// @notice The price impact, in basis points, of selling `amountIn` of
    ///         the asset along `p` from the average tick's price `sqrtMean`,
    ///         the pool's fee `feePips` included: one less the value received
    ///         over the value given at the average price. `passed` is false
    ///         when the credited stretches cannot absorb the whole sale;
    ///         `impactBps` is then the LEAST impact the whole sale can have
    ///         (the rest valued at the price where the path ends), so a
    ///         caller can tell a size shown to fail from one a budget stop
    ///         left undecided (#4083 r5); it is the full {BPS} when the rest
    ///         of the probed range could not carry what is left even if all
    ///         of it were credited the average liquidity.
    ///         `live` picks the figure (PRC-544): false credits each stretch
    ///         the lower of its level and the average ({Path.cap}), and can
    ///         clear a step; true credits the level as it stands, and can
    ///         fail one. The bound on the rest of the range is the capped
    ///         figure's alone (PRC-553): past the path's end the live level
    ///         is not known, so the live figure gives only the least impact.
    /// @dev    Worked in finer units than the token's own
    ///         ({SALE_FRACTION_BITS}), so splitting a stretch in two never
    ///         takes a whole unit off the payout.
    ///         Within one stretch this is the constant-liquidity swap, the
    ///         same figure `LibSlippage.priceImpactBps` gives on the virtual
    ///         reserves. Every step is rounded against the sale: the fee and
    ///         what a stretch takes in up, what it pays out down, and the
    ///         value the payout is compared with up. The fee is taken once,
    ///         off the whole sale, not again at each stretch, so a further
    ///         liquidity boundary costs a sale no more than units of these
    ///         finer ones, never a fee unit of the token (PRC-544).
    function saleImpactBps(Path memory p, uint160 sqrtMean, uint256 amountIn, uint256 feePips, bool down, bool live)
        internal
        pure
        returns (bool passed, uint256 impactBps)
    {
        if (amountIn == 0) return (true, 0);
        if (amountIn > type(uint256).max >> SALE_FRACTION_BITS) return (false, BPS);
        amountIn <<= SALE_FRACTION_BITS;
        uint256 cap = p.cap << SALE_FRACTION_BITS;
        uint256 rem = Math.mulDiv(amountIn, FEE_DENOM - feePips, FEE_DENOM);
        uint256 out;
        uint256 a = sqrtMean;
        for (uint256 i; i < p.n && rem != 0; ++i) {
            uint256 b = p.edges[i];
            uint256 l = p.levels[i] << SALE_FRACTION_BITS;
            if (!live && l > cap) l = cap;
            if (l != 0 && a != b) {
                uint256 got;
                (got, rem) = down ? _stepDown(l, a, b, rem) : _stepUp(l, a, b, rem);
                out += got;
            }
            a = b;
        }
        return _finish(out, rem, a, _given(amountIn, sqrtMean, down, Math.Rounding.Ceil), p.end, cap, down, live);
    }

    /// @notice One pool's sale, every tested size at once, in both figures
    ///         (#4510): what {walkSale} carries along the walk and returns.
    ///         Figure 0 credits each stretch no more than the average
    ///         liquidity, figure 1 the level as it stands; bit `4 * f + k`
    ///         of `open` and `passed`, and `impact[4 * f + k]`, are size k in
    ///         figure f. Each size ends as {saleImpactBps} would give it on
    ///         the walk's path.
    ///         Amounts and liquidity are in the finer units of
    ///         {SALE_FRACTION_BITS}.
    /// @param  rem    Each size after the pool's fee.
    /// @param  given  Each size's value at the average price.
    /// @param  taken  Per figure: what the stretches walked so far take in
    ///                when used in full, each rounded up.
    /// @param  paid   Per figure: what those stretches pay out.
    /// @param  a      Where the walked stretches end (sqrt price, 96-bit).
    struct Sale {
        bool down;
        uint256 cap;
        uint256 limit;
        uint256 a;
        uint160 end;
        uint256[4] rem;
        uint256[4] given;
        uint256[2] taken;
        uint256[2] paid;
        uint256 open;
        uint256 passed;
        uint256[8] impact;
        bool stopped;
        bool budget;
        /// @dev The price a stretch must reach before any size can be shown
        ///      to fail (see {_checkFrom}).
        uint256 checkFrom;
    }

    /// @notice A pool's sale before any stretch: the sizes in `want` with a
    ///         non-zero amount are open in both figures.
    function openSale(
        uint160 sqrtMean,
        uint256[4] memory amountsIn,
        uint256 want,
        uint24 feePips,
        uint256 meanLiquidity,
        uint256 limitBps,
        bool down,
        int24 meanTick,
        uint256 rangeTicks
    ) internal pure returns (Sale memory w) {
        w.down = down;
        w.cap = meanLiquidity << SALE_FRACTION_BITS;
        w.limit = limitBps;
        w.a = sqrtMean;
        w.end = sqrtPriceX96AtTick(_rangeEndTick(meanTick, down, rangeTicks));
        w.checkFrom = _checkFrom(sqrtMean, feePips, limitBps, down);
        for (uint256 k; k < 4; ++k) {
            if (want & (uint256(1) << k) == 0 || amountsIn[k] == 0) continue;
            w.open |= (uint256(1) << k) | (uint256(1) << (4 + k));
            if (amountsIn[k] > type(uint256).max >> SALE_FRACTION_BITS) {
                // Larger than any pool could absorb.
                _close(w, k, false, BPS);
                _close(w, 4 + k, false, BPS);
                continue;
            }
            uint256 amountIn = amountsIn[k] << SALE_FRACTION_BITS;
            w.given[k] = _given(amountIn, sqrtMean, down, Math.Rounding.Ceil);
            w.rem[k] = Math.mulDiv(amountIn, FEE_DENOM - feePips, FEE_DENOM);
            // A size with nothing left after the fee ends as it would after
            // any walk.
            if (w.rem[k] == 0) {
                for (uint256 f; f < 2; ++f) {
                    (bool ok, uint256 imp) = _finish(0, w.rem[k], w.a, w.given[k], w.end, w.cap, down, f == 1);
                    _close(w, 4 * f + k, ok, imp);
                }
            }
        }
    }

    /// @notice Walk `pool` from `meanTick` toward the sale, as {salePath}
    ///         does, and decide the sizes as it goes (#4510): each stretch's
    ///         intake and payout are worked out once per figure (once for
    ///         both when its level is within the average), and the walk ends
    ///         as soon as every open size is decided: absorbed, or shown to
    ///         fail because even the rest valued at the price reached could
    ///         not bring it within the bound. Sizes still open where the walk
    ///         stops are finished as {saleImpactBps} finishes them.
    function walkSale(
        address pool,
        uint8 poolLayout,
        int24 spacing,
        int24 meanTick,
        uint256 levelAtMeanTick,
        uint256 rangeTicks,
        Reads memory r,
        Sale memory w
    ) internal view {
        if (w.open == 0) return;
        if (poolLayout != LAYOUT_UNISWAP_V3 || spacing <= 0) {
            // Nothing past the average tick can be verified.
            w.stopped = true;
            finishSale(w);
            return;
        }
        int24 end = _rangeEndTick(meanTick, w.down, rangeTicks);
        uint256 level = levelAtMeanTick;
        int24 t = meanTick;
        bool down = w.down;
        while (true) {
            (bool read, bool spent, int24 next, bool init) = _nextInWord(pool, spacing, t, down, r);
            if (spent || !read) {
                w.stopped = true;
                w.budget = spent;
                finishSale(w);
                return;
            }
            if (down ? next <= end : next >= end) {
                // The last stretch: none can follow it.
                if (!_stretch(w, w.end, level)) finishSale(w);
                return;
            }
            if (!init) {
                // Nothing initialized left in this word: on to the next one.
                t = down ? next - 1 : next;
                continue;
            }
            if (_stretch(w, sqrtPriceX96AtTick(next), level)) return;
            if (r.left == 0) {
                w.stopped = true;
                w.budget = true;
                finishSale(w);
                return;
            }
            --r.left;
            bool moved;
            (moved, level) = _cross(pool, next, level, down);
            if (!moved) {
                w.stopped = true;
                finishSale(w);
                return;
            }
            t = down ? next - 1 : next;
        }
    }

    /// @notice Finish every size still open where the walk stopped, as
    ///         {saleImpactBps} finishes a sale its path did not absorb.
    function finishSale(Sale memory w) internal pure {
        for (uint256 bit; bit < 8; ++bit) {
            if (w.open & (uint256(1) << bit) == 0) continue;
            uint256 f = bit >> 2;
            uint256 k = bit & 3;
            (bool ok, uint256 imp) =
                _finish(w.paid[f], w.rem[k] - w.taken[f], w.a, w.given[k], w.end, w.cap, w.down, f == 1);
            _close(w, bit, ok, imp);
        }
    }

    /// @dev Take the stretch from `w.a` to `b` at `level` into every open
    ///      size; true once no size is open.
    function _stretch(Sale memory w, uint256 b, uint256 level) private pure returns (bool) {
        uint256 a = w.a;
        level <<= SALE_FRACTION_BITS;
        if (a != b) {
            bool same = level <= w.cap;
            uint256 cap;
            uint256 full;
            for (uint256 f; f < 2; ++f) {
                if ((w.open >> (4 * f)) & 0x0f == 0) continue;
                uint256 l = (f == 0 && !same) ? w.cap : level;
                if (l == 0) continue;
                // One stretch's intake and payout, once for both figures
                // when both credit it the same.
                if (f == 0 || !same || cap == 0) (cap, full) = _whole(l, a, b, w.down);
                for (uint256 k; k < 4; ++k) {
                    uint256 bit = 4 * f + k;
                    if (w.open & (uint256(1) << bit) == 0) continue;
                    uint256 left = w.rem[k] - w.taken[f];
                    if (left > cap) continue;
                    (bool ok, uint256 imp) =
                        _finish(w.paid[f] + _part(l, a, b, left, w.down), 0, b, w.given[k], w.end, w.cap, w.down, f == 1);
                    _close(w, bit, ok, imp);
                }
                w.taken[f] += cap;
                w.paid[f] += full;
            }
            w.a = b;
        }
        // No size can be shown to fail before the price reached is past
        // the point {_checkFrom} names.
        if (w.down ? b > w.checkFrom : b < w.checkFrom) return w.open == 0;
        // A size shown to fail now fails at the end of any longer walk:
        // every later stretch pays at a worse price than `b`. Within a
        // figure every size has been paid and taken the same so far, so the
        // larger a size, the sooner it is shown to fail (the tested sizes
        // rise). Each figure is checked from its largest open size down and
        // stops at the first one not shown to fail. A size this skips is
        // only left open, to be decided by a later stretch or at the walk's
        // end: never decided otherwise than the full check decides it.
        for (uint256 f; f < 2; ++f) {
            for (uint256 k = 4; k > 0; --k) {
                uint256 bit = 4 * f + k - 1;
                if (w.open & (uint256(1) << bit) == 0) continue;
                if (!_shownToFail(w, f, k - 1)) break;
                _close(w, bit, false, BPS);
            }
        }
        return w.open == 0;
    }

    /// @dev Even if the rest of size k sold at the price reached, figure f
    ///      would pay too little to pass. No later stretch pays a unit it
    ///      takes in more than this price, and none takes in fewer units than
    ///      it uses ({_whole} rounds that up), so the rest is worth at most
    ///      itself at this price; it is valued rounded up, plus the most the
    ///      finish's own two roundings can add. So this never fails a size a
    ///      longer walk would pass or leave undecided.
    function _shownToFail(Sale memory w, uint256 f, uint256 k) private pure returns (bool) {
        uint256 a = w.a;
        if (w.limit >= BPS || a == 0) return false;
        (uint256 n, uint256 d) = w.down ? (a, Q96) : (Q96, a);
        uint256 most =
            Math.saturatingAdd(_twice(w.rem[k] - w.taken[f], n, d, Math.Rounding.Ceil), n / d + 2);
        return _shareUp(Math.saturatingAdd(w.paid[f], most), w.given[k]) < BPS - w.limit;
    }

    /// @dev The price before which no size can be shown to fail. Every unit
    ///      a stretch takes pays at least the price `b` it reaches, and the
    ///      rest is valued at `b` too, so a size's payout ratio is at least
    ///      (1 - fee) x (price at `b`) / (average price), and it can fail
    ///      only once that falls under 1 - limit. Returns the square-root
    ///      price where it does: selling down, a walk above it can fail
    ///      nothing; selling up, a walk below it. Rounded so it is reached
    ///      no later than that point. Skipping the check is only ever a
    ///      delay: a size it leaves open is decided later, or at the end.
    function _checkFrom(uint160 sqrtMean, uint24 feePips, uint256 limitBps, bool down)
        private
        pure
        returns (uint256)
    {
        // With no bound below 100%, nothing is ever shown to fail.
        if (limitBps >= BPS) return down ? 0 : type(uint256).max;
        // (1 - limit) / (1 - fee), at 1e36.
        uint256 f36 = Math.mulDiv((BPS - limitBps) * FEE_DENOM, 1e36, BPS * (FEE_DENOM - feePips));
        // At or above 1, a size may fail from the first stretch.
        if (f36 >= 1e36) return down ? type(uint256).max : 0;
        uint256 root = Math.sqrt(f36);
        return down
            ? Math.mulDiv(sqrtMean, root, 1e18, Math.Rounding.Ceil)
            : Math.mulDiv(sqrtMean, 1e18, root);
    }

    function _close(Sale memory w, uint256 bit, bool ok, uint256 imp) private pure {
        w.open &= ~(uint256(1) << bit);
        if (ok) w.passed |= uint256(1) << bit;
        w.impact[bit] = imp;
    }

    /// @dev The value of `amountIn` of the asset, in the other token, at the
    ///      average price `sqrtMean`: what a sale's payout is compared with,
    ///      rounded up there, and down where it is a least payment.
    function _given(uint256 amountIn, uint256 sqrtMean, bool down, Math.Rounding r) private pure returns (uint256) {
        return down ? _twice(amountIn, sqrtMean, Q96, r) : _twice(amountIn, Q96, sqrtMean, r);
    }

    /// @dev `x` times `n / d`, twice (a square-root price applied to an
    ///      amount), at most the largest uint256: a pool at an extreme price
    ///      reads as a very large value, never as a refused reading.
    function _twice(uint256 x, uint256 n, uint256 d, Math.Rounding r) private pure returns (uint256) {
        return _mulDivCapped(_mulDivCapped(x, n, d, r), n, d, r);
    }

    function _mulDivCapped(uint256 x, uint256 y, uint256 d, Math.Rounding r) private pure returns (uint256) {
        (uint256 high,) = Math.mul512(x, y);
        // At or above `d` in the high word the quotient does not fit; one
        // below it, rounding up still might not.
        if (high >= d - 1 && high != 0) return type(uint256).max;
        return Math.mulDiv(x, y, d, r);
    }

    /// @dev `out` over `given` in basis points, rounded up, at most the
    ///      largest uint256.
    function _shareUp(uint256 out, uint256 given) private pure returns (uint256) {
        return _mulDivCapped(out, BPS, given, Math.Rounding.Ceil);
    }

    /// @dev A sale's impact once the stretches it met have paid `out` and
    ///      `rem` is left unsold where they end (`a`): the one rule
    ///      {saleImpactBps} and {walkSale} both finish with.
    function _finish(
        uint256 out,
        uint256 rem,
        uint256 a,
        uint256 given,
        uint160 end,
        uint256 cap,
        bool down,
        bool live
    ) private pure returns (bool passed, uint256 impactBps) {
        if (given == 0) return (false, BPS);
        if (rem != 0) {
            // Not absorbed: the rest would sell at no better than the price
            // where the path ends, so valuing it there gives the LEAST impact
            // the whole sale can have.
            if (a == 0) return (false, BPS);
            // The rest of the probed range, past where the path ends, holds
            // no more than the average liquidity: a rest it could not carry
            // even so is shown to fail (rounded so it holds at least that).
            if (!live && end != 0) {
                uint256 rest;
                if (down ? end < a : end > a) {
                    rest = down
                        ? Math.mulDiv(Math.mulDiv(cap, Q96, end, Math.Rounding.Ceil), a - end, a, Math.Rounding.Ceil)
                        : Math.mulDiv(cap, end - a, Q96, Math.Rounding.Ceil);
                }
                if (rem > rest) return (false, BPS);
            }
            out = Math.saturatingAdd(
                out,
                down ? _twice(rem, a, Q96, Math.Rounding.Ceil) : _twice(rem, Q96, a, Math.Rounding.Ceil)
            );
            uint256 least = _shareUp(out, given);
            return (false, least >= BPS ? 0 : BPS - least);
        }
        uint256 ratio = _mulDivCapped(out, BPS, given, Math.Rounding.Floor);
        return (true, ratio >= BPS ? 0 : BPS - ratio);
    }

    /// @notice The least a sale of `amountIn` must be paid, in the other
    ///         token, to pass within `limitBps`: the value {saleImpactBps}
    ///         compares the payout with (the amount, before the fee, at the
    ///         pool's average price), less the bound, rounded down (total-bound ruling). A
    ///         pool holding less of the other token can never pay it, so the
    ///         size fails there in both figures with no walk: passing needs
    ///         a payout of at least this. The cutoff follows the tick
    ///         price: since #4510 that comes from the factor table, which is
    ///         nearer the exact price than the earlier repeated squaring (at
    ///         most a few parts in 10^30 apart). The cutoff moves by that
    ///         much, plus at most one unit of its first rounding step carried
    ///         through the price, so a balance within that distance of the
    ///         cutoff can read the other way than before.
    function leastPayment(uint256 amountIn, uint160 sqrtMean, bool down, uint256 limitBps)
        internal
        pure
        returns (uint256)
    {
        if (sqrtMean == 0 || limitBps >= BPS) return 0;
        return Math.mulDiv(_given(amountIn, sqrtMean, down, Math.Rounding.Floor), BPS - limitBps, BPS);
    }

    /// @notice An asset-side depth for PRC-552's materiality: the pool's
    ///         virtual reserve of the asset at `liquidity` and `sqrtPrice`.
    function assetDepth(uint256 liquidity, uint160 sqrtPrice, bool assetIsToken0) internal pure returns (uint256) {
        if (sqrtPrice == 0) return 0;
        return assetIsToken0 ? Math.mulDiv(liquidity, Q96, sqrtPrice) : Math.mulDiv(liquidity, sqrtPrice, Q96);
    }

    // ─── Steps ───────────────────────────────────────────────────────────

    /// @dev Selling token0 from `a` down to at most `b` at liquidity `l`.
    function _stepDown(uint256 l, uint256 a, uint256 b, uint256 rem) private pure returns (uint256 out, uint256 left) {
        (uint256 cap, uint256 full) = _whole(l, a, b, true);
        if (rem > cap) return (full, rem - cap);
        return (_part(l, a, b, rem, true), 0);
    }

    /// @dev Selling token1 from `a` up to at most `b` at liquidity `l`.
    function _stepUp(uint256 l, uint256 a, uint256 b, uint256 rem) private pure returns (uint256 out, uint256 left) {
        (uint256 cap, uint256 full) = _whole(l, a, b, false);
        if (rem > cap) return (full, rem - cap);
        return (_part(l, a, b, rem, false), 0);
    }

    /// @dev One stretch from `a` to `b` at liquidity `l`, used in full: what
    ///      it takes in (`cap`, rounded up) and what it pays out (`full`,
    ///      rounded down).
    function _whole(uint256 l, uint256 a, uint256 b, bool down) private pure returns (uint256 cap, uint256 full) {
        if (down) {
            // token0 the stretch absorbs: l * (a - b) / (a * b), in 96-bit terms.
            cap = Math.mulDiv(Math.mulDiv(l, Q96, b, Math.Rounding.Ceil), a - b, a, Math.Rounding.Ceil);
            full = Math.mulDiv(l, a - b, Q96);
        } else {
            // token1 the stretch absorbs: l * (b - a).
            cap = Math.mulDiv(l, b - a, Q96, Math.Rounding.Ceil);
            full = Math.mulDiv(Math.mulDiv(l, Q96, a), b - a, b);
        }
    }

    /// @dev What `rem` (no more than the stretch takes in) is paid when it
    ///      ends inside the stretch from `a` toward `b`.
    function _part(uint256 l, uint256 a, uint256 b, uint256 rem, bool down) private pure returns (uint256) {
        if (down) {
            // Where the price stops: l / (l / a + rem), rounded up (less out).
            uint256 stop = Math.mulDiv(l, Q96, Math.mulDiv(l, Q96, a) + rem, Math.Rounding.Ceil);
            if (stop > a) stop = a;
            return Math.mulDiv(l, a - stop, Q96);
        }
        // Where the price stops: a + rem / l, rounded down (less out).
        uint256 up = a + Math.mulDiv(rem, Q96, l);
        if (up > b) up = b;
        return Math.mulDiv(Math.mulDiv(l, Q96, a), up - a, up);
    }

    function _push(Path memory p, uint160 edge, uint256 level) private pure {
        if (p.n >= p.edges.length) return;
        p.edges[p.n] = edge;
        p.levels[p.n] = level;
        ++p.n;
    }

    /// @dev Cross initialized tick `tick`: down subtracts its net, up adds
    ///      it. `moved` is false when the record cannot be read in the known
    ///      layout, shows no liquidity at a tick the bitmap marks, or the
    ///      level would leave [0, 2^128).
    function _cross(address pool, int24 tick, uint256 level, bool down)
        private
        view
        returns (bool moved, uint256 next)
    {
        (bool ok, bytes memory ret) = LibPriceGuard.venueRead(pool, abi.encodeWithSignature("ticks(int24)", tick));
        if (!ok || ret.length < 64) return (false, 0);
        uint256 gross;
        int256 net;
        assembly ("memory-safe") {
            gross := mload(add(ret, 0x20))
            net := mload(add(ret, 0x40))
        }
        if (gross == 0 || gross >> 128 != 0) return (false, 0);
        if (net < type(int128).min || net > type(int128).max) return (false, 0);
        int256 signed = down ? -net : net;
        int256 lv = int256(level) + signed;
        if (lv < 0 || uint256(lv) >> 128 != 0) return (false, 0);
        return (true, uint256(lv));
    }

    /// @dev The reads one walk over `dist` ticks can make at spacing `sp`:
    ///      a record for each initializable tick in it, plus one, and a word
    ///      for each 256 of them, plus two (the walk may start and end
    ///      inside a word).
    function _walkReads(uint256 sp, uint256 dist) private pure returns (uint256) {
        return Math.ceilDiv(dist, sp) + 1 + Math.ceilDiv(dist, sp * 256) + 2;
    }

    /// @dev The tick at the probed range's edge from `meanTick`.
    function _rangeEndTick(int24 meanTick, bool down, uint256 rangeTicks) private pure returns (int24) {
        int256 limit = down ? int256(meanTick) - int256(rangeTicks) : int256(meanTick) + int256(rangeTicks);
        if (limit < MIN_TICK) limit = MIN_TICK;
        if (limit > MAX_TICK) limit = MAX_TICK;
        // forge-lint: disable-next-line(unsafe-typecast)
        return int24(limit);
    }

    function _rangeEnd(int24 meanTick, bool down, uint256 rangeTicks) private pure returns (uint160) {
        return sqrtPriceX96AtTick(_rangeEndTick(meanTick, down, rangeTicks));
    }

    /// @dev Uniswap v3's next-initialized-tick-within-one-word, read through
    ///      the bitmap: down = the largest initialized tick at or below `t`
    ///      in its word (else the word's lowest tick); up = the smallest
    ///      above `t` in the next compressed position's word (else that
    ///      word's highest tick). `read` is false when the word cannot be
    ///      read; `spent` when it would need a read the bound has no room
    ///      for. A word already read is not read again.
    function _nextInWord(address pool, int24 spacing, int24 t, bool down, Reads memory r)
        private
        view
        returns (bool read, bool spent, int24 next, bool init)
    {
        int256 compressed = int256(t) / spacing;
        if (t < 0 && int256(t) % spacing != 0) --compressed;
        if (!down) ++compressed;
        int256 wordPos = compressed >> 8;
        uint256 bitPos = uint256(compressed & 0xff);
        uint256 word;
        if (r.cached && r.wordPos == wordPos) {
            word = r.word;
        } else {
            if (r.left == 0) return (false, true, 0, false);
            --r.left;
            bool ok;
            (ok, word) = LibPriceGuard.venueReadWord(
                pool,
                // forge-lint: disable-next-line(unsafe-typecast)
                abi.encodeWithSignature("tickBitmap(int16)", int16(wordPos)),
                256
            );
            if (!ok) return (false, false, 0, false);
            r.wordPos = wordPos;
            r.word = word;
            r.cached = true;
        }
        int256 nextC;
        if (down) {
            uint256 masked = word & (bitPos == 255 ? type(uint256).max : (uint256(1) << (bitPos + 1)) - 1);
            init = masked != 0;
            nextC = init ? (wordPos << 8) + int256(Math.log2(masked)) : (wordPos << 8);
        } else {
            uint256 masked = word & ~((uint256(1) << bitPos) - 1);
            init = masked != 0;
            nextC = init ? (wordPos << 8) + int256(Math.log2(masked & (~masked + 1))) : (wordPos << 8) + 255;
        }
        int256 tick = nextC * spacing;
        if (tick < MIN_TICK) tick = MIN_TICK;
        if (tick > MAX_TICK) tick = MAX_TICK;
        // forge-lint: disable-next-line(unsafe-typecast)
        return (true, false, int24(tick), init);
    }
}
