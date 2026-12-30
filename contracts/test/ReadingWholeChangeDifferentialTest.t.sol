// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {ConfidenceReadingFacet} from "../src/facets/ConfidenceReadingFacet.sol";
import {LibPoolRange} from "../src/libraries/LibPoolRange.sol";
import {LegacyConfidenceReadingFacet} from "./legacy/LegacyConfidenceReadingFacet.sol";

/// @dev A Uniswap-V3-shaped pool holding what a reading's walks read: its
///      spacing, the tick bitmap, and each initialized tick's net liquidity.
contract SyntheticReadPool {
    int24 public tickSpacing;
    mapping(int16 => uint256) public tickBitmap;
    mapping(int24 => int128) private _net;
    mapping(int24 => bool) private _init;
    /// @dev Two more slots per tick, read with the record as a v3 pool's
    ///      four-slot tick record is, so a read costs what a real one does.
    mapping(int24 => uint256[2]) private _rest;

    constructor(int24 spacing) {
        tickSpacing = spacing;
    }

    function setTick(int24 tick, int128 net) external {
        int24 spacing = tickSpacing;
        int24 compressed = tick / spacing;
        if (tick < 0 && tick % spacing != 0) --compressed;
        // forge-lint: disable-next-line(unsafe-typecast)
        int16 wordPos = int16(compressed >> 8);
        // forge-lint: disable-next-line(unsafe-typecast)
        uint8 bitPos = uint8(uint24(compressed) & 0xff);
        tickBitmap[wordPos] |= uint256(1) << bitPos;
        _net[tick] += net;
        _init[tick] = true;
        _rest[tick] = [uint256(1), uint256(1)];
    }

    function ticks(int24 tick)
        external
        view
        returns (uint128, int128, uint256, uint256, int56, uint160, uint32, bool)
    {
        bool i = _init[tick];
        uint256[2] storage r = _rest[tick];
        return (i ? 1 : 0, _net[tick], r[0], r[1], 0, 0, 0, i);
    }
}

/// @dev The read asset, holding for each pool what it was given.
contract SyntheticAsset {
    mapping(address => uint256) public balanceOf;

    function set(address pool, uint256 amount) external {
        balanceOf[pool] = amount;
    }
}

struct ReadingOut {
    uint8 tier;
    uint8 tierAtMost;
    uint8 liveTier;
    address[] pools;
    address[] stopped;
    address[] unread;
    address lead;
}

interface IReadingHarness {
    function read(address asset, address[] calldata slots, uint256[] calldata marks)
        external
        view
        returns (ReadingOut memory);
}

/// @dev Today's reading facet, asked through itself (its entry answers the
///      Diamond alone), with the default settings.
contract NewReadingHarness is ConfidenceReadingFacet {
    function read(address asset, address[] calldata slots, uint256[] calldata marks)
        external
        view
        returns (ReadingOut memory o)
    {
        (o.tier, o.tierAtMost, o.liveTier, o.pools, o.stopped, o.unread, o.lead,) =
            this.readPools(asset, slots, marks);
    }
}

/// @dev The reading facet as it stood before #4510, the same way.
contract LegacyReadingHarness is LegacyConfidenceReadingFacet {
    function read(address asset, address[] calldata slots, uint256[] calldata marks)
        external
        view
        returns (ReadingOut memory o)
    {
        (o.tier, o.tierAtMost, o.liveTier, o.pools, o.stopped, o.unread, o.lead,) =
            this.readPools(asset, slots, marks);
    }
}

/// @title ReadingWholeChangeDifferentialTest
/// @notice Today's reading, end to end through the reading facet, against
///         the reading as it stood before #4510, which read a sale alone
///         (row 60b). Selling the asset into a pool and buying it out of the
///         pool are the same walk the two ways, so the old facet is asked
///         twice: for the sale, and for a sale of the quote asset, each
///         pool's side turned round, its quote balance replaced by what it
///         holds of the asset, and the sizes at their quote value. Today's
///         tiers must be the lower of the two readings' tiers, on fuzzed
///         synthetic pools: one to four pools, every spacing in use, prices
///         on and off the admission band, sparse and dense ticks on both
///         sides, and balances either side of the least payments.
///
///         Where no pool stopped at a read bound the two agree in every
///         tier, the lead and the pools found (one that either direction could
///         not read is named unread). Where one did, the two may have
///         read different pools (today's reading shares one total between
///         the directions), so their ranges must overlap: neither shows
///         clearing what the other shows failing.
///
///         The tick price moves by a few parts in 10^30
///         (TickPriceTableTest); no fuzzed case sits that close to a cutoff.
contract ReadingWholeChangeDifferentialTest is Test {
    SyntheticAsset private asset;
    IReadingHarness private legacy;
    IReadingHarness private current;

    function setUp() public {
        asset = new SyntheticAsset();
        legacy = IReadingHarness(address(new LegacyReadingHarness()));
        current = IReadingHarness(address(new NewReadingHarness()));
    }

    function _pool(uint256 s, uint256 amountScale, int24 price) private returns (address pool, uint256[4] memory mark) {
        int24[4] memory spacings = [int24(1), int24(10), int24(60), int24(200)];
        uint24[4] memory fees = [uint24(100), uint24(500), uint24(3000), uint24(10000)];
        int24 spacing = spacings[s % 4];
        uint24 fee = fees[(s >> 8) % 4];
        bool down = (s >> 16) & 1 == 1;
        // One price of the asset for every pool of a case, whichever side it
        // is on, so one set of quote sizes is every pool's.
        int24 mean = down ? price : -price;
        // Mostly within the admission band (300 ticks), now and then off it.
        uint256 off = (s >> 40) % 5 == 0 ? (s >> 44) % 600 : (s >> 44) % 250;
        // The band is 3% of the price now, 304 ticks, and was 300 ticks: the
        // two readings differ on purpose between them.
        if (off > 300 && off < 305) off = 305;
        // forge-lint: disable-next-line(unsafe-typecast)
        int24 cur = (s >> 56) & 1 == 1 ? mean + int24(int256(off)) : mean - int24(int256(off));
        uint256 avgLiq = 1e15 + (s >> 64) % 1e24;
        uint256 curLiq = (s >> 104) % 3 == 0 ? avgLiq : 1e15 + (s >> 108) % 1e24;
        SyntheticReadPool p = new SyntheticReadPool(spacing);
        pool = address(p);
        // Sparse ticks, or dense ones that strain the per-pool and total
        // read bounds, between the present tick and the average and out past
        // the range on both sides of it.
        uint256 n = (s >> 150) % 3 == 0 ? 200 + (s >> 152) % 160 : (s >> 152) % 60;
        uint256 range = LibPoolRange.saleRangeTicks(200);
        for (uint256 i; i < n; ++i) {
            uint256 r = uint256(keccak256(abi.encode(s, i)));
            int256 t;
            if (r % 4 == 0) {
                // Between the present tick and the average.
                int256 lo = cur < mean ? int256(cur) : int256(mean);
                int256 span = cur < mean ? int256(mean) - int256(cur) : int256(cur) - int256(mean);
                t = lo + int256((r >> 8) % uint256(span + 1));
            } else {
                // On the sale's side of the average, or the purchase's.
                int256 dist = int256((r >> 8) % (range + 200)) + 1;
                t = (r >> 112) % 2 == 0 ? int256(mean) - dist : int256(mean) + dist;
            }
            t = (t / spacing) * spacing;
            // A net within half the shallower level, either sign.
            uint256 lv = curLiq < avgLiq ? curLiq : avgLiq;
            int256 net = int256((r >> 128) % (lv / 2 + 1));
            if ((r >> 120) % 2 == 0) net = -net;
            // forge-lint: disable-next-line(unsafe-typecast)
            p.setTick(int24(t), int128(net));
        }
        // forge-lint: disable-next-line(unsafe-typecast)
        mark[0] = uint256(fee) | (down ? uint256(1) << 24 : 0) | (uint256(uint24(cur)) << 32)
            | (uint256(uint24(mean)) << 56);
        mark[1] = (curLiq << 128) | avgLiq;
        // A quote balance below some least payments, or ample.
        mark[2] = (s >> 200) % 3 == 0 ? (s >> 204) % (amountScale * 4) : type(uint128).max;
        mark[3] = (s >> 216) % 1e30;
        // The same of what it holds of the asset.
        asset.set(pool, (s >> 232) % 3 == 0 ? (s >> 236) % (amountScale * 4) : type(uint128).max);
    }

    function _case(uint256 seed) private returns (address[] memory slots, uint256[] memory marks) {
        uint256 k = 1 + seed % 4;
        uint256 scale = 1e15 + (seed >> 8) % 1e22;
        // forge-lint: disable-next-line(unsafe-typecast)
        int24 price = int24(int256((seed >> 128) % 4001) - 2000);
        slots = new address[](k);
        marks = new uint256[](4 * k + 4);
        for (uint256 i; i < k; ++i) {
            uint256[4] memory m;
            (slots[i], m) = _pool(uint256(keccak256(abi.encode(seed, "pool", i))), scale, price);
            for (uint256 j; j < 4; ++j) marks[4 * i + j] = m[j];
        }
        for (uint256 j; j < 4; ++j) {
            // Ascending sizes, a few of them left untested now and then.
            marks[4 * k + j] = (seed >> (64 + 8 * j)) % 7 == 0 ? 0 : scale * (j + 1) ** 3;
        }
    }

    function _contains(address[] memory list, address a) private pure returns (bool) {
        for (uint256 i; i < list.length; ++i) {
            if (list[i] == a) return true;
        }
        return false;
    }

    uint8 private constant SAME = 0;
    uint8 private constant BASE_STOPPED = 1;
    uint8 private constant REFUSED = 2;
    uint8 private constant NOW_REFUSED = 3;

    /// @dev The old facet's marks for the purchase side of the same pools.
    function _turned(address[] memory slots, uint256[] memory marks) private view returns (uint256[] memory m) {
        uint256 k = slots.length;
        m = new uint256[](marks.length);
        for (uint256 i; i < k; ++i) {
            m[4 * i] = marks[4 * i] ^ (uint256(1) << 24);
            m[4 * i + 1] = marks[4 * i + 1];
            m[4 * i + 2] = asset.balanceOf(slots[i]);
            m[4 * i + 3] = m[4 * i + 2];
        }
        bool down = (marks[0] >> 24) & 1 == 1;
        // forge-lint: disable-next-line(unsafe-typecast)
        uint160 sqrtMean = LibPoolRange.sqrtPriceX96AtTick(int24(uint24(marks[0] >> 56)));
        for (uint256 j; j < 4; ++j) {
            uint256 amount = marks[4 * k + j];
            if (amount != 0) m[4 * k + j] = LibPoolRange.leastPayment(amount, sqrtMean, down, 0);
        }
    }

    function _try(IReadingHarness h, address[] memory slots, uint256[] memory marks)
        private
        view
        returns (bool ok, ReadingOut memory out, bytes memory err)
    {
        try h.read(address(asset), slots, marks) returns (ReadingOut memory o) {
            (ok, out) = (true, o);
        } catch (bytes memory e) {
            err = e;
        }
    }

    function _min(uint8 a, uint8 b) private pure returns (uint8) {
        return a < b ? a : b;
    }

    /// @dev Compares the two readings and returns which case it was.
    function _compare(address[] memory slots, uint256[] memory marks) private view returns (uint8) {
        (bool okS, ReadingOut memory sale, bytes memory eS) = _try(legacy, slots, marks);
        (bool okB, ReadingOut memory buy,) = _try(legacy, slots, _turned(slots, marks));
        (bool ok, ReadingOut memory o, bytes memory e) = _try(current, slots, marks);
        if (!ok) {
            assertEq(bytes4(e), ConfidenceReadingFacet.ReadingRefused.selector, "refused only as PRC-552 says");
            if (okS && okB) {
                // Only a pool the old readings left unread for lack of reads.
                address pool;
                assembly ("memory-safe") {
                    pool := mload(add(e, 68))
                }
                assertTrue(
                    _contains(sale.stopped, pool) || _contains(buy.stopped, pool), "a pool the base did not finish"
                );
                return NOW_REFUSED;
            }
            return REFUSED;
        }
        assertLe(o.tier, o.tierAtMost);
        assertLe(o.tier, o.liveTier, "what clears capped clears as it stands");
        if (!okS) {
            assertEq(bytes4(eS), ConfidenceReadingFacet.ReadingRefused.selector);
            assertGt(o.stopped.length, 0, "a refusing pool is missed only for lack of reads");
            return BASE_STOPPED;
        }
        // A purchase is not read where no sale could pass.
        if (!okB) {
            assertTrue(o.stopped.length != 0 || o.liveTier < 3, "the purchase side was cut short");
            return BASE_STOPPED;
        }
        if (o.stopped.length == 0 && sale.stopped.length == 0 && buy.stopped.length == 0) {
            assertEq(o.tier, _min(sale.tier, buy.tier), "tier");
            assertEq(o.tierAtMost, _min(sale.tierAtMost, buy.tierAtMost), "tier at most");
            assertEq(o.liveTier, _min(sale.liveTier, buy.liveTier), "live tier");
            assertEq(o.lead, sale.lead, "lead");
            // Every pool found is named once: unread when either direction
            // could not read it, else read.
            assertEq(
                o.pools.length + o.unread.length, sale.pools.length + sale.unread.length, "every pool found is named"
            );
            for (uint256 i; i < o.unread.length; ++i) {
                assertTrue(
                    _contains(sale.unread, o.unread[i]) || _contains(buy.unread, o.unread[i]),
                    "unread only where a direction left it so"
                );
            }
            for (uint256 i; i < sale.unread.length; ++i) {
                assertTrue(_contains(o.unread, sale.unread[i]), "the sale's unread pools stay named");
            }
            return SAME;
        }
        assertLe(o.tier, _min(sale.tierAtMost, buy.tierAtMost), "never clears what the base shows failing");
        assertLe(_min(sale.tier, buy.tier), o.tierAtMost, "never fails what the base shows clearing");
        return BASE_STOPPED;
    }

    function testFuzz_wholeReadingAgreesWithTheBase(uint256 seed) public {
        (address[] memory slots, uint256[] memory marks) = _case(seed);
        _compare(slots, marks);
    }

    /// @notice The fixture reaches every case the comparison tells apart: a
    ///         reading both refuse, one where no pool stopped (and the two are
    ///         equal), and one where a read bound stopped a pool.
    function test_fixtureReachesEveryCase() public {
        uint256[4] memory seen;
        for (uint256 seed; seed < 120; ++seed) {
            (address[] memory slots, uint256[] memory marks) = _case(uint256(keccak256(abi.encode("mix", seed))));
            ++seen[_compare(slots, marks)];
        }
        emit log_named_uint("same", seen[SAME]);
        emit log_named_uint("base stopped", seen[BASE_STOPPED]);
        emit log_named_uint("both refused", seen[REFUSED]);
        emit log_named_uint("refused now only", seen[NOW_REFUSED]);
        assertGt(seen[SAME], 0, "readings the base did not stop");
        assertGt(seen[BASE_STOPPED], 0, "readings the base stopped");
        assertGt(seen[REFUSED], 0, "readings both refuse");
    }
}

/// @title ReadingBudgetGasTest
/// @notice #4510 review, row 60b: a whole reading that spends the shared
///         read bound, measured, under the production settings (2% slippage
///         bound, 3% admission band, {LibPoolRange.TOTAL_READ_CEILING}
///         reads). Four spacing-1 pools, each with an initialized tick on
///         every tick either side of the average, and sizes no stretch
///         absorbs before the price has moved near the bound: each
///         direction's first pool spends that direction's whole share on
///         crossings, and the others are not reached. Each tick record is
///         four storage slots, read cold, as on a v3 pool. The reading must
///         stay under 75% of the 2^24 gas a transaction may carry.
contract ReadingBudgetGasTest is Test {
    uint256 private constant FIT_LINE = (uint256(1) << 24) * 3 / 4;
    SyntheticAsset private asset;
    IReadingHarness private current;
    address[] private slots;
    uint256[] private marks;

    function setUp() public {
        current = IReadingHarness(address(new NewReadingHarness()));
        asset = new SyntheticAsset();
        uint256 liq = 1e24;
        for (uint256 i; i < 4; ++i) {
            SyntheticReadPool p = new SyntheticReadPool(1);
            // The sale goes down from the average tick 0, the purchase up.
            for (uint256 j; j < 400; ++j) {
                // forge-lint: disable-next-line(unsafe-typecast)
                p.setTick(-int24(int256(j)), 1);
                // forge-lint: disable-next-line(unsafe-typecast)
                if (j != 0) p.setTick(int24(int256(j)), 1);
            }
            asset.set(address(p), type(uint128).max - i);
            slots.push(address(p));
            // fee 3000, down, present and average tick 0.
            marks.push(uint256(3000) | (uint256(1) << 24));
            marks.push((liq << 128) | liq);
            marks.push(type(uint128).max);
            // Richest first, so the order is the pools' own.
            marks.push(1e30 - i);
        }
        // Sizes no stretch absorbs before the price is past the bound.
        for (uint256 k; k < 4; ++k) {
            marks.push(liq * (k + 1) * 1e6);
        }
    }

    function test_readingThatSpendsTheSharedBound() public {
        // Every pool's storage cold, as in a fresh transaction.
        for (uint256 i; i < slots.length; ++i) vm.cool(slots[i]);
        vm.cool(address(current));
        vm.cool(address(asset));
        uint256 g = gasleft();
        ReadingOut memory o = current.read(address(asset), slots, marks);
        uint256 used = g - gasleft();
        emit log_named_uint("reading gas at the total bound", used);
        assertEq(o.stopped.length, 4, "both shares were spent");
        assertEq(o.tier, 0, "nothing is shown to clear");
        assertGt(o.liveTier, 0, "and nothing to fail");
        assertLt(used, FIT_LINE, "under 75% of 2^24");
    }
}
