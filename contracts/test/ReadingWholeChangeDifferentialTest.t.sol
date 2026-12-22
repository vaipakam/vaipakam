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
        (o.tier, o.tierAtMost, o.liveTier, o.pools, o.stopped, o.unread, o.lead) =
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
        (o.tier, o.tierAtMost, o.liveTier, o.pools, o.stopped, o.unread, o.lead) =
            this.readPools(asset, slots, marks);
    }
}

/// @title ReadingWholeChangeDifferentialTest
/// @notice #4510 review: the whole change, end to end through the reading
///         facet. The reading as it stood on the base before #4510 (its tick
///         price, path walk, quote-balance gate, shared read bound and
///         capped and live tallies) against today's, on fuzzed synthetic
///         pools: one to four pools, every spacing in use, prices on and off
///         the admission band, sparse and dense ticks, and quote balances
///         either side of the least payments.
///
///         What is intended to differ, and nothing else:
///         - A walk that ends once its sizes are decided leaves its unspent
///           reads to the pools after it, so a size the base left undecided
///           for lack of reads may now be decided, only from reads (the
///           reading gas ruling, PRC-553). The shown tier can only rise, the
///           highest it might be and the live figure can only fall, and a
///           pool now stopped was stopped before.
///         - A pool the base did not reach for lack of reads, now read, can
///           refuse the reading as PRC-552 says.
///         - The tick price moves by a few parts in 10^30
///           (TickPriceTableTest); no fuzzed case sits that close to a
///           cutoff.
///         Where the base stopped no pool, the two readings are equal in
///         every output.
contract ReadingWholeChangeDifferentialTest is Test {
    address private constant ASSET = address(0xA55E7);
    IReadingHarness private legacy;
    IReadingHarness private current;

    function setUp() public {
        legacy = IReadingHarness(address(new LegacyReadingHarness()));
        current = IReadingHarness(address(new NewReadingHarness()));
    }

    function _pool(uint256 s, uint256 amountScale) private returns (address pool, uint256[4] memory mark) {
        int24[4] memory spacings = [int24(1), int24(10), int24(60), int24(200)];
        uint24[4] memory fees = [uint24(100), uint24(500), uint24(3000), uint24(10000)];
        int24 spacing = spacings[s % 4];
        uint24 fee = fees[(s >> 8) % 4];
        bool down = (s >> 16) & 1 == 1;
        // forge-lint: disable-next-line(unsafe-typecast)
        int24 mean = int24(int256((s >> 24) % 4001) - 2000);
        // Mostly within the admission band (300 ticks), now and then off it.
        uint256 off = (s >> 40) % 5 == 0 ? (s >> 44) % 600 : (s >> 44) % 250;
        // forge-lint: disable-next-line(unsafe-typecast)
        int24 cur = (s >> 56) & 1 == 1 ? mean + int24(int256(off)) : mean - int24(int256(off));
        uint256 avgLiq = 1e15 + (s >> 64) % 1e24;
        uint256 curLiq = (s >> 104) % 3 == 0 ? avgLiq : 1e15 + (s >> 108) % 1e24;
        SyntheticReadPool p = new SyntheticReadPool(spacing);
        pool = address(p);
        // Sparse ticks, or dense ones that strain the per-pool and total
        // read bounds, between the present tick and the average and along
        // the sale's side out past the range.
        uint256 n = (s >> 150) % 3 == 0 ? 120 + (s >> 152) % 160 : (s >> 152) % 40;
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
                // On the sale's side of the average.
                int256 dist = int256((r >> 8) % (range + 200)) + 1;
                t = down ? int256(mean) - dist : int256(mean) + dist;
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
    }

    function _case(uint256 seed) private returns (address[] memory slots, uint256[] memory marks) {
        uint256 k = 1 + seed % 4;
        uint256 scale = 1e15 + (seed >> 8) % 1e22;
        slots = new address[](k);
        marks = new uint256[](4 * k + 4);
        for (uint256 i; i < k; ++i) {
            uint256[4] memory m;
            (slots[i], m) = _pool(uint256(keccak256(abi.encode(seed, "pool", i))), scale);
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

    /// @dev Compares the two readings and returns which case it was.
    function _compare(address[] memory slots, uint256[] memory marks) private view returns (uint8) {
        ReadingOut memory o0;
        ReadingOut memory o1;
        bytes memory e0;
        bytes memory e1;
        bool ok0;
        bool ok1;
        try legacy.read(ASSET, slots, marks) returns (ReadingOut memory o) {
            (o0, ok0) = (o, true);
        } catch (bytes memory e) {
            e0 = e;
        }
        try current.read(ASSET, slots, marks) returns (ReadingOut memory o) {
            (o1, ok1) = (o, true);
        } catch (bytes memory e) {
            e1 = e;
        }
        if (!ok0) {
            assertFalse(ok1, "a reading the base refused is refused");
            assertEq(bytes4(e1), bytes4(e0), "for the same reason");
            return REFUSED;
        }
        if (!ok1) {
            // Only a pool the base left unread for lack of reads.
            assertEq(bytes4(e1), ConfidenceReadingFacet.ReadingRefused.selector, "refused only as PRC-552 says");
            address pool;
            assembly ("memory-safe") {
                pool := mload(add(e1, 68))
            }
            assertTrue(_contains(o0.stopped, pool), "a pool the base did not finish");
            return NOW_REFUSED;
        }
        assertEq(o1.pools.length, o0.pools.length, "the same pools read");
        for (uint256 i; i < o1.stopped.length; ++i) {
            assertTrue(_contains(o0.stopped, o1.stopped[i]), "a pool stopped now was stopped before");
        }
        if (o0.stopped.length == 0) {
            assertEq(o1.tier, o0.tier, "tier");
            assertEq(o1.tierAtMost, o0.tierAtMost, "tier at most");
            assertEq(o1.liveTier, o0.liveTier, "live tier");
            assertEq(o1.lead, o0.lead, "lead");
            assertEq(o1.stopped.length, 0, "nothing stopped");
            assertEq(o1.unread.length, o0.unread.length, "unread");
            for (uint256 i; i < o0.unread.length; ++i) {
                assertTrue(_contains(o1.unread, o0.unread[i]), "the same pools unread");
            }
            return SAME;
        }
        assertGe(o1.tier, o0.tier, "the shown tier only rises");
        assertLe(o1.tierAtMost, o0.tierAtMost, "the highest it might be only falls");
        assertLe(o1.liveTier, o0.liveTier, "the live figure only falls");
        assertLe(o1.tier, o1.tierAtMost);
        if (o0.tier == o0.tierAtMost) assertEq(o1.tier, o0.tier, "a decided tier is decided the same way");
        return BASE_STOPPED;
    }

    function testFuzz_wholeReadingAgreesWithTheBase(uint256 seed) public {
        (address[] memory slots, uint256[] memory marks) = _case(seed);
        _compare(slots, marks);
    }

    /// @notice The fixture reaches every case the comparison tells apart: a
    ///         reading both refuse, one where the base stopped no pool (and
    ///         the two are equal), and one where the base was stopped by a
    ///         read bound.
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
/// @notice #4510 review: a whole reading that spends the shared read bound,
///         measured, under the production settings (2% slippage bound, 3%
///         admission band, {LibPoolRange.TOTAL_READ_CEILING} reads). Four
///         spacing-1 pools, each with an initialized tick on every tick of
///         the sale's side, and sizes no stretch absorbs before the price
///         has moved near the bound: the first pool's walk crosses about
///         170 ticks before its sizes are shown to fail, the second spends
///         the rest of the total on crossings, and the last two are not
///         reached. Each tick record is four
///         storage slots, read cold, as on a v3 pool. The reading must stay
///         under 75% of the 2^24 gas a transaction may carry.
contract ReadingBudgetGasTest is Test {
    uint256 private constant FIT_LINE = (uint256(1) << 24) * 3 / 4;
    address private constant ASSET = address(0xA55E7);
    IReadingHarness private current;
    IReadingHarness private legacy;
    address[] private slots;
    uint256[] private marks;

    function setUp() public {
        current = IReadingHarness(address(new NewReadingHarness()));
        legacy = IReadingHarness(address(new LegacyReadingHarness()));
        uint256 liq = 1e24;
        for (uint256 i; i < 4; ++i) {
            SyntheticReadPool p = new SyntheticReadPool(1);
            // The sale goes down from the average tick 0.
            for (uint256 j; j < 400; ++j) {
                // forge-lint: disable-next-line(unsafe-typecast)
                p.setTick(-int24(int256(j)), 1);
            }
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
        // The base code first, for the record: the same pools and reads.
        uint256 g = gasleft();
        legacy.read(ASSET, slots, marks);
        uint256 usedBase = g - gasleft();
        // Every pool's storage cold again, as in a fresh transaction.
        for (uint256 i; i < slots.length; ++i) vm.cool(slots[i]);
        vm.cool(address(current));
        g = gasleft();
        ReadingOut memory o = current.read(ASSET, slots, marks);
        uint256 used = g - gasleft();
        emit log_named_uint("reading gas at the total bound", used);
        emit log_named_uint("base reading gas, same pools", usedBase);
        // The first pool's sizes are shown to fail after about 170 of its
        // reads; the second spends the rest of the total and stops at it;
        // the last two are named because no read is left for them.
        assertEq(o.stopped.length, 3, "the total bound was spent");
        assertEq(o.stopped[0], slots[1]);
        assertEq(o.stopped[1], slots[2]);
        assertEq(o.stopped[2], slots[3]);
        assertLt(used, FIT_LINE, "under 75% of 2^24");
        assertLt(used, usedBase, "cheaper than the base");
    }
}
