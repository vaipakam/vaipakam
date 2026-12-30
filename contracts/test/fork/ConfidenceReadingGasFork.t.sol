// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test, console} from "forge-std/Test.sol";
import {LibPoolRange} from "../../src/libraries/LibPoolRange.sol";
import {LibPriceGuard} from "../../src/libraries/LibPriceGuard.sol";
import {LibConfidenceTier} from "../../src/libraries/LibConfidenceTier.sol";

interface IV3FactoryG {
    function getPool(address, address, uint24) external view returns (address);
}

/// @dev Runs what one reading spends on one pool, on a real pool: the state
///      reads, then the pool's walks with the read bound at the ceiling. The
///      state is the reading's own read ({LibPriceGuard.readPoolState}) over
///      the reading's own window ({LibConfidenceTier.readingWindowSec}, at its
///      default here), so a pool the reading passes over is walked here no
///      more than there: what its reads cost is counted, and nothing else.
contract ConfidenceReadingGasHarness {
    /// @dev A size larger than any pool's whole path absorbs.
    uint256 internal constant TRAVERSE_ALL = type(uint128).max;

    struct PoolCost {
        uint256 stateGas;
        /// @dev The walks, with the four sizes decided along the way as
        ///      the reading decides them: what the slope is fitted from.
        uint256 walkGas;
        /// @dev The deciding walk past the average tick, part of `walkGas`.
        uint256 traverseGas;
        /// @dev Whether the deciding walk ran to its read bound. Never set
        ///      for a pool whose state the reading refuses.
        bool ranToBound;
        uint256 readsUsed;
        int24 spacing;
        /// @dev Whether the reading admits the pool's state.
        bool stateOk;
        bool slot0Ok;
        bool live;
    }

    function getPools(address[3] calldata factories, address a, address q)
        external
        view
        returns (address[12] memory pools, uint256 lookupGas)
    {
        uint24[4] memory fees = [uint24(100), 500, 2500, 3000];
        (address t0, address t1) = a < q ? (a, q) : (q, a);
        uint256 g = gasleft();
        for (uint256 f; f < 3; ++f) {
            if (factories[f] == address(0)) continue;
            for (uint256 t; t < 4; ++t) {
                (bool ok, bytes memory ret) =
                    factories[f].staticcall(abi.encodeWithSignature("getPool(address,address,uint24)", t0, t1, fees[t]));
                if (ok && ret.length >= 32) pools[f * 4 + t] = abi.decode(ret, (address));
            }
        }
        lookupGas = g - gasleft();
    }

    /// @param forceCeiling Walk the whole tick range so the bound, not the
    ///        range, ends the walk (the ceiling case). Otherwise the walk is
    ///        bounded as the reading bounds it (readBound at 6% / band).
    function poolCost(address pool, bool down, bool forceCeiling, uint256 band, uint256 range)
        external
        view
        returns (PoolCost memory c)
    {
        uint32 window = uint32(LibConfidenceTier.readingWindowSec());
        uint256 g = gasleft();
        (bool stateOk,, uint128 liq, int24 tick, int24 meanTick, uint256 meanLiq) =
            LibPriceGuard.readPoolState(pool, window);
        c.stateGas = g - gasleft();
        c.stateOk = stateOk;
        (c.slot0Ok,,) = LibPriceGuard.readSlot0(pool);
        (uint160 rawSp,) = _slot0(pool);
        c.live = rawSp != 0;
        // The reading stops here for such a pool.
        if (!stateOk || meanLiq == 0) return c;
        if (meanLiq > type(uint128).max) meanLiq = type(uint128).max;
        g = gasleft();
        c.spacing = LibPoolRange.spacingOf(pool);
        uint256 n = forceCeiling ? LibPoolRange.READ_CEILING : LibPoolRange.readBound(c.spacing, band, range);
        LibPoolRange.Reads memory r = LibPoolRange.reads(n);
        uint256 start = r.left;
        (bool ok, bool budget, uint256 level) = LibPoolRange.levelAtMean(
            pool, LibPoolRange.LAYOUT_UNISWAP_V3, c.spacing, tick, liq, meanTick, forceCeiling ? 887272 : band, r
        );
        if (ok && !budget) {
            // The reading walks once and decides its four sizes as it goes
            // (ConfidenceReadingFacet._readPool, #4510), ending once every
            // size is decided. The costliest walk is one no size ends early
            // and every stretch runs the deciding arithmetic: sizes no
            // stretch absorbs, at a bound of 9,999 bps, so none is shown to
            // fail on the price ranges these pools reach. At that bound the
            // early-fail check would start only ~92,000 ticks out, so the
            // check is switched on from the first stretch here (checkFrom
            // set past the average): every stretch then checks each figure's
            // largest open size and finds it not failing, the most a stretch
            // that does not end the walk can spend on it. Each walk logs
            // whether it ran to its read bound.
            uint256 ext = forceCeiling ? 2 * 887272 : range;
            uint256[4] memory sizes = [TRAVERSE_ALL, TRAVERSE_ALL, TRAVERSE_ALL, TRAVERSE_ALL];
            LibPoolRange.Sale memory w = LibPoolRange.openSale(
                LibPoolRange.sqrtPriceX96AtTick(meanTick), sizes, 0x0f, 3000, meanLiq, 9_999, down, meanTick, ext
            );
            w.checkFrom = down ? type(uint256).max : 0;
            uint256 t = gasleft();
            LibPoolRange.walkSale(pool, LibPoolRange.LAYOUT_UNISWAP_V3, c.spacing, meanTick, level, ext, r, w);
            c.traverseGas = t - gasleft();
            c.ranToBound = w.budget;
        }
        c.walkGas = g - gasleft();
        c.readsUsed = start - r.left;
    }

    /// @dev Native price in the quote's units from a pool's slot0, 1e18-scaled
    ///      per whole native token, given decimals.
    function priceOf(address pool, address native, uint8 dN, uint8 dQ) external view returns (uint256) {
        (uint160 sp,) = _slot0(pool);
        address t0 = abi.decode(_call(pool, "token0()"), (address));
        uint256 p = (uint256(sp) * uint256(sp)) >> 96; // token1 per token0 * 2^96
        // price token1/token0 in raw units, scaled 1e18
        uint256 raw = (p * 1e18) >> 96;
        uint256 perNative = t0 == native ? raw : (1e36 / raw);
        // adjust decimals: perNative is quote-raw per native-raw * 1e18
        return perNative * (10 ** dN) / (10 ** dQ);
    }

    /// @dev The first two words only: the venues lay out the rest of slot0
    ///      differently.
    function _slot0(address pool) private view returns (uint160 sp, int24 tick) {
        (bool ok, bytes memory r) = pool.staticcall(abi.encodeWithSignature("slot0()"));
        if (!ok || r.length < 64) return (0, 0);
        (sp, tick) = abi.decode(r, (uint160, int24));
    }

    function _call(address a, string memory sig) private view returns (bytes memory r) {
        (, r) = a.staticcall(abi.encodeWithSignature(sig));
    }
}

/// @notice #4454 — the keeper's cost of a confidence-tier reading on real
///         pools, per network, and the reading gas ruling's fit check
///         (2026-12-14): the worst reading the total read bound allows must
///         stay under 75% of the 2^24 gas a transaction may carry, on every
///         network. Each network runs only when its FORK_URL_* is set.
///
///         The worst reading at the bound is counted as: the pool lookups and
///         each found pool's state and quote balance read once, the record
///         write, each found pool's walk set-up, and
///         {LibPoolRange.TOTAL_READ_CEILING} walk reads, each at the highest
///         per-read slope measured on any of the asset's pools. A pool's walk
///         is timed as the reading walks it, deciding four sizes in both
///         figures as it goes (#4510), with sizes no stretch decides so the
///         walk runs to its bound and the slope carries the deciding. A walk costs
///         a set-up plus a cost per read (gas = fixed + slope x reads), so
///         each pool is walked twice, at the reading's own bound and at the
///         ceiling, and the slope is fitted from the two walks. A pool whose
///         two walks spent the same reads gives no fit; its gas per read
///         stands for the slope only from a walk of at least
///         {SLOPE_MIN_READS} reads, since a walk that spent one read would
///         count its whole set-up as that one read. Each pool's set-up is
///         what its walk cost above the slope times its reads.
///         Every pool found must also read its `slot0` through the price
///         guard's word-position reader, whatever its venue's layout.
///         A pool whose average record does not answer for the reading's
///         window is not walked by the reading, so its reads are counted and
///         it stands for no slope and no walk at the bound.
abstract contract ConfidenceReadingGasRig is Test {
    struct Net {
        string name;
        string urlVar;
        address[3] factories; // Uniswap v3, PancakeSwap v3, SushiSwap v3
        address[] assets;
        string[] assetNames;
        address[] quotes; // the quote-asset list the reading would use
        address nativePool;
        address wNative;
        uint8 dNative;
        uint8 dQuote;
    }

    uint256 constant BAND = 300;
    /// @dev 75% of 2^24, the reading gas ruling's line.
    uint256 constant FIT_LINE = (uint256(1) << 24) * 3 / 4;
    /// @dev Each pool's quote balance read, and the feeds, record write and
    ///      event, which this harness does not run (set high on purpose).
    uint256 constant BALANCE_READ_GAS = 15_000;
    uint256 constant FIXED_GAS = 300_000;
    /// @dev The fewest reads a walk with no two-walk fit must spend for its
    ///      gas per read to stand for the slope; shorter walks are mostly
    ///      set-up.
    uint256 constant SLOPE_MIN_READS = 64;

    // Per-asset totals, kept in storage to stay clear of the stack ceiling.
    uint256 internal tPools;
    uint256 internal tLookup;
    uint256 internal tState;
    uint256 internal tWalkCeil;
    uint256 internal tReadsCeil;
    uint256 internal tWalkBound;
    uint256 internal tReadsBound;
    uint256 internal tMaxPerRead;
    uint256 internal tMaxPerReadAny;
    /// @dev The assets of the current network whose worst reading is over
    ///      the line, so every asset is measured and reported before the
    ///      network fails.
    string internal overLine;
    /// @dev Walks on this network that the read bound ended.
    uint256 internal netRanToBound;
    uint256[] internal walkGasOf;
    uint256[] internal readsOf;
    ConfidenceReadingGasHarness internal h;

    function _run(Net memory n) internal {
        string memory url = vm.envOr(n.urlVar, string(""));
        if (bytes(url).length == 0) {
            // Reported as skipped, never as a pass with nothing measured.
            console.log("skip", n.name);
            vm.skip(true);
            return;
        }
        vm.createSelectFork(url);
        h = new ConfidenceReadingGasHarness();
        console.log("=== network", n.name, "block", block.number);
        for (uint256 f; f < 3; ++f) console.log("factory", f, n.factories[f], n.factories[f].code.length);
        overLine = "";
        netRanToBound = 0;
        for (uint256 ai; ai < n.assets.length; ++ai) _asset(n, ai);
        if (n.nativePool != address(0)) {
            console.log("native price x1e18 (quote units)", h.priceOf(n.nativePool, n.wNative, n.dNative, n.dQuote));
        }
        assertEq(overLine, "", string.concat(n.name, ": worst reading over the line for"));
        // The slope is an upper bound only if it was measured on walks the
        // read bound ended: a network none of whose walks reached it has
        // not been measured at the bound.
        assertGt(netRanToBound, 0, string.concat(n.name, ": no walk reached its read bound"));
    }

    function _asset(Net memory n, uint256 ai) internal {
        tPools = 0;
        tLookup = 0;
        tState = 0;
        tWalkCeil = 0;
        tReadsCeil = 0;
        tWalkBound = 0;
        tReadsBound = 0;
        tMaxPerRead = 0;
        tMaxPerReadAny = 0;
        delete walkGasOf;
        delete readsOf;
        for (uint256 qi; qi < n.quotes.length; ++qi) {
            if (n.quotes[qi] == n.assets[ai]) continue;
            (address[12] memory ps, uint256 lg) = h.getPools(n.factories, n.assets[ai], n.quotes[qi]);
            tLookup += lg;
            for (uint256 i; i < 12; ++i) {
                if (ps[i] == address(0) || ps[i].code.length == 0) continue;
                _pool(ps[i], i, n.assets[ai] < n.quotes[qi]);
            }
        }
        console.log("ASSET", n.assetNames[ai], "pools", tPools);
        console.log("  lookup gas (one pass)", tLookup);
        console.log("  state gas (one pass)", tState);
        console.log("  walk gas at ceiling (sum)", tWalkCeil, "reads", tReadsCeil);
        console.log("  walk gas at real bound (sum)", tWalkBound, "reads", tReadsBound);
        // No fit and no long walk on this asset: fall back to the highest
        // gas per read of any walk the bound ended, which counts set-up as
        // reads (over, never under).
        uint256 slope = tMaxPerRead != 0 ? tMaxPerRead : tMaxPerReadAny;
        if (slope == 0) {
            // No walk of this asset's reached its bound: nothing to bound
            // the reading with.
            console.log("  NO WALK AT ITS READ BOUND");
            overLine = string.concat(overLine, " ", n.assetNames[ai], "(no walk at its bound)");
        }
        uint256 setUp;
        for (uint256 k; k < walkGasOf.length; ++k) {
            uint256 perReads = slope * readsOf[k];
            if (walkGasOf[k] > perReads) setUp += walkGasOf[k] - perReads;
        }
        uint256 worst = tLookup + tState + tPools * BALANCE_READ_GAS + FIXED_GAS + setUp
            + slope * LibPoolRange.TOTAL_READ_CEILING;
        console.log("  gas per read (slope)", slope, "walk set-up (sum)", setUp);
        console.log("  worst reading at the total bound", worst, "line", FIT_LINE);
        if (worst >= FIT_LINE) {
            console.log("  OVER THE LINE");
            overLine = string.concat(overLine, " ", n.assetNames[ai]);
        }
    }

    function _pool(address pool, uint256 i, bool down) internal {
        ++tPools;
        uint256 range = LibPoolRange.saleRangeTicks(200);
        // Bounded as the reading bounds it, then at the ceiling, each on a
        // fresh snapshot so both see cold storage.
        uint256 snap = vm.snapshotState();
        ConfidenceReadingGasHarness.PoolCost memory b = h.poolCost(pool, down, false, BAND, range);
        vm.revertToState(snap);
        ConfidenceReadingGasHarness.PoolCost memory c = h.poolCost(pool, down, true, BAND, range);
        vm.revertToState(snap);
        tState += c.stateGas;
        tWalkCeil += c.walkGas;
        tReadsCeil += c.readsUsed;
        tWalkBound += b.walkGas;
        tReadsBound += b.readsUsed;
        walkGasOf.push(c.walkGas);
        readsOf.push(c.readsUsed);
        if (c.ranToBound) ++netRanToBound;
        // Only a walk the bound ended stands for the slope: one the range
        // or a decided size ended has not shown what a read at the bound
        // costs.
        if (!c.ranToBound) {
            // Counted in the set-up below at the slope of the others.
        } else if (c.readsUsed > b.readsUsed && c.walkGas > b.walkGas) {
            // Two walks, two read counts: fit the slope.
            uint256 fitted = (c.walkGas - b.walkGas) / (c.readsUsed - b.readsUsed);
            if (fitted > tMaxPerRead) tMaxPerRead = fitted;
        } else if (c.readsUsed != 0) {
            uint256 per = c.walkGas / c.readsUsed;
            if (per > tMaxPerReadAny) tMaxPerReadAny = per;
            if (c.readsUsed >= SLOPE_MIN_READS && per > tMaxPerRead) tMaxPerRead = per;
        }
        assertTrue(!c.live || c.slot0Ok, "slot0 reads by word position on every venue");
        console.log(
            string.concat(
                "  pool f", vm.toString(i / 4), " fee#", vm.toString(i % 4), " spacing ", vm.toString(int256(c.spacing))
            )
        );
        console.log("    state gas", c.stateGas, "admitted by the reading", c.stateOk ? 1 : 0);
        console.log("    walk@ceiling gas", c.walkGas, "reads", c.readsUsed);
        console.log("    of which the deciding walk past the average", c.traverseGas, "ran to bound", c.ranToBound ? 1 : 0);
        console.log("    walk@bound gas", b.walkGas, "reads", b.readsUsed);
    }

    function _arr(address a, address b) internal pure returns (address[] memory r) {
        r = new address[](2);
        r[0] = a;
        r[1] = b;
    }

    function _arr3(address a, address b, address c) internal pure returns (address[] memory r) {
        r = new address[](3);
        r[0] = a;
        r[1] = b;
        r[2] = c;
    }

    function _names(string memory a, string memory b) internal pure returns (string[] memory r) {
        r = new string[](2);
        r[0] = a;
        r[1] = b;
    }

}

/// @notice {ConfidenceReadingGasRig} on each network's real pools.
contract ConfidenceReadingGasFork is ConfidenceReadingGasRig {
    function test_ethereum() public {
        address weth = 0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2;
        address usdc = 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48;
        address usdt = 0xdAC17F958D2ee523a2206206994597C13D831ec7;
        address wbtc = 0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599;
        _run(Net("ethereum", "FORK_URL_MAINNET",
            [0x1F98431c8aD98523631AE4a59f267346ea31F984, 0x0BFbCF9fa4f9C56B0F40a671Ad40E0805A091865, 0xbACEB8eC6b9355Dfc0269C18bac9d6E2Bdc29C4F],
            _arr(weth, wbtc), _names("WETH", "WBTC"), _arr3(weth, usdc, usdt),
            0x88e6A0c2dDD26FEEb64F039a2c41296FcB3f5640, weth, 18, 6));
    }

    function test_base() public {
        address weth = 0x4200000000000000000000000000000000000006;
        address usdc = 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;
        address usdt = 0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2;
        address cbbtc = 0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf;
        _run(Net("base", "FORK_URL_BASE",
            [0x33128a8fC17869897dcE68Ed026d694621f6FDfD, 0x0BFbCF9fa4f9C56B0F40a671Ad40E0805A091865, 0xc35DADB65012eC5796536bD9864eD8773aBc74C4],
            _arr(weth, cbbtc), _names("WETH", "cbBTC"), _arr3(weth, usdc, usdt),
            0xd0b53D9277642d899DF5C87A3966A349A798F224, weth, 18, 6));
    }

    function test_arbitrum() public {
        address weth = 0x82aF49447D8a07e3bd95BD0d56f35241523fBab1;
        address usdc = 0xaf88d065e77c8cC2239327C5EDb3A432268e5831;
        address usdt = 0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9;
        address wbtc = 0x2f2a2543B76A4166549F7aaB2e75Bef0aefC5B0f;
        _run(Net("arbitrum", "FORK_URL_ARBITRUM",
            [0x1F98431c8aD98523631AE4a59f267346ea31F984, 0x0BFbCF9fa4f9C56B0F40a671Ad40E0805A091865, 0x1af415a1EbA07a4986a52B6f2e7dE7003D82231e],
            _arr(weth, wbtc), _names("WETH", "WBTC"), _arr3(weth, usdc, usdt),
            0xC6962004f452bE9203591991D15f6b388e09E8D0, weth, 18, 6));
    }

    function test_optimism() public {
        address weth = 0x4200000000000000000000000000000000000006;
        address usdc = 0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85;
        address usdt = 0x94b008aA00579c1307B0EF2c499aD98a8ce58e58;
        address wbtc = 0x68f180fcCe6836688e9084f035309E29Bf0A2095;
        _run(Net("optimism", "FORK_URL_OPTIMISM",
            [0x1F98431c8aD98523631AE4a59f267346ea31F984, address(0), 0x9c6522117e2ed1fE5bdb72bb0eD5E3f2bdE7DBe0],
            _arr(weth, wbtc), _names("WETH", "WBTC"), _arr3(weth, usdc, usdt),
            0x1fb3cf6e48F1E7B10213E7b6d87D4c073C7Fdb7b, weth, 18, 6));
    }

    function test_polygon() public {
        address weth = 0x7ceB23fD6bC0adD59E62ac25578270cFf1b9f619;
        address usdc = 0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359;
        address usdt = 0xc2132D05D31c914a87C6611C10748AEb04B58e8F;
        address wbtc = 0x1BFD67037B42Cf73acF2047067bd4F2C47D9BfD6;
        address wpol = 0x0d500B1d8E8eF31E21C99d1Db9A6444d3ADf1270;
        _run(Net("polygon", "FORK_URL_POLYGON",
            [0x1F98431c8aD98523631AE4a59f267346ea31F984, address(0), 0x917933899c6a5F8E37F31E19f92CdBFF7e8FF0e2],
            _arr(weth, wbtc), _names("WETH", "WBTC"), _arr3(weth, usdc, usdt),
            address(0), wpol, 18, 6));
    }

    function test_bnb() public {
        address eth = 0x2170Ed0880ac9A755fd29B2688956BD959F933F8;
        address usdc = 0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d;
        address usdt = 0x55d398326f99059fF775485246999027B3197955;
        address btcb = 0x7130d2A12B9BCbFAe4f2634d864A1Ee1Ce3Ead9c;
        address wbnb = 0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c;
        _run(Net("bnb", "FORK_URL_BSC",
            [0xdB1d10011AD0Ff90774D0C6Bb92e5C5c8b4461F7, 0x0BFbCF9fa4f9C56B0F40a671Ad40E0805A091865, 0x126555dd55a39328F69400d6aE4F782Bd4C34ABb],
            _arr(eth, btcb), _names("ETH", "BTCB"), _arr3(wbnb, usdc, usdt),
            address(0), wbnb, 18, 18));
    }
}
