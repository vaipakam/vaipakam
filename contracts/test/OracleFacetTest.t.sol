// test/OracleFacetTest.t.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {MockV3PoolOracle} from "./helpers/MockV3PoolOracle.sol";
import {Test, stdError} from "forge-std/Test.sol";
import {VaipakamDiamond} from "../src/VaipakamDiamond.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {OracleAdminFacet} from "../src/facets/OracleAdminFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {DiamondCutFacet} from "../src/facets/DiamondCutFacet.sol";
import {AccessControlFacet} from "../src/facets/AccessControlFacet.sol";
import {HelperTest} from "./HelperTest.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {LibNumeraireValue} from "../src/libraries/LibNumeraireValue.sol";
import {LibFallback} from "../src/libraries/LibFallback.sol";
import {LibSaleSizing} from "../src/libraries/LibSaleSizing.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ArtifactDeploy} from "../script/lib/ArtifactDeploy.sol";
import {LibTestPriceGuard} from "./helpers/LibTestPriceGuard.sol";
import {PriceGuard} from "../src/oracle/PriceGuard.sol";
import {PriceGuardState} from "../src/oracle/PriceGuardState.sol";

/**
 * @title OracleFacetTest
 * @notice Full coverage for the rebuilt OracleFacet.
 *
 * Post-refactor oracle surface (recap):
 *   - Liquidity reference quote asset = WETH (was USDT).
 *   - Pool depth in ETH is converted to USD via a direct ETH/USD Chainlink
 *     feed (`ethNumeraireFeed`) and compared to `MIN_LIQUIDITY_PAD`.
 *   - Asset pricing uses a hybrid path: direct asset/USD via the Feed
 *     Registry is primary; asset/ETH × ETH/USD is the fallback.
 *   - WETH itself is a supported quote/asset — its price comes directly
 *     from `ethNumeraireFeed` and its liquidity check skips the pool hop.
 *   - Peg-aware staleness grace applies only within ±3% of any registered
 *     peg ($1, or a non-USD peg registered as a guard stable reference).
 *
 * Config is wired through OracleAdminFacet (owner-only setters) rather
 * than direct `vm.store` slot writes, since several new fields were
 * appended to the Storage struct and hand-computing their slots is
 * brittle.
 */
contract OracleFacetTest is Test {
    VaipakamDiamond diamond;
    address owner;
    address mockAsset;
    address mockAsset2;
    address mockRegistry;
    address mockFeed;
    address mockFeed2;
    address mockWeth;
    address mockEthUsdFeed;
    address mockFactory;
    address mockDenom; // USD denominator sentinel

    DiamondCutFacet cutFacet;
    OracleFacet oracleFacet;
    OracleAdminFacet oracleAdminFacet;
    AdminFacet adminFacet;
    AccessControlFacet accessControlFacet;
    HelperTest helperTest;

    function setUp() public {
        owner = address(this);

        mockAsset  = address(new ERC20Mock("Asset", "AST", 18));
        mockAsset2 = address(new ERC20Mock("Asset2", "AST2", 18));
        mockRegistry    = makeAddr("registry");
        mockFeed        = makeAddr("feed");
        mockFeed2       = makeAddr("feed2");
        // #2419 — a real token, not a bare address: the classifier and the
        // route search read each asset's (and each quote's) `decimals()`,
        // and a codeless WETH reads as unreadable, so as Illiquid.
        mockWeth        = address(new ERC20Mock("Wrapped Ether", "WETH", 18));
        mockEthUsdFeed  = makeAddr("ethNumeraireFeed");
        mockFactory     = makeAddr("factory");
        mockDenom       = makeAddr("denom");

        cutFacet            = DiamondCutFacet(ArtifactDeploy.deploy(type(DiamondCutFacet).name));
        diamond             = new VaipakamDiamond(owner, address(cutFacet));
        oracleFacet         = OracleFacet(ArtifactDeploy.deploy(type(OracleFacet).name));
        oracleAdminFacet    = OracleAdminFacet(ArtifactDeploy.deploy(type(OracleAdminFacet).name));
        adminFacet          = AdminFacet(ArtifactDeploy.deploy(type(AdminFacet).name));
        accessControlFacet  = AccessControlFacet(ArtifactDeploy.deploy(type(AccessControlFacet).name));
        helperTest          = new HelperTest();

        // #3272 part 2 - the admin facet holds no price setting; the guard does.
        bytes4[] memory oracleAdminSelectors = helperTest.getOracleAdminFacetSelectors();

        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](4);
        cuts[0] = IDiamondCut.FacetCut({
            facetAddress: address(oracleFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getOracleFacetSelectors()
        });
        cuts[1] = IDiamondCut.FacetCut({
            facetAddress: address(adminFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getAdminFacetSelectors()
        });
        cuts[2] = IDiamondCut.FacetCut({
            facetAddress: address(accessControlFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getAccessControlFacetSelectors()
        });
        cuts[3] = IDiamondCut.FacetCut({
            facetAddress: address(oracleAdminFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: oracleAdminSelectors
        });
        IDiamondCut(address(diamond)).diamondCut(cuts, address(0), "");
        AccessControlFacet(address(diamond)).initializeAccessControl();
        AdminFacet(address(diamond)).unpause();

        // Warp to a reasonable timestamp so block.timestamp − 1h does not underflow.
        vm.warp(7 days);

        // Wire oracle config through the admin facet (owner-only setters).
        // #3272 part 2 - the Diamond prices through a guard keyed by these
        // denominators, named by the registry it records.
        LibTestPriceGuard.installWith(address(diamond), owner, LibTestPriceGuard.identity(mockDenom, makeAddr("ethDenom")));
        LibTestPriceGuard.setAddress(address(diamond), PriceGuardState.Kind.FeedRegistry, mockRegistry);
        // The chain's registry answers the zero address for a pair it files
        // no feed under (VaipakamFeedRegistry), and the mock registry's
        // stub body does the same for every lookup a test does not mock;
        // a registry that reverts is a failed read, a distrusted price
        // (#4003).
        LibTestPriceGuard.setAddress(address(diamond), PriceGuardState.Kind.Weth, mockWeth);
        OracleAdminFacet(address(diamond)).setUniswapV3Factory(mockFactory);
        LibTestPriceGuard.setAddress(address(diamond), PriceGuardState.Kind.EthNumeraireFeed, mockEthUsdFeed);

        // Default ETH/USD mock: $2000, 8 decimals, fresh. Individual tests
        // may override or revert this to cover the ETH-feed branches.
        _mockFeedFull(mockEthUsdFeed, int256(2000e8), 8);
    }

    // ─── Helpers ──────────────────────────────────────────────────────────────

    function _mockFeedFull(address feed, int256 price, uint8 decimals) internal {
        uint80 roundId = 1;
        vm.mockCall(
            feed,
            abi.encodeWithSignature("latestRoundData()"),
            abi.encode(roundId, price, block.timestamp, block.timestamp, roundId)
        );
        vm.mockCall(feed, abi.encodeWithSignature("decimals()"), abi.encode(decimals));
    }

    function _mockRegistryFeed(address asset, address feed) internal {
        vm.mockCall(
            mockRegistry,
            abi.encodeWithSignature("getFeed(address,address)", asset, mockDenom),
            abi.encode(feed)
        );
    }

    /// @dev Deterministic mock pool address for asset/WETH pair. Previously
    ///      derived via CREATE2+init-code hash to match the v3-style AMM
    ///      deployment math, but `OracleFacet._lookupPool` now resolves
    ///      pools via `factory.getPool(tokenA, tokenB, feeTier)` — so this
    ///      helper just needs a stable, collision-free pseudo-address that
    ///      both the factory mock and the pool-level mocks can agree on.
    function _computePoolAddress(address tokenA, address tokenB) internal view returns (address) {
        address token0 = tokenA < tokenB ? tokenA : tokenB;
        address token1 = tokenA < tokenB ? tokenB : tokenA;
        return address(uint160(uint256(keccak256(
            abi.encode("mockPool", mockFactory, token0, token1, uint24(3000))
        ))));
    }

    /// @dev Mock a healthy asset/WETH v3-style AMM pool with `liquidity` raw
    ///      units. Wires `factory.getPool(...)` to return our deterministic
    ///      stub address and then mocks that address's `slot0` + `liquidity`
    ///      views so `OracleFacet._checkLiquidity` sees a real-looking pool.
    ///      `sqrtPriceX96 = 2^96` ⇒ pool price 1.0 ⇒ the WETH-leg virtual
    ///      reserve `_v3DepthLiquid` computes equals `liquidity` exactly
    ///      (and is independent of the asset-vs-WETH address ordering), so
    ///      the resulting USD depth is `2 × liquidity × ethPrice × 1e6 /
    ///      (1e18 × 10**ethDec)` — see {testCheckLiquidityReturnsLiquidWhenAllConditionsMet}.
    function _mockLiquidPool(address asset, uint128 liquidity) internal {
        _mockLiquidPoolWith(asset, mockWeth, liquidity);
    }

    /// @dev {_mockLiquidPool} against any quote asset.
    function _mockLiquidPoolWith(address asset, address quote, uint128 liquidity) internal {
        address pool = _computePoolAddress(asset, quote);
        (address t0, address t1) = asset < quote ? (asset, quote) : (quote, asset);
        vm.mockCall(
            mockFactory,
            abi.encodeWithSignature("getPool(address,address,uint24)", t0, t1, uint24(3000)),
            abi.encode(pool)
        );
        vm.mockCall(
            pool,
            abi.encodeWithSignature("slot0()"),
            abi.encode(uint160(uint256(1) << 96), int24(0), uint16(0), uint16(0), uint16(0), uint8(0), false)
        );
        vm.mockCall(pool, abi.encodeWithSignature("liquidity()"), abi.encode(liquidity));
        MockV3PoolOracle.steady(pool, int24(0), liquidity);
    }

    // ─── checkLiquidity ───────────────────────────────────────────────────────

    /// @dev A distrusted price is no answer: the opening read and the
    ///      close-out read refuse, and the tolerant read names the asset whose
    ///      price it was.
    function _assertDistrusted(address asset, address named) internal {
        OracleFacet o = OracleFacet(address(diamond));
        (LibVaipakam.LiquidityStatus status, address distrusted) = o.liquidityAnswer(asset);
        assertEq(uint8(status), uint8(LibVaipakam.LiquidityStatus.Illiquid));
        assertEq(distrusted, named, "names the distrusted price");
        vm.expectRevert();
        o.checkLiquidity(asset);
        vm.expectRevert();
        o.checkLiquidityOnActiveNetwork(asset);
    }

    /// @dev A missing source is an answer: not liquid, and nothing distrusted.
    function testLiquidityAnswerNamesNothingWhenNoSource() public {
        _mockRegistryFeed(mockAsset, address(0));
        (LibVaipakam.LiquidityStatus status, address distrusted) =
            OracleFacet(address(diamond)).liquidityAnswer(mockAsset);
        assertEq(uint8(status), uint8(LibVaipakam.LiquidityStatus.Illiquid));
        assertEq(distrusted, address(0));
    }

    /// @dev The quote asset of the only route is distrusted: the failed
    ///      search is no evidence that the asset is not liquid.
    function testCheckLiquidityRefusesWhenOnlyRouteQuoteDistrusted() public {
        _mockRegistryFeed(mockAsset, mockFeed);
        _mockFeedFull(mockFeed, int256(2000e8), 8);
        _mockLiquidPool(mockAsset, uint128(1e21));
        vm.mockCallRevert(mockEthUsdFeed, abi.encodeWithSignature("latestRoundData()"), "feed broken");
        _assertDistrusted(mockAsset, mockWeth);
    }

    /// @dev A route over a quote asset with a trusted price answers, whatever
    ///      the ETH feed says: the distrusted route is not needed.
    function testCheckLiquidityLiquidOverTrustedQuoteWhileEthDistrusted() public {
        _mockRegistryFeed(mockAsset, mockFeed);
        _mockFeedFull(mockFeed, int256(2000e8), 8);
        _mockRegistryFeed(mockAsset2, mockFeed2);
        _mockFeedFull(mockFeed2, int256(2000e8), 8);
        _mockLiquidPool(mockAsset, uint128(1e21));
        _mockLiquidPoolWith(mockAsset, mockAsset2, uint128(1e21));
        _setQuotes(mockWeth, mockAsset2);
        vm.mockCallRevert(mockEthUsdFeed, abi.encodeWithSignature("latestRoundData()"), "feed broken");
        (LibVaipakam.LiquidityStatus status, address distrusted) =
            OracleFacet(address(diamond)).liquidityAnswer(mockAsset);
        assertEq(uint8(status), uint8(LibVaipakam.LiquidityStatus.Liquid));
        assertEq(distrusted, address(0), "nothing distrusted is relied on");
        assertEq(
            uint8(OracleFacet(address(diamond)).checkLiquidity(mockAsset)),
            uint8(LibVaipakam.LiquidityStatus.Liquid)
        );
    }

    /// @dev Set the Diamond's quote assets through the settings facet, which
    ///      this small Diamond does not route by default.
    function _setQuotes(address a, address b) internal {
        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](1);
        bytes4[] memory sel = new bytes4[](1);
        sel[0] = ConfigFacet.setPaaAssets.selector;
        cuts[0] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(ConfigFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: sel
        });
        IDiamondCut(address(diamond)).diamondCut(cuts, address(0), "");
        address[] memory quotes = new address[](2);
        (quotes[0], quotes[1]) = (a, b);
        ConfigFacet(address(diamond)).setPaaAssets(quotes);
    }

    function testCheckLiquidityRevertsZeroAddress() public {
        vm.expectRevert(IVaipakamErrors.InvalidAsset.selector);
        OracleFacet(address(diamond)).checkLiquidity(address(0));
    }

    /// @dev A lookup that fails is a price that can't be used now, never "no
    ///      source": the read refuses and names the asset.
    function testCheckLiquidityRefusesWhenRegistryReverts() public {
        vm.mockCallRevert(
            mockRegistry,
            abi.encodeWithSignature("getFeed(address,address)", mockAsset, mockDenom),
            "FeedNotFound"
        );
        _assertDistrusted(mockAsset, mockAsset);
    }

    function testCheckLiquidityReturnsIlliquidWhenFeedAddressZero() public {
        _mockRegistryFeed(mockAsset, address(0));
        LibVaipakam.LiquidityStatus status = OracleFacet(address(diamond)).checkLiquidity(mockAsset);
        assertEq(uint8(status), uint8(LibVaipakam.LiquidityStatus.Illiquid));
    }

    function testCheckLiquidityRefusesOnStalePriceData() public {
        _mockRegistryFeed(mockAsset, mockFeed);

        // Past the 25h stable ceiling — even $1 must be rejected as stale.
        vm.warp(PriceGuard(LibTestPriceGuard.guardOf(address(diamond))).STABLE_STALENESS() + 10 hours);
        uint80 roundId = 1;
        uint256 staleAt = block.timestamp - (PriceGuard(LibTestPriceGuard.guardOf(address(diamond))).STABLE_STALENESS() + 1);
        vm.mockCall(
            mockFeed,
            abi.encodeWithSignature("latestRoundData()"),
            abi.encode(roundId, int256(1e8), staleAt, staleAt, roundId)
        );

        _assertDistrusted(mockAsset, mockAsset);
    }

    function testCheckLiquidityRefusesOnNegativePrice() public {
        _mockRegistryFeed(mockAsset, mockFeed);
        uint80 roundId = 1;
        vm.mockCall(
            mockFeed,
            abi.encodeWithSignature("latestRoundData()"),
            abi.encode(roundId, int256(-1), block.timestamp, block.timestamp, roundId)
        );
        _assertDistrusted(mockAsset, mockAsset);
    }

    function testCheckLiquidityRefusesWhenLatestRoundDataReverts() public {
        _mockRegistryFeed(mockAsset, mockFeed);
        vm.mockCallRevert(mockFeed, abi.encodeWithSignature("latestRoundData()"), "feed broken");
        _assertDistrusted(mockAsset, mockAsset);
    }

    function testCheckLiquidityRefusesWhenDecimalsReverts() public {
        _mockRegistryFeed(mockAsset, mockFeed);
        uint80 roundId = 1;
        vm.mockCall(
            mockFeed,
            abi.encodeWithSignature("latestRoundData()"),
            abi.encode(roundId, int256(1e8), block.timestamp, block.timestamp, roundId)
        );
        vm.mockCallRevert(mockFeed, abi.encodeWithSignature("decimals()"), "no decimals");
        _assertDistrusted(mockAsset, mockAsset);
    }

    function testCheckLiquidityReturnsIlliquidWhenPoolNotInitialized() public {
        _mockRegistryFeed(mockAsset, mockFeed);
        _mockFeedFull(mockFeed, int256(1e8), 8);

        address pool = _computePoolAddress(mockAsset, mockWeth);
        vm.mockCall(
            pool,
            abi.encodeWithSignature("slot0()"),
            abi.encode(uint160(0), int24(0), uint16(0), uint16(0), uint16(0), uint8(0), false)
        );

        LibVaipakam.LiquidityStatus status = OracleFacet(address(diamond)).checkLiquidity(mockAsset);
        assertEq(uint8(status), uint8(LibVaipakam.LiquidityStatus.Illiquid));
    }

    function testCheckLiquidityReturnsIlliquidWhenPoolStaticCallFails() public {
        _mockRegistryFeed(mockAsset, mockFeed);
        _mockFeedFull(mockFeed, int256(1e8), 8);
        address pool = _computePoolAddress(mockAsset, mockWeth);
        vm.mockCallRevert(pool, abi.encodeWithSignature("slot0()"), abi.encode("revert"));
        LibVaipakam.LiquidityStatus status = OracleFacet(address(diamond)).checkLiquidity(mockAsset);
        assertEq(uint8(status), uint8(LibVaipakam.LiquidityStatus.Illiquid));
    }

    function testCheckLiquidityReturnsIlliquidWhenLiquidityCallFails() public {
        _mockRegistryFeed(mockAsset, mockFeed);
        _mockFeedFull(mockFeed, int256(1e8), 8);
        address pool = _computePoolAddress(mockAsset, mockWeth);
        vm.mockCall(
            pool,
            abi.encodeWithSignature("slot0()"),
            abi.encode(uint160(1e18), int24(0), uint16(0), uint16(0), uint16(0), uint8(0), false)
        );
        vm.mockCallRevert(pool, abi.encodeWithSignature("liquidity()"), abi.encode("revert"));
        LibVaipakam.LiquidityStatus status = OracleFacet(address(diamond)).checkLiquidity(mockAsset);
        assertEq(uint8(status), uint8(LibVaipakam.LiquidityStatus.Illiquid));
    }

    function testCheckLiquidityReturnsIlliquidWhenInsufficientLiquidity() public {
        _mockRegistryFeed(mockAsset, mockFeed);
        _mockFeedFull(mockFeed, int256(1e8), 8);
        // Trivially tiny WETH-leg depth: with sqrtPriceX96 = 2^96 the
        // WETH-leg virtual reserve == liquidity, and liquidity = 1 makes
        // the USD depth integer-divide to 0 — far below MIN_LIQUIDITY_PAD
        // (1_000_000 * 1e6 = 1e12). See the Liquid test for the metric.
        _mockLiquidPool(mockAsset, 1);
        LibVaipakam.LiquidityStatus status = OracleFacet(address(diamond)).checkLiquidity(mockAsset);
        assertEq(uint8(status), uint8(LibVaipakam.LiquidityStatus.Illiquid));
    }

    function testCheckLiquidityReturnsLiquidWhenAllConditionsMet() public {
        _mockRegistryFeed(mockAsset, mockFeed);
        // Asset feed-priced to match WETH ($2000): post-§4.4-step-3
        // `_checkLiquidity` runs a slippage simulation that includes a
        // value-balance guard requiring the pool's spot to match the
        // Chainlink-feed-implied spot. Mock pool has sqrtPriceX96 =
        // 2^96 ⇒ asset:WETH = 1:1 in token units. The value-balance
        // guard accepts that only when both legs price equally — so
        // both legs at $2000 lets the pool through.
        _mockFeedFull(mockFeed, int256(2000e8), 8);
        // With sqrtPriceX96 = 2^96 the WETH-leg virtual reserve == liquidity.
        // The new check runs a $5k slippage simulation: at this depth
        // the floor-size swap is a tiny fraction of the virtual reserve,
        // so slippage stays well under 2% — passes.
        _mockLiquidPool(mockAsset, uint128(1e21));
        LibVaipakam.LiquidityStatus status = OracleFacet(address(diamond)).checkLiquidity(mockAsset);
        assertEq(uint8(status), uint8(LibVaipakam.LiquidityStatus.Liquid));
    }

    /// @dev WETH is a first-class asset: no asset/WETH pool hop, liquidity
    ///      status depends solely on ETH/USD feed freshness.
    function testCheckLiquidityLiquidForWeth() public view {
        LibVaipakam.LiquidityStatus status = OracleFacet(address(diamond)).checkLiquidity(mockWeth);
        assertEq(uint8(status), uint8(LibVaipakam.LiquidityStatus.Liquid));
    }

    /// @dev If the ETH/USD feed itself is stale, WETH's price is distrusted.
    function testCheckLiquidityRefusesForWethWhenEthFeedStale() public {
        vm.warp(PriceGuard(LibTestPriceGuard.guardOf(address(diamond))).STABLE_STALENESS() + 10 hours);
        uint80 roundId = 1;
        uint256 staleAt = block.timestamp - (PriceGuard(LibTestPriceGuard.guardOf(address(diamond))).STABLE_STALENESS() + 1);
        vm.mockCall(
            mockEthUsdFeed,
            abi.encodeWithSignature("latestRoundData()"),
            abi.encode(roundId, int256(2000e8), staleAt, staleAt, roundId)
        );
        _assertDistrusted(mockWeth, mockWeth);
    }

    // ─── calculateLTV ─────────────────────────────────────────────────────────

    /// #2403 — zero collateral is refused, as the loan-level path refuses
    /// it, rather than answered with an LTV of 0 that reads as "no risk".
    function testCalculateLTVZeroCollateralReverts() public {
        vm.expectRevert(OracleFacet.ZeroCollateral.selector);
        OracleFacet(address(diamond)).calculateLTV(mockAsset, 1000 ether, mockAsset2, 0);
    }

    /// #2418 r2 / #2419 — a borrow too small to register at the 1e18 scale
    /// still counts: its value rounds UP, so it never reads as 0. One base
    /// unit of a 1-decimal token at 9e-18 per whole token (9e-19) is valued at
    /// 1e-18, against one unit of a 0-decimal token at 1e-18 — 10000 bps, the
    /// figure the loan-level path would report, never 0.
    function testCalculateLTVTinyLegsNeverReadZero() public {
        address b1 = address(new ERC20Mock("B1", "B1", 1));
        address c0 = address(new ERC20Mock("C0", "C0", 0));
        _mockRegistryFeed(b1, mockFeed);
        _mockRegistryFeed(c0, mockFeed2);
        _mockFeedFull(mockFeed, int256(9), 18);
        _mockFeedFull(mockFeed2, int256(1), 18);
        assertEq(OracleFacet(address(diamond)).calculateLTV(b1, 1, c0, 1), 10000);
        // A collateral leg rounds DOWN: 81 units of C0 (8.1e-17) against 100
        // units of B1 (9e-17, exact at the 1e18 scale) is 0.9 — 9000 bps.
        assertEq(OracleFacet(address(diamond)).calculateLTV(c0, 81, b1, 100), 9000);
    }

    /// #2418 r3 — when the borrowed scale is the larger, a quotient that is
    /// huge BEFORE the decimal division still returns the representable
    /// result. #2419 caps token decimals at 36 (above that a token is refused
    /// as unreadable): 2e74 base units of a 36-decimal token (2e38 whole)
    /// against one whole 0-decimal token, both at 1 with 0-decimal feeds, is
    /// 2e42 bps — and 2e74 · 1e4 would overflow before the division.
    function testCalculateLTVLargeBorrowedScaleDoesNotOverflowEarly() public {
        address b36 = address(new ERC20Mock("B36", "B36", 36));
        address c0 = address(new ERC20Mock("C0", "C0", 0));
        _mockRegistryFeed(b36, mockFeed);
        _mockRegistryFeed(c0, mockFeed2);
        _mockFeedFull(mockFeed, int256(1), 0);
        _mockFeedFull(mockFeed2, int256(1), 0);
        assertEq(OracleFacet(address(diamond)).calculateLTV(b36, 2e74, c0, 1), 2e42);
    }

    /// #2418 r3 / #2419 — a leg at a 77-decimal scale (a 36-decimal token, the
    /// #2419 cap, on a 41-decimal feed answering 1) against a 0-decimal
    /// collateral on a 0-decimal feed answering 1: 2e73 base units against 1
    /// is 2 bps.
    function testCalculateLTVWidestBorrowedGapIsExact() public {
        address b36 = address(new ERC20Mock("B36", "B36", 36));
        address c0 = address(new ERC20Mock("C0", "C0", 0));
        _mockRegistryFeed(b36, mockFeed);
        _mockRegistryFeed(c0, mockFeed2);
        _mockFeedFull(mockFeed, int256(1), 41);
        _mockFeedFull(mockFeed2, int256(1), 0);
        assertEq(OracleFacet(address(diamond)).calculateLTV(b36, 2e73, c0, 1), 2);
    }

    /// #2418 r3 / #2419 — a wide gap between the legs' decimal scales is
    /// valued, not refused: each leg is reduced to the 1e18 scale on its own,
    /// so a collateral scale of 74 (a 36-decimal token on a 38-decimal feed)
    /// against a scale of 0 is an ordinary ratio. A 74-decimal TOKEN is
    /// refused, as unreadable: #2419 caps token decimals at 36.
    function testCalculateLTVValuesAWideScaleGap() public {
        address b0 = address(new ERC20Mock("B0", "B0", 0));
        address c36 = address(new ERC20Mock("C36", "C36", 36));
        _mockRegistryFeed(b0, mockFeed);
        _mockRegistryFeed(c36, mockFeed2);
        _mockFeedFull(mockFeed, int256(1), 0);
        _mockFeedFull(mockFeed2, int256(1), 38);
        assertEq(OracleFacet(address(diamond)).calculateLTV(b0, 1, c36, 1e74), 10000);

        address c74 = address(new ERC20Mock("C74", "C74", 74));
        _mockRegistryFeed(c74, mockFeed2);
        _mockFeedFull(mockFeed2, int256(1), 0);
        vm.expectRevert(abi.encodeWithSelector(LibNumeraireValue.TokenDecimalsUnreadable.selector, c74));
        OracleFacet(address(diamond)).calculateLTV(b0, 1, c74, 1e74);
    }

    /// #2419 — no intermediate product overflows while both values fit: equal
    /// 18-decimal legs of 1e70 base units at a 1e8 price (8-decimal feed),
    /// whose raw amount × price products exceed 256 bits, are 10000 bps.
    function testCalculateLTVHugeLegsDoNotOverflow() public {
        _mockRegistryFeed(mockAsset, mockFeed);
        _mockRegistryFeed(mockAsset2, mockFeed2);
        _mockFeedFull(mockFeed, int256(1e8), 8);
        _mockFeedFull(mockFeed2, int256(1e8), 8);
        assertEq(OracleFacet(address(diamond)).calculateLTV(mockAsset, 1e70, mockAsset2, 1e70), 10000);
        // The other order of magnitude on each side still resolves.
        assertEq(OracleFacet(address(diamond)).calculateLTV(mockAsset, 1e70, mockAsset2, 2e70), 5000);
    }

    /// #2419 — the stated limit: a leg whose value does not fit in 256 bits
    /// at the 1e18 scale (here the maximal amount of a 1-decimal token at a
    /// price of 1) reverts, on either side, as the loan-level path does.
    function testCalculateLTVLegValueBeyond256BitsReverts() public {
        address b1 = address(new ERC20Mock("B1", "B1", 1));
        address c0 = address(new ERC20Mock("C0", "C0", 0));
        _mockRegistryFeed(b1, mockFeed);
        _mockRegistryFeed(c0, mockFeed2);
        _mockFeedFull(mockFeed, int256(1), 0);
        _mockFeedFull(mockFeed2, int256(1), 0);
        vm.expectRevert(stdError.arithmeticError);
        OracleFacet(address(diamond)).calculateLTV(b1, type(uint256).max, c0, 1000);
        vm.expectRevert(stdError.arithmeticError);
        OracleFacet(address(diamond)).calculateLTV(c0, 1000, b1, type(uint256).max);
    }

    /// #2418 r4 — a price that resolves to zero (a composed price can floor to
    /// zero from positive feeds) is refused by name on either side, never read
    /// as LTV 0 ("no risk") or as zero collateral.
    function testCalculateLTVRefusesAZeroPrice() public {
        _mockRegistryFeed(mockAsset2, mockFeed2);
        _mockFeedFull(mockFeed2, int256(1e8), 8);
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(OracleFacet.getAssetPrice.selector, mockAsset),
            abi.encode(uint256(0), uint8(8))
        );
        vm.expectRevert(abi.encodeWithSelector(OracleFacet.ZeroPrice.selector, mockAsset));
        OracleFacet(address(diamond)).calculateLTV(mockAsset, 1 ether, mockAsset2, 1 ether);

        vm.expectRevert(abi.encodeWithSelector(OracleFacet.ZeroPrice.selector, mockAsset));
        OracleFacet(address(diamond)).calculateLTV(mockAsset2, 1 ether, mockAsset, 1 ether);
    }

    /// #2418 r2 — large amounts with high-decimal feeds and tokens do not
    /// overflow the one-step ratio: 1e9 whole 18-decimal tokens priced with an
    /// 18-decimal feed on both sides.
    function testCalculateLTVLargeAmountsDoNotOverflow() public {
        _mockRegistryFeed(mockAsset, mockFeed);
        _mockRegistryFeed(mockAsset2, mockFeed2);
        _mockFeedFull(mockFeed, int256(1000e18), 18);
        _mockFeedFull(mockFeed2, int256(2000e18), 18);
        uint256 ltv = OracleFacet(address(diamond)).calculateLTV(mockAsset, 1e9 ether, mockAsset2, 1e9 ether);
        assertEq(ltv, 5000);
    }

    /// #2418 r1 — a borrow worth less than one whole numeraire unit keeps its
    /// precision: $0.50 against $1 of collateral is 5000 bps, never a
    /// truncated "0 — no risk".
    function testCalculateLTVSubUnitBorrowKeepsPrecision() public {
        _mockRegistryFeed(mockAsset, mockFeed);
        _mockRegistryFeed(mockAsset2, mockFeed2);
        _mockFeedFull(mockFeed, int256(1e8), 8);  // borrowed: $1
        _mockFeedFull(mockFeed2, int256(1e8), 8); // collateral: $1
        uint256 ltv = OracleFacet(address(diamond)).calculateLTV(mockAsset, 0.5 ether, mockAsset2, 1 ether);
        assertEq(ltv, 5000);
    }

    /// #2403 — each leg is scaled by its OWN token decimals. A 6-decimal
    /// borrowed token against an 18-decimal collateral gives the same LTV as
    /// the equal-decimals case for the same dollar amounts; dividing by the
    /// feed decimals alone made this ~0 (off by 10**12).
    function testCalculateLTVMixedTokenDecimals() public {
        address usd6 = address(new ERC20Mock("USD6", "USD6", 6));
        _mockRegistryFeed(usd6, mockFeed);
        _mockRegistryFeed(mockAsset2, mockFeed2);
        _mockFeedFull(mockFeed, int256(1e8), 8);   // borrowed: $1, 6 decimals
        _mockFeedFull(mockFeed2, int256(2e8), 8);  // collateral: $2, 18 decimals

        uint256 ltv = OracleFacet(address(diamond)).calculateLTV(usd6, 1000e6, mockAsset2, 1800 ether);
        assertEq(ltv, 2778);

        // And the other way round: 18-decimal borrowed, 6-decimal collateral.
        address coll6 = address(new ERC20Mock("COL6", "COL6", 6));
        _mockRegistryFeed(mockAsset, mockFeed);
        _mockRegistryFeed(coll6, mockFeed2);
        ltv = OracleFacet(address(diamond)).calculateLTV(mockAsset, 1000 ether, coll6, 1800e6);
        assertEq(ltv, 2778);
    }

    function testCalculateLTVRevertsNoPriceFeedForBorrowed() public {
        _mockRegistryFeed(mockAsset, address(0));
        vm.expectRevert(OracleFacet.NoPriceFeed.selector);
        OracleFacet(address(diamond)).calculateLTV(mockAsset, 1000 ether, mockAsset2, 1000 ether);
    }

    function testCalculateLTVRevertsNoPriceFeedForCollateral() public {
        _mockRegistryFeed(mockAsset, mockFeed);
        _mockFeedFull(mockFeed, int256(1e8), 8);
        _mockRegistryFeed(mockAsset2, address(0));
        vm.expectRevert(OracleFacet.NoPriceFeed.selector);
        OracleFacet(address(diamond)).calculateLTV(mockAsset, 1000 ether, mockAsset2, 1000 ether);
    }

    function testCalculateLTVBothLiquidSuccess() public {
        _mockRegistryFeed(mockAsset, mockFeed);
        _mockRegistryFeed(mockAsset2, mockFeed2);
        _mockFeedFull(mockFeed,  int256(1e8), 8);   // borrowed: $1
        _mockFeedFull(mockFeed2, int256(2e8), 8);   // collateral: $2

        // LTV = (1000 * 1e18) / (1800 * 2) * 10000 = (1000 / 3600) * 10000 = 2777.8, rounded up
        uint256 ltv = OracleFacet(address(diamond)).calculateLTV(mockAsset, 1000 ether, mockAsset2, 1800 ether);
        assertEq(ltv, 2778);
    }

    function testCalculateLTVReverts_StalePriceData_Borrowed() public {
        _mockRegistryFeed(mockAsset, mockFeed);
        uint80 roundId = 1;
        vm.mockCall(
            mockFeed,
            abi.encodeWithSignature("latestRoundData()"),
            abi.encode(roundId, int256(0), block.timestamp, block.timestamp, roundId)
        );
        vm.expectRevert(OracleFacet.StalePriceData.selector);
        OracleFacet(address(diamond)).calculateLTV(mockAsset, 1000 ether, mockAsset2, 1000 ether);
    }

    function testCalculateLTVReverts_StalePriceData_Collateral() public {
        _mockRegistryFeed(mockAsset, mockFeed);
        _mockRegistryFeed(mockAsset2, mockFeed2);
        _mockFeedFull(mockFeed, int256(1e8), 8);
        uint80 roundId = 1;
        vm.mockCall(
            mockFeed2,
            abi.encodeWithSignature("latestRoundData()"),
            abi.encode(roundId, int256(-1), block.timestamp, block.timestamp, roundId)
        );
        vm.expectRevert(OracleFacet.StalePriceData.selector);
        OracleFacet(address(diamond)).calculateLTV(mockAsset, 1000 ether, mockAsset2, 1000 ether);
    }

    function testCalculateLTVRevertsWhenRegistryReverts() public {
        vm.mockCallRevert(
            mockRegistry,
            abi.encodeWithSignature("getFeed(address,address)", mockAsset, mockDenom),
            "FeedNotFound"
        );
        vm.expectRevert(abi.encodeWithSelector(PriceGuardState.PrimaryReadFailed.selector, mockRegistry));
        OracleFacet(address(diamond)).calculateLTV(mockAsset, 1000 ether, mockAsset2, 1000 ether);
    }

    // ─── getAssetPrice ────────────────────────────────────────────────────────

    function testGetAssetPriceSuccess() public {
        _mockRegistryFeed(mockAsset, mockFeed);
        _mockFeedFull(mockFeed, int256(2000e8), 8);

        (uint256 price, uint8 decimals) = OracleFacet(address(diamond)).getAssetPrice(mockAsset);
        assertEq(price, 2000e8);
        assertEq(decimals, 8);
    }

    function testGetAssetPriceForWethUsesEthUsdFeedDirectly() public view {
        // Set-up already mocks ethNumeraireFeed @ $2000 / 8 decimals.
        (uint256 price, uint8 decimals) = OracleFacet(address(diamond)).getAssetPrice(mockWeth);
        assertEq(price, 2000e8);
        assertEq(decimals, 8);
    }

    // ─── #2419 — a composed price keeps the finer feed's precision ───────────

    /// @dev The 1e18 numeraire value of `amount` base units, by the rule
    ///      `NumeraireValueFacet.getNumeraireValue` applies to the price read.
    function _valueOf(address asset, uint256 amount) internal view returns (uint256) {
        (uint256 price, uint8 dec) = OracleFacet(address(diamond)).getAssetPrice(asset);
        return LibNumeraireValue.toValue(amount, price, dec, 18, false);
    }

    /// @dev Route `asset` to the asset/ETH × ETH/USD fallback: no direct
    ///      asset/USD feed, an asset/ETH feed at `ethFeedPrice` / `ethFeedDec`,
    ///      and ETH/USD at `ethUsdPrice` / `ethUsdDec`.
    function _routeViaEth(
        int256 ethFeedPrice,
        uint8 ethFeedDec,
        int256 ethUsdPrice,
        uint8 ethUsdDec
    ) internal {
        _routeAssetViaEth(mockAsset, "assetEthFeed", ethFeedPrice, ethFeedDec, ethUsdPrice, ethUsdDec);
    }

    /// @dev {_routeViaEth} for any `asset`, its asset/ETH feed at the
    ///      address `makeAddr(feedName)`.
    function _routeAssetViaEth(
        address asset,
        string memory feedName,
        int256 ethFeedPrice,
        uint8 ethFeedDec,
        int256 ethUsdPrice,
        uint8 ethUsdDec
    ) internal {
        address ethDenom = makeAddr("ethDenom");
        address assetEthFeed = makeAddr(feedName);
        _mockRegistryFeed(asset, address(0));
        vm.mockCall(
            mockRegistry,
            abi.encodeWithSignature("getFeed(address,address)", asset, ethDenom),
            abi.encode(assetEthFeed)
        );
        _mockFeedFull(assetEthFeed, ethFeedPrice, ethFeedDec);
        _mockFeedFull(mockEthUsdFeed, ethUsdPrice, ethUsdDec);
    }

    /// An 18-decimal asset/ETH feed composed with an 8-decimal ETH/USD feed
    /// reports at 18 decimals.
    function testEthPivotPriceKeepsTheAssetFeedPrecision() public {
        _routeViaEth(int256(0.5e18), 18, int256(2000e8), 8);
        (uint256 price, uint8 decimals) = OracleFacet(address(diamond)).getAssetPrice(mockAsset);
        assertEq(decimals, 18, "finer scale");
        assertEq(price, 1000e18, "0.5 ETH at $2,000");
    }

    /// A price far below one 8-decimal unit keeps its digits: 5e-12 ETH at
    /// $2,000 is $1e-8, which the 18-decimal composition carries in full.
    function testEthPivotCheapAssetKeepsItsDigits() public {
        _routeViaEth(int256(5e6), 18, int256(2000e8), 8);
        (uint256 price, uint8 decimals) = OracleFacet(address(diamond)).getAssetPrice(mockAsset);
        assertEq(decimals, 18);
        assertEq(price, 1e10, "$1e-8 at 18 decimals");
    }

    /// Either leg may be the finer one: an 8-decimal asset/ETH feed with an
    /// 18-decimal ETH/USD feed reports at 18, and two 8-decimal feeds at 8.
    function testEthPivotScaleIsTheFinerOfTheTwoFeeds() public {
        _routeViaEth(int256(0.5e8), 8, int256(2000e18), 18);
        (uint256 price, uint8 decimals) = OracleFacet(address(diamond)).getAssetPrice(mockAsset);
        assertEq(decimals, 18);
        assertEq(price, 1000e18);

        _routeViaEth(int256(0.5e8), 8, int256(2000e8), 8);
        (price, decimals) = OracleFacet(address(diamond)).getAssetPrice(mockAsset);
        assertEq(decimals, 8);
        assertEq(price, 1000e8);
    }

    /// The value the risk path reads from a composed price is the same
    /// whichever scale the composition reports: $1,000 per token, 3 tokens.
    function testEthPivotValueIsScaleIndependent() public {
        _routeViaEth(int256(0.5e18), 18, int256(2000e8), 8);
        uint256 at18 = _valueOf(mockAsset, 3e18);
        _routeViaEth(int256(0.5e8), 8, int256(2000e8), 8);
        uint256 at8 = _valueOf(mockAsset, 3e18);
        assertEq(at18, 3000e18, "18-decimal composition");
        assertEq(at8, 3000e18, "8-decimal composition");
    }

    /// The settlement conversions hold when BOTH loan assets are priced
    /// through the ETH pivot at 18 decimals: collateral and principal at
    /// $1,000 each, 1,000 tokens converted either way, sized for a sale at a
    /// 5% cap, all at ordinary loan sizes and with the exact answer.
    function testEthPivotBothLegsSettlementConversionsHold() public {
        _routeAssetViaEth(mockAsset, "assetEthFeed", int256(0.5e18), 18, int256(2000e8), 8);
        _routeAssetViaEth(mockAsset2, "asset2EthFeed", int256(0.5e18), 18, int256(2000e8), 8);
        (, uint8 colDec) = OracleFacet(address(diamond)).getAssetPrice(mockAsset);
        (, uint8 prinDec) = OracleFacet(address(diamond)).getAssetPrice(mockAsset2);
        assertEq(colDec, 18, "collateral composed at 18");
        assertEq(prinDec, 18, "principal composed at 18");

        LibFallback.Rate memory r = LibFallback.oracleRate(address(diamond), mockAsset, mockAsset2);
        assertEq(LibFallback.toPrincipal(r, 1000e18), 1000e18, "collateral -> principal");
        assertEq(LibFallback.toCollateral(r, 1000e18, Math.Rounding.Ceil), 1000e18, "principal -> collateral");
        assertEq(
            LibFallback.expectedSwapOutput(address(diamond), mockAsset, mockAsset2, 1000e18),
            1000e18,
            "expected swap output"
        );
        // 950 principal at a 5% cap needs exactly 1,000 collateral, sized at
        // the same rate (`sizeSale` reads it from the Diamond it runs in).
        (bool covers, uint256 sell, uint256 floor) = LibSaleSizing.sizeSaleAtRate(r, 950e18, 2000e18, 500);
        assertTrue(covers, "sale sized");
        assertEq(sell, 1000e18, "least covering sale");
        assertEq(floor, 950e18, "its slippage floor");
    }

    function testGetAssetPriceRevertsNoPriceFeed() public {
        _mockRegistryFeed(mockAsset, address(0));
        vm.expectRevert(OracleFacet.NoPriceFeed.selector);
        OracleFacet(address(diamond)).getAssetPrice(mockAsset);
    }

    function testGetAssetPriceRevertsWhenRegistryReverts() public {
        vm.mockCallRevert(
            mockRegistry,
            abi.encodeWithSignature("getFeed(address,address)", mockAsset, mockDenom),
            "FeedNotFound"
        );
        vm.expectRevert(abi.encodeWithSelector(PriceGuardState.PrimaryReadFailed.selector, mockRegistry));
        OracleFacet(address(diamond)).getAssetPrice(mockAsset);
    }

    function testGetAssetPriceReverts_StalePriceData_ZeroPrice() public {
        _mockRegistryFeed(mockAsset, mockFeed);
        uint80 roundId = 1;
        vm.mockCall(
            mockFeed,
            abi.encodeWithSignature("latestRoundData()"),
            abi.encode(roundId, int256(0), block.timestamp, block.timestamp, roundId)
        );
        vm.expectRevert(OracleFacet.StalePriceData.selector);
        OracleFacet(address(diamond)).getAssetPrice(mockAsset);
    }

    function testGetAssetPriceReverts_StalePriceData_ZeroUpdatedAt() public {
        _mockRegistryFeed(mockAsset, mockFeed);
        uint80 roundId = 1;
        vm.mockCall(
            mockFeed,
            abi.encodeWithSignature("latestRoundData()"),
            abi.encode(roundId, int256(1e8), block.timestamp, uint256(0), roundId)
        );
        vm.expectRevert(OracleFacet.StalePriceData.selector);
        OracleFacet(address(diamond)).getAssetPrice(mockAsset);
    }

    function testGetAssetPriceReverts_StalePriceData_TooOld() public {
        _mockRegistryFeed(mockAsset, mockFeed);
        vm.warp(PriceGuard(LibTestPriceGuard.guardOf(address(diamond))).STABLE_STALENESS() + 10 hours);
        uint80 roundId = 1;
        uint256 staleAt = block.timestamp - (PriceGuard(LibTestPriceGuard.guardOf(address(diamond))).STABLE_STALENESS() + 1);
        vm.mockCall(
            mockFeed,
            abi.encodeWithSignature("latestRoundData()"),
            abi.encode(roundId, int256(1e8), staleAt, staleAt, roundId)
        );
        vm.expectRevert(OracleFacet.StalePriceData.selector);
        OracleFacet(address(diamond)).getAssetPrice(mockAsset);
    }

    function testGetAssetPriceReverts_RoundMismatch() public {
        _mockRegistryFeed(mockAsset, mockFeed);
        uint80 roundId = 1;
        uint80 answeredInRound = 2;
        vm.mockCall(
            mockFeed,
            abi.encodeWithSignature("latestRoundData()"),
            abi.encode(roundId, int256(1e8), block.timestamp, block.timestamp, answeredInRound)
        );
        vm.expectRevert(OracleFacet.StalePriceData.selector);
        OracleFacet(address(diamond)).getAssetPrice(mockAsset);
    }

    // ─── Additional branch coverage ───────────────────────────────────────────

    function testCheckLiquidityRefusesOnRoundMismatch() public {
        _mockRegistryFeed(mockAsset, mockFeed);
        uint80 roundId = 1;
        uint80 answeredInRound = 2;
        vm.mockCall(
            mockFeed,
            abi.encodeWithSignature("latestRoundData()"),
            abi.encode(roundId, int256(1e8), block.timestamp, block.timestamp, answeredInRound)
        );
        _assertDistrusted(mockAsset, mockAsset);
    }

    function testCheckLiquidityRefusesWhenUpdatedAtZero() public {
        _mockRegistryFeed(mockAsset, mockFeed);
        uint80 roundId = 1;
        vm.mockCall(
            mockFeed,
            abi.encodeWithSignature("latestRoundData()"),
            abi.encode(roundId, int256(1e8), block.timestamp, uint256(0), roundId)
        );
        _assertDistrusted(mockAsset, mockAsset);
    }

    function testCheckLiquidityInitializedPoolCovered() public {
        _mockRegistryFeed(mockAsset, mockFeed);
        // Asset feed-priced to match WETH ($2000) so the §4.4-step-3
        // value-balance guard accepts the 1:1 mock pool (see
        // {testCheckLiquidityReturnsLiquidWhenAllConditionsMet}).
        _mockFeedFull(mockFeed, int256(2000e8), 8);

        address pool = _computePoolAddress(mockAsset, mockWeth);
        (address t0, address t1) = mockAsset < mockWeth ? (mockAsset, mockWeth) : (mockWeth, mockAsset);
        vm.mockCall(
            mockFactory,
            abi.encodeWithSignature("getPool(address,address,uint24)", t0, t1, uint24(3000)),
            abi.encode(pool)
        );
        // Initialized pool (non-zero sqrtPriceX96) with sufficient depth.
        // sqrtPriceX96 = 2^96 ⇒ price 1.0; with the matched $2000:$2000
        // feeds the value-balance guard passes, and a $5k slippage swap
        // at liquidity = 1e21 stays well under the 2% floor — passes.
        vm.mockCall(
            pool,
            abi.encodeWithSignature("slot0()"),
            abi.encode(uint160(uint256(1) << 96), int24(0), uint16(0), uint16(0), uint16(0), uint8(0), false)
        );
        vm.mockCall(pool, abi.encodeWithSignature("liquidity()"), abi.encode(uint128(1e21)));
        MockV3PoolOracle.steady(pool, int24(0), uint128(1e21));

        LibVaipakam.LiquidityStatus status = OracleFacet(address(diamond)).checkLiquidity(mockAsset);
        assertEq(uint8(status), uint8(LibVaipakam.LiquidityStatus.Liquid));
    }

    // ─── checkLiquidityOnActiveNetwork ────────────────────────────────────────

    function testCheckLiquidityOnActiveNetworkRevertsZeroAddress() public {
        vm.expectRevert(IVaipakamErrors.InvalidAsset.selector);
        OracleFacet(address(diamond)).checkLiquidityOnActiveNetwork(address(0));
    }

    function testCheckLiquidityOnActiveNetworkLiquid() public {
        _mockRegistryFeed(mockAsset, mockFeed);
        // Asset price-matched to WETH for the §4.4-step-3 value-balance
        // guard — see {testCheckLiquidityReturnsLiquidWhenAllConditionsMet}.
        _mockFeedFull(mockFeed, int256(2000e8), 8);
        _mockLiquidPool(mockAsset, uint128(1e21));
        LibVaipakam.LiquidityStatus status =
            OracleFacet(address(diamond)).checkLiquidityOnActiveNetwork(mockAsset);
        assertEq(uint8(status), uint8(LibVaipakam.LiquidityStatus.Liquid));
    }

    function testCheckLiquidityOnActiveNetworkIlliquid() public {
        _mockRegistryFeed(mockAsset, address(0));
        LibVaipakam.LiquidityStatus status =
            OracleFacet(address(diamond)).checkLiquidityOnActiveNetwork(mockAsset);
        assertEq(uint8(status), uint8(LibVaipakam.LiquidityStatus.Illiquid));
    }

    // ─── Liquidity dual-check ────────────────────────────────────────────────

    /// @dev checkLiquidity requires BOTH a Chainlink feed AND sufficient DEX
    ///      depth. Either missing → Illiquid.
    function testCheckLiquidityRequiresBothChainlinkAndDex() public {
        // (a) Valid feed, zero DEX depth → Illiquid.
        _mockRegistryFeed(mockAsset, mockFeed);
        _mockFeedFull(mockFeed, int256(1e8), 8);
        _mockLiquidPool(mockAsset, uint128(0));

        LibVaipakam.LiquidityStatus s1 =
            OracleFacet(address(diamond)).checkLiquidity(mockAsset);
        assertEq(
            uint8(s1),
            uint8(LibVaipakam.LiquidityStatus.Illiquid),
            "Illiquid when Chainlink ok but DEX depth is zero"
        );

        vm.clearMockedCalls();
        // clearMockedCalls wipes the default ethNumeraireFeed mock too — restore it.
        _mockFeedFull(mockEthUsdFeed, int256(2000e8), 8);

        // (b) No feed, plenty of DEX depth → still Illiquid.
        _mockRegistryFeed(mockAsset, address(0));
        LibVaipakam.LiquidityStatus s2 =
            OracleFacet(address(diamond)).checkLiquidity(mockAsset);
        assertEq(
            uint8(s2),
            uint8(LibVaipakam.LiquidityStatus.Illiquid),
            "Illiquid when Chainlink absent regardless of DEX depth"
        );
    }
}
