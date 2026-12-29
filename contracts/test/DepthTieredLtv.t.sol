// test/DepthTieredLtv.t.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {MockV3PoolOracle} from "./helpers/MockV3PoolOracle.sol";
import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {VaipakamDiamond} from "../src/VaipakamDiamond.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {OracleAdminFacet} from "../src/facets/OracleAdminFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {LoanFiguresFacet} from "../src/facets/LoanFiguresFacet.sol";
import {LibTestLoanFiguresCut} from "./helpers/LibTestLoanFiguresCut.sol";
import {ConfidenceTierFacet} from "../src/facets/ConfidenceTierFacet.sol";
import {ConfidenceReadingFacet} from "../src/facets/ConfidenceReadingFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {AccessControlFacet} from "../src/facets/AccessControlFacet.sol";
import {DiamondCutFacet} from "../src/facets/DiamondCutFacet.sol";
import {RiskAccessFacet} from "../src/facets/RiskAccessFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibConfidenceTier} from "../src/libraries/LibConfidenceTier.sol";
import {LibPriceGuard} from "../src/libraries/LibPriceGuard.sol";
import {LibPoolRange} from "../src/libraries/LibPoolRange.sol";
import {LibAccessControl} from "../src/libraries/LibAccessControl.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {HelperTest} from "./HelperTest.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {ArtifactDeploy} from "../script/lib/ArtifactDeploy.sol";
import {LibTestPriceGuard} from "./helpers/LibTestPriceGuard.sol";
import {PriceGuardState} from "../src/oracle/PriceGuardState.sol";
import {IVersionedFeedRegistry} from "../src/interfaces/IVersionedFeedRegistry.sol";
import {IPriceGuard} from "../src/interfaces/IPriceGuard.sol";
import {IPriceGuardConfig} from "../src/interfaces/IPriceGuardConfig.sol";

/**
 * @title DepthTieredLtv
 * @notice Piece B — exercises {OracleFacet.getLiquidityTier} /
 *         {getEffectiveLiquidityTier} (the on-chain liquidity-tier
 *         authority + the effective tier under the on-chain confidence
 *         tier, #4083) and the {ConfigFacet} governance surface (knob
 *         setters + bounds), plus the confidence tier's readings, steps,
 *         lapse, loss, hold and lowering ({ConfidenceTierFacet}). Mirrors the mock-V3-pool setup of
 *         `OracleLiquidityORTest` and adds {ConfigFacet} to the cut.
 *
 *         Pricing convention used throughout: the test asset (an 18-dec
 *         ERC-20) and WETH (the default single-element PAA list) are both
 *         priced at $2,000 via `vm.mockCall` on `getAssetPrice`, and the
 *         mock pool's `sqrtPriceX96 == 2⁹⁶` (internal price 1.0) — so the
 *         pool's virtual reserves are `(L, L)` and the two legs are
 *         exactly value-balanced (the manipulation guard passes). With
 *         `pA = 2000e8`, `scaleA = 1e26`: a `$X`-PAD test trade is
 *         `amountIn = X·1e6·5e8` base units, and from the closed-form
 *         CPMM impact a pool clears that trade at ≤ `liquiditySlippageBps`
 *         (200 = 2%) iff `L ≳ 57.5·amountIn`. The chosen `L`s land each
 *         tier comfortably mid-band.
 */
contract DepthTieredLtv is Test {
    VaipakamDiamond diamond;
    address owner = address(this);

    ERC20Mock assetTok; // 18-dec ERC-20 used as the classified collateral
    address mockAsset;
    // #2419 — a real token, not a bare address: the classifier and the route
    // search read each asset's (and each quote's) `decimals()`, and a
    // codeless WETH reads as unreadable, so as Illiquid.
    address mockWeth = address(new ERC20Mock("Wrapped Ether", "WETH", 18));
    address mockRegistry = makeAddr("registry");
    address mockDenom = makeAddr("denom");
    address mockEthUsdFeed = makeAddr("ethNumeraireFeed");
    address mockAssetFeed = makeAddr("assetFeed");
    address mockUniFactory = makeAddr("uniFactory");
    address mockPancakeFactory = makeAddr("pancakeFactory");
    address mockSushiFactory = makeAddr("sushiFactory");
    address keeperBot = makeAddr("keeperBot");
    address rando = makeAddr("rando");

    // ETH (and the asset) priced at $2,000 with an 8-dec feed.
    int256 constant PRICE_2000 = 2000e8;

    // Pool `liquidity()` values that land each tier (see the contract
    // doc for the derivation). With the $2,000 / 18-dec / `sqrtP = 2⁹⁶`
    // convention: the `_checkLiquidity` ($1M depth-at-tick) floor needs
    // `L ≥ 2.5e20`; Tier 1 ($50k @ ≤2%) needs `L ≳ 1.44e21`, Tier 2
    // ($500k) `L ≳ 1.44e22`, Tier 3 ($5M) `L ≳ 1.44e23`.
    uint128 constant L_NOT_LIQUID = uint128(1e20); // below the $1M floor ⇒ Illiquid ⇒ Tier 0
    // #1007 (S11) — in the band [2.5e20, 1.44e21): clears the `_checkLiquidity`
    // $5k floor (Liquid) but NOT the $50k tier-1 probe ⇒ untierable Tier 0.
    uint128 constant L_FLOOR_ONLY = uint128(8e20);
    uint128 constant L_TIER1 = uint128(1e22); // clears $50k, not $500k ⇒ Tier 1
    uint128 constant L_TIER2 = uint128(5e22); // clears $500k, not $5M ⇒ Tier 2
    uint128 constant L_TIER3 = uint128(5e23); // clears $5M ⇒ Tier 3

    function setUp() public {
        assetTok = new ERC20Mock("Asset", "AST", 18);
        mockAsset = address(assetTok);

        DiamondCutFacet cutFacet = DiamondCutFacet(ArtifactDeploy.deploy(type(DiamondCutFacet).name));
        diamond = new VaipakamDiamond(owner, address(cutFacet));
        HelperTest helper = new HelperTest();

        // #3272 part 2 - the admin facet holds no price setting; the guard does.
        bytes4[] memory oracleAdminSelectors = helper.getOracleAdminFacetSelectors();

        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](8);
        cuts[0] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(OracleFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helper.getOracleFacetSelectors()
        });
        cuts[1] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(AdminFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helper.getAdminFacetSelectors()
        });
        cuts[2] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(AccessControlFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helper.getAccessControlFacetSelectors()
        });
        cuts[3] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(OracleAdminFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: oracleAdminSelectors
        });
        cuts[4] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(ConfigFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helper.getConfigFacetSelectors()
        });
        cuts[5] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(ConfidenceTierFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helper.getConfidenceTierFacetSelectors()
        });
        cuts[6] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(ConfidenceReadingFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helper.getConfidenceReadingFacetSelectors()
        });
        // PRC-661: the one read of the access level an asset needs.
        cuts[7] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(RiskAccessFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helper.getRiskAccessFacetSelectors()
        });
        cuts = LibTestLoanFiguresCut.withLoanFigures(cuts, helper.getLoanFiguresFacetSelectors());
        IDiamondCut(address(diamond)).diamondCut(cuts, address(0), "");
        AccessControlFacet(address(diamond)).initializeAccessControl();
        AdminFacet(address(diamond)).unpause();
        // Hand KEEPER_ROLE to the bot EOA (initializeAccessControl granted
        // it to `owner`; production handover would rotate it the same way).
        AccessControlFacet(address(diamond)).grantRole(LibAccessControl.KEEPER_ROLE, keeperBot);

        vm.warp(7 days);

        // #3272 part 2 - the Diamond prices through a guard keyed by these
        // denominators, named by the registry it records.
        LibTestPriceGuard.installWith(address(diamond), owner, LibTestPriceGuard.identity(mockDenom, LibTestPriceGuard.ETH));
        LibTestPriceGuard.setAddress(address(diamond), PriceGuardState.Kind.FeedRegistry, mockRegistry);
        LibTestPriceGuard.setAddress(address(diamond), PriceGuardState.Kind.Weth, mockWeth);
        OracleAdminFacet(address(diamond)).setUniswapV3Factory(mockUniFactory);
        LibTestPriceGuard.setAddress(address(diamond), PriceGuardState.Kind.EthNumeraireFeed, mockEthUsdFeed);
        AdminFacet(address(diamond)).setPancakeswapV3Factory(mockPancakeFactory);
        AdminFacet(address(diamond)).setSushiswapV3Factory(mockSushiFactory);

        // ETH/USD = $2,000, fresh — used by `_checkLiquidity`'s WETH-leg
        // depth conversion (and is what makes `_v3DepthLiquid` compute a
        // `padDepthScaled = L·4e-9` against `MIN_LIQUIDITY_PAD = 1e12`).
        _mockFeedFull(mockEthUsdFeed, PRICE_2000, 8);
        // Asset/USD registry feed (so the raw freshness pre-check in
        // `_checkLiquidity` is satisfied).
        vm.mockCall(
            mockRegistry,
            abi.encodeWithSignature("getFeed(address,address)", mockAsset, mockDenom),
            abi.encode(mockAssetFeed)
        );
        _mockFeedFull(mockAssetFeed, PRICE_2000, 8);

        // `getAssetPrice` is consulted (via the diamond, by
        // `_liquidityTier._tryGetAssetPriceView`) for both legs — pin
        // both to $2,000 / 8-dec so the value-balance guard passes for a
        // `sqrtP = 2⁹⁶` (1:1) pool with equal-decimal tokens.
        // safe: `PRICE_2000` is `int256 constant = 2000e8` — positive and
        // well below uint256.max.
        // forge-lint: disable-next-line(unsafe-typecast)
        _mockAssetPrice(mockAsset, uint256(PRICE_2000), 8);
        // safe: `PRICE_2000` is `int256 constant = 2000e8` — positive.
        // forge-lint: disable-next-line(unsafe-typecast)
        _mockAssetPrice(mockWeth, uint256(PRICE_2000), 8);

        // Default: no pool at any probed tier on any factory. Tests
        // opt-in via `_mockPool` for whichever (factory, fee, L) they need.
        _mockEmptyAtAllTiers(mockUniFactory);
        _mockEmptyAtAllTiers(mockPancakeFactory);
        _mockEmptyAtAllTiers(mockSushiFactory);
        // The register answers: epoch 5, nothing departed since.
        _register(5, 0);
    }

    // ─── getLiquidityTier — tier resolution by depth ────────────────

    function test_tier_illiquidAsset_isZero() public view {
        // No pool anywhere ⇒ not Liquid ⇒ Tier 0.
        assertEq(OracleFacet(address(diamond)).getLiquidityTier(mockAsset), 0);
        // address(0) ⇒ 0, never reverts.
        assertEq(OracleFacet(address(diamond)).getLiquidityTier(address(0)), 0);
    }

    function test_tier_belowLiquidityFloor_isZero() public {
        // Pool exists but `liquidity()` is below the `MIN_LIQUIDITY_PAD`
        // depth-at-tick floor ⇒ `_checkLiquidity` Illiquid ⇒ Tier 0.
        _mockPool(mockUniFactory, mockAsset, 3000, L_NOT_LIQUID);
        assertEq(OracleFacet(address(diamond)).getLiquidityTier(mockAsset), 0);
    }

    function test_tier1_pool() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER1);
        assertEq(OracleFacet(address(diamond)).getLiquidityTier(mockAsset), 1);
    }

    /// @dev #1007 (S11) — an asset that clears the $5k liquidity floor (so
    ///      `_checkLiquidity` says Liquid) but cannot absorb the $50k tier-1
    ///      probe must NOT be promoted to Tier 1; it falls to the untierable
    ///      Tier 0. Pre-#1007 the `best[1]` ($50k) probe was computed but never
    ///      read, so such an asset was silently Tier 1 (and, pre-#999, got the
    ///      90% liquidation threshold).
    function test_tier_clearsFloorNotTier1Probe_isZero() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_FLOOR_ONLY);
        // Liquid at the base check (clears the $5k floor)...
        assertEq(
            uint256(OracleFacet(address(diamond)).checkLiquidity(mockAsset)),
            uint256(LibVaipakam.LiquidityStatus.Liquid),
            "clears the $5k liquidity floor"
        );
        // ...but untierable because it can't absorb $50k ⇒ Tier 0 (S11).
        assertEq(
            OracleFacet(address(diamond)).getLiquidityTier(mockAsset),
            0,
            "sub-$50k asset is untierable (Tier 0), not Tier 1"
        );
    }

    function test_tier2_pool() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER2);
        assertEq(OracleFacet(address(diamond)).getLiquidityTier(mockAsset), 2);
    }

    function test_tier3_pool() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        assertEq(OracleFacet(address(diamond)).getLiquidityTier(mockAsset), 3);
    }

    /// @notice Venue answers are read by word position: a pool whose `slot0`
    ///         carries a wider word after the tick than the Uniswap layout
    ///         declares classifies like any other pool, because only the first
    ///         two words are read, and the confidence reading reads it too.
    function test_poolState_widerSlot0TailClassifiesNormally() public {
        _readingSees(L_TIER3);
        vm.mockCall(
            _uni(),
            abi.encodeWithSignature("slot0()"),
            abi.encode(uint160(uint256(1) << 96), int24(0), uint16(0), uint16(0), uint16(0), uint32(222825800), true)
        );
        assertEq(OracleFacet(address(diamond)).getLiquidityTier(mockAsset), 3);
        (uint8 tier,,) = _tiers();
        assertEq(tier, 3);
    }

    /// @notice venue-read rule: a word out of its type's range reads the pool as
    ///         not-ok, never reverting the verdict: liquidity at or above
    ///         2^128, a tick outside int24, a price at or above 2^160.
    function test_poolState_outOfRangeWordsReadNotOk() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        address pool = _uni();
        vm.mockCall(pool, abi.encodeWithSignature("liquidity()"), abi.encode(uint256(1) << 200));
        assertEq(OracleFacet(address(diamond)).getLiquidityTier(mockAsset), 0, "liquidity >= 2^128");
        vm.mockCall(pool, abi.encodeWithSignature("liquidity()"), abi.encode(L_TIER3));
        assertEq(OracleFacet(address(diamond)).getLiquidityTier(mockAsset), 3);
        vm.mockCall(
            pool,
            abi.encodeWithSignature("slot0()"),
            abi.encode(uint160(uint256(1) << 96), int256(1) << 30, uint16(0), uint16(0), uint16(0), uint8(0), false)
        );
        assertEq(OracleFacet(address(diamond)).getLiquidityTier(mockAsset), 0, "tick outside int24");
        vm.mockCall(
            pool,
            abi.encodeWithSignature("slot0()"),
            abi.encode(uint256(1) << 170, int24(0), uint16(0), uint16(0), uint16(0), uint8(0), false)
        );
        assertEq(OracleFacet(address(diamond)).getLiquidityTier(mockAsset), 0, "price >= 2^160");
        vm.mockCall(pool, abi.encodeWithSignature("slot0()"), abi.encode(uint160(uint256(1) << 96)));
        assertEq(OracleFacet(address(diamond)).getLiquidityTier(mockAsset), 0, "one word only");
    }

    /// @notice venue-read rule: a factory answering `getPool` with a word that is not an
    ///         address reads as no pool there.
    function test_poolState_getPoolWordOutOfRangeIsNoPool() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        (address t0, address t1) = mockAsset < mockWeth ? (mockAsset, mockWeth) : (mockWeth, mockAsset);
        vm.mockCall(
            mockUniFactory,
            abi.encodeWithSignature("getPool(address,address,uint24)", t0, t1, uint24(3000)),
            abi.encode(uint256(type(uint160).max) + 1 + uint256(uint160(_uni())))
        );
        assertEq(OracleFacet(address(diamond)).getLiquidityTier(mockAsset), 0);
    }

    function test_tier_bestRouteAcrossFactories() public {
        // A thin pool on Uni, a deep one on Sushi — the route search
        // takes the *best* (deepest / lowest-impact), so the deep Sushi
        // pool wins ⇒ Tier 3.
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER1);
        _mockPool(mockSushiFactory, mockAsset, 3000, L_TIER3);
        assertEq(OracleFacet(address(diamond)).getLiquidityTier(mockAsset), 3);
    }

    function test_tier_excludesPoolWhoseSpotDisagreesWithFeed() public {
        // Pool is deep enough for Tier 3, but its 1:1 internal price
        // disagrees with the feeds (asset feed-priced 2× WETH while the
        // pool prices them equal) ⇒ the value-balance guard excludes it
        // ⇒ no valid route ⇒ Tier 0.
        //
        // Post-§4.4-step-3 upgrade: `_checkLiquidity` ALSO runs the same
        // value-balance guard (it shares the route-search machinery
        // with `getLiquidityTier`), so an asset whose only pool fails
        // the guard now correctly classifies Illiquid at the base check
        // too — a tightening vs the legacy `_v3DepthLiquid` metric which
        // had no value-balance guard and would have said Liquid here.
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        // safe: `PRICE_2000` is `int256 constant = 2000e8` — positive.
        // forge-lint: disable-next-line(unsafe-typecast)
        _mockAssetPrice(mockAsset, uint256(PRICE_2000) * 2, 8); // asset now "worth 2× WETH"
        assertEq(
            uint256(OracleFacet(address(diamond)).checkLiquidity(mockAsset)),
            uint256(LibVaipakam.LiquidityStatus.Illiquid)
        );
        assertEq(OracleFacet(address(diamond)).getLiquidityTier(mockAsset), 0);
    }

    // ─── #3354 — durable depth: the pool's own time-weighted record ───

    function _status(bool closeOut) internal view returns (uint256) {
        return closeOut
            ? uint256(OracleFacet(address(diamond)).checkLiquidityOnActiveNetwork(mockAsset))
            : uint256(OracleFacet(address(diamond)).checkLiquidity(mockAsset));
    }

    /// @dev A deep pool whose depth appeared only now (a one-transaction
    ///      top-up: current liquidity high, window mean thin) earns
    ///      neither Liquid status nor a tier on an admission read.
    function test_durableDepth_topUpAroundOneTxDoesNotAdmit() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        address pool = _poolAddr(mockUniFactory, mockAsset, mockWeth, 3000);
        MockV3PoolOracle.steady(pool, int24(0), L_NOT_LIQUID);
        assertEq(_status(false), uint256(LibVaipakam.LiquidityStatus.Illiquid));
        assertEq(OracleFacet(address(diamond)).getLiquidityTier(mockAsset), 0);
        // The close-out read credits the same thin mean: still Illiquid.
        assertEq(_status(true), uint256(LibVaipakam.LiquidityStatus.Illiquid));
    }

    /// @dev The tier is earned at the window mean, never above the
    ///      current depth: a mean of Tier-3 depth over a pool now holding
    ///      Tier-1 depth reads Tier 1, and the reverse reads Tier 1 too.
    function test_durableDepth_tierIsTheLowerOfCurrentAndMean() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER1);
        address pool = _poolAddr(mockUniFactory, mockAsset, mockWeth, 3000);
        MockV3PoolOracle.steady(pool, int24(0), L_TIER3);
        assertEq(OracleFacet(address(diamond)).getLiquidityTier(mockAsset), 1);

        vm.mockCall(pool, abi.encodeWithSignature("liquidity()"), abi.encode(L_TIER3));
        MockV3PoolOracle.steady(pool, int24(0), L_TIER1);
        assertEq(OracleFacet(address(diamond)).getLiquidityTier(mockAsset), 1);
    }

    /// @dev Liquidity pulled in the same block as a close-out (current
    ///      zero, window mean deep) cannot make the close-out refuse: the
    ///      close-out read stays Liquid, while an admission read of the same
    ///      pool refuses a new position.
    function test_durableDepth_drainInTheSameBlockDoesNotBlockCloseOut() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        address pool = _poolAddr(mockUniFactory, mockAsset, mockWeth, 3000);
        vm.mockCall(pool, abi.encodeWithSignature("liquidity()"), abi.encode(uint128(0)));
        assertEq(_status(true), uint256(LibVaipakam.LiquidityStatus.Liquid));
        assertEq(_status(false), uint256(LibVaipakam.LiquidityStatus.Illiquid));
    }

    /// @dev Depth that has stayed away for the window lowers the mean, and
    ///      the close-out read then follows it to Illiquid as before.
    function test_durableDepth_sustainedDrainReadsIlliquidAtCloseOut() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        address pool = _poolAddr(mockUniFactory, mockAsset, mockWeth, 3000);
        vm.mockCall(pool, abi.encodeWithSignature("liquidity()"), abi.encode(uint128(0)));
        MockV3PoolOracle.history(pool, int24(0), 0, MockV3PoolOracle.DEFAULT_WINDOW);
        assertEq(_status(true), uint256(LibVaipakam.LiquidityStatus.Illiquid));
    }

    /// @dev A pool whose oracle cannot answer for the window (no history:
    ///      the default observation cardinality) does not count, however
    ///      deep it is now. Before #3354 its TWAP guard was skipped and it
    ///      was searched on its current state alone.
    function test_durableDepth_poolWithoutHistoryDoesNotCount() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        MockV3PoolOracle.noHistory(_poolAddr(mockUniFactory, mockAsset, mockWeth, 3000));
        assertEq(_status(false), uint256(LibVaipakam.LiquidityStatus.Illiquid));
        assertEq(_status(true), uint256(LibVaipakam.LiquidityStatus.Illiquid));
        assertEq(OracleFacet(address(diamond)).getLiquidityTier(mockAsset), 0);
    }

    /// @dev The mean-tick guard is no longer best-effort: a window mean
    ///      away from the current tick (a recently moved pool) excludes it.
    function test_durableDepth_recentlyMovedPoolIsExcluded() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        address pool = _poolAddr(mockUniFactory, mockAsset, mockWeth, 3000);
        MockV3PoolOracle.steady(pool, int24(5_000), L_TIER3);
        assertEq(_status(false), uint256(LibVaipakam.LiquidityStatus.Illiquid));
    }

    /// @dev #3371 — a genuine fast move (the current tick ~50% away from
    ///      its 30-minute mean) still refuses a new position, but the
    ///      close-out read of the same pool stays Liquid, so its
    ///      liquidation or default can run. The sale's oracle floor governs
    ///      what the moved pool can fill.
    function test_closeOut_fastMoveDoesNotBlockLiquidation() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        address pool = _poolAddr(mockUniFactory, mockAsset, mockWeth, 3000);
        MockV3PoolOracle.steady(pool, int24(5_000), L_TIER3);
        assertEq(_status(true), uint256(LibVaipakam.LiquidityStatus.Liquid));
    }

    /// @dev #3371 — a pool whose current price was pushed away from the
    ///      feed (and from its own mean) in the block before a close-out
    ///      fails both price guards for admission, but cannot make the
    ///      close-out read refuse.
    function test_closeOut_pricePushDoesNotBlockLiquidation() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        address pool = _poolAddr(mockUniFactory, mockAsset, mockWeth, 3000);
        // sqrtPrice 1.1 × 2^96 ⇒ price 1.21 against a 1:1 feed; tick ~1906.
        vm.mockCall(
            pool,
            abi.encodeWithSignature("slot0()"),
            abi.encode(
                uint160((uint256(11) << 96) / 10), int24(1906), uint16(0), uint16(0), uint16(0), uint8(0), false
            )
        );
        assertEq(_status(false), uint256(LibVaipakam.LiquidityStatus.Illiquid));
        assertEq(_status(true), uint256(LibVaipakam.LiquidityStatus.Liquid));
    }

    /// @dev #3359 — the close-out depth tier, which a forced sale's floor is
    ///      read from, is built at the feed price, so a swap in the sale's
    ///      own block that moves the pool's current price (in either
    ///      direction, by a factor of ten) does not move the tier.
    function test_closeOut_tierIgnoresAPricePush() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        address pool = _poolAddr(mockUniFactory, mockAsset, mockWeth, 3000);
        _pushSqrtPrice(pool, uint160(uint256(10) << 96));
        assertEq(OracleFacet(address(diamond)).getCloseOutLiquidityTier(mockAsset), 3, "price pushed up");
        _pushSqrtPrice(pool, uint160((uint256(1) << 96) / 10));
        assertEq(OracleFacet(address(diamond)).getCloseOutLiquidityTier(mockAsset), 3, "price pushed down");
    }

    /// @dev #3359 — the feed-price reserve is the pool's true depth: a
    ///      shallower pool still reads its lower close-out tier.
    function test_closeOut_tierFollowsTheMeanDepth() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER1);
        assertEq(OracleFacet(address(diamond)).getCloseOutLiquidityTier(mockAsset), 1);
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER2);
        assertEq(OracleFacet(address(diamond)).getCloseOutLiquidityTier(mockAsset), 2);
    }

    function _pushSqrtPrice(address pool, uint160 sqrtPriceX96) internal {
        vm.mockCall(
            pool,
            abi.encodeWithSignature("slot0()"),
            abi.encode(sqrtPriceX96, int24(0), uint16(0), uint16(0), uint16(0), uint8(0), false)
        );
    }

    // ─── #4083: getEffectiveLiquidityTier = min(measured, confidence) ──

    function _ct() internal view returns (ConfidenceTierFacet) {
        return ConfidenceTierFacet(address(diamond));
    }

    /// @dev The keeper's two readings of this hour, the confirmation gap
    ///      apart (PRC-545, PRM-116): the second one gap after the first.
    function _keeperHour() internal {
        vm.prank(keeperBot);
        _ct().recordReading(mockAsset);
        vm.warp(vm.getBlockTimestamp() + LibConfidenceTier.CONFIRMATION_GAP_SEC);
        vm.roll(block.number + 1);
        _refreshFeeds();
        vm.prank(keeperBot);
        _ct().recordReading(mockAsset);
    }

    /// @dev The keeper's two readings in each of the next `hours_` hours,
    ///      from a minute into each, and leave the clock a minute into the
    ///      hour after.
    function _readHours(uint256 hours_) internal {
        for (uint256 i; i < hours_; ++i) {
            _keeperHour();
            vm.warp((vm.getBlockTimestamp() / 1 hours + 1) * 1 hours + 60);
            vm.roll(block.number + 1);
            _refreshFeeds();
        }
    }

    /// @dev The pool's oracle as a READING sees it: mean liquidity `l` over
    ///      the reading window (the mock's observe ignores the window asked
    ///      for, so `steady`'s figure would read doubled over an hour).
    function _readingSees(uint128 l) internal {
        _mockPool(mockUniFactory, mockAsset, 3000, l);
        MockV3PoolOracle.history(_poolAddr(mockUniFactory, mockAsset, mockWeth, 3000), int24(0), l, 1 hours);
    }

    /// @dev Live feeds answer every heartbeat: restamp the mocked rounds
    ///      after a warp, so a reading hours later is not refused as stale.
    function _refreshFeeds() internal {
        _mockFeedFull(mockEthUsdFeed, PRICE_2000, 8);
        _mockFeedFull(mockAssetFeed, PRICE_2000, 8);
    }

    /// @dev Earn `steps` steps from none, the first two in 24 hours each.
    function _earn(uint8 steps) internal {
        for (uint8 i; i < steps; ++i) {
            // The hour a step is held in does not count toward the next
            // (PRC-521: hours after the step below was held).
            _readHours((i < 2 ? 24 : 168) + (i == 0 ? 0 : 1));
            vm.prank(rando);
            _ct().callStep(mockAsset);
        }
    }

    function test_effectiveTier_newAssetHasNoConfidence() public {
        // PRC-521 / PRC-524: a new asset starts at none, however deep.
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        assertEq(OracleFacet(address(diamond)).getLiquidityTier(mockAsset), 3);
        assertEq(OracleFacet(address(diamond)).getEffectiveLiquidityTier(mockAsset), 0);
        assertEq(_ct().getConfidenceTier(mockAsset).held, 0);
    }

    function test_confidence_firstStepNeedsItsHoursEnded() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        _readHours(23);
        // 23 ended hours, and the hour now running does not count.
        _keeperHour();
        vm.expectRevert(
            abi.encodeWithSelector(ConfidenceTierFacet.ConfidenceStepNotDue.selector, mockAsset, uint8(1), 23, 24)
        );
        _ct().callStep(mockAsset);
        vm.warp((vm.getBlockTimestamp() / 1 hours + 1) * 1 hours + 60);
        _refreshFeeds();
        vm.prank(rando);
        assertEq(_ct().callStep(mockAsset), 1);
        assertEq(OracleFacet(address(diamond)).getEffectiveLiquidityTier(mockAsset), 1);
        assertEq(_ct().getConfidenceTier(mockAsset).proven, 1, "a first step is proven when held");
    }

    function test_confidence_stepsComeOneAtATimeAndNeverAboveMeasured() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        _earn(2);
        assertEq(OracleFacet(address(diamond)).getEffectiveLiquidityTier(mockAsset), 2);
        // The second step's hours counted only after the first was held.
        // A shallower pool now: the measured tier binds (PRC-523).
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER1);
        assertEq(OracleFacet(address(diamond)).getEffectiveLiquidityTier(mockAsset), 1);
    }

    function test_confidence_lapseReadsNoneAndClearingHoursRestore() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        _earn(1);
        _readHours(1);
        // No reading for longer than the confidence age: reads as none.
        vm.warp(vm.getBlockTimestamp() + 7 hours);
        _refreshFeeds();
        assertEq(OracleFacet(address(diamond)).getEffectiveLiquidityTier(mockAsset), 0, "lapsed");
        assertEq(_ct().getConfidenceTier(mockAsset).held, 1, "a lapse is not a loss");
        // Three clearing hours in a row restore it, with no new wait.
        _readHours(2);
        assertEq(OracleFacet(address(diamond)).getEffectiveLiquidityTier(mockAsset), 0, "restoring");
        _readHours(1);
        assertEq(OracleFacet(address(diamond)).getEffectiveLiquidityTier(mockAsset), 1, "restored");
    }

    function test_confidence_silencePastTheFirstStepsTimeLosesEverything() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        _earn(1);
        vm.warp(vm.getBlockTimestamp() + 25 hours);
        _refreshFeeds();
        assertEq(_ct().getConfidenceTier(mockAsset).held, 0, "lost by silence");
        vm.prank(rando);
        _ct().recordReading(mockAsset);
        assertEq(_ct().getConfidenceTier(mockAsset).held, 0);
        assertEq(_ct().getConfidenceTier(mockAsset).proven, 1, "a loss leaves the proven tier");
    }

    function test_confidence_failingHoursStepDownThenLose() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        _earn(2);
        // Depth thins to tier 1: one failing ended hour reads one step down.
        _readingSees(L_TIER1);
        _readHours(1);
        ConfidenceTierFacet.ConfidenceView memory v = _ct().getConfidenceTier(mockAsset);
        assertEq(v.held, 2);
        assertEq(v.readsAs, 1, "one step below the held step");
        assertEq(v.failingHours, 1);
        // A clearing hour ends it and resets nothing.
        _readingSees(L_TIER3);
        _readHours(1);
        assertEq(_ct().getConfidenceTier(mockAsset).readsAs, 2);
        // Three failing hours with no clearing one among them lose the step,
        // to the highest of their verdicts.
        _readingSees(L_TIER1);
        _readHours(3);
        v = _ct().getConfidenceTier(mockAsset);
        assertEq(v.held, 1, "lost to the least loss");
        assertEq(v.failingHours, 0);
    }

    function test_confidence_holdIsTheKeepersAndLapses() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        _earn(2);
        vm.prank(rando);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibAccessControl.AccessControlUnauthorizedAccount.selector, rando, LibAccessControl.KEEPER_ROLE
            )
        );
        _ct().holdTier(mockAsset, 0, ConfidenceTierFacet.HoldReason.SaleRouteShort);
        vm.prank(keeperBot);
        _ct().holdTier(mockAsset, 0, ConfidenceTierFacet.HoldReason.SaleRouteShort);
        assertEq(OracleFacet(address(diamond)).getEffectiveLiquidityTier(mockAsset), 0, "held");
        ConfidenceTierFacet.ConfidenceView memory v = _ct().getConfidenceTier(mockAsset);
        assertEq(v.held, 2, "a hold leaves the confidence tier");
        assertEq(v.proven, 2, "and the proven tier");
        // The hold lapses by itself after the confidence age.
        _readHours(7);
        assertEq(OracleFacet(address(diamond)).getEffectiveLiquidityTier(mockAsset), 2, "hold lapsed");
        vm.prank(keeperBot);
        vm.expectRevert(
            abi.encodeWithSelector(ConfidenceTierFacet.ConfidenceHoldInvalid.selector, mockAsset, uint8(3), uint8(1))
        );
        _ct().holdTier(mockAsset, 3, ConfidenceTierFacet.HoldReason.SaleRouteShort);
    }

    function test_confidence_loweringStandsUntilLiftedAndGivesNothingBack() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        _earn(2);
        vm.prank(rando);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibAccessControl.AccessControlUnauthorizedAccount.selector, rando, LibAccessControl.ADMIN_ROLE
            )
        );
        _ct().lowerTier(mockAsset, 1, bytes32("grounds"));
        _ct().lowerTier(mockAsset, 1, bytes32("grounds"));
        ConfidenceTierFacet.ConfidenceView memory v = _ct().getConfidenceTier(mockAsset);
        assertEq(v.held, 1);
        assertEq(v.proven, 1);
        // Clearing hours past the time at depth do not raise it.
        _readHours(25);
        vm.expectRevert(
            abi.encodeWithSelector(ConfidenceTierFacet.ConfidenceStepCapped.selector, mockAsset, uint8(2), uint8(1))
        );
        _ct().callStep(mockAsset);
        // Lifted: earned again from the tier governance set, hours after it.
        _ct().liftLowering(mockAsset, bytes32("lifted"));
        vm.expectRevert(
            abi.encodeWithSelector(ConfidenceTierFacet.ConfidenceStepNotDue.selector, mockAsset, uint8(2), 0, 24)
        );
        _ct().callStep(mockAsset);
        _readHours(24);
        assertEq(_ct().callStep(mockAsset), 2);
    }

    // ─── PRC-661: the access level a tier gives, and what silence keeps ──

    LibVaipakam.RiskAccessLevel private constant FIRST = LibVaipakam.RiskAccessLevel.BlueChipOnly;
    LibVaipakam.RiskAccessLevel private constant SECOND = LibVaipakam.RiskAccessLevel.BroadLiquid;

    function _assertLevel(LibVaipakam.RiskAccessLevel want, string memory why) internal view {
        assertEq(uint256(RiskAccessFacet(address(diamond)).assetRiskLevel(mockAsset)), uint256(want), why);
    }

    /// @dev Tier 2 held and just read, in a pool that shows tier 3.
    function _tier2() internal {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        _earn(2);
        _readHours(1);
        assertEq(OracleFacet(address(diamond)).getEffectiveLiquidityTier(mockAsset), 2);
        _assertLevel(FIRST, "tier 2 is in the first level");
    }

    /// @dev Let `secs` pass with no reading; the price keeps answering.
    function _silence(uint256 secs) internal {
        vm.warp(vm.getBlockTimestamp() + secs);
        vm.roll(block.number + 1);
        _refreshFeeds();
    }

    function _keptUntil(uint8 want) internal view returns (uint256 until) {
        uint8 tier;
        (tier, until) = _ct().getKeptTier(mockAsset);
        assertEq(tier, want, "the tier the level keeps");
    }

    function test_level_risesWithTheTier() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        _assertLevel(SECOND, "depth alone: the second level");
        _earn(1);
        _assertLevel(SECOND, "tier 1: the second level");
    }

    /// @dev Silence alone keeps the level for seven days and not a second more.
    function test_level_keptThroughSevenDaysOfSilence() public {
        _tier2();
        uint256 until = _keptUntil(2);
        assertEq(until, _ct().getConfidenceTier(mockAsset).lastReadingAt + 7 days);
        _silence(until - vm.getBlockTimestamp());
        assertEq(OracleFacet(address(diamond)).getEffectiveLiquidityTier(mockAsset), 0, "the tier itself is lost");
        _assertLevel(FIRST, "the seventh day's last second");
        _silence(1);
        _assertLevel(SECOND, "one second more");
        assertEq(_keptUntil(0), 0);
        // A reading after that starts the asset from none.
        _keeperHour();
        _assertLevel(SECOND, "nothing comes back");
    }

    /// @dev After the first new reading: twice the time earning tier 2 takes.
    function test_level_keptForTwiceTheEarningTime() public {
        _tier2();
        _silence(6 days);
        vm.warp((vm.getBlockTimestamp() / 1 hours) * 1 hours + 60);
        uint256 back = vm.getBlockTimestamp();
        _readHours(96);
        assertEq(vm.getBlockTimestamp(), back + 96 hours);
        assertEq(_keptUntil(2), back + 96 hours);
        _assertLevel(FIRST, "the last second");
        _silence(1);
        _assertLevel(SECOND, "one second more");
    }

    /// @dev Tier 3: 2 x (24 + 24 + 168) hours, eighteen days.
    function test_level_tier3IsKeptForEighteenDays() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        _earn(3);
        _readHours(1);
        _silence(6 days);
        uint256 back = vm.getBlockTimestamp();
        for (uint256 i; i < 36; ++i) {
            _keeperHour();
            _keptUntil(3);
            vm.warp(back + (i + 1) * 12 hours);
            _refreshFeeds();
        }
        assertEq(_keptUntil(3), back + 18 days);
        _silence(1);
        _keptUntil(0);
    }

    /// @dev The regained tier ends the keep; a later silence starts afresh.
    function test_level_regainedTierStartsAfresh() public {
        _tier2();
        _silence(2 days);
        _earn(2);
        assertEq(OracleFacet(address(diamond)).getEffectiveLiquidityTier(mockAsset), 2);
        assertEq(_keptUntil(2), _ct().getConfidenceTier(mockAsset).lastReadingAt + 7 days);
    }

    /// @dev A silence too short to lose the tier only lapses it: the level is
    ///      kept until three clearing hours restore it.
    function test_level_keptThroughALapse() public {
        _tier2();
        _silence(7 hours);
        assertEq(OracleFacet(address(diamond)).getEffectiveLiquidityTier(mockAsset), 0, "lapsed");
        _assertLevel(FIRST, "lapsed");
        _readHours(1);
        _assertLevel(FIRST, "restoring");
        _readHours(2);
        assertEq(OracleFacet(address(diamond)).getEffectiveLiquidityTier(mockAsset), 2, "restored");
        assertEq(_keptUntil(2), _ct().getConfidenceTier(mockAsset).lastReadingAt + 7 days);
    }

    /// @dev While the tier is earned again, 24 hours without a recorded
    ///      reading are allowed and a second more ends it.
    function test_level_aSecondSilenceOfADayEndsIt() public {
        _tier2();
        _silence(2 days);
        _keeperHour();
        uint256 last = vm.getBlockTimestamp();
        assertEq(_keptUntil(2), last + 24 hours);
        _silence(24 hours);
        _assertLevel(FIRST, "24 hours");
        _silence(1);
        _assertLevel(SECOND, "a second more");
        _keeperHour();
        _keptUntil(0);
    }

    /// @dev An hour in which every reading was refused is silence, not a
    ///      failure: it neither ends the keep nor extends it.
    function test_level_refusedHoursCountAsSilence() public {
        _tier2();
        uint256 until = _keptUntil(2);
        address guard = LibTestPriceGuard.guardOf(address(diamond));
        bytes memory wethPrice = abi.encodeWithSelector(OracleFacet.getAssetPrice.selector, mockWeth);
        vm.mockCallRevert(guard, wethPrice, "no answer");
        for (uint256 i; i < 30; ++i) {
            _silence(1 hours);
            vm.prank(keeperBot);
            vm.expectRevert(abi.encodeWithSelector(ConfidenceReadingFacet.NoPoolToRead.selector, mockAsset));
            _ct().recordReading(mockAsset);
        }
        // forge-lint: disable-next-line(unsafe-typecast)
        _mockAssetPrice(mockWeth, uint256(PRICE_2000), 8);
        assertEq(_keptUntil(2), until);
        _assertLevel(FIRST, "thirty refused hours");
    }

    /// @dev One failing reading before the silence: nothing is kept.
    function test_level_aFailureThatStoodWhenTheSilenceBeganCounts() public {
        _tier2();
        _readingSees(L_TIER1);
        _readHours(1);
        _keptUntil(0);
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        _silence(2 days);
        _assertLevel(SECOND, "a failing hour, then silence");
    }

    /// @dev One failing reading after the silence ends it at once, for good.
    function test_level_aFailedReadingAfterTheSilenceEndsIt() public {
        _tier2();
        _silence(2 days);
        _readingSees(L_TIER1);
        vm.prank(keeperBot);
        _ct().recordReading(mockAsset);
        _keptUntil(0);
        _readingSees(L_TIER3);
        _readHours(1);
        _assertLevel(SECOND, "ended for good");
    }

    /// @dev A keeper's hold below the tier, before the silence and in it.
    function test_level_aHoldEndsIt() public {
        _tier2();
        vm.prank(keeperBot);
        _ct().holdTier(mockAsset, 1, ConfidenceTierFacet.HoldReason.SaleRouteShort);
        _assertLevel(SECOND, "held");
        _silence(2 days);
        _assertLevel(SECOND, "held when the silence began");
    }

    function test_level_aHoldInTheSilenceEndsIt() public {
        _tier2();
        _silence(2 days);
        _assertLevel(FIRST, "kept");
        vm.prank(keeperBot);
        _ct().holdTier(mockAsset, 1, ConfidenceTierFacet.HoldReason.SaleRouteShort);
        _assertLevel(SECOND, "a hold in the silence");
        _silence(7 hours);
        _assertLevel(SECOND, "the hold lapsed, the keep stays ended");
    }

    /// @dev Governance's lowering, before and in the silence.
    function test_level_aLoweringEndsIt() public {
        _tier2();
        _ct().lowerTier(mockAsset, 1, bytes32("grounds"));
        _assertLevel(SECOND, "lowered");
        _silence(2 days);
        _assertLevel(SECOND, "lowered when the silence began");
    }

    function test_level_aLoweringInTheSilenceEndsIt() public {
        _tier2();
        _silence(2 days);
        _ct().lowerTier(mockAsset, 1, bytes32("grounds"));
        _assertLevel(SECOND, "lowered in the silence");
        _ct().liftLowering(mockAsset, bytes32("lifted"));
        _assertLevel(SECOND, "lifting gives nothing back");
    }

    /// @dev The market is tested live each time: a pool that thins takes the
    ///      level, and the level returns with the pool.
    function test_level_followsTheLiveTestInTheSilence() public {
        _tier2();
        _silence(2 days);
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER1);
        _assertLevel(SECOND, "the pool no longer passes tier 2");
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER2);
        _assertLevel(FIRST, "it passes tier 2 again");
    }

    /// @dev A lapse that came while the keeper went on reading is not silence:
    ///      hours that decided nothing cost the tier, so its level goes too.
    function test_level_aLapseThroughUndecidedHoursKeepsNothing() public {
        _tier2();
        while (OracleFacet(address(diamond)).getEffectiveLiquidityTier(mockAsset) != 0) {
            _nextHour();
            _keeperRead(); // one reading an hour: recorded, no verdict
        }
        _keptUntil(0);
        _assertLevel(SECOND, "lapsed while it was being read");
        _silence(2 days);
        _assertLevel(SECOND, "the silence that follows brings nothing back");
    }

    /// @dev PRC-542: a source that left the register keeps nothing.
    function test_level_aSourceThatLeftKeepsNothing() public {
        _tier2();
        _silence(2 days);
        _assertLevel(FIRST, "kept");
        _register(6, 6);
        _keptUntil(0);
        _assertLevel(SECOND, "the source left");
    }

    // ─── #4083: the events governance and the steps announce ─────────────

    function test_confidence_emitsProvenTierSetWhenAStepIsHeld() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        _readHours(24);
        vm.expectEmit(true, false, false, true, address(diamond));
        emit ConfidenceTierFacet.ProvenTierSet(mockAsset, 0, 1);
        vm.prank(rando);
        _ct().callStep(mockAsset);
    }

    function test_confidence_loweringEmitsLoweredAndTheProvenTierItTakes() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        _earn(2);
        vm.expectEmit(true, false, false, true, address(diamond));
        emit ConfidenceTierFacet.ProvenTierSet(mockAsset, 2, 1);
        vm.expectEmit(true, false, false, true, address(diamond));
        emit ConfidenceTierFacet.ConfidenceTierLowered(mockAsset, 1, bytes32("grounds"));
        _ct().lowerTier(mockAsset, 1, bytes32("grounds"));
    }

    function test_confidence_configSetEmitsWhatWasSet() public {
        LibVaipakam.ConfidenceTierConfig memory cfg = LibVaipakam.ConfidenceTierConfig({
            firstStepHours: 48,
            topStepHours: 240,
            provingHours: 960,
            lossHours: 4,
            confidenceAgeSec: 7 hours,
            readingWindowSec: 2 hours
        });
        vm.expectEmit(false, false, false, true, address(diamond));
        emit ConfidenceTierFacet.ConfidenceTierConfigSet(cfg);
        _ct().setConfidenceTierConfig(cfg);
        LibVaipakam.ConfidenceTierConfig memory got = _ct().getConfidenceTierConfig();
        assertEq(got.firstStepHours, 48);
        assertEq(got.topStepHours, 240);
        assertEq(got.lossHours, 4);
    }

    // ─── #4083 / PRC-529: the pre-launch window ───────────────────────────

    /// @dev The Diamond is born paused and unpaused only once the launch
    ///      assets hold their first steps, so readings and step calls must
    ///      work while it is paused.
    function test_confidence_readingsAndStepsWorkWhilePaused() public {
        AdminFacet(address(diamond)).pause();
        assertTrue(AdminFacet(address(diamond)).paused());
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        _earn(1);
        ConfidenceTierFacet.ConfidenceView memory v = _ct().getConfidenceTier(mockAsset);
        assertEq(v.held, 1, "a step is earned while paused");
        assertEq(v.proven, 1);
        assertEq(OracleFacet(address(diamond)).getEffectiveLiquidityTier(mockAsset), 1);
        // And it stands when the network opens.
        AdminFacet(address(diamond)).unpause();
        assertEq(OracleFacet(address(diamond)).getEffectiveLiquidityTier(mockAsset), 1);
    }

    // ─── #4083: every confidence event and refusal, by name ──────────────

    /// @dev Whether a log with `topic0` from the Diamond is among `logs`.
    function _emitted(Vm.Log[] memory logs, bytes32 topic0) internal view returns (bool) {
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == address(diamond) && logs[i].topics.length > 0 && logs[i].topics[0] == topic0) {
                return true;
            }
        }
        return false;
    }

    function test_confidence_emitsReadingRecorded() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        vm.recordLogs();
        vm.prank(rando);
        uint8 tier = _ct().recordReading(mockAsset);
        _checkRecorded(vm.getRecordedLogs(), tier);
    }

    /// @dev Finds the one ConfidenceReadingRecorded log and checks it; the
    ///      checks run in their own frames so the search keeps stack room.
    function _checkRecorded(Vm.Log[] memory logs, uint8 tier) internal view {
        uint256 at = type(uint256).max;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] == ConfidenceTierFacet.ConfidenceReadingRecorded.selector) at = i;
        }
        assertTrue(at != type(uint256).max, "reading recorded");
        _checkRecordedTopics(logs[at].topics);
        _checkRecordedData(logs[at].data, tier);
    }

    function _checkRecordedTopics(bytes32[] memory topics) internal view {
        assertEq(topics[1], bytes32(uint256(uint160(mockAsset))), "asset");
        assertEq(uint256(topics[2]), vm.getBlockTimestamp() / 1 hours, "hour");
        assertEq(topics[3], bytes32(uint256(uint160(rando))), "recorder");
    }

    /// @dev The recorded reading's data, decoded and checked in its own
    ///      frame so the caller's loop keeps stack room.
    function _checkRecordedData(bytes memory data, uint8 tier) internal pure {
        (
            uint8 got,
            uint8 atMost,
            uint8 live,
            bool counted,
            address[] memory pools,
            address[] memory stopped,
            address[] memory unread
        ) = abi.decode(data, (uint8, uint8, uint8, bool, address[], address[], address[]));
        assertEq(got, tier);
        assertEq(atMost, tier, "nothing undecided");
        assertEq(live, 3, "the live figure");
        assertFalse(counted, "a stranger's reading counts nothing");
        assertEq(pools.length, 1, "the one pool counted");
        assertEq(stopped.length, 0);
        assertEq(unread.length, 0);
    }

    function test_confidence_emitsStepHeld() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        _readHours(24);
        vm.expectEmit(true, true, false, true, address(diamond));
        emit ConfidenceTierFacet.ConfidenceStepHeld(mockAsset, 1, vm.getBlockTimestamp() / 1 hours, rando);
        vm.prank(rando);
        _ct().callStep(mockAsset);
    }

    function test_confidence_emitsStepLostOnLowering() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        _earn(2);
        vm.expectEmit(true, false, false, true, address(diamond));
        emit ConfidenceTierFacet.ConfidenceStepLost(mockAsset, 2, 1, LibConfidenceTier.LossCause.Lowering);
        _ct().lowerTier(mockAsset, 1, bytes32("grounds"));
    }

    function test_confidence_emitsStepLostOnFailingHours() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        _earn(2);
        _readingSees(L_TIER1);
        vm.recordLogs();
        _readHours(4);
        assertTrue(_emitted(vm.getRecordedLogs(), ConfidenceTierFacet.ConfidenceStepLost.selector), "lost to failure");
    }

    function test_confidence_emitsLapsedAndRestored() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        _earn(1);
        _readHours(1);
        vm.warp(vm.getBlockTimestamp() + 7 hours);
        _refreshFeeds();
        vm.recordLogs();
        vm.prank(keeperBot);
        _ct().recordReading(mockAsset);
        assertTrue(_emitted(vm.getRecordedLogs(), ConfidenceTierFacet.ConfidenceLapsed.selector), "lapsed");
        vm.warp((vm.getBlockTimestamp() / 1 hours + 1) * 1 hours + 60);
        _refreshFeeds();
        vm.recordLogs();
        _readHours(4);
        assertTrue(_emitted(vm.getRecordedLogs(), ConfidenceTierFacet.ConfidenceRestored.selector), "restored");
    }

    /// @notice A restoration settled late, after the restored step has itself
    ///         gone quiet, still names the step that was restored.
    function test_confidence_lateSettlement_namesTheRestoredStep() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        _earn(1);
        _readHours(1);
        vm.warp(vm.getBlockTimestamp() + 7 hours);
        _refreshFeeds();
        // Each round reads one more clearing hour, then falls silent for
        // longer than the first steps' time and writes once: the round whose
        // last hour restores the step settles it in the write that also
        // loses it to the silence.
        for (uint256 i; i < 6; ++i) {
            _readHours(1);
            uint256 snap = vm.snapshotState();
            vm.warp(vm.getBlockTimestamp() + 26 hours);
            vm.roll(block.number + 1);
            _refreshFeeds();
            vm.recordLogs();
            vm.prank(keeperBot);
            _ct().recordReading(mockAsset);
            Vm.Log[] memory logs = vm.getRecordedLogs();
            if (_emitted(logs, ConfidenceTierFacet.ConfidenceRestored.selector)) {
                assertTrue(_emitted(logs, ConfidenceTierFacet.ConfidenceStepLost.selector), "and lost to silence");
                assertEq(_restoredStep(logs), 1, "the step restored, whenever it is settled");
                return;
            }
            vm.revertToState(snap);
        }
        fail("no round restored the step");
    }

    /// @dev The step the last `ConfidenceRestored` names (0 = none emitted).
    function _restoredStep(Vm.Log[] memory logs) private pure returns (uint256 step) {
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] == ConfidenceTierFacet.ConfidenceRestored.selector) {
                step = abi.decode(logs[i].data, (uint256));
            }
        }
    }

    function test_confidence_emitsHoldSetAndItsRelease() public {
        uint256 until = vm.getBlockTimestamp() + LibConfidenceTier.confidenceAgeSec();
        vm.expectEmit(true, false, false, true, address(diamond));
        emit ConfidenceTierFacet.ConfidenceHoldSet(mockAsset, 1, ConfidenceTierFacet.HoldReason.SaleRouteShort, until);
        vm.prank(keeperBot);
        _ct().holdTier(mockAsset, 1, ConfidenceTierFacet.HoldReason.SaleRouteShort);
        vm.expectEmit(true, false, false, true, address(diamond));
        emit ConfidenceTierFacet.ConfidenceHoldSet(mockAsset, 0, ConfidenceTierFacet.HoldReason.None, 0);
        vm.prank(keeperBot);
        _ct().holdTier(mockAsset, 0, ConfidenceTierFacet.HoldReason.None);
    }

    function test_confidence_emitsLoweringLiftedAndRefusesALiftWithNoLowering() public {
        vm.expectRevert(abi.encodeWithSelector(ConfidenceTierFacet.ConfidenceNotLowered.selector, mockAsset));
        _ct().liftLowering(mockAsset, bytes32("none"));
        _ct().lowerTier(mockAsset, 1, bytes32("grounds"));
        vm.expectEmit(true, false, false, true, address(diamond));
        emit ConfidenceTierFacet.ConfidenceLoweringLifted(mockAsset, 1, bytes32("lifted"));
        _ct().liftLowering(mockAsset, bytes32("lifted"));
    }

    function test_confidence_stepRefusedWhileLapsed() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        _earn(1);
        _readHours(1);
        vm.warp(vm.getBlockTimestamp() + 7 hours);
        _refreshFeeds();
        vm.expectRevert(abi.encodeWithSelector(ConfidenceTierFacet.ConfidenceStepLapsed.selector, mockAsset, uint8(1)));
        _ct().callStep(mockAsset);
    }

    function test_confidence_stepRefusedWhileHoursFail() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        _earn(2);
        _readingSees(L_TIER1);
        _readHours(1);
        vm.expectRevert(
            abi.encodeWithSelector(ConfidenceTierFacet.ConfidenceStepPaused.selector, mockAsset, uint8(2), uint8(1))
        );
        _ct().callStep(mockAsset);
    }

    function test_confidence_topProvenOnceThenAtTop() public {
        // The shortest proving time the bounds allow (the top step's).
        _ct().setConfidenceTierConfig(
            LibVaipakam.ConfidenceTierConfig({
                firstStepHours: 0,
                topStepHours: 0,
                provingHours: 168,
                lossHours: 0,
                confidenceAgeSec: 0,
                readingWindowSec: 0
            })
        );
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        _earn(3);
        _readHours(169);
        vm.expectEmit(true, false, false, true, address(diamond));
        emit ConfidenceTierFacet.ProvenTierSet(mockAsset, 2, 3);
        vm.prank(rando);
        assertEq(_ct().callStep(mockAsset), 3);
        vm.expectRevert(abi.encodeWithSelector(ConfidenceTierFacet.ConfidenceAtTop.selector, mockAsset));
        _ct().callStep(mockAsset);
    }

    // ─── #4409 review: the reading walks the pool's liquidity levels (E) ─

    /// @dev Bitmap words set so far, per pool, so each tick adds its bit.
    mapping(address => mapping(int16 => uint256)) internal words;

    /// @dev Initialize `tick` (spacing 60) with `net`, as the pool records it.
    function _initTick(address pool, int24 tick, int128 net) internal {
        int24 c = tick / 60;
        // forge-lint: disable-next-line(unsafe-typecast)
        int16 w = int16(c >> 8);
        // forge-lint: disable-next-line(unsafe-typecast)
        words[pool][w] |= uint256(1) << uint8(uint24(c & 0xff));
        vm.mockCall(pool, abi.encodeWithSignature("tickBitmap(int16)", w), abi.encode(words[pool][w]));
        vm.mockCall(
            pool,
            abi.encodeWithSignature("ticks(int24)", tick),
            abi.encode(uint128(net < 0 ? uint128(-net) : uint128(net)) + 1, net, uint256(0), uint256(0), int56(0), uint160(0), uint32(0), true)
        );
    }

    /// @dev A sale of the asset runs down (asset is token0) or up.
    function _down() internal view returns (bool) {
        return mockAsset < mockWeth;
    }

    /// @dev The `j`-th spaced tick along the sale's path from the average
    ///      tick 0, crossing which changes the level by `change`.
    function _pathTick(address pool, int24 j, int256 change) internal {
        // Down subtracts the net, up adds it.
        int128 net = int128(_down() ? -change : change);
        _initTick(pool, _down() ? -60 * j : 60 * j, net);
    }

    /// @dev A pool at the average tick 0 whose present tick is `cur`.
    function _presentTick(address pool, int24 cur, uint128 liquidity) internal {
        vm.mockCall(
            pool,
            abi.encodeWithSignature("slot0()"),
            abi.encode(LibPoolRange.sqrtPriceX96AtTick(cur), cur, uint16(0), uint16(0), uint16(0), uint8(0), false)
        );
        vm.mockCall(pool, abi.encodeWithSignature("liquidity()"), abi.encode(liquidity));
    }

    function _uni() internal view returns (address) {
        return _poolAddr(mockUniFactory, mockAsset, mockWeth, 3000);
    }

    function _pancake() internal view returns (address) {
        return _poolAddr(mockPancakeFactory, mockAsset, mockWeth, 3000);
    }

    function _read()
        internal
        view
        returns (uint8 tier, address[] memory pools, address[] memory stopped, address[] memory unread)
    {
        (tier,,, pools, stopped, unread,,) = OracleFacet(address(diamond)).readConfidenceTier(mockAsset);
    }

    /// @dev A reading's three tiers: the capped figure's shown and at most,
    ///      and the live figure's at most (PRC-544, PRC-553).
    function _tierNow() internal view returns (uint8 tier) {
        (tier,,) = _tiers();
    }

    function _tiers() internal view returns (uint8 tier, uint8 tierAtMost, uint8 liveTier) {
        (tier, tierAtMost, liveTier,,,,,) = OracleFacet(address(diamond)).readConfidenceTier(mockAsset);
    }

    /// @notice The reading takes the window average, not the moment's depth.
    /// @custom:spec PRC-544 functional
    function test_reading_takesTheAverageNotThePresentDepth() public {
        _readingSees(L_TIER3);
        address pool = _uni();
        // Drained in this block, the price where it was: the level at the
        // average tick is the present one, so what was removed is gone from
        // the reading too (each stretch credits the lower of its level and
        // the average). Back in place, the reading credits the average.
        vm.mockCall(pool, abi.encodeWithSignature("liquidity()"), abi.encode(uint128(0)));
        assertEq(OracleFacet(address(diamond)).getLiquidityTier(mockAsset), 0);
        (uint8 tier, address[] memory pools,,) = _read();
        assertEq(tier, 0, "liquidity removed lowers the reading by what was removed");
        vm.mockCall(pool, abi.encodeWithSignature("liquidity()"), abi.encode(L_TIER3));
        (tier, pools,,) = _read();
        assertEq(tier, 3);
        assertEq(pools.length, 1);
        assertEq(pools[0], pool);
    }

    /// @notice A dust position whose edge sits at the average tick, held or
    ///         added in the reader's own transaction, does not lower it.
    /// @custom:spec PRC-544 functional
    function test_reading_dustAtTheMeanDoesNotLowerIt() public {
        _readingSees(L_TIER3);
        address pool = _uni();
        // A dust edge at the average tick and at the first spaced tick along
        // the sale: each ends one wei of liquidity.
        _initTick(pool, 0, _down() ? int128(1) : int128(-1));
        _pathTick(pool, 1, -1);
        (uint8 tier,,,) = _read();
        assertEq(tier, 3, "dust edges lower nothing that matters");
        // The same dust added in this transaction: present liquidity one
        // wei higher at the same tick.
        _presentTick(pool, 0, L_TIER3 + 1);
        (tier,,,) = _read();
        assertEq(tier, 3);
    }

    /// @notice Liquidity that ends along the sale's path lowers the reading
    ///         by exactly what ended there.
    /// @custom:spec PRC-544 functional
    function test_reading_removedLiquidityLowersByWhatWasRemoved() public {
        _readingSees(L_TIER3);
        address pool = _uni();
        // At the first spaced tick (60 ticks along) all but Tier-1 depth
        // ends: the $5M sale needs ~100 ticks and meets Tier-1 depth past it;
        // the $500k sale stays inside the first stretch.
        _pathTick(pool, 1, -int256(uint256(L_TIER3 - L_TIER1)));
        (uint8 tier,,,) = _read();
        assertEq(tier, 2);
    }

    /// @notice A position added for one transaction across a drop raises
    ///         that reading only, to at most the window average; a second
    ///         reading in the hour sets the verdict (PRC-545).
    /// @custom:spec PRC-544 functional
    /// @custom:spec PRC-545 functional
    function test_reading_oneTxPositionAcrossADropRaisesThatReadingOnly() public {
        _readingSees(L_TIER3);
        address pool = _uni();
        _pathTick(pool, 1, -int256(uint256(L_TIER3 - L_TIER1)));
        // The reader's own position over the drop: present liquidity is
        // higher and the drop is cancelled for this transaction.
        _presentTick(pool, 0, L_TIER3 * 4);
        _pathTick(pool, 1, 0);
        vm.prank(keeperBot);
        assertEq(_ct().recordReading(mockAsset), 3, "credited no more than the average");
        // The position is gone; the keeper's second reading, the gap later.
        vm.warp(vm.getBlockTimestamp() + LibConfidenceTier.CONFIRMATION_GAP_SEC);
        vm.roll(block.number + 1);
        _refreshFeeds();
        _presentTick(pool, 0, L_TIER3);
        _pathTick(pool, 1, -int256(uint256(L_TIER3 - L_TIER1)));
        vm.prank(keeperBot);
        assertEq(_ct().recordReading(mockAsset), 2);
        (bool has,, uint8 verdict,,) = _ct().getConfidenceHour(mockAsset, vm.getBlockTimestamp() / 1 hours);
        assertTrue(has);
        assertEq(verdict, 2, "two readings clear only what both clear");
    }

    /// @notice The level at the average tick is rebuilt from the present
    ///         one through the ticks crossed between them (E-1).
    /// @custom:spec PRC-544 functional
    function test_reading_levelAtTheAverageIsRebuiltFromThePresent() public {
        _readingSees(L_TIER3);
        address pool = _uni();
        // The price now sits 200 ticks from the average; a position of
        // L3 - L1 ended at the 180 tick on the way, so only Tier-1 depth is in
        // range now, and all of it is in range at the average. It ends far
        // enough out to carry a purchase of the largest size too.
        int24 cur = _down() ? int24(200) : int24(-200);
        _presentTick(pool, cur, L_TIER1);
        // Walking from the present to the average: down subtracts the net,
        // so the net is (L1 - L3) going down and (L3 - L1) going up.
        int256 gain = int256(uint256(L_TIER3 - L_TIER1));
        _initTick(pool, _down() ? int24(180) : int24(-180), int128(_down() ? -gain : gain));
        (uint8 tier,,,) = _read();
        assertEq(tier, 3, "the level at the average, not the present one");
    }

    /// @notice A level that would go below zero ends the walk: the pool is
    ///         not read at its average and, as the only pool, refuses the
    ///         reading (E-1, PRC-552).
    /// @custom:spec PRC-552 functional
    function test_reading_impossibleLevelIsNotRead() public {
        _readingSees(L_TIER3);
        address pool = _uni();
        int24 cur = _down() ? int24(120) : int24(-120);
        _presentTick(pool, cur, L_TIER1);
        int256 big = int256(uint256(L_TIER3));
        _initTick(pool, _down() ? int24(60) : int24(-60), int128(_down() ? big : -big));
        vm.expectRevert(abi.encodeWithSelector(OracleFacet.ReadingRefused.selector, mockAsset, pool));
        _read();
    }

    /// @dev Initialize `tick` of a spacing-1 pool with no net: a dust
    ///      position's edge, as anyone can place one.
    function _dustTick(address pool, int24 tick) internal {
        // forge-lint: disable-next-line(unsafe-typecast)
        int16 w = int16(tick >> 8);
        // forge-lint: disable-next-line(unsafe-typecast)
        words[pool][w] |= uint256(1) << uint8(uint24(tick) & 0xff);
        vm.mockCall(pool, abi.encodeWithSignature("tickBitmap(int16)", w), abi.encode(words[pool][w]));
        vm.mockCall(
            pool,
            abi.encodeWithSignature("ticks(int24)", tick),
            abi.encode(uint128(1), int128(0), uint256(0), uint256(0), int56(0), uint160(0), uint32(0), true)
        );
    }

    /// @dev `count` dust edges on a spacing-1 pool along the sale's path
    ///      from the average tick 0, each one a crossing of the sale walk.
    function _dustOnSalePath(address pool, uint256 count) internal {
        vm.mockCall(pool, abi.encodeWithSignature("tickSpacing()"), abi.encode(int24(1)));
        for (uint256 j; j < count; ++j) {
            // forge-lint: disable-next-line(unsafe-typecast)
            int24 k = int24(int256(j));
            // Down the walk meets the average tick itself first; up it starts
            // one tick above.
            _dustTick(pool, _down() ? -k : k + 1);
        }
    }

    /// @dev `count` dust edges on a spacing-1 pool along the sale's path
    ///      from the average tick 0, one every `gap` ticks.
    function _dustOnSalePathEvery(address pool, uint256 count, uint256 gap) internal {
        vm.mockCall(pool, abi.encodeWithSignature("tickSpacing()"), abi.encode(int24(1)));
        for (uint256 j; j < count; ++j) {
            // forge-lint: disable-next-line(unsafe-typecast)
            int24 k = int24(int256(j * gap));
            _dustTick(pool, _down() ? -k : k + 1);
        }
    }

    /// @dev Dust on every tick of a spacing-1 pool between its present tick,
    ///      200 ticks from the average on the side away from the sale (so
    ///      the sale walk meets none of it), and the average: more reads than
    ///      the bound holds, so the walk to the average stops at it.
    function _dustToMean(address pool, uint128 present) internal {
        _dustToMeanAcross(pool, present, 200);
    }

    /// @dev As {_dustToMean}, with the present tick `n` ticks from the
    ///      average and dust on each of them.
    function _dustToMeanAcross(address pool, uint128 present, uint256 n) internal {
        vm.mockCall(pool, abi.encodeWithSignature("tickSpacing()"), abi.encode(int24(1)));
        // forge-lint: disable-next-line(unsafe-typecast)
        int24 cur = _down() ? int24(int256(n)) : -int24(int256(n));
        _presentTick(pool, cur, present);
        for (uint256 j; j < n; ++j) {
            // forge-lint: disable-next-line(unsafe-typecast)
            int24 k = int24(int256(j));
            // Down from the present crosses mean < k <= cur; up, cur < k <= mean.
            _dustTick(pool, _down() ? k + 1 : -k);
        }
    }

    /// @dev The dust burned: a spacing-60 pool with nothing initialized.
    function _dustBurned(address pool) internal {
        vm.mockCall(pool, abi.encodeWithSignature("tickSpacing()"), abi.encode(int24(60)));
        vm.mockCall(pool, abi.encodeWithSignature("tickBitmap(int16)"), abi.encode(uint256(0)));
        // The dust helpers stay within words -1 and 0; their exact mocks
        // outrank the one above.
        for (int16 w = -1; w <= 0; ++w) {
            words[pool][w] = 0;
            vm.mockCall(pool, abi.encodeWithSignature("tickBitmap(int16)", w), abi.encode(uint256(0)));
        }
    }

    /// @dev A size the reading could not decide decides the tier: a
    ///      stranger's reading is refused and nothing is written (PRC-553).
    ///      `pool` is the pool that left it undecided, named in the figures.
    function _expectRefusedNothingWritten(address pool) internal {
        (uint8 tier, uint8 atMost,) = _tiers();
        assertGt(atMost, tier, "an undecided size decides the tier");
        (,, address[] memory stopped,) = _read();
        bool named;
        for (uint256 i; i < stopped.length; ++i) if (stopped[i] == pool) named = true;
        assertTrue(named, "the pool is named");
        vm.expectRevert(
            abi.encodeWithSelector(ConfidenceTierFacet.ReadingUndecided.selector, mockAsset, tier, atMost)
        );
        vm.prank(rando);
        _ct().recordReading(mockAsset);
        (bool has,,,,) = _ct().getConfidenceHour(mockAsset, vm.getBlockTimestamp() / 1 hours);
        assertFalse(has, "nothing written");
    }

    /// @notice Walk-bound ruling: on a spacing-1 pool (whose reach is wider
    ///         than the ceiling) dust that fills the bound exactly is read in
    ///         full. With one edge more the walk would reach the bound, but
    ///         this deep pool absorbs every tested size well before it, and
    ///         the walk ends once every size is decided (#4510): it is read in
    ///         full, not named, and nothing is lowered. (A walk that does stop
    ///         at the bound with a size open is named:
    ///         test_reading_undecidedPoolRefusesOnlyWhereItDecides.)
    /// @custom:spec PRC-544 functional
    /// @custom:spec PRC-553 functional
    function test_reading_dustAtTheReadBound() public {
        _readingSees(L_TIER3);
        address pool = _uni();
        // The reads besides the dust's own records: the word at the average
        // tick, and the words the walk passes on to the range's edge (one
        // more going down, where the average tick's word is left).
        uint256 overhead = _down() ? 3 : 2;
        _dustOnSalePath(pool, LibPoolRange.READ_CEILING - overhead);
        (uint8 tier,, address[] memory stopped,) = _read();
        assertEq(tier, 3, "the bound met exactly: read in full");
        assertEq(stopped.length, 0);
        _dustOnSalePath(pool, LibPoolRange.READ_CEILING - overhead + 1);
        (tier,, stopped,) = _read();
        assertEq(tier, 3, "one past it: every size decided before the bound");
        assertEq(stopped.length, 0, "not stopped, not named");
        (, uint8 atMost,) = _tiers();
        assertEq(atMost, 3, "never lowered");
        // Burned, the next reading records in full.
        _dustBurned(pool);
        vm.prank(rando);
        assertEq(_ct().recordReading(mockAsset), 3);
    }

    /// @notice Walk-bound ruling: dust between the present tick and the
    ///         average that spends the bound before the average is reached
    ///         leaves a deep pool's every size undecided (each could be
    ///         carried at the average depth), so the stranger's reading is
    ///         refused with nothing written, also with the dust minted in the
    ///         reader's own transaction.
    /// @custom:spec PRC-544 functional
    /// @custom:spec PRC-553 functional
    function test_reading_dustToTheMeanRefusesWhereItDecides() public {
        _readingSees(L_TIER3);
        address pool = _uni();
        _dustToMean(pool, L_TIER3);
        _expectRefusedNothingWritten(pool);
        _presentTick(pool, _down() ? int24(200) : int24(-200), L_TIER3 + 1);
        _expectRefusedNothingWritten(pool);
    }

    /// @notice Security's per-size gap (PRC-553): a walk stopped before the
    ///         average still decides each size. A shallow pool's larger
    ///         sizes, which its whole range could not carry at its average
    ///         depth, read failing; only the sizes it could carry are
    ///         undecided.
    /// @custom:spec PRC-553 functional
    function test_reading_stoppedBeforeTheMeanDecidesEachSize() public {
        _readingSees(L_TIER1);
        address pool = _uni();
        _dustToMean(pool, L_TIER1);
        (uint8 tier, uint8 atMost, uint8 live) = _tiers();
        assertEq(tier, 0, "nothing credited");
        assertEq(atMost, 1, "the larger sizes are shown to fail");
        assertEq(live, 3, "the live figure fails nothing it did not read");
        (,, address[] memory stopped,) = _read();
        assertEq(stopped.length, 1);
        assertEq(stopped[0], pool);
    }

    /// @notice #4083 r5: an undecided size counts only where it decides the
    ///         tier. A shallow pool's dust behind a deep pool that passes
    ///         every size changes nothing: the pool counts and is never
    ///         walked. The deep pool's dust refuses the reading, however the
    ///         shallow one reads.
    /// @custom:spec PRC-544 functional
    /// @custom:spec PRC-552 functional
    function test_reading_undecidedPoolRefusesOnlyWhereItDecides() public {
        _readingSees(L_TIER3);
        _mockPool(mockPancakeFactory, mockAsset, 3000, L_TIER1);
        MockV3PoolOracle.history(_pancake(), int24(0), L_TIER1, 1 hours);
        _dustToMean(_pancake(), L_TIER1);
        // The deep pool holds more of both tokens: read first each way.
        deal(mockWeth, _uni(), 2e30);
        deal(mockAsset, _uni(), 2e30);
        (uint8 tier, address[] memory pools, address[] memory stopped,) = _read();
        assertEq(tier, 3, "the deep pool passes every size");
        assertEq(pools.length, 2);
        assertEq(stopped.length, 0, "decided before the dusted pool is walked");
        // The dust on the deep pool instead: its sizes decide the tier.
        _dustBurned(_pancake());
        _presentTick(_pancake(), 0, L_TIER1);
        _dustToMean(_uni(), L_TIER3);
        _expectRefusedNothingWritten(_uni());
    }

    /// @notice #4083 r5: a size shown to fail reads failing, budget or not:
    ///         its least impact over the walked part is already past the
    ///         bound, or the rest of the range could not carry what is left
    ///         even if all of it were credited the average depth. A shallow
    ///         dense pool reads failing, not refused.
    /// @custom:spec PRC-544 functional
    function test_reading_shallowDensePoolReadsFailingNotRefused() public {
        _readingSees(L_TIER1);
        _dustOnSalePath(_uni(), LibPoolRange.READ_CEILING);
        // At 2%: $50k passes inside the walked ticks; the rest of the range
        // at Tier-1 depth cannot carry $500k.
        (uint8 tier,, address[] memory stopped,) = _read();
        assertEq(tier, 1);
        assertEq(stopped.length, 1, "named");
        vm.prank(rando);
        assertEq(_ct().recordReading(mockAsset), 1, "recorded");
        // At 0.5% the range is short enough to be read whole through the
        // dust, and the larger sizes still fail.
        ConfigFacet(address(diamond)).setLiquiditySlippageBps(50);
        (tier,,,) = _read();
        assertLt(tier, 3);
    }

    /// @notice A tick record that cannot be read (the pool's own data) ends
    ///         the walk where it stands: nothing past it is credited and the
    ///         reading names the pool.
    /// @custom:spec PRC-544 functional
    function test_reading_unreadableTickEndsTheWalkAndIsNamed() public {
        _readingSees(L_TIER3);
        address pool = _uni();
        vm.mockCall(pool, abi.encodeWithSignature("tickBitmap(int16)"), abi.encode(type(uint256).max));
        vm.mockCallRevert(pool, abi.encodeWithSignature("ticks(int24)"), bytes("no"));
        (uint8 tier,, address[] memory stopped,) = _read();
        assertEq(stopped.length, 1);
        assertEq(stopped[0], pool);
        assertLe(tier, 2);
    }

    /// @notice The keeper and a stranger take the same reading through the
    ///         one entry; the host itself answers the Diamond alone (E-5).
    /// @custom:spec PRC-544 functional
    function test_reading_keeperAndStrangerAreEqual() public {
        _readingSees(L_TIER3);
        _pathTick(_uni(), 1, -int256(uint256(L_TIER3 - L_TIER2)));
        vm.prank(keeperBot);
        uint8 k = _ct().recordReading(mockAsset);
        vm.prank(rando);
        uint8 r = _ct().recordReading(mockAsset);
        assertEq(k, r);
        assertEq(k, 2);
        vm.prank(keeperBot);
        vm.expectRevert(IVaipakamErrors.UnauthorizedCrossFacetCall.selector);
        ConfidenceReadingFacet(address(diamond)).readPools(mockAsset, new address[](0), new uint256[](4));
    }

    /// @notice A material pool whose present price is off the band refuses
    ///         the whole reading, and nothing is written (PRC-552).
    /// @custom:spec PRC-552 functional
    function test_reading_materialOffBandRefuses() public {
        _readingSees(L_TIER3);
        address pool = _uni();
        _presentTick(pool, 400, L_TIER3); // band is 300 ticks
        vm.expectRevert(abi.encodeWithSelector(OracleFacet.ReadingRefused.selector, mockAsset, pool));
        vm.prank(rando);
        _ct().recordReading(mockAsset);
        (bool has,,,,) = _ct().getConfidenceHour(mockAsset, vm.getBlockTimestamp() / 1 hours);
        assertFalse(has, "nothing written");
        // A later block, the price back: the reading records.
        vm.roll(block.number + 1);
        _presentTick(pool, 0, L_TIER3);
        vm.prank(rando);
        assertEq(_ct().recordReading(mockAsset), 3);
    }

    /// @notice The deepest pool moved in the reader's own transaction
    ///         refuses the reading, whatever the other pools read.
    /// @custom:spec PRC-552 functional
    function test_reading_deepestPoolMovedRefuses() public {
        _readingSees(L_TIER3);
        _mockPool(mockPancakeFactory, mockAsset, 3000, L_TIER1);
        MockV3PoolOracle.history(_pancake(), int24(0), L_TIER1, 1 hours);
        _presentTick(_uni(), -400, L_TIER3);
        vm.expectRevert(abi.encodeWithSelector(OracleFacet.ReadingRefused.selector, mockAsset, _uni()));
        _read();
    }

    /// @notice An immaterial pool off the band gives nothing and is named.
    /// @custom:spec PRC-552 functional
    function test_reading_immaterialOffBandIsNamedAndCountsNothing() public {
        _readingSees(L_TIER3);
        _mockPool(mockPancakeFactory, mockAsset, 3000, L_TIER1);
        MockV3PoolOracle.history(_pancake(), int24(0), L_TIER1, 1 hours);
        _presentTick(_pancake(), 400, L_TIER1);
        (uint8 tier, address[] memory pools,, address[] memory unread) = _read();
        assertEq(tier, 3);
        assertEq(pools.length, 1);
        assertEq(pools[0], _uni());
        assertEq(unread.length, 1);
        assertEq(unread[0], _pancake());
        // It counts nothing: alone, the deep pool off the band, the shallow
        // one does not stand in for it.
        _presentTick(_uni(), 400, L_TIER3);
        vm.expectRevert(abi.encodeWithSelector(OracleFacet.ReadingRefused.selector, mockAsset, _uni()));
        _read();
    }

    /// @notice Two pools of equal depth are both material: either off the
    ///         band refuses (PRM-115, at least half the deepest).
    /// @custom:spec PRC-552 functional
    function test_reading_twoEqualDepthPoolsAreBothMaterial() public {
        _readingSees(L_TIER3);
        _mockPool(mockPancakeFactory, mockAsset, 3000, L_TIER3);
        MockV3PoolOracle.history(_pancake(), int24(0), L_TIER3, 1 hours);
        _presentTick(_pancake(), 400, L_TIER3);
        vm.expectRevert(abi.encodeWithSelector(OracleFacet.ReadingRefused.selector, mockAsset, _pancake()));
        _read();
    }

    /// @dev A spacing-1 pool beside the reading's own, at `factory`/`fee`,
    ///      as deep as it, holding `quote` of the quote token; with `dust`,
    ///      dust between its present tick and its average that spends one
    ///      pool's whole bound before the average is reached (so its every
    ///      size is undecided).
    function _dustyPool(address factory, uint24 fee, uint256 quote, uint256 dust) internal returns (address pool) {
        _mockPool(factory, mockAsset, fee, L_TIER3);
        pool = _poolAddr(factory, mockAsset, mockWeth, fee);
        MockV3PoolOracle.history(pool, int24(0), L_TIER3, 1 hours);
        deal(mockWeth, pool, quote);
        if (dust != 0) _dustToMean(pool, L_TIER3);
    }

    /// @dev Five pools, each with more dust than one pool's bound holds,
    ///      ranked by quote worth from `richest` down; together they hold
    ///      more than the total bound.
    function _fiveDustyPools(uint256 richest) internal returns (address[5] memory p) {
        uint256 d = 1;
        p[0] = _dustyPool(mockPancakeFactory, 3000, richest, d);
        p[1] = _dustyPool(mockPancakeFactory, 500, richest - 1, d);
        p[2] = _dustyPool(mockUniFactory, 500, richest - 2, d);
        p[3] = _dustyPool(mockPancakeFactory, 2500, richest - 3, d);
        p[4] = _dustyPool(mockUniFactory, 100, richest - 4, d);
    }

    function _named(address[] memory list, address pool) internal pure returns (bool) {
        for (uint256 i; i < list.length; ++i) {
            if (list[i] == pool) return true;
        }
        return false;
    }

    /// @notice total-bound ruling: a pool whose quote balance is below the least a sale
    ///         must be paid fails that size exactly, with no walk, however
    ///         deep its liquidity reads.
    /// @custom:spec PRC-544 functional
    function test_reading_quoteBalanceBelowTheLeastPaymentFailsWithoutAWalk() public {
        _readingSees(L_TIER3);
        deal(mockWeth, _uni(), 0);
        vm.expectCall(_uni(), abi.encodePacked(bytes4(keccak256("tickBitmap(int16)"))), 0);
        (uint8 tier, uint8 atMost, uint8 live) = _tiers();
        assertEq(tier, 0);
        assertEq(atMost, 0, "failed, not undecided");
        assertEq(live, 0);
    }

    /// @notice total-bound ruling: the total read bound spent by dusty pools never fails a
    ///         size. With no pool read clearing a size, every size is
    ///         undecided, the pools not reached are named, and a stranger's
    ///         reading is refused with nothing written (PRC-553).
    /// @custom:spec PRC-553 functional
    function test_reading_totalBoundLeavesUnclearedSizesUndecided() public {
        _readingSees(L_TIER3);
        // The reading's own clean pool holds least, so it is reached last.
        deal(mockWeth, _uni(), 1e27);
        address[5] memory p = _fiveDustyPools(1e30);
        (uint8 tier, uint8 atMost,) = _tiers();
        assertEq(tier, 0);
        assertEq(atMost, 3, "undecided, never failed");
        (,, address[] memory stopped,) = _read();
        assertTrue(_named(stopped, p[4]), "a pool not reached is named");
        assertTrue(_named(stopped, _uni()), "the clean pool not reached is named");
        vm.expectRevert(abi.encodeWithSelector(ConfidenceTierFacet.ReadingUndecided.selector, mockAsset, 0, 3));
        _strangerRead();
    }

    /// @notice total-bound ruling and the reading gas ruling: the richest pool is read
    ///         first, and once it clears every tested size the walk stops,
    ///         so the dusty pools behind it are never walked and nothing is
    ///         left stopped.
    /// @custom:spec PRC-553 functional
    function test_reading_sizeClearedStopsTheWalk() public {
        _readingSees(L_TIER3);
        // Richest in both tokens: read first for the sale and the purchase.
        deal(mockWeth, _uni(), 2e30);
        deal(mockAsset, _uni(), 2e30);
        address[5] memory p = _fiveDustyPools(1e30);
        for (uint256 i; i < 5; ++i) {
            vm.expectCall(p[i], abi.encodePacked(bytes4(keccak256("tickBitmap(int16)"))), 0);
        }
        (uint8 tier, uint8 atMost,) = _tiers();
        assertEq(tier, 3);
        assertEq(atMost, 3);
        (, address[] memory pools, address[] memory stopped,) = _read();
        assertEq(stopped.length, 0, "decided before the bound");
        assertEq(pools.length, 6, "every pool found still counts");
        assertEq(_strangerRead(), 3);
    }

    /// @notice The reading gas ruling keeps PRC-552 whole: a material pool
    ///         off the band refuses the reading even when the sizes were
    ///         decided before it would have been walked.
    /// @custom:spec PRC-552 functional
    function test_reading_materialOffBandRefusesAfterTheSizesAreDecided() public {
        _readingSees(L_TIER3);
        deal(mockWeth, _uni(), 2e30);
        address p = _dustyPool(mockPancakeFactory, 3000, 1e30, 0);
        _presentTick(p, 400, L_TIER3);
        vm.expectRevert(abi.encodeWithSelector(OracleFacet.ReadingRefused.selector, mockAsset, p));
        _read();
    }

    /// @notice #4510 review (the shared bound across pools): a walk ends
    ///         once every size it can decide is decided, and the reads it
    ///         did not need stay in the reading's total bound for the pools
    ///         after it. Intended, under the reading gas ruling (stop once
    ///         every size is decided): a later pool decides a size only from
    ///         its own reads, and a size it still cannot reach stays
    ///         undecided (PRC-553). The earlier walk spent a pool's whole
    ///         bound however early its sizes were decided, so the same later
    ///         pool could be left stopped with a size undecided.
    ///
    ///         Here a shallow pool read first (it holds the most quote) has
    ///         dust over its whole bound on the sale's path, which is the
    ///         sale's whole share; the deep pool read after it needs reads
    ///         too. The shallow pool's
    ///         verdicts are decided early, so the deep pool is read in full
    ///         and clears every size: the reading is the one it gives with
    ///         the shallow pool's dust burned, and records.
    /// @custom:spec PRC-553 functional
    function test_reading_readsAPoolDidNotNeedReachTheNextPool() public {
        _readingSees(L_TIER3);
        address deep = _uni();
        // The deep pool's walk to its average needs reads of its own, where
        // a whole per-pool bound spent before it would leave the sale none.
        _dustToMeanAcross(deep, L_TIER3, 30);
        deal(mockWeth, deep, 1e27);
        _mockPool(mockPancakeFactory, mockAsset, 3000, L_TIER1);
        address shallow = _pancake();
        MockV3PoolOracle.history(shallow, int24(0), L_TIER1, 1 hours);
        deal(mockWeth, shallow, 1e30);
        // Dust on every second tick out to the range's edge: more edges
        // than one pool's bound holds, but the larger sizes are shown to
        // fail about halfway out, once the price reached is past the bound.
        _dustOnSalePathEvery(shallow, LibPoolRange.READ_CEILING + 8, 2);
        // At the default 2% bound the range reaches past the last edge, so
        // a walk that read the whole range would meet more edges than its
        // bound and spend all of it, leaving the deep pool too few reads.
        assertGt(LibPoolRange.saleRangeTicks(200), 2 * (LibPoolRange.READ_CEILING + 8));

        (uint8 tier, uint8 atMost, uint8 live) = _tiers();
        assertEq(tier, 3, "the deep pool, read after, clears every size");
        assertEq(atMost, 3);
        assertEq(live, 3);
        (, address[] memory pools, address[] memory stopped,) = _read();
        assertEq(pools.length, 2);
        assertFalse(_named(stopped, shallow), "the shallow pool's sizes are decided before its bound");
        assertFalse(_named(stopped, deep), "the deep pool is read in full");
        assertEq(_strangerRead(), 3, "decided: the reading records");

        // The same reading with the shallow pool's dust burned.
        _dustBurned(shallow);
        (uint8 clean, uint8 cleanAtMost, uint8 cleanLive) = _tiers();
        assertEq(clean, tier, "the earlier pool's dust does not change the verdict");
        assertEq(cleanAtMost, atMost);
        assertEq(cleanLive, live);
    }

    /// @notice total-bound ruling: the pool that cleared the highest size in the asset's
    ///         last recorded keeper reading is read first next time, ahead
    ///         of richer pools, so dust elsewhere cannot crowd it out.
    /// @custom:spec PRC-553 functional
    function test_reading_lastKeeperClearerIsReadFirst() public {
        _readingSees(L_TIER3);
        assertEq(_keeperRead(), 3);
        assertEq(_ct().getConfidenceTier(mockAsset).leadPool, _uni(), "the clearer is kept");
        deal(mockWeth, _uni(), 1e27);
        _fiveDustyPools(1e30);
        (uint8 tier,,) = _tiers();
        assertEq(tier, 3, "read first, it still clears");
    }

    /// @notice total-bound ruling: only a recorded keeper reading names the pool read
    ///         first; a stranger's reading leaves it as it was.
    function test_reading_strangerDoesNotSetTheLeadPool() public {
        _readingSees(L_TIER3);
        assertEq(_strangerRead(), 3);
        assertEq(_ct().getConfidenceTier(mockAsset).leadPool, address(0));
    }

    // ─── Row 60b: a size counts for a sale and a purchase alike ─────────

    /// @dev The `j`-th spaced tick along the purchase's path from the average
    ///      tick 0, the way a sale does not go; crossing it changes the
    ///      level by `change`.
    function _buyTick(address pool, int24 j, int256 change) internal {
        // Down subtracts the net, up adds it.
        int128 net = int128(_down() ? change : -change);
        _initTick(pool, _down() ? 60 * j : -60 * j, net);
    }

    /// @dev All but Tier-1 depth ends one step along a path.
    int256 internal constant DROP = -int256(uint256(L_TIER3 - L_TIER1));

    /// @notice Deep for a sale, thin for a purchase: the reading is the
    ///         purchase's, in the capped figure and in the live one.
    /// @custom:spec PRC-544 functional
    function test_reading_deepBelowThinAboveIsThePurchases() public {
        _readingSees(L_TIER3);
        _buyTick(_uni(), 1, DROP);
        (uint8 tier, uint8 atMost, uint8 live) = _tiers();
        assertEq(tier, 2);
        assertEq(atMost, 2);
        assertEq(live, 2, "the purchase fails the step");
    }

    /// @notice The mirror: deep for a purchase, thin for a sale.
    /// @custom:spec PRC-544 functional
    function test_reading_thinBelowDeepAboveIsTheSales() public {
        _readingSees(L_TIER3);
        _pathTick(_uni(), 1, DROP);
        (uint8 tier, uint8 atMost, uint8 live) = _tiers();
        assertEq(tier, 2);
        assertEq(atMost, 2);
        assertEq(live, 2);
    }

    /// @notice Each direction takes its own best pool: two pools, each deep
    ///         one way only, carry the tier together, and a recorded keeper
    ///         reading keeps the pool that led each way.
    /// @custom:spec PRC-544 functional
    function test_reading_eachDirectionTakesItsOwnBestPool() public {
        _readingSees(L_TIER3);
        _mockPool(mockPancakeFactory, mockAsset, 3000, L_TIER3);
        MockV3PoolOracle.history(_pancake(), int24(0), L_TIER3, 1 hours);
        _buyTick(_uni(), 1, DROP);
        _pathTick(_pancake(), 1, DROP);
        assertEq(_keeperRead(), 3);
        ConfidenceTierFacet.ConfidenceView memory v = _ct().getConfidenceTier(mockAsset);
        assertEq(v.leadPool, _uni(), "led the sale");
        assertEq(v.purchaseLeadPool, _pancake(), "led the purchase");
    }

    /// @notice A pool that holds too little of the asset can't sell it: a
    ///         purchase fails there with no walk, as a sale fails where the
    ///         pool holds too little of the quote asset.
    /// @custom:spec PRC-544 functional
    function test_reading_poolWithTooLittleOfTheAssetFailsThePurchase() public {
        _readingSees(L_TIER3);
        deal(mockAsset, _uni(), 0);
        (uint8 tier, uint8 atMost, uint8 live) = _tiers();
        assertEq(tier, 0);
        assertEq(atMost, 0);
        assertEq(live, 0);
    }

    /// @notice A purchase left undecided by a read bound neither clears a
    ///         step nor fails it: a stranger's reading is refused, and a
    ///         keeper's leaves the held step where it is.
    /// @custom:spec PRC-553 functional
    function test_reading_undecidedPurchaseNeitherClearsNorFails() public {
        // Deep enough for the largest size, and thin enough that carrying it
        // takes more ticks than one pool's reads.
        _readingSees(L_TIER3 * 2 / 5);
        assertEq(_tierNow(), 3, "clears without the dust");
        address pool = _uni();
        vm.mockCall(pool, abi.encodeWithSignature("tickSpacing()"), abi.encode(int24(1)));
        for (uint256 j; j < 2 * LibPoolRange.TOTAL_READ_CEILING; ++j) {
            // forge-lint: disable-next-line(unsafe-typecast)
            int24 k = int24(int256(j));
            _dustTick(pool, _down() ? k + 1 : -k);
        }
        (uint8 tier, uint8 atMost, uint8 live) = _tiers();
        assertLt(tier, 3, "not shown to clear");
        assertEq(atMost, 3, "and not shown to fail");
        assertEq(live, 3);
        (,, address[] memory stopped,) = _read();
        assertTrue(_named(stopped, pool), "the pool is named");
    }

    // ─── W9: keeper-only hour verdicts and refused hours (PRC-545, PRC-554) ──

    /// @dev Move to a minute into the next hour, a new block, feeds fresh.
    function _nextHour() internal {
        vm.warp((vm.getBlockTimestamp() / 1 hours + 1) * 1 hours + 60);
        vm.roll(block.number + 1);
        _refreshFeeds();
    }

    /// @dev Move `sec` seconds on, in a new block, feeds fresh.
    function _after(uint256 sec) internal {
        vm.warp(vm.getBlockTimestamp() + sec);
        vm.roll(block.number + 1);
        _refreshFeeds();
    }

    function _keeperRead() internal returns (uint8) {
        vm.prank(keeperBot);
        return _ct().recordReading(mockAsset);
    }

    function _strangerRead() internal returns (uint8) {
        vm.prank(rando);
        return _ct().recordReading(mockAsset);
    }

    function _hourNow()
        internal
        view
        returns (bool has, bool counts, uint8 verdict, uint8 failsDownTo, bool refused)
    {
        return _ct().getConfidenceHour(mockAsset, vm.getBlockTimestamp() / 1 hours);
    }

    /// @notice One keeper reading says nothing; a second clears only once it
    ///         is the confirmation gap after the first (PRM-116).
    /// @custom:spec PRC-545 functional
    function test_hour_clearNeedsTwoKeeperReadingsTheGapApart() public {
        _readingSees(L_TIER3);
        _nextHour();
        _keeperRead();
        (bool has,, uint8 verdict, uint8 failsTo,) = _hourNow();
        assertTrue(has, "the keeper's reading is recorded");
        assertEq(verdict, 0, "one reading clears nothing");
        assertEq(failsTo, 3, "and fails nothing");
        _after(LibConfidenceTier.CONFIRMATION_GAP_SEC - 1);
        _keeperRead();
        (,, verdict,,) = _hourNow();
        assertEq(verdict, 0, "a second reading inside the gap clears nothing");
        _after(1);
        _keeperRead();
        (,, verdict, failsTo,) = _hourNow();
        assertEq(verdict, 3, "the gap after the first: both clear");
        assertEq(failsTo, 3);
    }

    /// @notice Strangers' readings are published and change nothing: no
    ///         hour verdict, no keep-alive, no failing (PRC-528).
    /// @custom:spec PRC-528 functional
    /// @custom:spec PRC-527 functional
    function test_hour_strangersReadingsChangeNothing() public {
        _readingSees(L_TIER3);
        _nextHour();
        _strangerRead();
        _after(LibConfidenceTier.CONFIRMATION_GAP_SEC);
        _strangerRead();
        (bool has,,,,) = _hourNow();
        assertFalse(has, "no verdict from strangers");
        // A held step lapses with stranger readings alone.
        _earn(1);
        _readHours(1);
        for (uint256 i; i < 7; ++i) {
            _nextHour();
            _strangerRead();
            _after(LibConfidenceTier.CONFIRMATION_GAP_SEC);
            _strangerRead();
        }
        ConfidenceTierFacet.ConfidenceView memory v = _ct().getConfidenceTier(mockAsset);
        assertTrue(v.lapsed, "stranger readings keep nothing alive");
        assertEq(v.held, 1);
        // Below it, two stranger readings fail nothing.
        _readHours(3);
        _readingSees(uint128(1e20)); // below the first step
        _nextHour();
        _strangerRead();
        _after(LibConfidenceTier.CONFIRMATION_GAP_SEC);
        _strangerRead();
        _nextHour();
        _keeperRead();
        v = _ct().getConfidenceTier(mockAsset);
        assertEq(v.failingHours, 0, "stranger readings fail nothing");
    }

    /// @notice Failing needs two keeper readings below the step as the pool
    ///         stands, the gap apart; one below and one clear does neither.
    /// @custom:spec PRC-545 functional
    function test_hour_failNeedsTwoKeeperReadingsBelowAsItStands() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        _earn(2);
        // lapse ruling: an hour that clears the held step, so it reads through the
        // hours below.
        _readHours(1);
        _readingSees(L_TIER1);
        _keeperRead();
        _after(LibConfidenceTier.CONFIRMATION_GAP_SEC);
        _readingSees(L_TIER3);
        _keeperRead();
        (,, uint8 verdict, uint8 failsTo,) = _hourNow();
        assertEq(failsTo, 3, "one reading below fails nothing");
        assertEq(verdict, 1, "a reading below as it stands blocks the clear");
        _nextHour();
        _keeperRead();
        assertEq(_ct().getConfidenceTier(mockAsset).failingHours, 0);
        assertEq(_ct().getConfidenceTier(mockAsset).readsAs, 2);
        // Two below, the gap apart.
        _readingSees(L_TIER1);
        _keeperRead();
        _after(LibConfidenceTier.CONFIRMATION_GAP_SEC);
        _keeperRead();
        (,,, failsTo,) = _hourNow();
        assertEq(failsTo, 1, "both below at live: fails down to 1");
        _nextHour();
        _keeperRead();
        ConfidenceTierFacet.ConfidenceView memory v = _ct().getConfidenceTier(mockAsset);
        assertEq(v.failingHours, 1);
        assertEq(v.readsAs, 1);
    }

    /// @notice An average dragged down while the pool stands deep fails
    ///         nothing: failing is read at live liquidity (DE-7).
    /// @custom:spec PRC-544 functional
    /// @custom:spec PRC-545 functional
    function test_hour_averageDraggedDownFailsNothing() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        _earn(2);
        // lapse ruling: an hour that clears the held step, so it reads through the
        // hours below.
        _readHours(1);
        _readingSees(L_TIER1);
        _presentTick(_uni(), 0, L_TIER3);
        (uint8 tier,, uint8 live) = _tiers();
        assertEq(tier, 1, "capped at the dragged average");
        assertEq(live, 3, "the pool as it stands");
        _keeperRead();
        _after(LibConfidenceTier.CONFIRMATION_GAP_SEC);
        _keeperRead();
        (,, uint8 verdict, uint8 failsTo,) = _hourNow();
        assertEq(failsTo, 3, "fails nothing");
        assertEq(verdict, 1, "clears only what the capped figure clears");
        _nextHour();
        _keeperRead();
        ConfidenceTierFacet.ConfidenceView memory v = _ct().getConfidenceTier(mockAsset);
        assertEq(v.failingHours, 0);
        assertEq(v.held, 2);
        assertEq(v.readsAs, 2);
    }

    /// @notice A refused keeper reading marks its hour refused: held steps
    ///         are not lost by silence and the hour counts nothing, but a
    ///         refused hour clears nothing, so the held step lapses (lapse ruling).
    ///         A stranger's refused reading reverts.
    /// @custom:spec PRC-554 functional
    /// @custom:spec PRC-527 functional
    /// @custom:spec PRC-552 functional
    function test_hour_refusedKeeperHoursLapseButLoseNothing() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        _earn(1);
        _presentTick(_uni(), 400, L_TIER3);
        vm.expectRevert(abi.encodeWithSelector(OracleFacet.ReadingRefused.selector, mockAsset, _uni()));
        _strangerRead();
        for (uint256 i; i < 26; ++i) {
            _nextHour();
            vm.expectEmit(true, true, false, true, address(diamond));
            emit ConfidenceTierFacet.ConfidenceReadingRefused(
                mockAsset, vm.getBlockTimestamp() / 1 hours, _uni(), keeperBot
            );
            _keeperRead();
            (bool has, bool counts,,, bool refused) = _hourNow();
            assertFalse(has);
            assertFalse(counts);
            assertTrue(refused);
        }
        ConfidenceTierFacet.ConfidenceView memory v = _ct().getConfidenceTier(mockAsset);
        assertEq(v.held, 1, "not lost by silence");
        assertTrue(v.lapsed, "lapsed: no hour cleared it");
        assertEq(v.readsAs, 0);
        assertEq(v.failingHours, 0);
    }

    // ─── lapse ruling: the lapse keys on the last hour that cleared the step ─────

    /// @notice A held step reads until the confidence age has run from the
    ///         end of the last ended hour that cleared it, and not a second
    ///         longer, whatever the keeper read since.
    /// @custom:spec PRC-527 functional
    function test_lapse_runsFromTheLastClearingHour() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        _earn(1);
        ConfidenceTierFacet.ConfidenceView memory v = _ct().getConfidenceTier(mockAsset);
        uint256 lastCleared = vm.getBlockTimestamp() / 1 hours - 1;
        uint256 until = (lastCleared + 1) * 1 hours + LibConfidenceTier.confidenceAgeSec();
        assertEq(v.heldLapseAt, until);
        vm.warp(until);
        _refreshFeeds();
        assertEq(_ct().getConfidenceTier(mockAsset).readsAs, 1, "at the age: still reads");
        vm.warp(until + 1);
        _refreshFeeds();
        v = _ct().getConfidenceTier(mockAsset);
        assertTrue(v.lapsed, "one second after: lapsed");
        assertEq(v.readsAs, 0);
        assertEq(v.held, 1, "a lapse is not a loss");
    }

    /// @notice Codex #4509 r5: an hour the held step lapses in, after that
    ///         hour's first keeper reading, does not count toward a step up.
    /// @custom:spec PRC-527 functional
    function test_lapse_hourItLapsesInDoesNotCountTowardAStepUp() public {
        LibVaipakam.ConfidenceTierConfig memory cfg;
        cfg.confidenceAgeSec = 6 hours + 30 minutes;
        _ct().setConfidenceTierConfig(cfg);
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        _earn(1);
        uint256 lastCleared = vm.getBlockTimestamp() / 1 hours - 1;
        uint256 until = (lastCleared + 1) * 1 hours + 6 hours + 30 minutes;
        uint256 lapseHour = until / 1 hours;
        assertEq(_hourCounts(lapseHour), false, "no reading yet");
        // A reading before the lapse marks the hour as counting...
        vm.warp(until - 5 minutes);
        vm.roll(block.number + 1);
        _refreshFeeds();
        _keeperRead();
        assertTrue(_hourCounts(lapseHour), "before the lapse");
        // ...and one after it takes the hour out.
        _after(10 minutes);
        _keeperRead();
        assertFalse(_hourCounts(lapseHour), "the hour it lapsed in");
    }

    function _hourCounts(uint256 hour) internal view returns (bool) {
        (, bool counts,,,) = _ct().getConfidenceHour(mockAsset, hour);
        return counts;
    }

    /// @notice The same with no reading after the lapse in its hour: the
    ///         next write, settling that hour, takes it out.
    /// @custom:spec PRC-527 functional
    function test_lapse_hourItLapsesInUncountedWhenSettled() public {
        LibVaipakam.ConfidenceTierConfig memory cfg;
        cfg.confidenceAgeSec = 6 hours + 30 minutes;
        _ct().setConfidenceTierConfig(cfg);
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        _earn(1);
        uint256 lastCleared = vm.getBlockTimestamp() / 1 hours - 1;
        uint256 until = (lastCleared + 1) * 1 hours + 6 hours + 30 minutes;
        uint256 lapseHour = until / 1 hours;
        vm.warp(until - 10 minutes);
        vm.roll(block.number + 1);
        _refreshFeeds();
        _keeperRead();
        _after(LibConfidenceTier.CONFIRMATION_GAP_SEC);
        _keeperRead();
        assertTrue(_hourCounts(lapseHour), "both readings before the lapse");
        _nextHour();
        // The reads leave the hour out before any write has said so.
        assertFalse(_hourCounts(lapseHour), "left out as soon as it lapsed");
        uint256 stated = _ct().getConfidenceTier(mockAsset).counted;
        _keeperRead();
        assertFalse(_hourCounts(lapseHour), "taken out when the hour was settled");
        assertEq(_ct().getConfidenceTier(mockAsset).counted, stated, "the write changes no figure the read gave");
    }

    /// @notice Codex #4509 r4, the one lapse rule walked through every held
    ///         step: with step 2 held, both steps last cleared at T; the
    ///         keeper keeps reading with no verdict; step 1 alone then clears
    ///         three hours ending T+29h..T+31h. Step 1's lapse (from T+6h)
    ///         runs past the first steps' 24 hours before the third of them
    ///         ends, so it is not restored: step 2 waits again, then step 1
    ///         does, by its own lapse. Restored inside the 24 hours, the same
    ///         three hours would restore step 1 alone (the r3 test).
    /// @custom:spec PRC-527 functional
    function test_lapse_everyHeldStep_lapseWaitAgainAndRestoreOneRule() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        _earn(2);
        for (uint256 i; i < 28; ++i) {
            _nextHour();
            _keeperRead(); // one reading an hour: no verdict, not silence
        }
        _readingSees(L_TIER1); // the hours clear step 1 only
        _presentTick(_uni(), 0, L_TIER3);
        _readHours(3);
        ConfidenceTierFacet.ConfidenceView memory v = _ct().getConfidenceTier(mockAsset);
        assertEq(v.held, 0, "both steps lapsed past 24h: both wait again");
        assertEq(v.readsAs, 0);
    }

    /// @notice Codex #4509 r3: with step 2 held, both steps lapse. One hour
    ///         clearing step 1 does not make it read again: a lapsed step
    ///         below the held one needs the same three clearing hours in a
    ///         row as the held step, and step 2 its own three after that.
    /// @custom:spec PRC-527 functional
    function test_lapse_lowerStepLapsedWithTheHeldOneNeedsThreeHours() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        _earn(2);
        vm.warp(vm.getBlockTimestamp() + 7 hours); // both steps lapse
        _nextHour();
        _readingSees(L_TIER1); // the hours clear step 1 only
        _presentTick(_uni(), 0, L_TIER3);
        _readHours(1);
        ConfidenceTierFacet.ConfidenceView memory v = _ct().getConfidenceTier(mockAsset);
        assertEq(v.held, 2);
        assertEq(v.readsAs, 0, "one clearing hour: step 1 still lapsed");
        _readHours(1);
        assertEq(_ct().getConfidenceTier(mockAsset).readsAs, 0, "two hours");
        _readHours(1);
        assertEq(_ct().getConfidenceTier(mockAsset).readsAs, 1, "three hours in a row: step 1 reads");
        _readingSees(L_TIER3);
        _readHours(2);
        assertEq(_ct().getConfidenceTier(mockAsset).readsAs, 1, "step 2 restoring");
        _readHours(1);
        assertEq(_ct().getConfidenceTier(mockAsset).readsAs, 2, "step 2 restored");
    }

    /// @notice Codex #4509 r2: with a confidence age that is not a whole
    ///         number of hours the lapse falls inside an hour. An hour whose
    ///         clearing readings all came before the lapse does not undo it
    ///         when it is finalized, and does not count toward restoring:
    ///         three clearing hours that begin after the lapse are needed.
    /// @custom:spec PRC-527 functional
    function test_lapse_insideAnHour_keptWhenTheHourClears() public {
        LibVaipakam.ConfidenceTierConfig memory cfg;
        cfg.confidenceAgeSec = 6 hours + 30 minutes;
        _ct().setConfidenceTierConfig(cfg);
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        _earn(1);
        uint256 lastCleared = vm.getBlockTimestamp() / 1 hours - 1;
        uint256 until = (lastCleared + 1) * 1 hours + 6 hours + 30 minutes;
        // Both readings of the hour come before the lapse at its middle.
        vm.warp(until - 30 minutes + 60);
        vm.roll(block.number + 1);
        _refreshFeeds();
        _keeperRead();
        _after(LibConfidenceTier.CONFIRMATION_GAP_SEC);
        _keeperRead();
        assertLt(vm.getBlockTimestamp(), until, "before the lapse");
        _nextHour();
        ConfidenceTierFacet.ConfidenceView memory v = _ct().getConfidenceTier(mockAsset);
        assertTrue(v.lapsed, "the hour cleared before the lapse: still lapsed");
        assertEq(v.readsAs, 0);
        vm.recordLogs();
        _readHours(2);
        assertTrue(_emitted(vm.getRecordedLogs(), ConfidenceTierFacet.ConfidenceLapsed.selector), "announced");
        assertEq(_ct().getConfidenceTier(mockAsset).readsAs, 0, "two hours after the lapse: restoring");
        _readHours(1);
        assertEq(_ct().getConfidenceTier(mockAsset).readsAs, 1, "three hours after the lapse: restored");
    }

    /// @notice Keeper hours with no verdict (one reading an hour, or two
    ///         that clear nothing) and strangers' readings do not keep a
    ///         held step from lapsing, and do not lose it by silence; three
    ///         clearing hours in a row restore it.
    /// @custom:spec PRC-527 functional
    /// @custom:spec PRC-545 functional
    function test_lapse_noVerdictHoursDoNotKeepAStep() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        _earn(1);
        for (uint256 i; i < 20; ++i) {
            _nextHour();
            _keeperRead(); // one keeper reading: no pair, no verdict
            _strangerRead();
            _after(LibConfidenceTier.CONFIRMATION_GAP_SEC);
            _strangerRead();
        }
        ConfidenceTierFacet.ConfidenceView memory v = _ct().getConfidenceTier(mockAsset);
        assertEq(v.held, 1, "the keeper was not silent");
        assertTrue(v.lapsed);
        assertEq(v.readsAs, 0);
        _nextHour();
        _readHours(2);
        assertEq(_ct().getConfidenceTier(mockAsset).readsAs, 0, "restoring");
        _readHours(1);
        assertEq(_ct().getConfidenceTier(mockAsset).readsAs, 1, "restored");
    }

    /// @notice A restore needs its clearing hours strictly in a row: an hour
    ///         with no verdict among them starts the run again.
    /// @custom:spec PRC-527 functional
    function test_lapse_restoreRunBrokenByAnHourWithNoVerdict() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        _earn(1);
        vm.warp(vm.getBlockTimestamp() + 7 hours);
        _nextHour();
        _readHours(2);
        _keeperRead(); // this hour: one reading, no verdict
        _nextHour();
        _readHours(2);
        assertEq(_ct().getConfidenceTier(mockAsset).readsAs, 0, "the run started again");
        _readHours(1);
        assertEq(_ct().getConfidenceTier(mockAsset).readsAs, 1, "three in a row");
    }

    /// @notice The hours toward a restore that {getConfidenceTier} states are
    ///         those of a run still standing: right after any other hour (no
    ///         verdict, no reading, a refused reading, a failing one) it
    ///         states none, before the next clearing hour begins a new run.
    /// @custom:spec PRC-527 functional
    function test_lapse_restoringHours_noneRightAfterTheRunEnds() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        _earn(1);
        uint256 lapse = _ct().getConfidenceTier(mockAsset).heldLapseAt;
        vm.warp(vm.getBlockTimestamp() + 7 hours);
        _nextHour();
        assertGt(vm.getBlockTimestamp(), lapse, "past it");
        assertEq(_ct().getConfidenceTier(mockAsset).heldLapseAt, lapse, "stated though nothing has settled it");
        _readHours(2);
        assertEq(_ct().getConfidenceTier(mockAsset).restoringHours, 2, "two of three");
        assertEq(_ct().getConfidenceTier(mockAsset).heldLapseAt, lapse, "clearing hours do not move the lapse");
        uint256 snap = vm.snapshotState();

        _keeperRead(); // one reading, no verdict
        assertEq(_ct().getConfidenceTier(mockAsset).restoringHours, 2, "that hour has not ended");
        _nextHour();
        _assertRestartsAtOne("no verdict");

        vm.revertToState(snap);
        _nextHour();
        _assertRestartsAtOne("no reading");

        vm.revertToState(snap);
        _refreshFeeds(); // a mocked feed keeps the time it was last given
        _presentTick(_uni(), 400, L_TIER3);
        _keeperRead(); // refused
        _presentTick(_uni(), 0, L_TIER3);
        _nextHour();
        _assertRestartsAtOne("refused");

        vm.revertToState(snap);
        _refreshFeeds();
        _readingSees(L_NOT_LIQUID);
        _readHours(1); // failing
        _readingSees(L_TIER3);
        assertEq(_ct().getConfidenceTier(mockAsset).failingHours, 1, "the hour failed");
        _assertRestartsAtOne("failing");
    }

    /// @dev No hour toward a restore stands, the lapse is stated at the one
    ///      time it happened, and the next clearing hour moves neither the
    ///      lapse nor starts from more than one.
    function _assertRestartsAtOne(string memory why) internal {
        ConfidenceTierFacet.ConfidenceView memory v = _ct().getConfidenceTier(mockAsset);
        assertEq(v.restoringHours, 0, why);
        assertTrue(v.lapsed, why);
        uint256 lapse = v.heldLapseAt;
        assertGt(lapse, 0, why);
        assertLt(lapse, vm.getBlockTimestamp(), why);
        _readHours(1);
        v = _ct().getConfidenceTier(mockAsset);
        assertEq(v.restoringHours, 1, why);
        assertEq(v.heldLapseAt, lapse, why);
    }

    /// @notice A step no ended hour has cleared since it was held still
    ///         states when it lapses; an asset with no held step states none.
    /// @custom:spec PRC-527 functional
    function test_lapse_statedBeforeAnyHourClearsTheStep() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        assertEq(_ct().getConfidenceTier(mockAsset).heldLapseAt, 0, "none held");
        _earn(1);
        ConfidenceTierFacet.ConfidenceView memory v = _ct().getConfidenceTier(mockAsset);
        assertFalse(v.lapsed);
        assertGt(v.heldLapseAt, vm.getBlockTimestamp(), "held: its lapse is ahead");
    }

    /// @notice With no pool that keeps an average record there is no reading:
    ///         the keeper's try is refused by name and changes nothing, so
    ///         the hour gets no verdict, is not a refused one, and the held
    ///         step's record stands as it was (PRC-549).
    /// @custom:spec PRC-549 functional
    function test_reading_noPoolWithAnAverageRecordRecordsNothing() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        _earn(1);
        bytes32 before = keccak256(abi.encode(_ct().getConfidenceTier(mockAsset)));
        MockV3PoolOracle.noHistory(_uni());
        bytes memory none = abi.encodeWithSelector(ConfidenceReadingFacet.NoPoolToRead.selector, mockAsset);
        vm.prank(keeperBot);
        vm.expectRevert(none);
        _ct().recordReading(mockAsset);
        vm.prank(rando);
        vm.expectRevert(none);
        _ct().recordReading(mockAsset);
        _after(LibConfidenceTier.CONFIRMATION_GAP_SEC);
        vm.prank(keeperBot);
        vm.expectRevert(none);
        _ct().recordReading(mockAsset);
        assertEq(keccak256(abi.encode(_ct().getConfidenceTier(mockAsset))), before, "nothing changed");
        (bool has, bool counts,, uint8 fails, bool refused) = _hourNow();
        assertFalse(has || counts || refused);
        assertEq(fails, 3, "no step failed");
        // A second pool that keeps its record is read, and only it counts.
        _mockPool(mockPancakeFactory, mockAsset, 3000, L_TIER3);
        assertEq(_keeperRead(), 3, "the pool with a record is read");
        assertEq(_ct().getConfidenceTier(mockAsset).lastReadingAt, vm.getBlockTimestamp());
    }

    /// @notice A price the reading needs that cannot be read records nothing:
    ///         an outage of a feed is no failing reading, in any hour of it.
    /// @custom:spec PRC-549 extra
    function test_reading_unreadablePriceRecordsNothing() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        _earn(1);
        bytes memory none = abi.encodeWithSelector(ConfidenceReadingFacet.NoPoolToRead.selector, mockAsset);
        // The time passes and the asset the pool is quoted in has no price.
        vm.mockCallRevert(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(OracleFacet.getAssetPrice.selector, mockWeth),
            "no answer"
        );
        for (uint256 i; i < 3; ++i) {
            for (uint256 k; k < 2; ++k) {
                vm.warp(vm.getBlockTimestamp() + (k == 0 ? 3 hours : LibConfidenceTier.CONFIRMATION_GAP_SEC));
                vm.roll(block.number + 1);
                vm.prank(keeperBot);
                vm.expectRevert(none);
                _ct().recordReading(mockAsset);
            }
        }
        ConfidenceTierFacet.ConfidenceView memory v = _ct().getConfidenceTier(mockAsset);
        assertEq(v.failingHours, 0, "no hour failed");
        assertEq(v.held, 1, "the step is still held");
    }

    /// @dev `pool` answers `observe` with exactly these bytes.
    function _observeReturns(address pool, bytes memory ret) internal {
        vm.mockCall(pool, abi.encodeWithSignature("observe(uint32[])"), ret);
    }

    /// @dev A two-element observation whose ticks grew by `delta`.
    function _observation(int56 delta) internal pure returns (bytes memory) {
        int56[] memory t = new int56[](2);
        t[1] = delta;
        uint160[] memory s = new uint160[](2);
        s[1] = uint160((uint256(30 minutes) << 128) / L_TIER3);
        return abi.encode(t, s);
    }

    /// @notice An observation is read whole or not at all: a mean no pool can
    ///         stand at is refused before it is narrowed, and so is an array
    ///         placed inside the return's head, holding other than two
    ///         elements, or cut short. A sound pool beside it still counts.
    /// @custom:spec PRC-549 functional
    function test_poolState_malformedObservationCountsNothing() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        address pool = _uni();
        OracleFacet o = OracleFacet(address(diamond));
        _observeReturns(pool, _observation(0));
        assertEq(o.getLiquidityTier(mockAsset), 3, "the sound shape reads");

        // 2^24 as a mean narrows to tick 0, where the pool stands.
        bytes[] memory bad = new bytes[](7);
        bad[0] = _observation(int56(int256(1 << 24)) * 1800);
        bad[1] = _observation(-int56(int256(1 << 24)) * 1800);
        bad[2] = _observation(int56(887273) * 1800);
        bad[3] = _observation(0);
        _setWord(bad[3], 0, 0x20); // the ticks start in the head
        bad[4] = _observation(0);
        _setWord(bad[4], 2, 3); // three ticks declared
        bad[5] = _observation(0);
        _setWord(bad[5], 5, 1); // one accumulator declared
        bad[6] = _observation(0);
        _setLength(bad[6], bad[6].length - 32); // the last element is missing
        for (uint256 i; i < bad.length; ++i) {
            _observeReturns(pool, bad[i]);
            assertEq(o.getLiquidityTier(mockAsset), 0, vm.toString(i));
        }
        _mockPool(mockPancakeFactory, mockAsset, 3000, L_TIER3);
        assertEq(o.getLiquidityTier(mockAsset), 3, "a sound pool beside it counts");
    }

    /// @notice A current tick no pool can stand at reads the pool as not
    ///         read, though it fits the word's type.
    /// @custom:spec PRC-549 functional
    function test_poolState_currentTickPastThePoolRangeReadsNotOk() public {
        address pool = makeAddr("tick-range-pool");
        for (int24 t = 887271; t <= 887273; ++t) {
            for (int24 sign = -1; sign <= 1; sign += 2) {
                vm.mockCall(
                    pool,
                    abi.encodeWithSignature("slot0()"),
                    abi.encode(uint160(1 << 96), t * sign, uint16(0), uint16(0), uint16(0), uint8(0), false)
                );
                (bool ok,,) = LibPriceGuard.readSlot0(pool);
                assertEq(ok, t <= 887272);
            }
        }
    }

    function _setWord(bytes memory b, uint256 i, uint256 v) internal pure {
        assembly ("memory-safe") {
            mstore(add(add(b, 0x20), mul(i, 0x20)), v)
        }
    }

    function _setLength(bytes memory b, uint256 n) internal pure {
        assembly ("memory-safe") {
            mstore(b, n)
        }
    }

    /// @notice A clearing hour clears every step up to its level: while hours
    ///         clear only the first step, the held second step lapses and
    ///         the first still reads.
    /// @custom:spec PRC-527 functional
    function test_lapse_aLowerStepClearedKeepsReading() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        _earn(2);
        _readingSees(L_TIER1); // the average clears only the first step
        _presentTick(_uni(), 0, L_TIER3); // and the pool as it stands fails nothing
        for (uint256 i; i < 8; ++i) {
            _nextHour();
            _keeperRead();
            _after(LibConfidenceTier.CONFIRMATION_GAP_SEC);
            _keeperRead();
        }
        _nextHour();
        ConfidenceTierFacet.ConfidenceView memory v = _ct().getConfidenceTier(mockAsset);
        assertEq(v.held, 2);
        assertEq(v.failingHours, 0, "nothing failed");
        assertTrue(v.lapsed, "the second step lapsed");
        assertEq(v.readsAs, 1, "the first step still reads");
    }

    /// @notice lapse ruling, option C: a step lapsed for longer than the first steps'
    ///         time at depth (PRM-064), with the keeper still reading, goes
    ///         back to waiting: it is no longer held, the lower step and the
    ///         proven tier stand, and the change is announced.
    /// @custom:spec PRC-527 functional
    function test_lapse_pastTheFirstStepsTimeTheStepWaitsAgain() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        _earn(2);
        uint8 proven = _ct().getConfidenceTier(mockAsset).proven;
        _readingSees(L_TIER1); // the average clears only the first step
        _presentTick(_uni(), 0, L_TIER3); // and the pool as it stands fails nothing
        vm.recordLogs();
        // The confidence age (6h) to lapse, then the first steps' time (24h)
        // lapsed, then one hour past it.
        for (uint256 i; i < 32; ++i) {
            _nextHour();
            _keeperRead();
            _after(LibConfidenceTier.CONFIRMATION_GAP_SEC);
            _keeperRead();
        }
        assertTrue(_emitted(vm.getRecordedLogs(), ConfidenceTierFacet.ConfidenceStepWaiting.selector), "announced");
        ConfidenceTierFacet.ConfidenceView memory v = _ct().getConfidenceTier(mockAsset);
        assertEq(v.held, 1, "the lapsed step waits again");
        assertFalse(v.lapsed, "the first step is cleared");
        assertEq(v.readsAs, 1, "the lower step stands");
        assertEq(v.proven, proven, "the proven tier stands");
        // The second step is earned again by its own time at depth.
        _readingSees(L_TIER3);
        vm.expectRevert();
        vm.prank(rando);
        _ct().callStep(mockAsset);
    }

    /// @notice lapse ruling, option C: a restore counts only while the step has been
    ///         lapsed no longer than PRM-064; three clearing hours after that
    ///         restore nothing and the step waits again.
    /// @custom:spec PRC-527 functional
    function test_lapse_restoreOnlyWithinTheFirstStepsTime() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        _earn(1);
        // Lapsed (6h), then lapsed 25h more with readings that clear nothing.
        _readingSees(uint128(1e20)); // below the first step
        _presentTick(_uni(), 0, L_TIER3);
        for (uint256 i; i < 32; ++i) {
            _nextHour();
            _keeperRead();
            _after(LibConfidenceTier.CONFIRMATION_GAP_SEC);
            _keeperRead();
        }
        _readingSees(L_TIER3);
        _nextHour();
        _readHours(3);
        ConfidenceTierFacet.ConfidenceView memory v = _ct().getConfidenceTier(mockAsset);
        assertEq(v.held, 0, "past the window: waits again, not restored");
        assertEq(v.readsAs, 0);
    }

    /// @notice PRM-065: the confidence age is 6 hours by default, never
    ///         below 6 hours and never above the first steps' time.
    /// @custom:spec PRC-527 functional
    function test_confidenceAge_defaultAndBounds() public {
        assertEq(LibConfidenceTier.DEFAULT_CONFIDENCE_AGE_SEC, 6 hours);
        LibVaipakam.ConfidenceTierConfig memory cfg;
        cfg.confidenceAgeSec = 5 hours;
        vm.expectRevert(
            abi.encodeWithSelector(
                IVaipakamErrors.ParameterOutOfRange.selector,
                bytes32("confAgeSec"),
                5 hours,
                6 hours,
                LibConfidenceTier.MAX_CONFIDENCE_AGE_SEC
            )
        );
        _ct().setConfidenceTierConfig(cfg);
        cfg.confidenceAgeSec = 25 hours; // above the default first steps' 24h
        vm.expectRevert(
            abi.encodeWithSelector(
                IVaipakamErrors.ParameterOutOfRange.selector, bytes32("confAgeSec"), 25 hours, 6 hours, 24 hours
            )
        );
        _ct().setConfidenceTierConfig(cfg);
        cfg.confidenceAgeSec = 24 hours;
        _ct().setConfidenceTierConfig(cfg);
        assertEq(_ct().getConfidenceTierConfig().confidenceAgeSec, 24 hours);
    }

    /// @notice A recorded keeper reading beats a refusal in the same hour,
    ///         either way round (PRC-554).
    /// @custom:spec PRC-554 functional
    function test_hour_recordedKeeperReadingBeatsARefusal() public {
        _readingSees(L_TIER3);
        _nextHour();
        _presentTick(_uni(), 400, L_TIER3);
        _keeperRead();
        (bool has,,,, bool refused) = _hourNow();
        assertTrue(refused);
        _after(60);
        _presentTick(_uni(), 0, L_TIER3);
        _keeperRead();
        (has,,,, refused) = _hourNow();
        assertTrue(has);
        assertFalse(refused, "a recorded reading wins");
        _after(60);
        _presentTick(_uni(), 400, L_TIER3);
        _keeperRead();
        (has,,,, refused) = _hourNow();
        assertTrue(has);
        assertFalse(refused, "and a later refusal does not undo it");
    }

    /// @notice An undecided size: the keeper's reading is recorded and says
    ///         nothing on that step; anyone else's is refused (PRC-553).
    /// @custom:spec PRC-553 functional
    function test_hour_undecidedSizeKeeperRecordedStrangerRefused() public {
        _readingSees(L_TIER3);
        _nextHour();
        _dustToMean(_uni(), L_TIER3);
        (uint8 tier, uint8 atMost, uint8 live) = _tiers();
        assertGt(atMost, tier);
        assertGe(live, atMost, "the undecided size does not fail as it stands");
        vm.expectRevert(abi.encodeWithSelector(ConfidenceTierFacet.ReadingUndecided.selector, mockAsset, tier, atMost));
        _strangerRead();
        assertEq(_keeperRead(), tier);
        _after(LibConfidenceTier.CONFIRMATION_GAP_SEC);
        _keeperRead();
        (bool has,, uint8 verdict, uint8 failsTo,) = _hourNow();
        assertTrue(has, "recorded");
        assertEq(verdict, tier, "clears only the decided steps");
        assertEq(failsTo, 3, "fails nothing");
    }

    // ─── ConfigFacet — knob setters (bounds + monotonicity) ─────────

    function test_setDepthTieredLtvEnabled_toggles() public {
        assertFalse(ConfigFacet(address(diamond)).getDepthTieredLtvEnabled());
        _setPaa2(mockWeth, mockAsset); // #2747 — a quote other than WETH
        ConfigFacet(address(diamond)).setDepthTieredLtvEnabled(true);
        assertTrue(ConfigFacet(address(diamond)).getDepthTieredLtvEnabled());
        // The least health factor stated for a new loan follows the switch.
        (uint256 minHealthFactor, uint256 tieredMinHealthFactor,,) =
            ConfigFacet(address(diamond)).getProtocolConstants();
        assertEq(minHealthFactor, LibVaipakam.MIN_HEALTH_FACTOR);
        assertEq(tieredMinHealthFactor, LibVaipakam.HF_LIQUIDATION_THRESHOLD);
        ConfigFacet(address(diamond)).setDepthTieredLtvEnabled(false);
        assertFalse(ConfigFacet(address(diamond)).getDepthTieredLtvEnabled());
    }

    function test_setLiquiditySlippageBps_boundsAndDefault() public {
        // Out of range (above MAX = 1000) reverts.
        vm.expectRevert(
            abi.encodeWithSelector(
                IVaipakamErrors.ParameterOutOfRange.selector,
                // forge-lint: disable-next-line(unsafe-typecast)
                bytes32("liquiditySlippageBps"),
                uint256(5000),
                LibVaipakam.MIN_LIQUIDITY_SLIPPAGE_BPS,
                LibVaipakam.MAX_LIQUIDITY_SLIPPAGE_BPS
            )
        );
        ConfigFacet(address(diamond)).setLiquiditySlippageBps(5000);
        // In range sticks.
        ConfigFacet(address(diamond)).setLiquiditySlippageBps(150);
        ( , uint256 slip, , , , , , , , , ) = ConfigFacet(address(diamond)).getDepthTierConfigBundle();
        assertEq(slip, 150);
        // 0 ⇒ default 200.
        ConfigFacet(address(diamond)).setLiquiditySlippageBps(0);
        ( , slip, , , , , , , , , ) = ConfigFacet(address(diamond)).getDepthTierConfigBundle();
        assertEq(slip, LibVaipakam.LIQUIDITY_SLIPPAGE_BPS_DEFAULT);
    }

    /// @notice #4454: no setting may put a 0.05% pool's whole reach past
    ///         one pool's read bound (79 reads at the defaults; 201 at a
    ///         7.5% probe slippage and the default 3% band).
    function test_readReach_settingsPastTheCeilingRefused() public {
        ConfigFacet(address(diamond)).setLiquiditySlippageBps(550);
        vm.expectRevert(
            abi.encodeWithSelector(ConfigFacet.ReadReachPastCeiling.selector, 300, 750, 202, LibPoolRange.READ_CEILING)
        );
        ConfigFacet(address(diamond)).setLiquiditySlippageBps(750);
        ConfigFacet(address(diamond)).setLiquiditySlippageBps(450);
        vm.expectRevert(
            abi.encodeWithSelector(ConfigFacet.ReadReachPastCeiling.selector, 1000, 450, 215, LibPoolRange.READ_CEILING)
        );
        ConfigFacet(address(diamond)).setTwapGuard(0, 1000);
        // At the default slippage the widest band is one read too far; 9% fits.
        ConfigFacet(address(diamond)).setLiquiditySlippageBps(200);
        vm.expectRevert(
            abi.encodeWithSelector(ConfigFacet.ReadReachPastCeiling.selector, 1000, 200, 161, LibPoolRange.READ_CEILING)
        );
        ConfigFacet(address(diamond)).setTwapGuard(0, 1000);
        ConfigFacet(address(diamond)).setTwapGuard(0, 900);
    }

    /// @notice #5058: every trade size stays within 1,000 to 100,000,000
    ///         PAD, both ends allowed.
    function test_setLiquidityTierSizes_rangeEnds() public {
        uint256 lo = LibVaipakam.MIN_TIER_SIZE_PAD;
        uint256 hi = LibVaipakam.MAX_TIER_SIZE_PAD;
        assertEq(lo, 1_000e6);
        assertEq(hi, 100_000_000e6);
        ConfigFacet(address(diamond)).setLiquidityTierSizes(uint64(lo), uint64(lo + 1), uint64(hi - 1), uint64(hi));
        ( , , , , uint256 f, , , uint256 t3, , , ) = ConfigFacet(address(diamond)).getDepthTierConfigBundle();
        assertEq(f, lo);
        assertEq(t3, hi);
        vm.expectRevert(
            abi.encodeWithSelector(
                IVaipakamErrors.ParameterOutOfRange.selector, bytes32("floorSizePad"), lo - 1, lo, hi
            )
        );
        ConfigFacet(address(diamond)).setLiquidityTierSizes(uint64(lo - 1), uint64(lo), uint64(hi - 1), uint64(hi));
        vm.expectRevert(
            abi.encodeWithSelector(
                IVaipakamErrors.ParameterOutOfRange.selector, bytes32("tier3SizePad"), hi + 1, lo, hi
            )
        );
        ConfigFacet(address(diamond)).setLiquidityTierSizes(uint64(lo), uint64(lo + 1), uint64(hi), uint64(hi + 1));
    }

    function test_setLiquidityTierSizes_monotoneEnforced() public {
        // floor (default 5000e6) > tier1 (100e6) ⇒ non-monotone.
        vm.expectRevert();
        ConfigFacet(address(diamond)).setLiquidityTierSizes(0, uint64(100e6), 0, uint64(5e12));
        // Below MIN_TIER_SIZE_PAD on the floor ⇒ out of range.
        vm.expectRevert(
            abi.encodeWithSelector(
                IVaipakamErrors.ParameterOutOfRange.selector,
                bytes32("floorSizePad"),
                uint256(1),
                LibVaipakam.MIN_TIER_SIZE_PAD,
                LibVaipakam.MAX_TIER_SIZE_PAD
            )
        );
        ConfigFacet(address(diamond)).setLiquidityTierSizes(1, uint64(50e9), uint64(500e9), uint64(5e12));
        // Equal steps are not steps.
        vm.expectRevert();
        ConfigFacet(address(diamond)).setLiquidityTierSizes(
            uint64(10_000e6), uint64(100_000e6), uint64(100_000e6), uint64(10_000_000e6)
        );
        // Valid monotone set sticks.
        ConfigFacet(address(diamond)).setLiquidityTierSizes(
            uint64(10_000e6), uint64(100_000e6), uint64(1_000_000e6), uint64(10_000_000e6)
        );
        ( , , , , uint256 f, uint256 t1, uint256 t2, uint256 t3, , , ) =
            ConfigFacet(address(diamond)).getDepthTierConfigBundle();
        assertEq(f, 10_000e6);
        assertEq(t1, 100_000e6);
        assertEq(t2, 1_000_000e6);
        assertEq(t3, 10_000_000e6);
        // All-zero ⇒ reset to defaults.
        ConfigFacet(address(diamond)).setLiquidityTierSizes(0, 0, 0, 0);
        ( , , , , f, t1, t2, t3, , , ) = ConfigFacet(address(diamond)).getDepthTierConfigBundle();
        assertEq(f, LibVaipakam.FLOOR_SIZE_PAD_DEFAULT);
        assertEq(t3, LibVaipakam.TIER3_SIZE_PAD_DEFAULT);
    }

    function test_setTierMaxInitLtvBps_monotoneAndCeil() public {
        // t1 > t2 ⇒ non-monotone.
        vm.expectRevert();
        LoanFiguresFacet(address(diamond)).setTierMaxInitLtvBps(7000, 6000, 6500);
        // Above the 75% hard ceiling ⇒ too high; 75% itself is fine.
        LoanFiguresFacet(address(diamond)).setTierMaxInitLtvBps(5000, 6000, 7500);
        vm.expectRevert(
            abi.encodeWithSelector(
                LoanFiguresFacet.TierLtvBpsTooHigh.selector,
                uint256(9000),
                LibVaipakam.MAX_TIER_INIT_LTV_BPS_CEIL
            )
        );
        LoanFiguresFacet(address(diamond)).setTierMaxInitLtvBps(5000, 6000, 9000);
        // Valid set sticks; 0 fields ⇒ defaults.
        LoanFiguresFacet(address(diamond)).setTierMaxInitLtvBps(0, 5500, 0);
        ( , , , , , , , , uint256 t1, uint256 t2, uint256 t3) =
            ConfigFacet(address(diamond)).getDepthTierConfigBundle();
        assertEq(t1, LibVaipakam.TIER1_MAX_INIT_LTV_BPS_DEFAULT);
        assertEq(t2, 5500);
        assertEq(t3, LibVaipakam.TIER3_MAX_INIT_LTV_BPS_DEFAULT);
    }

    function test_setTwapGuard_boundsAndDefaults() public {
        // windowSec too short.
        vm.expectRevert();
        ConfigFacet(address(diamond)).setTwapGuard(uint32(60), 300);
        // consistencyBps too high.
        vm.expectRevert();
        ConfigFacet(address(diamond)).setTwapGuard(uint32(1800), 5000);
        // Valid sticks; 0 ⇒ defaults.
        ConfigFacet(address(diamond)).setTwapGuard(uint32(1 hours), 250);
        ( , , uint256 w, uint256 cb, , , , , , , ) = ConfigFacet(address(diamond)).getDepthTierConfigBundle();
        assertEq(w, 1 hours);
        assertEq(cb, 250);
        ConfigFacet(address(diamond)).setTwapGuard(0, 0);
        ( , , w, cb, , , , , , , ) = ConfigFacet(address(diamond)).getDepthTierConfigBundle();
        assertEq(w, LibVaipakam.TWAP_WINDOW_SEC_DEFAULT);
        assertEq(cb, LibVaipakam.TWAP_CONSISTENCY_BPS_DEFAULT);
    }

    // ─── #2747 — depth tiers need a quote asset other than WETH ──────

    function _setPaa2(address a, address b) internal {
        address[] memory paa = new address[](2);
        paa[0] = a;
        paa[1] = b;
        ConfigFacet(address(diamond)).setPaaAssets(paa);
    }

    /// @dev A fresh Diamond's list is empty and resolves to `[WETH]`:
    ///      switching on would leave WETH with no route (tier 0), so the
    ///      switch refuses.
    function test_enable_refusedWithUnconfiguredList() public {
        address[] memory got = ConfigFacet(address(diamond)).getPaaAssets();
        assertEq(got.length, 1);
        assertEq(got[0], mockWeth);
        vm.expectRevert(IVaipakamErrors.PaaNeedsNonWethQuote.selector);
        ConfigFacet(address(diamond)).setDepthTieredLtvEnabled(true);
        _setPaa2(mockWeth, mockAsset);
        ConfigFacet(address(diamond)).setDepthTieredLtvEnabled(true);
    }

    /// @dev Switching OFF is never refused, even on an unconfigured list.
    function test_disable_neverRefused() public {
        ConfigFacet(address(diamond)).setDepthTieredLtvEnabled(false);
        _setPaa2(mockWeth, mockAsset);
        ConfigFacet(address(diamond)).setDepthTieredLtvEnabled(true);
        ConfigFacet(address(diamond)).setDepthTieredLtvEnabled(false);
    }

    /// @dev The list must keep a quote other than WETH whatever the switch
    ///      says, because the tier is stamped as every liquid loan's
    ///      liquidation threshold either way. WETH alone and the empty list
    ///      (which resolves to WETH alone) are both refused.
    function test_paaList_refusedWithoutANonWethQuote() public {
        address[] memory onlyWeth = new address[](1);
        onlyWeth[0] = mockWeth;
        vm.expectRevert(IVaipakamErrors.PaaNeedsNonWethQuote.selector);
        ConfigFacet(address(diamond)).setPaaAssets(onlyWeth);
        address[] memory empty = new address[](0);
        vm.expectRevert(IVaipakamErrors.PaaNeedsNonWethQuote.selector);
        ConfigFacet(address(diamond)).setPaaAssets(empty);

        // Same once a list is set and the switch is on: no way back.
        _setPaa2(mockWeth, mockAsset);
        ConfigFacet(address(diamond)).setDepthTieredLtvEnabled(true);
        vm.expectRevert(IVaipakamErrors.PaaNeedsNonWethQuote.selector);
        ConfigFacet(address(diamond)).setPaaAssets(onlyWeth);
        vm.expectRevert(IVaipakamErrors.PaaNeedsNonWethQuote.selector);
        ConfigFacet(address(diamond)).setPaaAssets(empty);
    }

    // ─── ConfigFacet — PAA list management ──────────────────────────

    function test_setPaaAssets_storesAndReflectsInRouteSearch() public {
        // Configure PAA = [mockAsset2] (a token *other* than WETH) — and
        // mock an `asset/mockAsset2` pool. The route search must then
        // probe that pair (not `asset/WETH`) — verify by giving the
        // `asset/WETH` pool tier-1-only depth and the `asset/mockAsset2`
        // pool tier-3 depth: the asset comes back Tier 3 only if PAA was
        // honoured. (And `_checkLiquidity` still needs an `asset/WETH`
        // pool — keep that one.)
        ERC20Mock altQuote = new ERC20Mock("Alt", "ALT", 18);
        // safe: `PRICE_2000` is `int256 constant = 2000e8` — positive.
        // forge-lint: disable-next-line(unsafe-typecast)
        _mockAssetPrice(address(altQuote), uint256(PRICE_2000), 8);
        _mockEmptyAtAllPairsTiers(mockUniFactory, mockAsset, address(altQuote));

        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER1); // asset/WETH (keeps it Liquid)
        _mockPoolPair(mockUniFactory, mockAsset, address(altQuote), 3000, L_TIER3); // asset/altQuote

        // Default PAA = [WETH] ⇒ only sees the tier-1 asset/WETH pool.
        assertEq(OracleFacet(address(diamond)).getLiquidityTier(mockAsset), 1);

        // Switch PAA to [altQuote] ⇒ now sees the deep asset/altQuote pool.
        address[] memory paa = new address[](1);
        paa[0] = address(altQuote);
        ConfigFacet(address(diamond)).setPaaAssets(paa);
        assertEq(OracleFacet(address(diamond)).getLiquidityTier(mockAsset), 3);
    }

    function test_setPaaAssets_rejectsZeroDuplicateAndOverCap() public {
        address[] memory withZero = new address[](2);
        withZero[0] = mockWeth;
        withZero[1] = address(0);
        vm.expectRevert(abi.encodeWithSelector(ConfigFacet.PaaListInvalid.selector, "zero address"));
        ConfigFacet(address(diamond)).setPaaAssets(withZero);

        address[] memory withDup = new address[](2);
        withDup[0] = mockWeth;
        withDup[1] = mockWeth;
        vm.expectRevert(abi.encodeWithSelector(ConfigFacet.PaaListInvalid.selector, "duplicate"));
        ConfigFacet(address(diamond)).setPaaAssets(withDup);

        address[] memory tooMany = new address[](9);
        for (uint256 i; i < 9; ++i) tooMany[i] = address(SafeCast.toUint160(0x1000 + i));
        vm.expectRevert(abi.encodeWithSelector(ConfigFacet.PaaListInvalid.selector, "over MAX_PAA_ASSETS"));
        ConfigFacet(address(diamond)).setPaaAssets(tooMany);
    }

    function test_setPaaAssets_replaceShrinksAndGrows() public {
        address a1 = address(uint160(0xAA1));
        address a2 = address(uint160(0xAA2));
        address a3 = address(uint160(0xAA3));
        address[] memory three = new address[](3);
        (three[0], three[1], three[2]) = (a1, a2, a3);
        ConfigFacet(address(diamond)).setPaaAssets(three);
        assertEq(ConfigFacet(address(diamond)).getPaaAssets().length, 3);
        address[] memory one = new address[](1);
        one[0] = a2;
        ConfigFacet(address(diamond)).setPaaAssets(one);
        address[] memory got = ConfigFacet(address(diamond)).getPaaAssets();
        assertEq(got.length, 1);
        assertEq(got[0], a2);
        address[] memory two = new address[](2);
        (two[0], two[1]) = (a1, a3);
        ConfigFacet(address(diamond)).setPaaAssets(two);
        got = ConfigFacet(address(diamond)).getPaaAssets();
        assertEq(got.length, 2);
        assertEq(got[0], a1);
        assertEq(got[1], a3);
    }

    function test_configSetters_onlyAdmin() public {
        vm.startPrank(rando);
        vm.expectRevert();
        ConfigFacet(address(diamond)).setDepthTieredLtvEnabled(true);
        vm.expectRevert();
        ConfigFacet(address(diamond)).setLiquiditySlippageBps(150);
        address[] memory empty = new address[](0);
        vm.expectRevert();
        ConfigFacet(address(diamond)).setPaaAssets(empty);
        vm.stopPrank();
    }

    // ─── Helpers ────────────────────────────────────────────────────

    function _mockFeedFull(address feed, int256 price, uint8 decimals) internal {
        vm.mockCall(feed, abi.encodeWithSignature("decimals()"), abi.encode(decimals));
        vm.mockCall(
            feed,
            abi.encodeWithSignature("latestRoundData()"),
            abi.encode(uint80(1), price, block.timestamp, block.timestamp, uint80(1))
        );
    }

    function _mockAssetPrice(address asset, uint256 price, uint8 decimals) internal {
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(OracleFacet.getAssetPrice.selector, asset),
            abi.encode(price, decimals)
        );
    }

    /// @dev Deterministic mock pool address per (factory, t0, t1, fee).
    function _poolAddr(address factory, address a, address b, uint24 fee) internal pure returns (address) {
        (address t0, address t1) = a < b ? (a, b) : (b, a);
        return address(uint160(uint256(keccak256(abi.encode("mockPool", factory, t0, t1, fee)))));
    }

    /// @dev Wire `factory.getPool(asset, weth, fee)` ⇒ a pseudo-pool with
    ///      `sqrtPriceX96 = 2⁹⁶` and `liquidity = L`. Plants bytecode so
    ///      `pool.code.length > 0`. The pool's oracle is mocked as having
    ///      held `liquidity` for the whole TWAP window (#3354).
    function _mockPool(address factory, address asset, uint24 fee, uint128 liquidity) internal {
        _mockPoolPair(factory, asset, mockWeth, fee, liquidity);
    }

    function _mockPoolPair(
        address factory,
        address a,
        address b,
        uint24 fee,
        uint128 liquidity
    ) internal {
        (address t0, address t1) = a < b ? (a, b) : (b, a);
        address pool = _poolAddr(factory, a, b, fee);
        vm.mockCall(
            factory,
            abi.encodeWithSignature("getPool(address,address,uint24)", t0, t1, fee),
            abi.encode(pool)
        );
        vm.etch(pool, hex"6080");
        vm.mockCall(
            pool,
            abi.encodeWithSignature("slot0()"),
            abi.encode(uint160(uint256(1) << 96), int24(0), uint16(0), uint16(0), uint16(0), uint8(0), false)
        );
        vm.mockCall(pool, abi.encodeWithSignature("liquidity()"), abi.encode(liquidity));
        MockV3PoolOracle.steady(pool, int24(0), liquidity);
        // #4083 — a reading follows the range: no initialized tick near the
        // price, so the measured liquidity holds across the whole search.
        vm.mockCall(pool, abi.encodeWithSignature("tickSpacing()"), abi.encode(int24(60)));
        vm.mockCall(pool, abi.encodeWithSignature("tickBitmap(int16)"), abi.encode(uint256(0)));
        // total-bound ruling: a pool pays a sale only from what it holds, so a mocked pool
        // holds plenty of both tokens (a reading fails a size the quote
        // balance cannot pay without walking the pool).
        if (a.code.length != 0) deal(a, pool, 1e30);
        if (b.code.length != 0) deal(b, pool, 1e30);
    }

    function _mockEmptyAtAllTiers(address factory) internal {
        _mockEmptyAtAllPairsTiers(factory, mockAsset, mockWeth);
    }

    /// @dev Force `factory.getPool(a, b, fee) ⇒ address(0)` for every fee
    ///      tier the contract probes (`{100, 500, 2500, 3000, 10000}` —
    ///      a superset of both `_lookupPool`'s and the tier search's).
    function _mockEmptyAtAllPairsTiers(address factory, address a, address b) internal {
        uint24[5] memory fees = [uint24(100), uint24(500), uint24(2500), uint24(3000), uint24(10000)];
        (address t0, address t1) = a < b ? (a, b) : (b, a);
        for (uint256 i; i < fees.length; ++i) {
            vm.mockCall(
                factory,
                abi.encodeWithSignature("getPool(address,address,uint24)", t0, t1, fees[i]),
                abi.encode(address(0))
            );
        }
    }



    // ─── #4409 review: PRC-542, the source leaving the register ─────────

    /// @dev The register answers the two reads the departure rule makes.
    ///      The records here are stamped at epoch 5, so a departure at
    ///      `leftAt` counts when it is later than that (the register's own
    ///      comparison, mocked).
    function _register(uint64 epoch_, uint64 leftAt) internal {
        vm.mockCall(mockRegistry, abi.encodeWithSignature("epoch()"), abi.encode(epoch_));
        bool departed = leftAt > 5;
        vm.mockCall(
            mockRegistry,
            abi.encodeWithSelector(IVersionedFeedRegistry.departedSince.selector),
            abi.encode(departed, departed ? leftAt : 0)
        );
    }

    /// @dev Earn two steps (both proven when held) against register epoch 5.
    function _provenTwo() internal {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        _register(5, 0);
        _earn(2);
        assertEq(_ct().getConfidenceTier(mockAsset).proven, 2, "two steps, proven when held");
    }

    /// @custom:spec PRC-542 extra
    function test_proven_sourceLeavesTheRegister_returnsToNone() public {
        _provenTwo();
        _register(6, 6);
        ConfidenceTierFacet.ConfidenceView memory v = _ct().getConfidenceTier(mockAsset);
        assertEq(v.proven, 0, "the read already says none");
        assertEq(v.held, 0, "and the asset starts again from none");
        assertEq(OracleFacet(address(diamond)).getEffectiveLiquidityTier(mockAsset), 0);
        vm.expectEmit(true, false, false, true, address(diamond));
        emit ConfidenceTierFacet.ConfidenceStepLost(mockAsset, 2, 0, LibConfidenceTier.LossCause.SourceLeft);
        vm.expectEmit(true, false, false, true, address(diamond));
        emit ConfidenceTierFacet.ProvenTierSet(mockAsset, 2, 0);
        vm.prank(keeperBot);
        _ct().recordReading(mockAsset);
        assertEq(_ct().getConfidenceTier(mockAsset).proven, 0, "and the write keeps it");
    }

    /// @custom:spec PRC-542 extra
    function test_proven_sourceLeavesAndReturns_staysAtNone() public {
        _provenTwo();
        // Left at epoch 6 and back at 7, with no reading in between.
        _register(7, 6);
        assertEq(_ct().getConfidenceTier(mockAsset).proven, 0, "a return gives nothing back");
        vm.prank(keeperBot);
        _ct().recordReading(mockAsset);
        // The record is stamped at epoch 7 now: nothing has left since.
        _register(7, 0);
        // Earned again from none, counting only hours after the return.
        _readHours(23);
        vm.expectRevert();
        _ct().callStep(mockAsset);
        _readHours(1);
        vm.prank(rando);
        assertEq(_ct().callStep(mockAsset), 1);
        assertEq(_ct().getConfidenceTier(mockAsset).proven, 1);
    }

    /// @custom:spec PRC-542 extra
    function test_proven_changeOfPrimarySource_leavesItAsItIs() public {
        _provenTwo();
        // Later epochs that replaced the asset's feed, never leaving it
        // without one: no departure recorded.
        _register(12, 0);
        assertEq(_ct().getConfidenceTier(mockAsset).proven, 2);
        vm.prank(keeperBot);
        _ct().recordReading(mockAsset);
        assertEq(_ct().getConfidenceTier(mockAsset).proven, 2);
        assertEq(_ct().getConfidenceTier(mockAsset).held, 2);
    }

    /// @custom:spec PRC-542 extra
    function test_proven_departureBeforeTheRecord_doesNotCount() public {
        // The asset left at epoch 3 and came back before it was proven.
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        _register(5, 3);
        _earn(2);
        assertEq(_ct().getConfidenceTier(mockAsset).proven, 2);
    }

    /// @custom:spec PRC-542 extra
    function test_proven_registerReplaced_returnsToNone() public {
        _provenTwo();
        address other = makeAddr("otherRegistry");
        LibTestPriceGuard.setAddress(address(diamond), PriceGuardState.Kind.FeedRegistry, other);
        assertEq(_ct().getConfidenceTier(mockAsset).proven, 0, "a new register is a new source");
    }

    /// @custom:spec PRC-542 extra
    function test_proven_registerUnreadable_readsNoneAndWritesRefuse() public {
        _provenTwo();
        vm.mockCallRevert(mockRegistry, abi.encodeWithSelector(IVersionedFeedRegistry.departedSince.selector), "");
        assertEq(_ct().getConfidenceTier(mockAsset).proven, 0, "unknown reads as none");
        vm.expectRevert(abi.encodeWithSelector(LibConfidenceTier.SourceRegisterUnreadable.selector, mockAsset));
        vm.prank(keeperBot);
        _ct().recordReading(mockAsset);
        // Readable again, nothing was lost.
        _register(5, 0);
        assertEq(_ct().getConfidenceTier(mockAsset).proven, 2);
    }

    /// @notice A register that cannot say whether the source left (more
    ///         removals than its read walks) is unreadable here too: no
    ///         earned step counts and none is recorded, and nothing is lost.
    /// @custom:spec PRC-542 extra
    function test_proven_registerCannotSay_readsNoneAndWritesRefuse() public {
        _provenTwo();
        vm.mockCall(
            mockRegistry,
            abi.encodeWithSelector(IVersionedFeedRegistry.departedSince.selector),
            abi.encode(true, uint64(0))
        );
        assertEq(_ct().getConfidenceTier(mockAsset).proven, 0, "unknown reads as none");
        vm.expectRevert(abi.encodeWithSelector(LibConfidenceTier.SourceRegisterUnreadable.selector, mockAsset));
        vm.prank(keeperBot);
        _ct().recordReading(mockAsset);
        _register(5, 0);
        assertEq(_ct().getConfidenceTier(mockAsset).proven, 2, "nothing was lost");
    }

    /// @notice The departure is asked on the price guard's own route: the
    ///         asset quoted in the guard's PAD and ETH denominators, from the
    ///         epoch the record was stamped at (owner-account review).
    /// @custom:spec PRC-542 extra
    function test_proven_departureIsAskedOnTheGuardsRoute() public {
        _provenTwo();
        IPriceGuard g = IPriceGuard(LibTestPriceGuard.guardOf(address(diamond)));
        address pad = g.PAD_DENOMINATOR();
        address eth = g.ETH_DENOMINATOR();
        uint256 n = (pad != address(0) ? 1 : 0) + (eth != address(0) ? 1 : 0);
        address[] memory quotes = new address[](n);
        n = 0;
        if (pad != address(0)) quotes[n++] = pad;
        if (eth != address(0)) quotes[n] = eth;
        vm.expectCall(
            mockRegistry, abi.encodeCall(IVersionedFeedRegistry.departedSince, (mockAsset, quotes, uint64(5)))
        );
        _ct().getConfidenceTier(mockAsset);
    }

    /// @notice A record written while the guard priced the asset through a
    ///         rate binding has left once that binding is gone: it has no
    ///         register route of its own to stand on.
    /// @custom:spec PRC-542 extra
    function test_proven_rateBindingGone_returnsToNone() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        _register(5, 0);
        address g = LibTestPriceGuard.guardOf(address(diamond));
        vm.mockCall(g, abi.encodeWithSelector(IPriceGuardConfig.isRatePriced.selector, mockAsset), abi.encode(true));
        _earn(2);
        assertEq(_ct().getConfidenceTier(mockAsset).proven, 2);
        vm.mockCall(g, abi.encodeWithSelector(IPriceGuardConfig.isRatePriced.selector, mockAsset), abi.encode(false));
        assertEq(_ct().getConfidenceTier(mockAsset).proven, 0, "the binding was its source");
    }

    /// @dev The guard as an industrial one (PAD not the numeraire) that
    ///      prices `mockAsset` from its own direct feed `feed` (zero: none),
    ///      as the confidence tier's departure check reads it.
    function _industrialDirect(address feed) internal {
        address g = LibTestPriceGuard.guardOf(address(diamond));
        vm.mockCall(g, abi.encodeWithSelector(IPriceGuardConfig.PAD_DENOMINATOR.selector), abi.encode(makeAddr("pad")));
        vm.mockCall(g, abi.encodeWithSelector(IPriceGuardConfig.assetDirectFeed.selector, mockAsset), abi.encode(feed));
    }

    /// @notice On an industrial guard pricing the asset from its own direct
    ///         feed, the register's entries are not the asset's source: their
    ///         departure leaves the proven tier as it is, on the read and on
    ///         the next write (owner-account review, #4409 r2: one route rule,
    ///         {LibPriceRoute}, for pricing and the departure check).
    /// @custom:spec PRC-542 extra
    function test_proven_industrialDirectFeedContinues_registerDepartureIgnored() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        _register(5, 0);
        _industrialDirect(makeAddr("directFeed"));
        _earn(2);
        assertEq(_ct().getConfidenceTier(mockAsset).proven, 2);
        // The register's entries for the asset leave; the direct feed stays.
        _register(6, 6);
        vm.expectCall(mockRegistry, abi.encodeWithSelector(IVersionedFeedRegistry.departedSince.selector), 0);
        assertEq(_ct().getConfidenceTier(mockAsset).proven, 2, "the direct feed is the source");
        vm.prank(rando);
        _ct().recordReading(mockAsset);
        assertEq(_ct().getConfidenceTier(mockAsset).proven, 2, "and the write keeps it");
        assertEq(_ct().getConfidenceTier(mockAsset).held, 2);
    }

    /// @notice A record written while the guard priced the asset from its own
    ///         direct feed has left once that feed is gone, as a rate-bound
    ///         one has once its binding is.
    /// @custom:spec PRC-542 extra
    function test_proven_industrialDirectFeedGone_returnsToNone() public {
        _mockPool(mockUniFactory, mockAsset, 3000, L_TIER3);
        _register(5, 0);
        _industrialDirect(makeAddr("directFeed"));
        _earn(2);
        assertEq(_ct().getConfidenceTier(mockAsset).proven, 2);
        _industrialDirect(address(0));
        assertEq(_ct().getConfidenceTier(mockAsset).proven, 0, "the direct feed was its source");
    }

    /// @notice A retail guard never reads a direct feed: the register's entries
    ///         stay the source whatever the guard holds for the asset.
    /// @custom:spec PRC-542 extra
    function test_proven_retailIgnoresADirectFeed() public {
        _provenTwo();
        address g = LibTestPriceGuard.guardOf(address(diamond));
        vm.mockCall(g, abi.encodeWithSelector(IPriceGuardConfig.assetDirectFeed.selector, mockAsset), abi.encode(makeAddr("f")));
        _register(6, 6);
        assertEq(_ct().getConfidenceTier(mockAsset).proven, 0, "the register's departure counts");
    }

}
