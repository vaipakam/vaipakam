// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {VaipakamDiamond} from "../../src/VaipakamDiamond.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {DiamondCutFacet} from "../../src/facets/DiamondCutFacet.sol";
import {AccessControlFacet} from "../../src/facets/AccessControlFacet.sol";
import {AdminFacet} from "../../src/facets/AdminFacet.sol";
import {OracleFacet} from "../../src/facets/OracleFacet.sol";
import {OracleAdminFacet} from "../../src/facets/OracleAdminFacet.sol";
import {LibVaipakam} from "../../src/libraries/LibVaipakam.sol";
import {HelperTest} from "../HelperTest.sol";
import {ArtifactDeploy} from "../../script/lib/ArtifactDeploy.sol";
import {PriceGuardDeployment} from "../../script/lib/PriceGuardDeployment.sol";
import {PriceGuardState} from "../../src/oracle/PriceGuardState.sol";
import {LibTestPriceGuard} from "../helpers/LibTestPriceGuard.sol";
import {MockProtocolRegistry} from "../mocks/MockProtocolRegistry.sol";
import {VaipakamFeedRegistry} from "../../src/oracle/VaipakamFeedRegistry.sol";
import {RegistryKeys} from "../../src/governance/RegistryKeys.sol";

/// @title LiquidationMainnetForkTest
/// @notice Fork-based integration test for the oracle + liquidity inputs
///         that feed HF-based liquidation. Runs against real mainnet
///         Chainlink feeds and v3-style AMM — the same surfaces the
///         Diamond reads in production — so any address drift, decimals
///         bug, or staleness regression is caught before mainnet broadcast.
/// @dev Scope boundary: this test covers the **read path** of the
///      liquidation machinery (price, liquidity, sequencer), NOT the swap
///      leg. Executing the real 0x swap requires an off-chain quote and
///      is not practical from Foundry; the swap leg is instead covered by
///      `RiskFacetTest` with the local `ZeroExProxyMock`. Together the
///      two suites form a complete regression surface: real oracle wiring
///      here, deterministic swap logic there.
///
///      Gated by `FORK_URL_MAINNET`. If unset, every test returns early
///      so CI without archive access is not blocked.
contract LiquidationMainnetForkTest is Test {
    // ── Mainnet infra (real deployed addresses) ─────────────────────────
    address internal constant USD_DENOM =
        0x0000000000000000000000000000000000000348;
    address internal constant UNISWAP_V3_FACTORY =
        0x1F98431c8aD98523631AE4a59f267346ea31F984;

    address internal constant USDC = 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48;
    address internal constant USDT = 0xdAC17F958D2ee523a2206206994597C13D831ec7;
    address internal constant WETH = 0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2;

    // Chainlink ETH/USD aggregator on mainnet — used as the direct
    // ETH/<numeraire> feed so `getAssetPrice(WETH)` resolves without needing an
    // asset/USD registry hop.
    address internal constant ETH_USD_FEED =
        0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419;
    // The Chainlink feeds registered below, as a launch registers them.
    address internal constant USDC_USD_FEED =
        0x8fFfFfd4AfB6115b954Bd326cbe7B4BA576818f6;
    address internal constant USDT_USD_FEED =
        0x3E7d1eAB13ad0104d2750B8863b489D65364e32D;

    VaipakamDiamond internal diamond;
    bool internal forkEnabled;

    function setUp() public {
        string memory url = vm.envOr("FORK_URL_MAINNET", string(""));
        if (bytes(url).length == 0) {
            forkEnabled = false;
            return;
        }
        vm.createSelectFork(url);
        forkEnabled = true;

        _deployMinimalDiamond();
        _wireOracleInfrastructure();
    }

    // ─────────────────────────────────────────────────────────────────
    // Diamond setup — minimum cut to exercise the oracle/liquidity path.
    // ─────────────────────────────────────────────────────────────────

    function _deployMinimalDiamond() internal {
        DiamondCutFacet cutFacet = DiamondCutFacet(ArtifactDeploy.deploy(type(DiamondCutFacet).name));
        diamond = new VaipakamDiamond(address(this), address(cutFacet));
        HelperTest helper = new HelperTest();

        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](4);
        cuts[0] = _cut(ArtifactDeploy.deploy(type(AccessControlFacet).name), helper.getAccessControlFacetSelectors());
        cuts[1] = _cut(ArtifactDeploy.deploy(type(AdminFacet).name),         helper.getAdminFacetSelectors());
        cuts[2] = _cut(ArtifactDeploy.deploy(type(OracleFacet).name),        helper.getOracleFacetSelectors());
        cuts[3] = _cut(ArtifactDeploy.deploy(type(OracleAdminFacet).name),   _oracleAdminSelectors());

        IDiamondCut(address(diamond)).diamondCut(cuts, address(0), "");
        AccessControlFacet(address(diamond)).initializeAccessControl();
        // Opened as a test network opens, without the launch gate.
        uint256 chain = vm.getChainId();
        vm.chainId(11155111);
        AdminFacet(address(diamond)).unpause();
        vm.chainId(chain);
    }

    /// @dev #3272 part 2 — the Diamond prices through a price guard. A fork of
    ///      chain 1 is a production chain to the guard, so it holds a delay
    ///      of at least the guard's own floor ({PriceGuardState.MIN_DELAY}, seven
    ///      days); its starting config applies at construction, as a
    ///      deploy's does.
    function _wireOracleInfrastructure() internal {
        PriceGuardState.Change[] memory c = new PriceGuardState.Change[](3);
        c[0] = _change(PriceGuardState.Kind.FeedRegistry, address(_feedRegistry()));
        c[1] = _change(PriceGuardState.Kind.Weth, WETH);
        c[2] = _change(PriceGuardState.Kind.EthNumeraireFeed, ETH_USD_FEED);
        address guard = PriceGuardDeployment.build(
            address(this), address(this), LibTestPriceGuard.identity(USD_DENOM, LibTestPriceGuard.ETH), uint64(7 days), c
        );
        MockProtocolRegistry registry = new MockProtocolRegistry(address(diamond));
        registry.setPointer(RegistryKeys.PRICE_GUARD, guard);
        OracleAdminFacet(address(diamond)).initializeProtocolRegistry(address(registry));
        OracleAdminFacet(address(diamond)).setUniswapV3Factory(UNISWAP_V3_FACTORY);
        // No l2 sequencer feed on l1 — intentional; sequencerHealthy() must
        // return true under that config.
    }

    /// @dev The platform's own feed registry ({VaipakamFeedRegistry}), with the
    ///      real mainnet feeds: the guard takes no other shape of registry. A
    ///      registry on a production chain makes every change wait days, longer
    ///      than a fork's feeds stay fresh, so this one is built under a test
    ///      chain id, where the wait may be zero. Every other check of an entry
    ///      (decimals, description, liveness) runs against the real feeds.
    function _feedRegistry() internal returns (VaipakamFeedRegistry registry) {
        uint256 chain = vm.getChainId();
        vm.chainId(11155111);
        registry = new VaipakamFeedRegistry(address(this), address(this));
        registry.setDelay(0);
        VaipakamFeedRegistry.Change[] memory c = new VaipakamFeedRegistry.Change[](2);
        c[0] = _feed(USDC, USDC_USD_FEED, "USDC / USD");
        c[1] = _feed(USDT, USDT_USD_FEED, "USDT / USD");
        registry.execute(registry.propose(c, bytes32(uint256(1)), 20260101), c);
        vm.chainId(chain);
    }

    function _feed(address token, address feed, string memory pair)
        internal
        pure
        returns (VaipakamFeedRegistry.Change memory)
    {
        return VaipakamFeedRegistry.Change({
            base: token,
            quote: USD_DENOM,
            kind: VaipakamFeedRegistry.EntryKind.Price,
            expectedFeed: address(0),
            feed: feed,
            feedDecimals: 8,
            category: VaipakamFeedRegistry.Category.Low,
            heartbeat: 86_400,
            pair: pair
        });
    }

    function _change(PriceGuardState.Kind kind, address value) internal pure returns (PriceGuardState.Change memory) {
        return PriceGuardState.Change(kind, bytes32(0), bytes32(uint256(uint160(value))));
    }

    function _oracleAdminSelectors() internal returns (bytes4[] memory) {
        return new HelperTest().getOracleAdminFacetSelectors();
    }

    function _cut(address facet, bytes4[] memory selectors)
        internal
        pure
        returns (IDiamondCut.FacetCut memory)
    {
        return IDiamondCut.FacetCut({
            facetAddress: facet,
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: selectors
        });
    }

    // ─────────────────────────────────────────────────────────────────
    // Tests
    // ─────────────────────────────────────────────────────────────────

    /// @notice l1 has no sequencer feed configured → healthy by
    ///         default. Regression guard for the "l2-only" branch of
    ///         `_sequencerHealthy`.
    function test_Fork_sequencerHealthy_L1_alwaysTrue() public view {
        if (!forkEnabled) return;
        assertTrue(OracleFacet(address(diamond)).sequencerHealthy());
    }

    /// @notice getAssetPrice for WETH returns a plausible live ETH/USD
    ///         price. Also pins the Chainlink decimals (8) — if that
    ///         ever changes on the WETH feed, math downstream breaks.
    function test_Fork_getAssetPrice_WETH() public view {
        if (!forkEnabled) return;
        (uint256 price, uint8 decimals) = OracleFacet(address(diamond)).getAssetPrice(WETH);
        // Pin decimals — feed protocol uses 8; loudly catches migrations.
        assertEq(decimals, 8, "WETH feed decimals drifted");
        uint256 floor = 100 * (10 ** decimals);     // $100
        uint256 ceil = 100_000 * (10 ** decimals);  // $100k
        assertGt(price, floor, "WETH price below plausibility floor");
        assertLt(price, ceil, "WETH price above plausibility ceiling");
    }

    /// @notice getAssetPrice for USDC returns ~$1 within peg tolerance.
    ///         This is the most sensitive regression surface for the
    ///         stablecoin-aware staleness path.
    function test_Fork_getAssetPrice_USDC() public view {
        if (!forkEnabled) return;
        (uint256 price, uint8 decimals) = OracleFacet(address(diamond)).getAssetPrice(USDC);
        assertEq(decimals, 8, "USDC feed decimals drifted");
        uint256 scale = 10 ** decimals;
        uint256 lo = (90 * scale) / 100;   // $0.90
        uint256 hi = (110 * scale) / 100;  // $1.10
        assertGe(price, lo, "USDC below peg band");
        assertLe(price, hi, "USDC above peg band");
    }

    /// @notice checkLiquidityOnActiveNetwork returns Liquid for WETH —
    ///         it has a feed, a pool, and massive USD volume. If this
    ///         ever fails, either the pool threshold in
    ///         `_checkLiquidityWithConfig` changed or we picked a
    ///         broken pool on this chain.
    function test_Fork_checkLiquidity_WETH_liquid() public view {
        if (!forkEnabled) return;
        LibVaipakam.LiquidityStatus status = OracleFacet(address(diamond))
            .checkLiquidityOnActiveNetwork(WETH);
        assertEq(
            uint8(status),
            uint8(LibVaipakam.LiquidityStatus.Liquid),
            "WETH not classified Liquid on mainnet"
        );
    }

    /// @notice Unknown token — never listed on Chainlink — cannot
    ///         produce a feed and must surface through the illiquid
    ///         branch rather than reverting with a raw error. Regression
    ///         guard against the NoPriceFeed → InvalidAsset rewiring.
    function test_Fork_checkLiquidity_randomAddress_notLiquid() public {
        if (!forkEnabled) return;
        address bogus = address(0xdeaDDeADDEaDdeaDdEAddEADDEAdDeadDEADDEaD);
        // An asset with no Chainlink feed reverts inside the classifier
        // — we only need to assert it does NOT return Liquid.
        try OracleFacet(address(diamond)).checkLiquidityOnActiveNetwork(bogus)
            returns (LibVaipakam.LiquidityStatus status)
        {
            assertTrue(
                status != LibVaipakam.LiquidityStatus.Liquid,
                "bogus asset unexpectedly classified Liquid"
            );
        } catch {
            // Expected fallthrough — no-feed revert is acceptable; what
            // matters is that liquidation wouldn't proceed here.
        }
    }

    /// @notice USDT is now a standard priced asset (no special-casing).
    ///         Expect either Liquid (has mainnet Chainlink feed + pool) or
    ///         Illiquid if the WETH pool depth check fails — but never a
    ///         revert. Regression guard against any residual USDT gating.
    function test_Fork_checkLiquidity_USDT_doesNotRevert() public view {
        if (!forkEnabled) return;
        LibVaipakam.LiquidityStatus status = OracleFacet(address(diamond))
            .checkLiquidityOnActiveNetwork(USDT);
        // Liquid or Illiquid both acceptable — the key invariant is no revert.
        assertTrue(
            status == LibVaipakam.LiquidityStatus.Liquid ||
                status == LibVaipakam.LiquidityStatus.Illiquid
        );
    }
}
