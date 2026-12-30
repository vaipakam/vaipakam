// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test, console2} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {LibPoolRange} from "../../src/libraries/LibPoolRange.sol";
import {LibPriceGuard} from "../../src/libraries/LibPriceGuard.sol";
import {LibConfidenceTier} from "../../src/libraries/LibConfidenceTier.sol";

interface IV3FactoryLike {
    function getPool(address tokenA, address tokenB, uint24 fee) external view returns (address);
}

interface IV3PoolLike {
    function slot0()
        external
        view
        returns (uint160 sqrtPriceX96, int24 tick, uint16, uint16, uint16, uint32, bool);
    function liquidity() external view returns (uint128);
    function tickSpacing() external view returns (int24);
    function tickBitmap(int16 word) external view returns (uint256);
    function token0() external view returns (address);
    function token1() external view returns (address);
    function swap(address recipient, bool zeroForOne, int256 amountSpecified, uint160 sqrtPriceLimitX96, bytes calldata data)
        external
        returns (int256 amount0, int256 amount1);
}

/// @dev Runs the reading's walks against a real pool, as the reading does.
contract ConfidenceWalkHarness {
    /// @dev The level at `meanTick`, rebuilt from the pool as it stands.
    function levelAt(address pool, int24 meanTick, uint256 band)
        external
        view
        returns (bool ok, bool budget, uint256 level, uint256 readsLeft)
    {
        (, int24 cur,,,,,) = IV3PoolLike(pool).slot0();
        int24 spacing = IV3PoolLike(pool).tickSpacing();
        LibPoolRange.Reads memory r = LibPoolRange.reads(LibPoolRange.READ_CEILING);
        (ok, budget, level) = LibPoolRange.levelAtMean(
            pool, LibPoolRange.LAYOUT_UNISWAP_V3, spacing, cur, IV3PoolLike(pool).liquidity(), meanTick, band, r
        );
        readsLeft = r.left;
    }

    /// @dev Both walks of one pool under the pool's own bound, as the
    ///      reading takes them: its state over the reading's own window, from
    ///      the present tick to the average, then a sale over `rangeTicks`.
    ///      `stateOk` is false, and nothing is walked, where the reading
    ///      passes the pool over.
    function both(address pool, uint256 band, bool down, uint256 rangeTicks)
        external
        view
        returns (bool stateOk, bool meanOk, bool saleStopped, uint256 bound, uint256 spent)
    {
        uint128 liq;
        int24 cur;
        int24 meanTick;
        (stateOk,, liq, cur, meanTick,) =
            LibPriceGuard.readPoolState(pool, uint32(LibConfidenceTier.readingWindowSec()));
        if (!stateOk) return (false, false, false, 0, 0);
        int24 spacing = IV3PoolLike(pool).tickSpacing();
        bound = LibPoolRange.readBound(spacing, band, rangeTicks);
        LibPoolRange.Reads memory r = LibPoolRange.reads(bound);
        uint256 given = r.left;
        uint256 level;
        (meanOk,, level) = LibPoolRange.levelAtMean(
            pool, LibPoolRange.LAYOUT_UNISWAP_V3, spacing, cur, liq, meanTick, band, r
        );
        if (meanOk) {
            LibPoolRange.Path memory p = LibPoolRange.salePath(
                pool, LibPoolRange.LAYOUT_UNISWAP_V3, spacing, meanTick, level, level, down, rangeTicks, r
            );
            saleStopped = p.stopped;
        }
        spent = given - r.left;
    }
}

/**
 * @title ConfidenceWalkRig
 * @notice The checks of {ConfidenceWalkForkTest} and what each needs to have
 *         run: a pool it names, an initialized tick crossed, and venues told
 *         apart by factory. #4454 E-1 and E-2 on real Ethereum pools (gated by
 *         FORK_URL_MAINNET, reported as skipped when unset):
 *           - E-1: after a real swap moves the price across initialized
 *             ticks, the level rebuilt from the present tick back to the
 *             old tick equals the pool's liquidity there before the swap;
 *           - E-2: each venue's `ticks(int24)` record decodes in the layout
 *             the walk reads (gross, then net, then the initialized flag in
 *             the eighth word) for Uniswap v3, PancakeSwap v3 and
 *             SushiSwap v3;
 *         and it logs the reads and gas of a whole reading of one pool at
 *         the default settings, for the per-network figures the deploy
 *         rehearsal collects.
 */
abstract contract ConfidenceWalkRig is Test {
    address internal constant UNISWAP_V3_FACTORY = 0x1F98431c8aD98523631AE4a59f267346ea31F984;
    address internal constant PANCAKE_V3_FACTORY = 0x0BFbCF9fa4f9C56B0F40a671Ad40E0805A091865;
    address internal constant SUSHI_V3_FACTORY = 0xbACEB8eC6b9355Dfc0269C18bac9d6E2Bdc29C4F;
    address internal constant USDC = 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48;
    address internal constant WETH = 0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2;


    /// @dev Every venue the reading may use, each once.
    struct Venue {
        string name;
        address factory;
    }

    ConfidenceWalkHarness internal h;

    function _venues() internal pure returns (Venue[] memory v) {
        v = new Venue[](3);
        v[0] = Venue("Uniswap v3", UNISWAP_V3_FACTORY);
        v[1] = Venue("PancakeSwap v3", PANCAKE_V3_FACTORY);
        v[2] = Venue("SushiSwap v3", SUSHI_V3_FACTORY);
    }

    function _pool(address factory, uint24 fee) internal view returns (address pool) {
        if (factory.code.length == 0) return address(0);
        try IV3FactoryLike(factory).getPool(WETH, USDC, fee) returns (address p) {
            if (p.code.length != 0) pool = p;
        } catch {}
    }

    /// @dev {_pool}, for a check that cannot be made without it.
    function _poolNeeded(address factory, uint24 fee) internal view returns (address pool) {
        pool = _pool(factory, fee);
        require(pool != address(0), "the fork has no such pool: nothing was checked");
    }

    // ─── E-1 ───────────────────────────────────────────────────────────

    /// @dev One swap of E-1. The level is only shown to be rebuilt where
    ///      the swap crossed an initialized tick, so one that crossed none
    ///      fails.
    function _e1(address pool, bool sellWeth) internal {
        uint256 snap = vm.snapshotState();
        (uint160 oldPrice, int24 oldTick,,,,,) = IV3PoolLike(pool).slot0();
        uint128 oldLiq = IV3PoolLike(pool).liquidity();
        bool zeroForOne = (IV3PoolLike(pool).token0() == WETH) == sellWeth;
        // A 1% price move at most, set by the swap's own price limit: enough to
        // cross several initialized ticks at either fee tier, and never more
        // than the walk's read bound covers, however thin the pool has become.
        uint160 limit = uint160(uint256(oldPrice) * (zeroForOne ? 995 : 1005) / 1000);
        int256 amount = sellWeth ? int256(3_000 ether) : int256(10_000_000e6);
        IV3PoolLike(pool).swap(
            address(this), zeroForOne, amount, limit, abi.encode(pool)
        );
        (, int24 newTick,,,,,) = IV3PoolLike(pool).slot0();
        uint256 crossed = _crossed(pool, oldTick, newTick);
        assertGt(crossed, 0, "the swap crossed an initialized tick");
        uint256 band = uint256(int256(newTick > oldTick ? newTick - oldTick : oldTick - newTick)) + 1;
        (bool ok, bool budget, uint256 level, uint256 left) = h.levelAt(pool, oldTick, band);
        assertTrue(ok, "rebuilt");
        assertFalse(budget, "within the bound");
        assertEq(level, uint256(oldLiq), "the level at the old tick is the old liquidity");
        console2.log("E-1 pool", pool);
        console2.log("  ticks moved", band - 1, "reads spent", LibPoolRange.READ_CEILING - left);
        console2.log("  initialized ticks crossed", crossed);
        vm.revertToState(snap);
    }

    /// @dev How many initialized ticks of `pool` lie between two ticks the
    ///      price was at: those above the lower one, up to the higher.
    function _crossed(address pool, int24 a, int24 b) internal view returns (uint256 n) {
        (int24 lo, int24 hi) = a < b ? (a, b) : (b, a);
        int24 spacing = IV3PoolLike(pool).tickSpacing();
        int24 c = lo / spacing;
        if (lo < 0 && lo % spacing != 0) --c;
        for (++c; c * spacing <= hi; ++c) {
            // forge-lint: disable-next-line(unsafe-typecast)
            uint256 bits = IV3PoolLike(pool).tickBitmap(int16(c >> 8));
            // forge-lint: disable-next-line(unsafe-typecast)
            if (bits & (uint256(1) << uint8(uint24(c))) != 0) ++n;
        }
    }

    function _pay(int256 amount0, int256 amount1, bytes calldata data) internal {
        address pool = abi.decode(data, (address));
        if (amount0 > 0) _send(IV3PoolLike(pool).token0(), pool, uint256(amount0));
        if (amount1 > 0) _send(IV3PoolLike(pool).token1(), pool, uint256(amount1));
    }

    function _send(address token, address to, uint256 amount) internal {
        deal(token, address(this), amount);
        // forge-lint: disable-next-line(erc20-unchecked-transfer)
        IERC20(token).transfer(to, amount);
    }

    function uniswapV3SwapCallback(int256 amount0, int256 amount1, bytes calldata data) external {
        _pay(amount0, amount1, data);
    }

    function pancakeV3SwapCallback(int256 amount0, int256 amount1, bytes calldata data) external {
        _pay(amount0, amount1, data);
    }

    // ─── E-2 ───────────────────────────────────────────────────────────

    /// @dev How many of `venues` have a pool whose tick record was checked:
    ///      each factory once, however many of its fee tiers have a pool.
    function _venuesChecked(Venue[] memory venues) internal returns (uint256 n) {
        uint24[2] memory fees = [uint24(500), 3000];
        for (uint256 v; v < venues.length; ++v) {
            uint256 pools;
            for (uint256 f; f < fees.length; ++f) {
                pools += _e2(
                    string.concat(venues[v].name, " fee ", vm.toString(uint256(fees[f]))),
                    _pool(venues[v].factory, fees[f])
                );
            }
            if (pools != 0) ++n;
        }
    }

    function _e2(string memory venue, address pool) internal returns (uint256) {
        if (pool == address(0)) {
            console2.log("E-2 no WETH/USDC pool:", venue);
            return 0;
        }
        (int24 tick, bool found) = _nearestInitialized(pool);
        assertTrue(found, "an initialized tick near the price");
        (bool ok, bytes memory ret) = pool.staticcall(abi.encodeWithSignature("ticks(int24)", tick));
        assertTrue(ok, "ticks(int24) answers");
        assertGe(ret.length, 256, "eight words");
        (uint256 gross, int256 net) = abi.decode(ret, (uint256, int256));
        assertGt(gross, 0, "gross liquidity at an initialized tick");
        assertEq(gross >> 128, 0, "gross fits uint128");
        assertTrue(net >= type(int128).min && net <= type(int128).max, "net fits int128");
        assertLe(net < 0 ? uint256(-net) : uint256(net), gross, "|net| <= gross");
        uint256 initialized;
        assembly ("memory-safe") {
            initialized := mload(add(ret, 0x100))
        }
        assertEq(initialized, 1, "the eighth word is the initialized flag");
        // A whole reading of this pool at the default settings.
        (bool stateOk, bool meanOk, bool stopped, uint256 bound, uint256 spent) = _readingAtDefaults(pool);
        console2.log("E-2 venue", venue, pool);
        if (!stateOk) {
            console2.log("  passed over by the reading: no average record for its window");
            return 1;
        }
        console2.log("  bound", bound, "reads spent", spent);
        console2.log("  mean rebuilt", meanOk, "sale stopped", stopped);
        return 1;
    }

    function _readingAtDefaults(address pool)
        internal
        view
        returns (bool stateOk, bool meanOk, bool stopped, uint256 bound, uint256 spent)
    {
        uint256 range = LibPoolRange.saleRangeTicks(200);
        uint256 g = gasleft();
        (stateOk, meanOk, stopped, bound, spent) = h.both(pool, 300, IV3PoolLike(pool).token0() == WETH, range);
        console2.log("  gas for one pool's walks", g - gasleft());
    }

    /// @dev The first initialized tick at or below the present one, within
    ///      a few bitmap words.
    function _nearestInitialized(address pool) internal view returns (int24, bool) {
        (, int24 cur,,,,,) = IV3PoolLike(pool).slot0();
        int24 spacing = IV3PoolLike(pool).tickSpacing();
        int24 compressed = cur / spacing;
        if (cur < 0 && cur % spacing != 0) compressed--;
        for (int24 w; w < 8; ++w) {
            // forge-lint: disable-next-line(unsafe-typecast)
            int16 word = int16((compressed >> 8) - w);
            uint256 bits = IV3PoolLike(pool).tickBitmap(word);
            if (bits == 0) continue;
            for (uint256 b = 256; b > 0; --b) {
                if (bits & (uint256(1) << (b - 1)) != 0) {
                    // forge-lint: disable-next-line(unsafe-typecast)
                    int24 t = (int24(word) * 256 + int24(int256(b - 1))) * spacing;
                    if (w == 0 && t > cur) continue;
                    return (t, true);
                }
            }
        }
        return (0, false);
    }
}

/// @notice {ConfidenceWalkRig} on a fork of Ethereum. With no FORK_URL_MAINNET
///         every test is reported as skipped, never as a pass.
contract ConfidenceWalkForkTest is ConfidenceWalkRig {
    function setUp() public {
        string memory url = vm.envOr("FORK_URL_MAINNET", string(""));
        if (bytes(url).length == 0) {
            vm.skip(true);
            return;
        }
        vm.createSelectFork(url);
        h = new ConfidenceWalkHarness();
    }

    /// @notice E-1: the level rebuilt from the present tick equals
    ///         `liquidity()` as it was before a real swap moved the price
    ///         across initialized ticks, either way, on the deepest WETH/USDC
    ///         pools. Every one of the four swaps must run.
    function test_E1_levelRebuiltAfterARealSwap() public {
        address low = _poolNeeded(UNISWAP_V3_FACTORY, 500);
        address standard = _poolNeeded(UNISWAP_V3_FACTORY, 3000);
        _e1(low, true);
        _e1(low, false);
        _e1(standard, true);
        _e1(standard, false);
    }

    /// @notice E-2: on each venue, the nearest initialized tick's record
    ///         decodes as the walk reads it.
    function test_E2_tickRecordLayoutPerVenue() public {
        assertGe(_venuesChecked(_venues()), 2, "at least two venues found on this network");
    }
}
