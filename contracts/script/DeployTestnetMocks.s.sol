// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Script} from "forge-std/Script.sol";
import {console} from "forge-std/console.sol";
import {ERC20Mock} from "../test/mocks/ERC20Mock.sol";
import {ERC4907Mock} from "../test/mocks/ERC4907Mock.sol";
import {TestnetMultiToken} from "./mocks/TestnetMultiToken.sol";
import {ZeroExProxyMock} from "../test/mocks/ZeroExProxyMock.sol";
import {MockSwapAdapter} from "../test/mocks/MockSwapAdapter.sol";
import {OracleAdminFacet} from "../src/facets/OracleAdminFacet.sol";
import {PriceGuard} from "../src/oracle/PriceGuard.sol";
import {PriceGuardConfig} from "./lib/PriceGuardConfig.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {MockChainlinkPairFeed} from "./mocks/MockChainlinkRegistry.sol";
import {VaipakamFeedRegistry} from "../src/oracle/VaipakamFeedRegistry.sol";
import {TestnetFeedRegistration} from "./lib/TestnetFeedRegistration.sol";
import {GasTokenPrice} from "./lib/GasTokenPrice.sol";
import {MockUniswapV3Factory} from "./mocks/MockUniswapV3.sol";
import {Deployments} from "./lib/Deployments.sol";
import {TestnetMockNames} from "./lib/TestnetMockNames.sol";
import {Signers, Signer} from "./lib/Signers.sol";
import {MockPoolPricing} from "./lib/MockPoolPricing.sol";
import {WrappedEth} from "./lib/WrappedEth.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";

/**
 * @title DeployTestnetMocks
 * @notice Deploys the **faucet-facing** testnet mock assets the connected app
 *         website's `/faucet` route mints, and wires the LIQUID one into
 *         the Diamond's oracle so it actually classifies liquid. One
 *         reproducible script behind everything the naive-user testnet
 *         experience needs:
 *
 *           - `tLIQ` — an 18-dec ERC-20 wired to a mock Chainlink feed +
 *             a mock Uniswap-V3 `tLIQ/WETH` pool above the $1M depth
 *             floor, so it comes out **Liquid** (Tier 1). This unblocks
 *             health-factor display, HF-based & time-based liquidation,
 *             and refinance completion for loans that use it.
 *           - `tILQ` — an 18-dec ERC-20 with NO oracle wiring, so it
 *             stays **illiquid** (in-kind default path). The deliberate
 *             counterpart to tLIQ for exercising the illiquid flows.
 *           - `tILQ2` — a SECOND unwired 18-dec ERC-20: pairs with tILQ
 *             so a deal can carry an illiquid asset on BOTH sides
 *             (dual-consent, no HF, in-kind default). Its absence of
 *             feed/pool wiring below is deliberate and load-bearing.
 *           - `vRENT` — an ERC-4907 rentable NFT for the rental flows.
 *           - `MockSwapAdapter` — a registered `ISwapAdapter`
 *             (`AdminFacet.addSwapAdapter`) that the Phase-7a
 *             HF-liquidation failover path (`LibSwap.swapWithFailover`)
 *             routes through (Tier 2). It pays proceeds from its own
 *             balance, so the script seeds it with a tLIQ float; fund it
 *             with other principals as needed. `ZeroExProxyMock` +
 *             `setZeroExProxy`/`setallowanceTarget` are also wired but
 *             are the LEGACY path, unused by `swapWithFailover`.
 *
 *         The three faucet tokens all expose an unrestricted
 *         `mint(to, amount)` / `mint(to, tokenId)` — that's why the
 *         website faucet double-gates on the chain's `testnet` flag AND
 *         on the `testnetMocks` block this script writes. NEVER run on a
 *         mainnet slug.
 *
 *         Distinct from `DeployTestnetLiquidityMocks.s.sol`: that script
 *         deploys throwaway `mUSDC`/`mWBTC` for the seeder/smoke scripts.
 *         THIS script deploys the *persistent, user-mintable* trio the
 *         public faucet points at, and wires the faucet's own liquid
 *         token as the oracle-liquid asset so "mint tLIQ → it's liquid"
 *         holds end-to-end.
 *
 *         All addresses are written to
 *         `deployments/<chain-slug>/addresses.json` under a single
 *         `.testnetMocks` object (`liquidToken`, `liquidToken2`,
 *         `illiquidToken`, `illiquidToken2`, `rentalNft`, `multiToken`, `feedRegistry`,
 *         `liquidTokenUsdFeed`, `liquidToken2UsdFeed`, `ethUsdFeed`,
 *         `gasTokenUsdFeed` where the gas token is not the WETH,
 *         `uniswapV3Factory`, `liquidTokenWethPool`,
 *         `liquidToken2WethPool`, `zeroExProxy`, `mockSwapAdapter`)
 *         — the exact shape the `TestnetMocks` interface
 *         in `packages/contracts/src/deployments.ts` consumes. Run the
 *         frontend deployments sync afterwards
 *         (`exportFrontendDeployments.sh`) to fold it into the bundle.
 *
 * @dev   Supported testnets: Base Sepolia (84532), Ethereum Sepolia
 *        (11155111), BNB Testnet (97), Arbitrum Sepolia (421614), OP
 *        Sepolia (11155420), Anvil (31337).
 *
 *        Required env vars:
 *          - DEPLOYER_PRIVATE_KEY : deployer (pays for mock contract gas)
 *          - ADMIN_PRIVATE_KEY    : must be the Diamond OWNER, which on
 *                                   the testnet deploys also holds
 *                                   ADMIN_ROLE + RISK_ADMIN_ROLE (the
 *                                   OracleAdminFacet setters gate on
 *                                   contract-owner; the AdminFacet /
 *                                   RiskFacet / ConfigFacet ones on
 *                                   roles). This script intentionally
 *                                   does NOT support timelock-owned
 *                                   Diamonds — post-handover chains
 *                                   route the oracle setters through
 *                                   governance instead.
 *
 *        Optional REUSE overrides — pass an already-deployed address to
 *        skip re-deploying that mock (idempotent re-runs; e.g. the
 *        faucet trio already live on Base Sepolia):
 *          - FAUCET_LIQUID_TOKEN
 *          - FAUCET_LIQUID_TOKEN_2 (the second liquid ERC-20, now the
 *            mUSDC $1 mock — gives faucet-only wallets a distinct
 *            both-liquid pair with a realistic price spread for the
 *            HF / liquidation / refinance demos. Leave UNSET on the
 *            relabel run so the fresh mUSDC deploys in place of tLQ2.)
 *          - FAUCET_MWETH (third liquid ERC-20, mWETH — WETH-flavoured
 *            mintable principal; NOT the canonical WETH)
 *          - FAUCET_ILLIQUID_TOKEN
 *          - FAUCET_RENTAL_NFT
 *          - FAUCET_RENTAL_NFT_2 (second ERC-4907 collection, vART)
 *          - FAUCET_SWAP_ADAPTER (the MockSwapAdapter from a prior run;
 *            without it a re-run registers a SECOND adapter slot.
 *            NOTE: after the deployer-gating change to the mocks,
 *            leave this UNSET once so a fresh owner-gated adapter
 *            replaces the open one; same for the oracle mocks, which
 *            redeploy fresh every run anyway)
 *
 *        Optional WETH override (else the canonical per-chain address):
 *          - one of BASE_SEPOLIA_WETH_ADDRESS / SEPOLIA_WETH_ADDRESS /
 *            ARB_SEPOLIA_WETH_ADDRESS / OP_SEPOLIA_WETH_ADDRESS (the one
 *            WETH name the oracle and price guard read too) / ANVIL_WETH.
 *          - BNB Testnet (97) has NO default: BNB_TESTNET_WETH_ADDRESS is
 *            REQUIRED and must be a bridged/mock WETH — WBNB is not
 *            WETH and would be mispriced by the ETH/USD feed.
 *
 *        Optional mWETH price knobs:
 *          - MWETH_USD_PRICE (8-dec, default 3000e8 = $3,000) prices both
 *            the mWETH feed and the WETH quote feed, keeping the
 *            mWETH/WETH pool 1:1.
 *          - MWETH_USD_FEED (default unset) — when a non-zero address, the
 *            script reads that real ETH/USD aggregator's current answer ONCE
 *            at deploy and wires a STATIC mock feed at that snapshot for both
 *            mWETH and WETH (registry, pools, adapter). mWETH is therefore
 *            priced at the real ETH value AT DEPLOY TIME but does NOT keep
 *            tracking the live feed — rerun the script to refresh it. (A live
 *            registry feed would declassify the static pools as ETH moves;
 *            see the snapshot rationale at the read site.) Must be the real
 *            chain's 8-decimal Chainlink ETH/USD feed; unset = static mock at
 *            MWETH_USD_PRICE.
 *
 *        Idempotent: every wiring step is a straight setter, so a re-run
 *        just re-points the Diamond at the (possibly reused) mocks.
 */
/// @dev Minimal Chainlink AggregatorV3 view used to read the live
///      `MWETH_USD_FEED` override's current answer at deploy time.
interface IAggregatorV3Like {
    function decimals() external view returns (uint8);
    function latestRoundData()
        external
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);
}

contract DeployTestnetMocks is Script {
    /// @dev Chainlink's USD sentinel, as the chain's feed registry keys it.
    address constant USD_DENOM = 0x0000000000000000000000000000000000000348;

    // ── Canonical wrapped-native per testnet (quote asset for the v3
    //    depth check). Mirrors DeployTestnetLiquidityMocks. ──
    address constant BASE_WETH_DEFAULT = 0x4200000000000000000000000000000000000006;
    address constant SEPOLIA_WETH_DEFAULT = 0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14;
    // NOTE: no BNB Testnet default on purpose — WBNB is not WETH; see _wethFor.
    address constant ARB_SEPOLIA_WETH_DEFAULT = 0x980B62Da83eFf3D4576C647993b0c1D7faf17c73;
    address constant OP_SEPOLIA_WETH_DEFAULT = 0x4200000000000000000000000000000000000006;

    /// @dev Pool depth well above the $1M floor (converted via ETH/USD)
    ///      so classification never flakes on precision.
    uint128 constant MOCK_POOL_LIQUIDITY = 1e24;

    /// @dev Initial prices, 8-dec Chainlink scale. Each liquid faucet
    ///      token now carries a DISTINCT, realistic USD price so loan math
    ///      isn't the degenerate "1 tLIQ == 1 mWETH" it used to be:
    ///        - tLIQ  → $2,000 (an arbitrary blue-chip stand-in)
    ///        - mUSDC → $1     (a USDC mimic)
    ///      mWETH's price is env-configurable (see `MWETH_USD_PRICE`,
    ///      default $3,000) and read at runtime, so it isn't a constant.
    ///
    ///      Because the prices now DIFFER, a plain 1:1 pool (the old
    ///      `SQRT_PRICE_X96_ONE`) would fail `OracleFacet`'s value-balance
    ///      guard and each token would classify Illiquid. Instead every
    ///      pool's init `sqrtPriceX96` is RE-DERIVED from its two legs'
    ///      feed prices via {_poolSqrtPriceX96} so the pool spot agrees
    ///      with the Chainlink feed ratio within `cfgTwapConsistencyBps`.
    int256 constant TLIQ_USD_PRICE = 2_000e8; // $2,000
    int256 constant MUSDC_USD_PRICE = 1e8; // $1 (USDC mimic)

    /// @dev Default mWETH/WETH price when `MWETH_USD_PRICE` is unset:
    ///      $3,000, 8-dec Chainlink scale — priced like real ETH so mWETH
    ///      loans behave like ETH loans.
    uint256 constant DEFAULT_MWETH_USD_PRICE = 3_000e8;

    /// @dev The network's gas token and the price the rig gives it, resolved
    ///      before the first broadcast. State variables, because the deploy
    ///      body's frame has no room for them.
    GasTokenPrice.GasToken private _gasToken;
    uint256 private _gasTokenPrice8;

    function run() external virtual {
        uint256 cid = block.chainid;
        require(
            cid == 84532 || cid == 11155111 || cid == 97 || cid == 421614 || cid == 11155420 || cid == 31337,
            "DeployTestnetMocks: chain not supported (need 84532, 11155111, 97, 421614, 11155420, or 31337)"
        );
        address weth = _wethFor(cid);
        WrappedEth.requireListed(weth);
        _deployTestnetMocks(Signers.role("DEPLOYER"), Signers.role("ADMIN"), Deployments.readDiamond(), weth);
    }

    /// @notice Deploy the faucet + oracle mocks, wire them into `diamond`,
    ///         and record them under `.testnetMocks` in this chain's
    ///         artifact.
    /// @dev    Split out of `run()` (#2334) so a composing script can supply
    ///         the Diamond and WETH it has just put on the chain rather than
    ///         re-reading them through env and the committed artifact. The
    ///         e2e fixture (`script/e2e/DeployE2EFixture.s.sol`) is that
    ///         script. `run()` keeps its exact env contract.
    /// @param deployerKey Broadcasts the mock deployments.
    /// @param adminKey    The Diamond's admin; broadcasts the wiring.
    /// @param diamond     The Diamond the mocks are wired into.
    /// @param weth        The chain's WETH, or zero on Anvil to deploy an
    ///                    `ERC20Mock` stand-in.
    function _deployTestnetMocks(
        uint256 deployerKey,
        uint256 adminKey,
        address diamond,
        address weth
    ) internal {
        _deployTestnetMocks(Signers.fromKey("DEPLOYER", deployerKey), Signers.fromKey("ADMIN", adminKey), diamond, weth);
    }

    /// @dev The body of {run} and the key-taking overload: every broadcast goes
    ///      through `Signers` (#3891).
    function _deployTestnetMocks(
        Signer memory deployer,
        Signer memory adminSigner,
        address diamond,
        address weth
    ) internal {
        uint256 cid = block.chainid;

        // mWETH pricing knobs. `MWETH_USD_PRICE` (8-dec, default $3,000)
        // prices BOTH the mWETH feed and the WETH quote feed so the
        // mWETH/WETH pool stays 1:1. `MWETH_USD_FEED`, when set to a
        // non-zero address, is used AS-IS (the real chain's Chainlink
        // ETH/USD aggregator) for BOTH mWeth and weth instead of a static
        // mock feed — giving live ETH tracking. Default (unset) deploys a
        // static mock feed at `MWETH_USD_PRICE`.
        uint256 mWethUsdPrice = vm.envOr("MWETH_USD_PRICE", DEFAULT_MWETH_USD_PRICE);
        address mWethUsdFeedOverride = vm.envOr("MWETH_USD_FEED", address(0));

        console.log("=== Deploy Testnet Faucet + Oracle Mocks ===");
        console.log("Chain id: ", cid);
        console.log("Diamond:  ", diamond);
        console.log("Deployer: ", deployer.addr);
        console.log("Admin:    ", adminSigner.addr);
        console.log("WETH:     ", weth);

        // ── Pre-flight (view-only): validate the reuse / override env BEFORE
        //    any on-chain write, so a misconfigured rerun (a stale/incomplete
        //    live feed, or a pre-#1095 swap adapter) fails fast with ZERO
        //    orphaned mocks and zero wasted operator gas — instead of
        //    broadcasting every other mock and only then reverting (#1102).
        //    Both blocks are pure staticcalls; the state-writing deploys they
        //    feed stay inside the broadcast below. ──

        // (a) mWETH price. On the MWETH_USD_FEED override path, read + validate
        //     the live ETH/USD feed HERE and snapshot its answer into
        //     `wethQuotePrice8`; the static SNAPSHOT feed itself is deployed
        //     inside the broadcast. Validate with the SAME freshness rules
        //     OracleFacet enforces so a stale/incomplete feed fails the deploy
        //     fast rather than seeding a bogus price. See the snapshot
        //     rationale (Codex #1095) at the feed deploy below.
        uint256 wethQuotePrice8;
        if (mWethUsdFeedOverride != address(0)) {
            (
                uint80 roundId,
                int256 live,
                ,
                uint256 updatedAt,
                uint80 answeredInRound
            ) = IAggregatorV3Like(mWethUsdFeedOverride).latestRoundData();
            // Reject a non-8-decimal aggregator: we snapshot the raw answer
            // into an 8-dec MockChainlinkFeed and seed the pools + adapter from
            // it, so a 6- or 18-dec feed would look internally balanced while
            // every mWETH/WETH loan + liquidation is off by the decimal factor
            // (Codex #1095).
            require(
                IAggregatorV3Like(mWethUsdFeedOverride).decimals() == 8,
                "DeployTestnetMocks: MWETH_USD_FEED must be an 8-decimal ETH/USD feed"
            );
            require(live > 0, "DeployTestnetMocks: MWETH_USD_FEED returned non-positive price");
            require(updatedAt != 0, "DeployTestnetMocks: MWETH_USD_FEED round not complete (updatedAt=0)");
            require(updatedAt <= block.timestamp, "DeployTestnetMocks: MWETH_USD_FEED updatedAt is in the future");
            require(answeredInRound >= roundId, "DeployTestnetMocks: MWETH_USD_FEED stale round (answeredInRound < roundId)");
            // Max staleness — override with MWETH_USD_FEED_MAX_AGE (seconds);
            // default 1h matches a typical ETH/USD heartbeat + margin.
            uint256 maxAge = vm.envOr("MWETH_USD_FEED_MAX_AGE", uint256(3600));
            require(
                block.timestamp - updatedAt <= maxAge,
                "DeployTestnetMocks: MWETH_USD_FEED answer is stale (older than MWETH_USD_FEED_MAX_AGE)"
            );
            wethQuotePrice8 = SafeCast.toUint256(live);
            console.log("Validated live MWETH_USD_FEED (pre-broadcast):", mWethUsdFeedOverride);
            console.log("  seeded ETH/USD (8-dec):", wethQuotePrice8);
            console.log("  round age (s):", block.timestamp - updatedAt);
        } else {
            wethQuotePrice8 = mWethUsdPrice;
        }
        // The network's gas token, where it is not the WETH priced above.
        _gasToken = GasTokenPrice.read(cid);
        _gasTokenPrice8 = GasTokenPrice.resolve(_gasToken, weth, wethQuotePrice8);

        // (b) FAUCET_SWAP_ADAPTER reuse. Probe the override (owner() version
        //     gate + the price-aware tokenUsdPrice8 getter) with staticcalls
        //     HERE, so a pre-hardening (ungated) or pre-#1095 adapter is
        //     rejected before any mock is deployed. `swapAdapter` stays 0 for
        //     the fresh-deploy path taken inside the broadcast.
        address swapAdapter = vm.envOr("FAUCET_SWAP_ADAPTER", address(0));
        if (swapAdapter != address(0)) {
            // The reuse override must point at a HARDENED adapter: the
            // pre-gating MockSwapAdapter had public setters — exactly the stale
            // state this script remediates — and reusing it (then pruning
            // everything else below) would leave the griefable venue as the
            // ONLY liquidation route. The old bytecode has no `owner()` getter,
            // so the call reverting doubles as the version check; a hardened
            // adapter owned by a different key is rejected too.
            try MockSwapAdapter(swapAdapter).owner() returns (address o) {
                require(
                    o == deployer.addr,
                    "DeployTestnetMocks: FAUCET_SWAP_ADAPTER owned by another key - unset the env to deploy fresh"
                );
            } catch {
                revert(
                    "DeployTestnetMocks: FAUCET_SWAP_ADAPTER is a pre-hardening (ungated) adapter - unset the env to deploy fresh"
                );
            }
            // A hardened-but-pre-#1095 adapter passes owner() yet lacks the
            // price-aware `setTokenPrice`/`tokenUsdPrice8` this script wires.
            // Probing the getter here fails early with an actionable message
            // instead of half-applying the rerun and only reverting on the
            // setTokenPrice calls below (Codex #1095).
            try MockSwapAdapter(swapAdapter).tokenUsdPrice8(weth) returns (uint256) {
                // price-aware adapter — safe to reuse.
            } catch {
                revert(
                    "DeployTestnetMocks: FAUCET_SWAP_ADAPTER predates the price-aware setTokenPrice (Codex #1095) - unset the env to deploy a fresh adapter"
                );
            }
        }

        // ── Step 1: Deployer-side — deploy mocks ───────────────────────
        Signers.start(deployer);

        // Anvil-only: when ANVIL_WETH is unset there is no canonical
        // WETH, and `createPool(liquidToken, address(0), …)` would
        // revert ZERO_TOKEN after gas was already spent. Deploy a mock
        // WETH inline so the rest of the wiring matches the testnet
        // flow (mirrors DeployTestnetLiquidityMocks).
        if (cid == 31337 && weth == address(0)) {
            weth = address(new ERC20Mock(TestnetMockNames.named("Wrapped ETH", cid), "WETH", 18));
            console.log("Deployed mock WETH for anvil:", weth);
        }

        // Faucet trio: reuse via env if already deployed, else fresh.
        address liquidToken = vm.envOr("FAUCET_LIQUID_TOKEN", address(0));
        if (liquidToken == address(0)) {
            liquidToken = address(new ERC20Mock(TestnetMockNames.named("Vaipakam Test Liquid", cid), "tLIQ", 18));
            console.log("Deployed tLIQ:  ", liquidToken);
        } else {
            console.log("Reusing tLIQ:   ", liquidToken);
        }

        // SECOND oracle-wired liquid token — a faucet-only wallet needs
        // a DISTINCT both-liquid ERC-20 pair for the health-factor /
        // HF-liquidation / refinance demos: tLIQ-vs-tLIQ is rejected as
        // self-collateralized, and tLIQ/tILQ is not bothLiquid. It is now
        // a MOCKED USDC ($1) so the pair carries a realistic price spread.
        // NOTE: real USDC is 6-dec; we deliberately keep 18 dec here so
        // the faucet/frontend read one uniform decimal for every mock and
        // the pool math stays decimal-term-free. The USDC mimic is
        // satisfied by the symbol + the $1 feed price, not by the decimals.
        address liquidToken2 = vm.envOr("FAUCET_LIQUID_TOKEN_2", address(0));
        if (liquidToken2 == address(0)) {
            liquidToken2 = address(new ERC20Mock(TestnetMockNames.named("Mock USD Coin", cid), "mUSDC", 18));
            console.log("Deployed mUSDC: ", liquidToken2);
        } else {
            console.log("Reusing mUSDC:  ", liquidToken2);
        }

        address illiquidToken = vm.envOr("FAUCET_ILLIQUID_TOKEN", address(0));
        if (illiquidToken == address(0)) {
            illiquidToken = address(new ERC20Mock(TestnetMockNames.named("Vaipakam Test Illiquid", cid), "tILQ", 18));
            console.log("Deployed tILQ:  ", illiquidToken);
        } else {
            console.log("Reusing tILQ:   ", illiquidToken);
        }

        // Second unpriced token: pairs with tILQ so a deal can carry an
        // illiquid asset on BOTH sides (dual-consent, no HF, in-kind
        // default). Gets NO feed or pool wiring below — that absence is
        // what classifies it illiquid.
        address illiquidToken2 = vm.envOr("FAUCET_ILLIQUID_TOKEN_2", address(0));
        if (illiquidToken2 == address(0)) {
            illiquidToken2 = address(new ERC20Mock(TestnetMockNames.named("Vaipakam Test Illiquid 2", cid), "tILQ2", 18));
            console.log("Deployed tILQ2: ", illiquidToken2);
        } else {
            console.log("Reusing tILQ2:  ", illiquidToken2);
        }

        // Third liquid token, WETH-flavoured: some flows read better in
        // the demo when the principal LOOKS like wrapped ETH; mWETH is
        // oracle-priced like real ETH via `MWETH_USD_PRICE` (default
        // $3,000), NOT the canonical WETH — that can't be faucet-minted.
        // Its feed and the WETH quote feed are pinned to the SAME price so
        // the mWETH/WETH pool stays 1:1.
        address mWeth = vm.envOr("FAUCET_MWETH", address(0));
        if (mWeth == address(0)) {
            mWeth = address(new ERC20Mock(TestnetMockNames.named("Mock Wrapped ETH", cid), "mWETH", 18));
            console.log("Deployed mWETH: ", mWeth);
        } else {
            console.log("Reusing mWETH:  ", mWeth);
        }

        address rentalNft = vm.envOr("FAUCET_RENTAL_NFT", address(0));
        if (rentalNft == address(0)) {
            rentalNft = address(new ERC4907Mock(TestnetMockNames.named("Vaipakam Test Rental NFT", cid), "vRENT"));
            console.log("Deployed vRENT: ", rentalNft);
        } else {
            console.log("Reusing vRENT:  ", rentalNft);
        }

        // Second rentable NFT collection so two-sided rental demos
        // (and multiple listings per wallet) don't share one contract.
        address rentalNft2 = vm.envOr("FAUCET_RENTAL_NFT_2", address(0));
        if (rentalNft2 == address(0)) {
            rentalNft2 = address(new ERC4907Mock(TestnetMockNames.named("Vaipakam Test Art NFT", cid), "vART"));
            console.log("Deployed vART:  ", rentalNft2);
        } else {
            console.log("Reusing vART:   ", rentalNft2);
        }

        // An ERC-1155 collection, so a wallet can try a request that locks a
        // quantity of one token (the app's ERC-1155 collateral flow).
        address multiToken = vm.envOr("FAUCET_MULTI_TOKEN", address(0));
        if (multiToken == address(0)) {
            multiToken = address(new TestnetMultiToken(TestnetMockNames.named("Vaipakam Test Multi Token", cid), "vMULTI"));
            console.log("Deployed vMULTI:", multiToken);
        } else {
            console.log("Reusing vMULTI: ", multiToken);
        }

        // Oracle mocks for the LIQUID tokens only (Tier 1). Each liquid
        // token carries a DISTINCT USD price (tLIQ $2,000 / mUSDC $1 /
        // mWETH `mWethUsdPrice`); WETH is priced at `mWethUsdPrice` too so
        // the mWETH/WETH pool is 1:1. Every pool's `sqrtPriceX96` is
        // re-derived from its legs' feed prices (see {_poolSqrtPriceX96}),
        // so the pool spot agrees with the feed ratio and the
        // value-balance guard admits it.
        MockChainlinkPairFeed liquidFeed = new MockChainlinkPairFeed(TLIQ_USD_PRICE, 8, "tLIQ / USD");
        MockChainlinkPairFeed liquid2Feed = new MockChainlinkPairFeed(MUSDC_USD_PRICE, 8, "mUSDC / USD");
        // mWETH + WETH share a feed price. `wethQuotePrice8` was resolved
        // pre-broadcast (the live-feed snapshot on the MWETH_USD_FEED override
        // path, else `mWethUsdPrice`); deploy the STATIC snapshot feed and
        // share it across mWETH and WETH so the two always report an identical
        // price. We register the static SNAPSHOT — NOT the live aggregator —
        // because registering the LIVE feed made the static tLIQ/mUSDC pools
        // fail `OracleFacet._accumulatePoolImpacts`' value-balance guard the
        // moment ETH moved beyond `cfgTwapConsistencyBps` (~3%), flipping every
        // WETH-quoted faucet token Illiquid until a redeploy — the pools can't
        // reprice themselves (Codex #1095). Snapshotting keeps mWETH realistic
        // (the real ETH price AT DEPLOY, validated in the pre-flight above) AND
        // every pool consistent forever; an operator reruns the deploy to
        // refresh mWETH to the current ETH price.
        address ethUsdFeedAddr = address(new MockChainlinkPairFeed(SafeCast.toInt256(wethQuotePrice8), 8, "ETH / USD"));
        if (mWethUsdFeedOverride != address(0)) {
            console.log("Seeded mWETH + WETH from live MWETH_USD_FEED (static snapshot):", ethUsdFeedAddr);
        }

        // The gas token gets a price and nothing else: no pool, no risk
        // params, no swap route, so it stays illiquid.
        address gasTokenFeed;
        if (_gasTokenPrice8 != 0) {
            gasTokenFeed = address(
                new MockChainlinkPairFeed(SafeCast.toInt256(_gasTokenPrice8), 8, GasTokenPrice.pair(_gasToken))
            );
            console.log("Gas token:             ", _gasToken.token);
            console.log("  its USD feed:        ", gasTokenFeed);
            console.log("  its price (8-dec):   ", _gasTokenPrice8);
        }

        MockUniswapV3Factory univ3 = new MockUniswapV3Factory();
        // tLIQ ($2,000) / mUSDC ($1) / mWETH (== WETH) all quoted against
        // WETH (`wethQuotePrice8`). Each pool's spot is re-derived from the
        // two legs' 8-dec feed prices so it matches the Chainlink ratio.
        uint256 tliqPrice8 = SafeCast.toUint256(TLIQ_USD_PRICE);
        uint256 musdcPrice8 = SafeCast.toUint256(MUSDC_USD_PRICE);
        address liquidPool = univ3.createPool(
            liquidToken, weth, 3000, _poolSqrtPriceX96(liquidToken, tliqPrice8, weth, wethQuotePrice8), MOCK_POOL_LIQUIDITY
        );
        address liquid2Pool = univ3.createPool(
            liquidToken2, weth, 3000, _poolSqrtPriceX96(liquidToken2, musdcPrice8, weth, wethQuotePrice8), MOCK_POOL_LIQUIDITY
        );
        address mWethPool = univ3.createPool(
            mWeth, weth, 3000, _poolSqrtPriceX96(mWeth, wethQuotePrice8, weth, wethQuotePrice8), MOCK_POOL_LIQUIDITY
        );

        // Tier 2 — mock swap venue for HF-based liquidation.
        // ZeroExProxyMock is the LEGACY 0x-proxy shape; retained for
        // completeness but NOT used by the Phase-7a failover path.
        ZeroExProxyMock zeroEx = new ZeroExProxyMock();

        // The ACTUAL Phase-7a liquidation route: a registered
        // ISwapAdapter. MockSwapAdapter pays proceeds from its own
        // balance, so seed it with a generous tLIQ float for
        // tLIQ-principal liquidations (fund with other principals as
        // needed — see the run notes). 1:1 output multiplier == fair
        // value given tLIQ is priced equal to WETH.
        //
        // `swapAdapter` was resolved + validated in the pre-flight above:
        // non-zero means a reuse override that passed the owner() + price-aware
        // probes, zero means deploy fresh. A fresh deploy per run would always
        // fail the `_adapterRegistered` idempotency check below and APPEND
        // another adapter slot, accumulating stale venues in
        // `getSwapAdapters()` and shifting the `adapterIdx` the run notes
        // advertise — hence the reuse path.
        if (swapAdapter != address(0)) {
            console.log("Reusing MockSwapAdapter: ", swapAdapter);
        } else {
            swapAdapter = address(new MockSwapAdapter("vaipakam-testnet-mock"));
            console.log("Deployed MockSwapAdapter:", swapAdapter);
        }
        // Restrict `execute` to the Diamond: a funded adapter with an
        // open execute is a public pot — anyone could approve a junk
        // inputToken and drain the seeded output float (Codex #982 r9).
        // Idempotent; owner (deployer) is broadcasting here.
        MockSwapAdapter(swapAdapter).setRestrictedTo(diamond);
        // Register each liquid token's USD price so the adapter pays the FAIR
        // price ratio on cross-asset liquidation swaps (Codex #1095). Without
        // this, a flat 1:1 payout returns 1 mUSDC for 1 mWETH — far below the
        // oracle-derived `minOutputAmount` (~3,000) — and every HF/default
        // liquidation on an unequal-priced faucet pair would drop into the
        // full-collateral fallback instead of swapping. (Reuses the same 8-dec
        // prices wired into the feeds above.)
        // Every leg is priced from the SAME static 8-dec snapshot the registry
        // feeds + pools use (mWETH/WETH seeded from the real ETH price at
        // deploy), so the adapter's swap ratio always agrees with the
        // oracle-derived `minOutputAmount` and never drifts — no live-feed
        // read is needed here now that the registry feed is itself a static
        // snapshot (Codex #1095).
        MockSwapAdapter(swapAdapter).setTokenPrice(liquidToken, tliqPrice8);
        MockSwapAdapter(swapAdapter).setTokenPrice(liquidToken2, musdcPrice8);
        MockSwapAdapter(swapAdapter).setTokenPrice(mWeth, wethQuotePrice8);
        MockSwapAdapter(swapAdapter).setTokenPrice(weth, wethQuotePrice8);
        // Top up the proceeds float every run (harmless testnet mint) so any
        // side's loans can liquidate. The float must be sized in OUTPUT UNITS,
        // and with distinct prices the low-priced legs need far MORE units:
        // selling a high-priced asset (mWETH $3,000 / tLIQ $2,000) into mUSDC
        // ($1) pays thousands of mUSDC per input unit, so a flat 1M mUSDC ran
        // dry and dropped the swap into the full-collateral fallback (Codex
        // #1095). Seed each output leg in USD terms (~$60M-equivalent): mUSDC
        // needs ~60M units, tLIQ ~30k, mWETH ~20k. (Testnet mint is free —
        // margins are deliberately generous.)
        ERC20Mock(liquidToken).mint(swapAdapter, 100_000e18); // tLIQ ($2,000) — ~$200M
        ERC20Mock(liquidToken2).mint(swapAdapter, 60_000_000e18); // mUSDC ($1) — ~$60M
        ERC20Mock(mWeth).mint(swapAdapter, 100_000e18); // mWETH ($3,000) — ~$300M

        vm.stopBroadcast();

        console.log("");
        console.log("Deployed oracle/swap mocks:");
        console.log("  tLIQ/USD feed:         ", address(liquidFeed));
        console.log("  mUSDC/USD feed:        ", address(liquid2Feed));
        console.log("  mWETH+WETH/USD feed:   ", ethUsdFeedAddr);
        console.log("  MockUniswapV3Factory:  ", address(univ3));
        console.log("  tLIQ/WETH pool:        ", liquidPool);
        console.log("  ZeroExProxyMock:       ", address(zeroEx));
        console.log("  MockSwapAdapter:       ", address(swapAdapter));

        // ── Step 2: Admin-side — wire mocks into the Diamond ───────────
        // The feeds go into the chain's real feed registry (#2880), by an
        // owner proposal executed at once (a testnet's delay is 0), and the
        // Diamond reads its denominators from that same registry.
        VaipakamFeedRegistry registry = VaipakamFeedRegistry(Deployments.readFeedRegistryOptional());
        require(
            address(registry).code.length != 0,
            "DeployTestnetMocks: no feedRegistry recorded for this chain - run DeployFeedRegistry (the contracts phase) first"
        );
        Signers.start(adminSigner);
        {
            TestnetFeedRegistration.Feed[] memory feeds = new TestnetFeedRegistration.Feed[](gasTokenFeed == address(0) ? 4 : 5);
            feeds[0] = TestnetFeedRegistration.Feed(liquidToken, USD_DENOM, address(liquidFeed), "tLIQ / USD");
            feeds[1] = TestnetFeedRegistration.Feed(liquidToken2, USD_DENOM, address(liquid2Feed), "mUSDC / USD");
            feeds[2] = TestnetFeedRegistration.Feed(mWeth, USD_DENOM, ethUsdFeedAddr, "ETH / USD");
            feeds[3] = TestnetFeedRegistration.Feed(weth, USD_DENOM, ethUsdFeedAddr, "ETH / USD");
            if (gasTokenFeed != address(0)) {
                feeds[4] =
                    TestnetFeedRegistration.Feed(_gasToken.token, USD_DENOM, gasTokenFeed, GasTokenPrice.pair(_gasToken));
            }
            TestnetFeedRegistration.register(registry, feeds);
        }
        // #3272 part 2 - the pricing entries live in the price guard. Its
        // identity was keyed by this same registry's denominators at deploy;
        // a testnet's zero delay applies each entry at once.
        {
            PriceGuard guard = PriceGuardConfig.guardOf(diamond);
            PriceGuardConfig.requireIdentity(guard, registry.USD(), registry.ETH());
            PriceGuardConfig.pointAt(guard, address(registry), weth, ethUsdFeedAddr);
        }
        OracleAdminFacet(diamond).setUniswapV3Factory(address(univ3));

        // Pin the PAA quote list to [weth, mUSDC], both of which the mock
        // factory pools. When `paaAssets` is already populated on a chain,
        // OracleFacet routes the liquidity search over that list instead of
        // the WETH fallback — a quote the mock factory does not pool would
        // leave `checkLiquidity(tLIQ)` blind even with correct prices (Codex
        // #982 review). mUSDC is the quote besides WETH that gives WETH
        // itself a depth-tier route through the mUSDC/WETH pool; the setter
        // refuses WETH alone, which would leave WETH at tier 0 (#2747).
        {
            address[] memory paa = new address[](2);
            paa[0] = weth;
            paa[1] = liquidToken2;
            ConfigFacet(diamond).setPaaAssets(paa);
        }

        // Risk params for EVERY liquid faucet asset (and the WETH quote
        // asset) so both orientations of any liquid pair are admissible
        // — a zero `loanInitMaxLtvBps` on the collateral side rejects
        // loan admission outright (Codex #982 round-6).
        RiskFacet(diamond).updateRiskParams(liquidToken, 8000, 300);
        RiskFacet(diamond).updateRiskParams(liquidToken2, 8000, 300);
        RiskFacet(diamond).updateRiskParams(mWeth, 8000, 300);
        RiskFacet(diamond).updateRiskParams(weth, 8000, 300);

        // Tier 2 — legacy proxy pointers (kept for completeness; the
        // Phase-7a path ignores them).
        AdminFacet(diamond).setZeroExProxy(address(zeroEx));
        AdminFacet(diamond).setallowanceTarget(address(zeroEx));
        // Register the mock adapter so `swapWithFailover` has a venue.
        // Idempotent guard: skip if already registered (re-run safe).
        if (!_adapterRegistered(diamond, address(swapAdapter))) {
            AdminFacet(diamond).addSwapAdapter(address(swapAdapter));
        }
        // Prune stale copies of OUR OWN mock adapter — identified by
        // `adapterName() == "vaipakam-testnet-mock"` — so pre-hardening
        // (publicly mutable) instances stop being reachable at their
        // old adapterIdx (Codex #982 round-7). Anything else is
        // PRESERVED: real venues (e.g. BNB Testnet's registered uniV3
        // adapter) must survive a faucet-mock re-run (round-9). An
        // adapter whose name read reverts is treated as foreign and
        // kept. Removal by ADDRESS is order-independent, so iterating
        // a pre-removal snapshot is safe.
        {
            address[] memory existing = AdminFacet(diamond).getSwapAdapters();
            for (uint256 i; i < existing.length; ++i) {
                if (existing[i] == swapAdapter) continue;
                bool isOurMock;
                try MockSwapAdapter(existing[i]).adapterName() returns (string memory n) {
                    isOurMock =
                        keccak256(bytes(n)) == keccak256(bytes("vaipakam-testnet-mock"));
                } catch {
                    isOurMock = false;
                }
                if (isOurMock) {
                    AdminFacet(diamond).removeSwapAdapter(existing[i]);
                    console.log("Removed stale mock swap adapter:", existing[i]);
                } else {
                    console.log("Preserved non-mock swap adapter: ", existing[i]);
                }
            }
        }
        vm.stopBroadcast();

        // ── Step 3: persist the testnetMocks object ────────────────────
        string memory obj = "testnetMocks";
        vm.serializeString(
            obj,
            "note",
            "Testnet-only faucet + oracle mock assets. NEVER present on mainnet slugs. Deployed by script/DeployTestnetMocks.s.sol."
        );
        // `liquidToken2` keeps its key (address slot is stable across the
        // relabel) — it now holds the mUSDC ($1) mock, not the old tLQ2.
        vm.serializeAddress(obj, "liquidToken", liquidToken);
        vm.serializeAddress(obj, "liquidToken2", liquidToken2);
        vm.serializeAddress(obj, "mWeth", mWeth);
        vm.serializeAddress(obj, "illiquidToken", illiquidToken);
        vm.serializeAddress(obj, "illiquidToken2", illiquidToken2);
        vm.serializeAddress(obj, "rentalNft", rentalNft);
        vm.serializeAddress(obj, "rentalNft2", rentalNft2);
        vm.serializeAddress(obj, "multiToken", multiToken);
        vm.serializeAddress(obj, "liquidTokenUsdFeed", address(liquidFeed));
        // liquidToken2UsdFeed now prices mUSDC at $1 (was tLQ2 at $2,000).
        vm.serializeAddress(obj, "liquidToken2UsdFeed", address(liquid2Feed));
        // mWETH and WETH share one feed (static mock at MWETH_USD_PRICE, or
        // the live MWETH_USD_FEED override) so the pool stays 1:1.
        vm.serializeAddress(obj, "mWethUsdFeed", ethUsdFeedAddr);
        vm.serializeAddress(obj, "ethUsdFeed", ethUsdFeedAddr);
        // Only where the rig made one: a network whose gas token is its WETH
        // has no such key.
        if (gasTokenFeed != address(0)) vm.serializeAddress(obj, "gasTokenUsdFeed", gasTokenFeed);
        vm.serializeAddress(obj, "uniswapV3Factory", address(univ3));
        vm.serializeAddress(obj, "liquidTokenWethPool", liquidPool);
        vm.serializeAddress(obj, "liquidToken2WethPool", liquid2Pool);
        vm.serializeAddress(obj, "mWethWethPool", mWethPool);
        vm.serializeAddress(obj, "zeroExProxy", address(zeroEx));
        string memory out = vm.serializeAddress(obj, "mockSwapAdapter", address(swapAdapter));
        // WETH first, and BEFORE the raw keyed write below: the
        // Deployments helper `_ensureFile`s the artifact, so on a chain
        // whose addresses.json doesn't exist yet (Diamond resolved via
        // the env fallback) the `.testnetMocks` write lands in a real
        // file instead of failing after everything already deployed.
        // (WETH itself is consumed by both the contract wiring above
        // and the frontend loader — one stamp, single source of truth.)
        Deployments.writeWeth(weth);
        vm.writeJson(out, Deployments.path(), ".testnetMocks");

        console.log("");
        console.log("Wiring applied. Faucet trio + tLIQ oracle wiring live.");
        console.log("Verify liquidity (expect 0 = Liquid):");
        console.log("  cast call <diamond> 'checkLiquidity(address)(uint8)' <tLIQ>");
        console.log("Next: bash contracts/script/exportFrontendDeployments.sh");
        console.log("HF-liquidation (Phase-7a) uses the registered MockSwapAdapter,");
        console.log("NOT the ZeroExProxyMock. The adapter pays proceeds from its own");
        console.log("balance, seeded in USD terms so any liquid-principal loan can");
        console.log("liquidate without a manual transfer: ~100k tLIQ, ~60M mUSDC,");
        console.log("~100k mWETH. For a principal token NOT in that set, transfer");
        console.log("it to the MockSwapAdapter first. Trigger with:");
        console.log("  triggerLiquidation(loanId, sellAmount, [{adapterIdx, data:0x}])");
        console.log("where sellAmount is previewForcedSale(loanId, 1).sell and");
        console.log("adapterIdx is the adapter's slot in getSwapAdapters().");
    }

    /// @dev Re-derive a v3-clone pool's initialization `sqrtPriceX96` from
    ///      the two legs' 8-dec USD feed prices, so the pool's SPOT price
    ///      agrees with the Chainlink feed ratio. `OracleFacet`'s
    ///      value-balance guard (`_accumulatePoolImpacts`) skips any pool
    ///      whose spot disagrees with the feed beyond `cfgTwapConsistencyBps`
    ///      (default 3%) — a plain 1:1 pool would classify a differently-
    ///      priced token Illiquid.
    ///
    ///      The math lives in {MockPoolPricing} so {RepriceTestnetMock}, which
    ///      moves an existing pool's spot when it reprices a feed (#2314),
    ///      cannot derive it differently from the seed written here. All
    ///      faucet tokens are 18-dec, which is the library's precondition.
    function _poolSqrtPriceX96(
        address tokenA,
        uint256 priceA8,
        address tokenB,
        uint256 priceB8
    ) internal pure returns (uint160) {
        return MockPoolPricing.sqrtPriceX96(tokenA, priceA8, tokenB, priceB8);
    }

    /// @dev True if `adapter` is already in the Diamond's registered
    ///      swap-adapter list — makes re-runs idempotent.
    function _adapterRegistered(address diamond, address adapter)
        private
        view
        returns (bool)
    {
        address[] memory existing = AdminFacet(diamond).getSwapAdapters();
        for (uint256 i; i < existing.length; ++i) {
            if (existing[i] == adapter) return true;
        }
        return false;
    }

    function _wethFor(uint256 cid) private view returns (address) {
        if (cid == 84532) return vm.envOr("BASE_SEPOLIA_WETH_ADDRESS", BASE_WETH_DEFAULT);
        if (cid == 11155111) return vm.envOr("SEPOLIA_WETH_ADDRESS", SEPOLIA_WETH_DEFAULT);
        // BNB Testnet: WBNB is NOT WETH — the guard's `Weth` entry is the
        // bridged-WETH oracle reference and the mock ETH/USD feed would
        // price WBNB as ETH. There is no canonical bridged WETH on 97,
        // so REQUIRE an explicit address (a bridged/mock WETH the
        // operator controls) instead of silently defaulting to WBNB.
        if (cid == 97) return vm.envAddress("BNB_TESTNET_WETH_ADDRESS");
        if (cid == 421614) return vm.envOr("ARB_SEPOLIA_WETH_ADDRESS", ARB_SEPOLIA_WETH_DEFAULT);
        if (cid == 11155420) return vm.envOr("OP_SEPOLIA_WETH_ADDRESS", OP_SEPOLIA_WETH_DEFAULT);
        // Anvil (31337): no canonical WETH — env-supplied, else reuse a
        // mock WETH a prior run persisted to `.weth` (keeps re-runs
        // idempotent), else zero sentinel → run() deploys one inline.
        address w = vm.envOr("ANVIL_WETH", address(0));
        if (w == address(0)) w = Deployments.readWethOptional();
        return w;
    }
}
