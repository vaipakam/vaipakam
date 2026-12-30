// test/OracleLiquidityORTest.t.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {MockV3PoolOracle} from "./helpers/MockV3PoolOracle.sol";
import {Test} from "forge-std/Test.sol";
import {VaipakamDiamond} from "../src/VaipakamDiamond.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {OracleAdminFacet} from "../src/facets/OracleAdminFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {DiamondCutFacet} from "../src/facets/DiamondCutFacet.sol";
import {AccessControlFacet} from "../src/facets/AccessControlFacet.sol";
import {HelperTest} from "./HelperTest.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {ArtifactDeploy} from "../script/lib/ArtifactDeploy.sol";
import {LibTestPriceGuard} from "./helpers/LibTestPriceGuard.sol";
import {PriceGuardState} from "../src/oracle/PriceGuardState.sol";

/**
 * @title OracleLiquidityORTest
 * @notice Phase 7b.1 — exercises the 3-V3-clone OR-logic in
 *         {OracleFacet._checkLiquidity}.
 *
 * Test design:
 *   - Same diamond + facet setup pattern as OracleFacetTest.
 *   - Three mock V3 factory addresses are registered (UniV3,
 *     PancakeV3, SushiV3). Each is independently mockable via
 *     `vm.mockCall`. Pool addresses are deterministic per
 *     (factory, asset, fee) so the tests can assert which probe
 *     committed.
 *   - Coverage: each factory pass/fail combination, fee-tier
 *     iteration (0.05% / 0.25% / 1% in addition to 0.3%), and
 *     short-circuit semantics (the OR commits on the first pass
 *     and never queries the others).
 */
contract OracleLiquidityORTest is Test {
    VaipakamDiamond diamond;
    address owner;

    address mockAsset;
    address mockRegistry;
    address mockFeed;
    address mockWeth;
    address mockEthUsdFeed;
    address mockDenom;

    address mockUniFactory;
    address mockPancakeFactory;
    address mockSushiFactory;

    DiamondCutFacet cutFacet;
    OracleFacet oracleFacet;
    OracleAdminFacet oracleAdminFacet;
    AdminFacet adminFacet;
    AccessControlFacet accessControlFacet;
    HelperTest helperTest;

    // Sentinels used to mock `factory.getPool(...)` returns. address(0)
    // means "no pool"; non-zero means "pool exists at this slot".
    address constant POOL_NONE = address(0);

    // Mocks set the pool's `sqrtPriceX96 = 2^96` (price 1.0), so
    // `_v3DepthLiquid`'s WETH-leg virtual reserve == `liquidity`, and the
    // USD depth it compares to `MIN_LIQUIDITY_PAD (1_000_000 * 1e6 = 1e12)`
    // works out to `liquidity / 2.5e8` (with the mocked $2000 ETH price).
    // `type(uint128).max/4 ≈ 8.5e37` ⇒ depth ≈ 3.4e29 ≫ 1e12 (Liquid by
    // orders of magnitude); `1` integer-divides to 0 (far below the floor).
    uint128 constant LIQUIDITY_PASSING = type(uint128).max / 4;
    uint128 constant LIQUIDITY_FAILING = 1; // way below MIN_LIQUIDITY_PAD

    function setUp() public {
        owner = address(this);

        mockAsset       = address(new ERC20Mock("Asset", "AST", 18));
        mockRegistry    = makeAddr("registry");
        mockFeed        = makeAddr("feed");
        // #2419 — a real token, not a bare address: the classifier and the
        // route search read each asset's (and each quote's) `decimals()`,
        // and a codeless WETH reads as unreadable, so as Illiquid.
        mockWeth        = address(new ERC20Mock("Wrapped Ether", "WETH", 18));
        mockEthUsdFeed  = makeAddr("ethNumeraireFeed");
        mockDenom       = makeAddr("denom");

        mockUniFactory     = makeAddr("uniFactory");
        mockPancakeFactory = makeAddr("pancakeFactory");
        mockSushiFactory   = makeAddr("sushiFactory");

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

        vm.warp(7 days);

        // #3272 part 2 - the Diamond prices through a guard keyed by these
        // denominators, named by the registry it records.
        LibTestPriceGuard.installWith(address(diamond), owner, LibTestPriceGuard.identity(mockDenom, LibTestPriceGuard.ETH));
        LibTestPriceGuard.setAddress(address(diamond), PriceGuardState.Kind.FeedRegistry, mockRegistry);
        LibTestPriceGuard.setAddress(address(diamond), PriceGuardState.Kind.Weth, mockWeth);
        OracleAdminFacet(address(diamond)).setUniswapV3Factory(mockUniFactory);
        LibTestPriceGuard.setAddress(address(diamond), PriceGuardState.Kind.EthNumeraireFeed, mockEthUsdFeed);

        // Phase 7b.1 — register the two new V3-clone factories.
        AdminFacet(address(diamond)).setPancakeswapV3Factory(mockPancakeFactory);
        AdminFacet(address(diamond)).setSushiswapV3Factory(mockSushiFactory);

        // Default ETH/USD: $2000, 8 decimals, fresh.
        _mockFeedFull(mockEthUsdFeed, int256(2000e8), 8);
        // Default asset/USD feed wired so price-fresh check passes.
        // Price set to $2000 (matching WETH) so the §4.4-step-3 slippage
        // check's value-balance guard passes — the mock pool's
        // `sqrtPriceX96 = 2^96` says asset:WETH = 1:1 in token units,
        // which is consistent only when the asset's USD price equals
        // WETH's. The legacy depth-at-tick metric had no value-balance
        // guard so any asset price worked; the slippage check correctly
        // catches the mismatch and skips the pool unless prices align.
        // Tests asserting the OR-logic across venues (which venue
        // commits, fee-tier iteration, etc.) don't care about the
        // specific dollar value — they only care that "the pool passes"
        // is achievable, which requires matching prices.
        _mockRegistryFeed(mockAsset, mockFeed);
        _mockFeedFull(mockFeed, int256(2000e8), 8);

        // Default state: every factory returns "no pool" at every fee
        // tier. Tests opt-in to `_mockPool` for whichever (factory,
        // fee) combos they care about.
        _mockEmptyAtAllTiers(mockUniFactory);
        _mockEmptyAtAllTiers(mockPancakeFactory);
        _mockEmptyAtAllTiers(mockSushiFactory);
    }

    // ─── Helpers ─────────────────────────────────────────────────────

    function _mockFeedFull(address feed, int256 price, uint8 decimals) internal {
        uint80 roundId = 1;
        uint256 startedAt = block.timestamp;
        uint256 updatedAt = block.timestamp;
        uint80 answeredInRound = 1;
        vm.mockCall(
            feed,
            abi.encodeWithSignature("decimals()"),
            abi.encode(decimals)
        );
        vm.mockCall(
            feed,
            abi.encodeWithSignature("latestRoundData()"),
            abi.encode(roundId, price, startedAt, updatedAt, answeredInRound)
        );
    }

    function _mockRegistryFeed(address asset, address feed) internal {
        vm.mockCall(
            mockRegistry,
            abi.encodeWithSignature("getFeed(address,address)", asset, mockDenom),
            abi.encode(feed)
        );
    }

    /// @dev Deterministic mock pool address per (factory, asset, fee).
    function _poolAddr(address factory, address asset, uint24 fee) internal view returns (address) {
        (address t0, address t1) = asset < mockWeth ? (asset, mockWeth) : (mockWeth, asset);
        return address(uint160(uint256(keccak256(
            abi.encode("mockPool", factory, t0, t1, fee)
        ))));
    }

    /// @dev Wire `factory.getPool(asset, weth, fee)` to return a
    ///      pseudo-pool whose `slot0()` and `liquidity()` are mocked
    ///      to satisfy the depth probe. `liquidity == LIQUIDITY_FAILING`
    ///      simulates "pool exists but too thin"; `LIQUIDITY_PASSING`
    ///      crosses the MIN_LIQUIDITY_PAD floor.
    function _mockPool(
        address factory,
        address asset,
        uint24 fee,
        uint128 liquidity
    ) internal {
        address pool = _poolAddr(factory, asset, fee);
        (address t0, address t1) = asset < mockWeth ? (asset, mockWeth) : (mockWeth, asset);
        vm.mockCall(
            factory,
            abi.encodeWithSignature("getPool(address,address,uint24)", t0, t1, fee),
            abi.encode(pool)
        );
        // Need pool bytecode for `pool.code.length` check inside
        // `_v3DepthLiquid`. `vm.etch` plants bytecode so the address
        // looks like a real contract.
        vm.etch(pool, hex"6080");
        vm.mockCall(
            pool,
            abi.encodeWithSignature("slot0()"),
            // sqrtPriceX96 = 2^96 ⇒ price 1.0 ⇒ `_v3DepthLiquid`'s WETH-leg
            // virtual reserve equals `liquidity` exactly (regardless of the
            // asset-vs-WETH address ordering). See the LIQUIDITY_PASSING
            // / LIQUIDITY_FALLING constants for the resulting USD depths.
            abi.encode(uint160(uint256(1) << 96), int24(0), uint16(0), uint16(0), uint16(0), uint8(0), false)
        );
        vm.mockCall(pool, abi.encodeWithSignature("liquidity()"), abi.encode(liquidity));
        MockV3PoolOracle.steady(pool, int24(0), liquidity);
    }

    /// @dev Force `factory.getPool(...)` to return `address(0)` for
    ///      every fee tier the contract probes.
    function _mockEmptyAtAllTiers(address factory) internal {
        uint24[5] memory fees = [uint24(3000), uint24(500), uint24(2500), uint24(10000), uint24(100)];
        (address t0, address t1) = mockAsset < mockWeth ? (mockAsset, mockWeth) : (mockWeth, mockAsset);
        for (uint256 i = 0; i < fees.length; ++i) {
            vm.mockCall(
                factory,
                abi.encodeWithSignature("getPool(address,address,uint24)", t0, t1, fees[i]),
                abi.encode(address(0))
            );
        }
    }

    function _checkLiquidity() internal view returns (LibVaipakam.LiquidityStatus) {
        return OracleFacet(address(diamond)).checkLiquidity(mockAsset);
    }

    // ─── Tests ──────────────────────────────────────────────────────

    function testLiquidityViaUniV3Only() public {
        _mockPool(mockUniFactory, mockAsset, 3000, LIQUIDITY_PASSING);
        // PancakeV3 + SushiV3 stay empty (default setUp state).
        assertEq(uint256(_checkLiquidity()), uint256(LibVaipakam.LiquidityStatus.Liquid));
    }

    function testLiquidityViaPancakeV3Only() public {
        // UniV3 has no pool at any tier; PancakeV3 has its native 2500
        // tier registered.
        _mockPool(mockPancakeFactory, mockAsset, 2500, LIQUIDITY_PASSING);
        assertEq(uint256(_checkLiquidity()), uint256(LibVaipakam.LiquidityStatus.Liquid));
    }

    function testLiquidityViaSushiV3Only() public {
        _mockPool(mockSushiFactory, mockAsset, 3000, LIQUIDITY_PASSING);
        assertEq(uint256(_checkLiquidity()), uint256(LibVaipakam.LiquidityStatus.Liquid));
    }

    function testLiquidityAllVenuesPassUsesFirstWhichIsUniV3() public {
        // All three pools liquid; the OR commits on the first pass
        // (UniV3) and the contract returns Liquid without touching
        // the others. We can't directly observe which leg ran (no
        // event), but the tx succeeds and the result is Liquid.
        _mockPool(mockUniFactory,     mockAsset, 3000, LIQUIDITY_PASSING);
        _mockPool(mockPancakeFactory, mockAsset, 2500, LIQUIDITY_PASSING);
        _mockPool(mockSushiFactory,   mockAsset, 3000, LIQUIDITY_PASSING);
        assertEq(uint256(_checkLiquidity()), uint256(LibVaipakam.LiquidityStatus.Liquid));
    }

    function testLiquidityNoVenueWithDepthIsIlliquid() public view {
        // Default setUp has every factory returning address(0) for
        // every fee tier — equivalent to "no pool exists for this
        // asset on any registered V3 clone".
        assertEq(uint256(_checkLiquidity()), uint256(LibVaipakam.LiquidityStatus.Illiquid));
    }

    function testLiquidityUniV3ThinPoolFallsThroughToPancakeV3() public {
        // UniV3 has a pool but liquidity is below the floor → that
        // leg of the OR returns false. PancakeV3 has a deep pool
        // → that leg passes → asset classified Liquid. Critical
        // semantic: a partially-drained UniV3 pool no longer flips
        // the asset to Illiquid as long as another venue is healthy.
        _mockPool(mockUniFactory,     mockAsset, 3000, LIQUIDITY_FAILING);
        _mockPool(mockPancakeFactory, mockAsset, 2500, LIQUIDITY_PASSING);
        assertEq(uint256(_checkLiquidity()), uint256(LibVaipakam.LiquidityStatus.Liquid));
    }

    function testLiquidityAllThreeThinIsIlliquid() public {
        _mockPool(mockUniFactory,     mockAsset, 3000, LIQUIDITY_FAILING);
        _mockPool(mockPancakeFactory, mockAsset, 2500, LIQUIDITY_FAILING);
        _mockPool(mockSushiFactory,   mockAsset, 3000, LIQUIDITY_FAILING);
        assertEq(uint256(_checkLiquidity()), uint256(LibVaipakam.LiquidityStatus.Illiquid));
    }

    function testLiquidityPancakeV3FactoryUnregisteredCollapsesToOthers() public {
        // Operator hasn't set the PancakeV3 factory yet (zero
        // address). The OR-combine should transparently skip that
        // leg and still classify Liquid via UniV3.
        AdminFacet(address(diamond)).setPancakeswapV3Factory(address(0));
        _mockPool(mockUniFactory, mockAsset, 3000, LIQUIDITY_PASSING);
        assertEq(uint256(_checkLiquidity()), uint256(LibVaipakam.LiquidityStatus.Liquid));
    }

    function testLiquidityAllThreeFactoriesUnsetIsIlliquid() public {
        OracleAdminFacet(address(diamond)).setUniswapV3Factory(address(0));
        AdminFacet(address(diamond)).setPancakeswapV3Factory(address(0));
        AdminFacet(address(diamond)).setSushiswapV3Factory(address(0));
        // Even though pool mocks are wired, the contract never reaches
        // them because every factory short-circuits to false on a zero
        // address.
        _mockPool(mockUniFactory, mockAsset, 3000, LIQUIDITY_PASSING);
        assertEq(uint256(_checkLiquidity()), uint256(LibVaipakam.LiquidityStatus.Illiquid));
    }

    function testLiquidityFeeTier500Found() public {
        // Pool exists only at the 0.05% tier on UniV3.
        _mockPool(mockUniFactory, mockAsset, 500, LIQUIDITY_PASSING);
        assertEq(uint256(_checkLiquidity()), uint256(LibVaipakam.LiquidityStatus.Liquid));
    }

    function testLiquidityFeeTier10000Excluded() public {
        // Pool exists ONLY at the 1% tier on UniV3 — the §4.4 step 3 full
        // upgrade deliberately excludes the 1% bucket from the route
        // search via `_le03FeeTiers()` (per the design's §3 census, dust
        // pairs live there). An asset that has depth ONLY in a 1% pool
        // is now classified Illiquid — a tightening of the gate vs the
        // legacy depth-at-tick metric that included 1% via `_lookupPool`.
        _mockPool(mockUniFactory, mockAsset, 10000, LIQUIDITY_PASSING);
        assertEq(uint256(_checkLiquidity()), uint256(LibVaipakam.LiquidityStatus.Illiquid));
    }

    function testLiquidityFeeTier100Found() public {
        // Pool exists only at the 0.01% tier (stable-pair tier).
        _mockPool(mockUniFactory, mockAsset, 100, LIQUIDITY_PASSING);
        assertEq(uint256(_checkLiquidity()), uint256(LibVaipakam.LiquidityStatus.Liquid));
    }

    function testLiquidityPancakeFeeTier2500Found() public {
        // PancakeV3's hallmark mid tier (replaces UniV3's 3000).
        _mockPool(mockPancakeFactory, mockAsset, 2500, LIQUIDITY_PASSING);
        assertEq(uint256(_checkLiquidity()), uint256(LibVaipakam.LiquidityStatus.Liquid));
    }

    function testLiquidityWethItselfBypassesPoolCheck() public view {
        // WETH is special-cased: liquid iff ETH/USD feed is fresh,
        // no pool lookup needed (would be circular).
        LibVaipakam.LiquidityStatus status = OracleFacet(address(diamond)).checkLiquidity(mockWeth);
        assertEq(uint256(status), uint256(LibVaipakam.LiquidityStatus.Liquid));
    }

    // ─── #666 — the forced-close classifier refuses a distrusted verdict ──
    //
    // `checkLiquidityOnActiveNetwork` is what the time-based default routes
    // on: Illiquid means the lender takes the collateral in kind. It must not
    // return Illiquid because a price is DISTRUSTED (every responding
    // secondary oracle disagrees with Chainlink); it reverts
    // `OraclePriceDivergence` instead. A MISSING price or pool stays
    // Illiquid. `checkLiquidity` refuses the same way, and
    // `liquidityAnswer` names the distrusted asset without refusing.

    function _activeNetwork() internal view returns (LibVaipakam.LiquidityStatus) {
        return OracleFacet(address(diamond)).checkLiquidityOnActiveNetwork(mockAsset);
    }

    /// @dev An admission read of `asset` refuses, and `liquidityAnswer` says
    ///      Illiquid with `distrusted` named as the price it rests on.
    function _refusesAndNames(address asset, address distrusted) internal {
        (LibVaipakam.LiquidityStatus status, address named) =
            OracleFacet(address(diamond)).liquidityAnswer(asset);
        assertEq(uint256(status), uint256(LibVaipakam.LiquidityStatus.Illiquid), "not known reads as illiquid");
        assertEq(named, distrusted, "the distrusted price is named");
        vm.expectRevert(OracleFacet.OraclePriceDivergence.selector);
        OracleFacet(address(diamond)).checkLiquidity(asset);
    }

    /// @dev The Diamond's `getAssetPrice(asset)` fails with `selector`, as the
    ///      real quorum or feed read would.
    function _priceFails(address asset, bytes4 selector) internal {
        vm.mockCallRevert(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(OracleFacet.getAssetPrice.selector, asset),
            abi.encodeWithSelector(selector)
        );
    }

    function testActiveNetwork_agreesWithCheckLiquidity_whenNothingIsDistrusted() public {
        _mockPool(mockUniFactory, mockAsset, 3000, LIQUIDITY_PASSING);
        assertEq(uint256(_activeNetwork()), uint256(LibVaipakam.LiquidityStatus.Liquid));
        _mockPool(mockUniFactory, mockAsset, 3000, LIQUIDITY_FAILING);
        assertEq(uint256(_activeNetwork()), uint256(LibVaipakam.LiquidityStatus.Illiquid));
    }

    function testActiveNetwork_assetPriceDistrusted_refuses() public {
        _mockPool(mockUniFactory, mockAsset, 3000, LIQUIDITY_PASSING);
        _priceFails(mockAsset, OracleFacet.OraclePriceDivergence.selector);
        _refusesAndNames(mockAsset, mockAsset);
        vm.expectRevert(OracleFacet.OraclePriceDivergence.selector);
        _activeNetwork();
    }

    function testActiveNetwork_assetPriceMissing_staysIlliquid() public {
        _mockPool(mockUniFactory, mockAsset, 3000, LIQUIDITY_PASSING);
        _priceFails(mockAsset, OracleFacet.NoPriceFeed.selector);
        assertEq(uint256(_checkLiquidity()), uint256(LibVaipakam.LiquidityStatus.Illiquid));
        assertEq(
            uint256(_activeNetwork()),
            uint256(LibVaipakam.LiquidityStatus.Illiquid),
            "a missing price is still illiquid on the forced-close path"
        );
    }

    function testActiveNetwork_quoteDistrustedWithAPool_refuses() public {
        // The asset's only pool is against WETH (the default quote asset),
        // and WETH's price is distrusted: the route that would have cleared
        // is skipped, so the Illiquid verdict is not evidence.
        _mockPool(mockUniFactory, mockAsset, 3000, LIQUIDITY_PASSING);
        _priceFails(mockWeth, OracleFacet.OraclePriceDivergence.selector);
        _refusesAndNames(mockAsset, mockWeth);
        vm.expectRevert(OracleFacet.OraclePriceDivergence.selector);
        _activeNetwork();
    }

    function testActiveNetwork_quoteDistrustedWithNoPool_staysIlliquid() public {
        // No pool against the distrusted quote: its price could not have
        // changed the verdict, so one bad quote asset cannot hold up the
        // close-out of an asset that never traded against it.
        _priceFails(mockWeth, OracleFacet.OraclePriceDivergence.selector);
        assertEq(
            uint256(_activeNetwork()),
            uint256(LibVaipakam.LiquidityStatus.Illiquid),
            "no pool with the distrusted quote: the verdict stands"
        );
    }

    /// @notice A quote asset distrusted by the Pyth cross-check refuses the
    ///         same way, and the refusal is that read's own error.
    function testActiveNetwork_quoteCrossCheckDistrusted_refusesByItsOwnError() public {
        _mockPool(mockUniFactory, mockAsset, 3000, LIQUIDITY_PASSING);
        bytes memory crossCheck = abi.encodeWithSelector(
            OracleFacet.OracleCrossCheckDivergence.selector,
            mockWeth,
            uint256(2_000_00000000),
            uint256(2_500_00000000),
            uint256(2_500),
            uint256(500)
        );
        vm.mockCallRevert(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(OracleFacet.getAssetPrice.selector, mockWeth),
            crossCheck
        );
        vm.expectRevert(crossCheck);
        _activeNetwork();
    }

    function testActiveNetwork_quoteMissing_staysIlliquid() public {
        _mockPool(mockUniFactory, mockAsset, 3000, LIQUIDITY_PASSING);
        _priceFails(mockWeth, OracleFacet.NoPriceFeed.selector);
        assertEq(uint256(_activeNetwork()), uint256(LibVaipakam.LiquidityStatus.Illiquid));
    }

    /// @notice #4003: a stale quote price is distrusted, not missing, so a
    ///         route that would clear the floor but for it refuses.
    function testActiveNetwork_quoteStale_refuses() public {
        _mockPool(mockUniFactory, mockAsset, 3000, LIQUIDITY_PASSING);
        _priceFails(mockWeth, OracleFacet.StalePriceData.selector);
        vm.expectRevert(OracleFacet.StalePriceData.selector);
        _activeNetwork();
    }

    /// @notice An EMPTY pool against a distrusted quote does not refuse
    ///         (Codex #2652 r1). Anyone can create one, and it could never
    ///         have cleared the floor, so the Illiquid verdict stands.
    function testActiveNetwork_quoteDistrustedWithEmptyPool_staysIlliquid() public {
        _mockPool(mockUniFactory, mockAsset, 3000, 0);
        _priceFails(mockWeth, OracleFacet.OraclePriceDivergence.selector);
        assertEq(
            uint256(_activeNetwork()),
            uint256(LibVaipakam.LiquidityStatus.Illiquid),
            "an empty pool is no route, whatever the quote's price"
        );
    }

    /// @notice A pool too shallow to take the floor does not refuse
    ///         either: its depth fails without the quote's price.
    function testActiveNetwork_quoteDistrustedWithShallowPool_staysIlliquid() public {
        _mockPool(mockUniFactory, mockAsset, 3000, LIQUIDITY_FAILING);
        _priceFails(mockWeth, OracleFacet.OraclePriceDivergence.selector);
        assertEq(
            uint256(_activeNetwork()),
            uint256(LibVaipakam.LiquidityStatus.Illiquid),
            "a pool too thin for the floor could not have changed the verdict"
        );
    }

    /// @notice WETH as the collateral (Codex #2652 r1): its own price gates
    ///         the classifier like every other asset's. A distrusted WETH
    ///         price refuses; before #666's gate was hoisted, the WETH branch
    ///         read Liquid on ETH/USD freshness alone.
    function testActiveNetwork_wethPriceDistrusted_refuses() public {
        _priceFails(mockWeth, OracleFacet.OraclePriceDivergence.selector);
        _refusesAndNames(mockWeth, mockWeth);
        vm.expectRevert(OracleFacet.OraclePriceDivergence.selector);
        OracleFacet(address(diamond)).checkLiquidityOnActiveNetwork(mockWeth);
    }

    /// @notice A missing WETH price is Illiquid, the rule every unpriced
    ///         asset follows.
    function testActiveNetwork_wethPriceMissing_isIlliquid() public {
        _priceFails(mockWeth, OracleFacet.NoPriceFeed.selector);
        assertEq(
            uint256(OracleFacet(address(diamond)).checkLiquidityOnActiveNetwork(mockWeth)),
            uint256(LibVaipakam.LiquidityStatus.Illiquid)
        );
    }

    /// @notice #2419 (Codex #2690 r1): a WETH whose `decimals()` cannot be
    ///         read is Illiquid, like any other such asset. The decimals read
    ///         sits on the common path, so the WETH shortcut cannot report
    ///         Liquid an asset every valuation of which refuses.
    function testActiveNetwork_wethUnreadableDecimals_isIlliquid() public {
        vm.mockCallRevert(mockWeth, abi.encodeWithSignature("decimals()"), "");
        assertEq(
            uint256(OracleFacet(address(diamond)).checkLiquidity(mockWeth)),
            uint256(LibVaipakam.LiquidityStatus.Illiquid),
            "checkLiquidity"
        );
        assertEq(
            uint256(OracleFacet(address(diamond)).checkLiquidityOnActiveNetwork(mockWeth)),
            uint256(LibVaipakam.LiquidityStatus.Illiquid),
            "checkLiquidityOnActiveNetwork"
        );
    }

    /// @notice A priced WETH with a fresh ETH/USD feed stays Liquid.
    function testActiveNetwork_wethPriced_isLiquid() public view {
        assertEq(
            uint256(OracleFacet(address(diamond)).checkLiquidityOnActiveNetwork(mockWeth)),
            uint256(LibVaipakam.LiquidityStatus.Liquid)
        );
    }
}
