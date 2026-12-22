// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Script} from "forge-std/Script.sol";
import {console} from "forge-std/console.sol";
import {ERC20Mock} from "../test/mocks/ERC20Mock.sol";
import {OracleAdminFacet} from "../src/facets/OracleAdminFacet.sol";
import {PriceGuard} from "../src/oracle/PriceGuard.sol";
import {PriceGuardConfig} from "./lib/PriceGuardConfig.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {MockChainlinkPairFeed} from "./mocks/MockChainlinkRegistry.sol";
import {VaipakamFeedRegistry} from "../src/oracle/VaipakamFeedRegistry.sol";
import {TestnetFeedRegistration} from "./lib/TestnetFeedRegistration.sol";
import {MockUniswapV3Factory} from "./mocks/MockUniswapV3.sol";
import {Deployments} from "./lib/Deployments.sol";
import {TestnetMockNames} from "./lib/TestnetMockNames.sol";
import {Signers, Signer} from "./lib/Signers.sol";

/**
 * @title DeployTestnetLiquidityMocks
 * @notice One-shot setup that gives a testnet Vaipakam Diamond
 *         enough mock infrastructure to make TWO mock ERC-20s
 *         (`mUsdc`, `mWbtc`) come out as **liquid** under the
 *         protocol's `(price + depth)` classification rule. Supports
 *         Base Sepolia (84532), Ethereum Sepolia (11155111), BNB
 *         Smart Chain Testnet (97), Arbitrum Sepolia (421614), OP
 *         Sepolia (11155420), and Anvil (31337).
 *         After this script runs, both tokens satisfy:
 *
 *           1. Chainlink-led price path (mock Feed Registry +
 *              per-asset feed → 8-decimal USD price).
 *           2. v3-style AMM `asset/WETH` pool depth above
 *              `MIN_LIQUIDITY_PAD = $1,000,000` (mock UniswapV3
 *              factory + pool with `liquidity()` set to 1e24).
 *
 *         Real testnet WETH is reused as the quote asset (Base
 *         Sepolia: `0x4200…0006`; Sepolia: `0xfFf9…6B14`); we don't
 *         deploy a third mock ERC-20 for it. The protocol's
 *         the price guard's `Weth` entry is wired to that canonical address
 *         so liquidity-check call chains (`getPool(asset, WETH, fee)`)
 *         resolve correctly.
 *
 *         All addresses are written to
 *         `deployments/base-sepolia/addresses.json` under the keys
 *         `.mockChainlinkAggregator`, `.mockUniswapV3Factory`,
 *         `.mockERC20A`, `.mockERC20B` so downstream seeders /
 *         smoke tests can pick them up automatically.
 *
 * @dev   ⚠ This script ONLY runs on supported testnets (Base Sepolia
 *         84532, Ethereum Sepolia 11155111, BNB Testnet 97, Arbitrum
 *         Sepolia 421614, OP Sepolia 11155420, Anvil 31337). The mock
 *         infrastructure is testnet-only — production deploys must
 *         wire real Chainlink + real UniswapV3 (e.g. mainnet UniV3
 *         factory `0x1F98431c8aD98523631AE4a59f267346ea31F984`,
 *         Base mainnet UniV3 factory
 *         `0x33128a8fC17869897dcE68Ed026d694621f6FDfD`).
 *
 *         Required env vars:
 *           - DEPLOYER_PRIVATE_KEY        : deployer (pays for mock contract gas)
 *           - ADMIN_PRIVATE_KEY  : admin-role key (must hold
 *                                  `ORACLE_ADMIN_ROLE` on the
 *                                  Diamond so OracleAdminFacet
 *                                  setters pass)
 *           - BASE_SEPOLIA_WETH_ADDRESS : optional override on Base Sepolia.
 *                                  Defaults to `0x4200…0006` predeploy.
 *           - SEPOLIA_WETH       : optional override on Ethereum Sepolia.
 *                                  Defaults to canonical WETH9
 *                                  `0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14`.
 *
 *         Idempotent if re-run: every wiring step is a straight
 *         setter — re-running just re-points the Diamond at fresh
 *         mock addresses. The previous mocks remain on chain (just
 *         orphaned) and the new ones become authoritative.
 */
contract DeployTestnetLiquidityMocks is Script {
    /// @dev Canonical Chainlink Denominations sentinels — universal
    ///      across every chain that runs a Chainlink Feed Registry.
    ///      We register the mock registry under the same sentinels
    ///      so the protocol's `getFeed(asset, USD)` lookup hits our
    ///      mock feeds 1:1.
    address constant USD_DENOM = 0x0000000000000000000000000000000000000348;

    /// @dev Canonical Base predeploy WETH address. Same on Base
    ///      mainnet (8453) and Base Sepolia (84532) — published by
    ///      Optimism's Bedrock spec.
    address constant BASE_WETH_DEFAULT = 0x4200000000000000000000000000000000000006;

    /// @dev Canonical Sepolia WETH9 — the long-lived testnet WETH
    ///      reused by Aave, Uniswap, etc. Not a predeploy; we just
    ///      hardcode the well-known address so the protocol's
    ///      the guard's `Weth` entry and `getPool(asset, WETH, fee)`
    ///      paths resolve to the same WETH everyone else uses.
    address constant SEPOLIA_WETH_DEFAULT = 0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14;

    // NOTE: no BNB Testnet WBNB default any more — WBNB is NOT WETH.
    // The guard's `Weth` entry is the bridged-WETH oracle reference and the
    // ETH/USD feed would misprice WBNB as ETH, so chain 97 REQUIRES an
    // explicit BNB_TESTNET_WETH_ADDRESS (bridged/mock WETH), matching
    // DeployTestnetMocks / DeployTestnetVPFI (#982 review).

    /// @dev Canonical Arbitrum Sepolia WETH9 — published by the
    ///      Arbitrum bridge. Required so the testnet rehearsal mesh's
    ///      mirror chain (arb-sepolia, chainId 421614) can deploy
    ///      mock liquidity for the flow tests. Not a predeploy; the
    ///      address is well-known + reused by the broader Arb-Sepolia
    ///      ecosystem.
    address constant ARB_SEPOLIA_WETH_DEFAULT = 0x980B62Da83eFf3D4576C647993b0c1D7faf17c73;

    /// @dev OP Sepolia WETH9 (chainId 11155420). OP Sepolia is an
    ///      OP-stack rollup, so the canonical wrapped-native sits at
    ///      the same Bedrock predeploy address as Base — already
    ///      `BASE_WETH_DEFAULT`. Aliased here for symmetry with the
    ///      other testnets so the per-chain branch reads cleanly.
    address constant OP_SEPOLIA_WETH_DEFAULT = 0x4200000000000000000000000000000000000006;

    /// @dev sqrtPriceX96 for price = 1.0 token0/token1. Cherry-picked
    ///      at 2^96 so the mock pool's slot0 returns a non-zero
    ///      price; the actual price doesn't drive liquidity
    ///      classification — only `liquidity()` does — so any
    ///      non-zero value works.
    uint160 constant SQRT_PRICE_X96_ONE = 79228162514264337593543950336;

    /// @dev Pool depth in raw `liquidity()` units. The protocol
    ///      converts this to USD via
    ///      `liquidity * ETH/USD price / 1e8` and compares against
    ///      `MIN_LIQUIDITY_PAD = 1_000_000 * 1e6`. With ETH at
    ///      $2000 (8-decimal Chainlink) and `liquidity = 1e24`, the
    ///      computed USD depth is well above $1B — clears the floor
    ///      with overwhelming margin so the test never flakes on
    ///      arithmetic precision.
    uint128 constant MOCK_POOL_LIQUIDITY = 1e24;

    /// @dev Mock ERC-20 supplies — generous enough to fund all
    ///      participants in the seeder scripts (lender, borrower,
    ///      treasury, etc.) without re-minting. Sub-mints inside
    ///      the seeders take from this initial pool.
    uint256 constant MUSDC_INITIAL_SUPPLY = 100_000_000e6;   // 100M mUsdc (6 dec)
    uint256 constant MWBTC_INITIAL_SUPPLY = 1_000e8;         // 1k mWbtc (8 dec)

    /// @dev Initial mock prices, 8-decimal Chainlink scale.
    int256 constant MUSDC_USD_PRICE = 1e8;       // $1.00
    int256 constant MWBTC_USD_PRICE = 60_000e8;  // $60,000
    int256 constant WETH_USD_PRICE  = 2_000e8;   // $2,000

    function run() external {
        uint256 cid = block.chainid;
        require(
            cid == 84532 || cid == 11155111 || cid == 97 || cid == 421614 || cid == 11155420 || cid == 31337,
            "DeployTestnetLiquidityMocks: chain not supported (need 84532, 11155111, 97, 421614, 11155420, or 31337)"
        );

        Signer memory deployerSigner = Signers.role("DEPLOYER");
        Signer memory adminSigner = Signers.role("ADMIN");
        address weth;
        if (cid == 84532) {
            weth = vm.envOr("BASE_SEPOLIA_WETH_ADDRESS", BASE_WETH_DEFAULT);
        } else if (cid == 11155111) {
            weth = vm.envOr("SEPOLIA_WETH_ADDRESS", SEPOLIA_WETH_DEFAULT);
        } else if (cid == 97) {
            // BNB Smart Chain Testnet — chainid 97. WBNB is NOT WETH:
            // require an explicit bridged/mock WETH (see note on the
            // removed default above).
            weth = vm.envAddress("BNB_TESTNET_WETH_ADDRESS");
        } else if (cid == 421614) {
            // Arbitrum Sepolia — chainid 421614. Canonical WETH9
            // published by the Arbitrum bridge. Required so the
            // testnet mesh's mirror chains can run flow tests.
            weth = vm.envOr("ARB_SEPOLIA_WETH_ADDRESS", ARB_SEPOLIA_WETH_DEFAULT);
        } else if (cid == 11155420) {
            // OP Sepolia — chainid 11155420. OP-stack predeploy
            // shares the canonical 0x4200…0006 address with Base.
            weth = vm.envOr("OP_SEPOLIA_WETH_ADDRESS", OP_SEPOLIA_WETH_DEFAULT);
        } else {
            // Anvil (31337): no canonical WETH contract — fall back to
            // an env-supplied address (when a prior step deployed a
            // mock WETH) or `address(0)` to signal we should deploy
            // our own mock inline below. The Diamond only uses this
            // address as a quote-asset sentinel for the price-feed
            // wiring; no `deposit` / `withdraw` is called.
            weth = vm.envOr("ANVIL_WETH", address(0));
        }
        address diamond = Deployments.readDiamond();

        console.log("=== Deploy Testnet Liquidity Mocks ===");
        console.log("Chain id:   ", cid);
        console.log("Diamond:    ", diamond);
        console.log("Deployer:   ", deployerSigner.addr);
        console.log("Admin:      ", adminSigner.addr);
        console.log("WETH:       ", weth);

        // ── Step 1: Deployer-side: deploy mocks ────────────────────────
        Signers.start(deployerSigner);

        // Anvil-only: when ANVIL_WETH is unset, mint a mock WETH inline
        // so the rest of the wiring is identical to the testnet flow.
        if (cid == 31337 && weth == address(0)) {
            ERC20Mock mockWeth = new ERC20Mock(TestnetMockNames.named("Wrapped ETH", cid), "WETH", 18);
            weth = address(mockWeth);
            console.log("Deployed mock WETH for anvil:", weth);
        }

        ERC20Mock mUsdc = new ERC20Mock(TestnetMockNames.named("Mock USDC", cid), "mUSDC", 6);
        ERC20Mock mWbtc = new ERC20Mock(TestnetMockNames.named("Mock WBTC", cid), "mWBTC", 8);
        // Mint initial supply to the deployer; seeders later transfer
        // sub-balances to lender / borrower / treasury accounts.
        mUsdc.mint(deployerSigner.addr, MUSDC_INITIAL_SUPPLY);
        mWbtc.mint(deployerSigner.addr, MWBTC_INITIAL_SUPPLY);

        MockChainlinkPairFeed mUsdcFeed = new MockChainlinkPairFeed(MUSDC_USD_PRICE, 8, "mUSDC / USD");
        MockChainlinkPairFeed mWbtcFeed = new MockChainlinkPairFeed(MWBTC_USD_PRICE, 8, "mWBTC / USD");
        MockChainlinkPairFeed wethFeed  = new MockChainlinkPairFeed(WETH_USD_PRICE, 8, "ETH / USD");

        // Mock UniV3 factory + per-pair pools. `MIN_LIQUIDITY_PAD`
        // is satisfied via `MOCK_POOL_LIQUIDITY` chosen above. Both
        // `mUsdc/WETH` and `mWbtc/WETH` clear the floor so both
        // tokens come out Liquid under
        // `OracleFacet.checkLiquidity`.
        MockUniswapV3Factory univ3 = new MockUniswapV3Factory();
        univ3.createPool(address(mUsdc), weth, 3000, SQRT_PRICE_X96_ONE, MOCK_POOL_LIQUIDITY);
        univ3.createPool(address(mWbtc), weth, 3000, SQRT_PRICE_X96_ONE, MOCK_POOL_LIQUIDITY);

        vm.stopBroadcast();

        console.log("");
        console.log("Deployed mocks:");
        console.log("  mUSDC ERC20:           ", address(mUsdc));
        console.log("  mWBTC ERC20:           ", address(mWbtc));
        console.log("  MockUniswapV3Factory:  ", address(univ3));
        console.log("  mUSDC/USD feed:        ", address(mUsdcFeed));
        console.log("  mWBTC/USD feed:        ", address(mWbtcFeed));
        console.log("  WETH/USD feed:         ", address(wethFeed));

        // ── Step 2: Admin-side: wire mocks into Diamond ────────────────
        // Every feed goes into the chain's real feed registry (#2880) under
        // (asset, USD), by an owner proposal executed at once (delay 0 on a
        // testnet). The Diamond consults `getFeed(asset, USD)` first, so a
        // direct USD feed makes the path linear.
        VaipakamFeedRegistry registry = VaipakamFeedRegistry(Deployments.readFeedRegistryOptional());
        require(
            address(registry).code.length != 0,
            "DeployTestnetLiquidityMocks: no feedRegistry recorded for this chain - run DeployFeedRegistry first"
        );
        Signers.start(adminSigner);
        {
            TestnetFeedRegistration.Feed[] memory feeds = new TestnetFeedRegistration.Feed[](3);
            feeds[0] = TestnetFeedRegistration.Feed(address(mUsdc), USD_DENOM, address(mUsdcFeed), "mUSDC / USD");
            feeds[1] = TestnetFeedRegistration.Feed(address(mWbtc), USD_DENOM, address(mWbtcFeed), "mWBTC / USD");
            feeds[2] = TestnetFeedRegistration.Feed(weth, USD_DENOM, address(wethFeed), "ETH / USD");
            TestnetFeedRegistration.register(registry, feeds);
        }
        // #3272 part 2 - the pricing entries live in the price guard. Its
        // identity was keyed by this same registry's denominators at deploy;
        // a testnet's zero delay applies each entry at once.
        {
            PriceGuard guard = PriceGuardConfig.guardOf(diamond);
            PriceGuardConfig.requireIdentity(guard, registry.USD(), registry.ETH());
            PriceGuardConfig.pointAt(guard, address(registry), weth, address(wethFeed));
        }
        OracleAdminFacet(diamond).setUniswapV3Factory(address(univ3));

        // Stable-feed shortcuts for the peg-aware staleness rule.
        // Phase 7b lets feeds tagged "USDC", "USDT", etc. sit at the
        // 25h ceiling provided the price stays within ±3% of $1.
        // Registering mUsdc under the symbol "mUsdc" is a no-op for
        // the peg check (the symbol isn't in the stable-list); we
        // intentionally don't register it there because the
        // mock-driven price model doesn't need that escape hatch.
        // The direct-feed path resolved via `getFeed(asset, USD)`
        // above is enough.

        // Risk params for both assets — mirror the values the
        // positive-flow fixture uses so the assets are immediately usable
        // for offers without a second `updateRiskParams` step.
        // (collateralFactor, ltvBps, liquidationThresholdBps,
        //  stalenessBps, riskScore — see RiskFacet.updateRiskParams)
        RiskFacet(diamond).updateRiskParams(address(mUsdc), 8000, 300);
        RiskFacet(diamond).updateRiskParams(address(mWbtc), 8000, 300);
        // WETH itself is the quote asset; no LTV-collateral role, // but registering risk params makes its rows render
        // consistently in the Risk dashboard view.
        RiskFacet(diamond).updateRiskParams(weth, 8000, 300);
        vm.stopBroadcast();

        // ── Step 3: persist artifacts ─────────────────────────────────
        Deployments.writeMockChainlinkAggregator(address(registry));
        Deployments.writeMockUniswapV3Factory(address(univ3));
        Deployments.writeMockERC20A(address(mUsdc));
        Deployments.writeMockERC20B(address(mWbtc));
        Deployments.writeAddress(".mockUSDCFeed", address(mUsdcFeed));
        Deployments.writeAddress(".mockWBTCFeed", address(mWbtcFeed));
        Deployments.writeAddress(".mockWETHFeed", address(wethFeed));
        // The wrapped-native asset (WETH on EVM l1/L2s, WBNB on BNB
        // chains) is consumed by both the contract layer (via
        // the price guard's Weth entry above) and the frontend env
        // loader (`weth` per chain). Stamp it once here so the artifact
        // is the single source of truth.
        Deployments.writeWeth(weth);

        console.log("");
        console.log("Wiring summary applied to Diamond:");
        console.log("  guard FeedRegistry        -> mock registry");
        console.log("  guard EthNumeraireFeed    -> mock WETH feed");
        console.log("  setUniswapV3Factory       -> mock factory");
        console.log("  guard Weth                -> ", weth);
        console.log("");
        console.log("Both mUSDC and mWBTC should now classify as Liquid.");
        console.log("Verify with:");
        console.log("  cast call <diamond> 'checkLiquidity(address)(uint8)' <mUSDC>");
        console.log("Returns 0 (Liquid) when the wiring is correct.");
    }
}
