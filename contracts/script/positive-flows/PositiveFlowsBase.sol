// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {NamedSettings} from "../lib/NamedSettings.sol";
import {Script} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {console} from "forge-std/console.sol";
import {ERC20Mock} from "../../test/mocks/ERC20Mock.sol";
import {ERC4907Mock} from "../../test/mocks/ERC4907Mock.sol";
import {ERC1155RentableMock} from "../../test/mocks/ERC1155RentableMock.sol";
import {MockSanctionsList} from "../../test/mocks/MockSanctionsList.sol";
import {LibVaipakam} from "../../src/libraries/LibVaipakam.sol";
import {LibAcceptTerms} from "../../src/libraries/LibAcceptTerms.sol";
import {LibAcceptTestSigner} from "../../test/helpers/LibAcceptTestSigner.sol";
import {ConfigFacet} from "../../src/facets/ConfigFacet.sol";
import {FeeLevelsFacet} from "../../src/facets/FeeLevelsFacet.sol";
import {ClaimFacet} from "../../src/facets/ClaimFacet.sol";
import {OfferAcceptFacet} from "../../src/facets/OfferAcceptFacet.sol";
import {OfferCreateFacet} from "../../src/facets/OfferCreateFacet.sol";
import {RepayFacet} from "../../src/facets/RepayFacet.sol";
import {LoanFacet} from "../../src/facets/LoanFacet.sol";
import {OracleAdminFacet} from "../../src/facets/OracleAdminFacet.sol";
import {PriceGuard} from "../../src/oracle/PriceGuard.sol";
import {PriceGuardConfig} from "../lib/PriceGuardConfig.sol";
import {ProfileFacet} from "../../src/facets/ProfileFacet.sol";
import {LegalFacet} from "../../src/facets/LegalFacet.sol";
import {RiskFacet} from "../../src/facets/RiskFacet.sol";
import {RiskAccessFacet} from "../../src/facets/RiskAccessFacet.sol";
import {LibRiskAccess} from "../../src/libraries/LibRiskAccess.sol";
import {AdminFacet} from "../../src/facets/AdminFacet.sol";
import {TreasuryFacet} from "../../src/facets/TreasuryFacet.sol";
import {LibSwap} from "../../src/libraries/LibSwap.sol";
import {MockChainlinkFeed, MockChainlinkPairFeed} from "../mocks/MockChainlinkRegistry.sol";
import {VaipakamFeedRegistry} from "../../src/oracle/VaipakamFeedRegistry.sol";
import {TestnetFeedRegistration} from "../lib/TestnetFeedRegistration.sol";
import {MockUniswapV3Factory, MockUniswapV3Pool} from "../mocks/MockUniswapV3.sol";
import {Deployments} from "../lib/Deployments.sol";
import {MockPoolPricing} from "../lib/MockPoolPricing.sol";
import {FixedRateSwapAdapter} from "../mocks/FixedRateSwapAdapter.sol";
import {RevertProbe} from "../lib/RevertProbe.sol";
import {RehearsalChain} from "../lib/RehearsalChain.sol";
import {Signers, Signer} from "../lib/Signers.sol";
import {RefinancePayoffFacet} from "../../src/facets/RefinancePayoffFacet.sol";
import {VaultFactoryFacet} from "../../src/facets/VaultFactoryFacet.sol";
import {LibPermit2} from "../../src/libraries/LibPermit2.sol";
import {RefinancePayoffPermitHelper} from "../../test/helpers/RefinancePayoffPermitHelper.sol";
import {OfferPostCommit} from "../lib/OfferPostCommit.sol";

/**
 * @title PositiveFlowsBase
 * @notice The one fixture, actor set and scenario runner every positive-flow
 *         module shares (#848 Phase 1). A module names its scenarios and runs
 *         them; everything a scenario stands on (who signs, which mocks exist,
 *         how the Diamond's oracle is pointed at them, how a scenario is
 *         selected, logged and counted) lives here once, so two modules cannot
 *         build the market two ways.
 *
 *         Each module is a standalone `forge script` and builds the fixture
 *         itself, so it does not depend on another module having run first.
 *         Its `run()` is a simulation (see the offer-age rule below):
 *
 *             forge script script/positive-flows/PositiveFlowsBasicLifecycle.s.sol \
 *               --rpc-url <rpc> --disable-block-gas-limit --skip-simulation
 *
 *         and a staged module broadcasts through
 *         `script/positive-flows/run-staged.sh <module>`.
 *         `script/PositiveFlows.s.sol` simulates every module in turn and
 *         documents both flags, which apply to a single module too.
 *
 *         SCENARIO IDS. Each scenario carries the `PF-###` flow ID of its
 *         primary row in `docs/TestScopes/PositiveFlowCoverage.md`, plus the
 *         other rows it also walks, and logs both:
 *
 *             [PF-090] Borrower accepts a lender ERC-20 offer, repays, both claim
 *             [PF-090]   flows: PF-040, PF-090, PF-110, PF-112, PF-113
 *             [PF-090] PASS
 *
 *         Where two scenarios share a primary row the second carries a suffix
 *         (`PF-230-floor`). `ONLY_SCENARIO=<id>` runs that one scenario, on its
 *         own fixture. A scenario that cannot run in the current deployment
 *         says `SKIP` and why, and the module summary counts it as a skip,
 *         never as a pass.
 *
 *         Earlier scripts numbered these scenarios `1`-`15` (the Sepolia
 *         lifecycle suite) and `N1`-`N26` (the newer-features suite). Issues,
 *         release notes and comments still use those labels; this is the map:
 *
 *             1  PF-090         7  PF-210        13 PF-141      N7  PF-280
 *             2  PF-111         8  (dropped: same flow as N15)   N8  PF-281
 *             3  PF-091         9  PF-094        14 PF-096      N9  PF-282
 *             4  PF-160         10 PF-092        15 PF-095      N10+N14 PF-250
 *             5  PF-045         11 PF-093        N1 PF-053      N11 PF-008
 *             6  PF-046         12 PF-140        N3 PF-114      N12 PF-300
 *             N4  (retired #3042: standalone refinance)
 *             N5  PF-211       N6 PF-212      N15 PF-230
 *             N18 PF-323        N19 PF-322       N20 PF-329     N22 PF-324
 *             N25 PF-230-floor  N26 PF-231
 *
 *         WHERE IT MAY RUN. The fixture re-points the target Diamond at mocks
 *         it deploys itself: its USDC and ETH feeds (registered in the chain's own feed
 *         registry), the v3
 *         factory, the PAA quote set, WETH, the sanctions oracle, and risk
 *         parameters for its own tokens. Scenarios also pause and unpause the
 *         Diamond and change its fee and treasury settings. Pointed at a
 *         shared testnet Diamond, that replaces the chain's live price and
 *         sanctions sources. So a
 *         module refuses any chain but a local Anvil (31337) unless
 *         `REHEARSAL_ALLOW_CHAIN_ID` names the chain it is pointed at, which
 *         is meant for a Diamond deployed for the rehearsal, and refuses a
 *         production chain outright ({RehearsalChain}, #2763).
 *
 *         Broadcast rule (#1646): never wrap a call made under
 *         `vm.startBroadcast` in try/catch. Forge records every call the
 *         simulation issues, a swallowed revert included, and replays it on
 *         the broadcast pass, where the same revert aborts the whole run
 *         before anything is mined. Decide from a view read instead, or let
 *         the call revert the scenario. To prove a call REVERTS, probe it with
 *         `RevertProbe.call`, never with a bare `vm.prank`: a pranked call
 *         spends a nonce of that account the chain never sees, so its next
 *         broadcast is signed one nonce ahead and never mines.
 *
 *         Offer-age rule (#3412): an offer, or a lender intent, can be filled
 *         only once its terms have stood the minimum age (5 s by default).
 *         The scenarios post and then fill, so they step the simulation's
 *         clock past that moment ({LibTestTiming}). A broadcast cannot: forge
 *         sends the recorded transactions back to back at the chain's own
 *         clock, and its on-chain simulation runs them all at one block
 *         time. So under `--broadcast` a scenario that fills a fresh offer
 *         stops with `TermsAgeNeedsStagedRun` before anything is sent. A
 *         module built on {PositiveFlowsStaged} splits each scenario at its
 *         fills and position moves and broadcasts one stage per `forge script`
 *         call, waiting between them (`run-staged.sh`, #3502), including
 *         {PositiveFlowsTimed}'s longer waits (#3574). Every other module runs
 *         as a simulation (no `--broadcast`) until it is staged.
 *
 *         Env vars: DEPLOYER_PRIVATE_KEY, ADMIN_PRIVATE_KEY, ADMIN_ADDRESS
 *         (in a deploy rehearsal DEPLOYER_ADDRESS and ADMIN_ADDRESS, no key),
 *         LENDER_PRIVATE_KEY, LENDER_ADDRESS, BORROWER_PRIVATE_KEY,
 *         BORROWER_ADDRESS, NEW_LENDER_PRIVATE_KEY, NEW_LENDER_ADDRESS,
 *         NEW_BORROWER_PRIVATE_KEY, NEW_BORROWER_ADDRESS. Optional:
 *         ONLY_SCENARIO, REHEARSAL_ALLOW_CHAIN_ID. The Diamond is read
 *         from the chain's deployment artifact via {Deployments}.
 */
abstract contract PositiveFlowsBase is Script {
    // ── Actors ──────────────────────────────────────────────────────────
    // The deployer funds nothing on the Diamond and holds no role after the
    // handover; it deploys and mints the mocks. The admin signs every
    // role-gated call and funds the participants' gas. Both are roles, so
    // they sign through {Signers}: with their keys on a local node or a live
    // chain, and in a deploy rehearsal as their real addresses, which the
    // fork has impersonated, with no key read (#3896). The other actors are
    // test accounts whose keys are made for the run.
    address internal diamond;
    address internal admin;
    address internal lender;
    address internal borrower;
    address internal newLender;
    address internal newBorrower;
    Signer internal deployerSigner;
    Signer internal adminSigner;
    uint256 internal lenderKey;
    uint256 internal borrowerKey;
    uint256 internal newLenderKey;
    uint256 internal newBorrowerKey;

    // ── Fixture (deployed by {_deployFixture}) ───────────────────────────
    ERC20Mock internal usdc;            // liquid ERC-20, 6 decimals: the lending asset
    ERC20Mock internal weth;            // liquid ERC-20, 18 decimals: the collateral
    ERC20Mock internal illiquidToken;   // no feed, no pool: an illiquid collateral
    ERC20Mock internal illiquidLending; // no feed, no pool: an illiquid lending asset
    ERC4907Mock internal nft721;        // rentable ERC-721
    ERC1155RentableMock internal nft1155; // rentable ERC-1155
    MockSanctionsList internal sanctions; // the Diamond's sanctions oracle; flags nobody until a scenario does
    /// @dev Kept so a scenario can move the collateral price; move it only
    ///      through {_setWethPriceConsistently}.
    MockChainlinkFeed internal wethFeedRef;
    /// @dev The mock USDC/WETH pool, kept so a feed move can re-price its spot
    ///      in the same step.
    MockUniswapV3Pool internal mockPoolRef;
    /// @dev The chain's own feed registry (#2880), where the flows register
    ///      their mock feeds, and the mock v3 factory the Diamond is pointed
    ///      at, kept so {_pointDiamond} can point it at them again on attach.
    ///      The flows never use a mock registry: the price guard reads a
    ///      registry's `epoch()`, which only the real one answers.
    VaipakamFeedRegistry internal registryRef;
    /// @dev The mock USDC/USD feed registered for this run's USDC.
    address internal usdcFeedRef;
    MockUniswapV3Factory internal univ3Ref;

    /// @dev The earliest time the fixture's actors may use the risk access
    ///      they were given ({_prepareRiskAccess}): every scenario's first
    ///      step waits for it. Zero, or a time already past, when nothing
    ///      waits (the gate is off, or the chain's wait is zero).
    uint256 internal fixtureReadyAt;

    /// @dev Every mock the fixture deploys, by address: what a staged run
    ///      records after its first stage and binds again in its second
    ///      ({_attachFixture}).
    struct FixtureAddresses {
        address usdc;
        address weth;
        address illiquidToken;
        address illiquidLending;
        address nft721;
        address nft1155;
        address sanctions;
        address registry;
        address wethFeed;
        address univ3;
        address pool;
    }

    // ── Sizing ──────────────────────────────────────────────────────────
    // Chosen so every scenario's debt and collateral sit well above dust
    // thresholds and the loan opens at HF >= 1.5e18.
    uint256 internal constant LOAN_AMOUNT = 1000e6;      // 1000 USDC
    uint256 internal constant COLLATERAL_AMOUNT = 1e18;  // 1 WETH
    uint256 internal constant DAILY_FEE = 10e6;          // 10 USDC daily rental fee
    uint256 internal constant INTEREST_BPS = 500;        // 5% APR
    uint256 internal constant DURATION_DAYS = 30;
    /// @dev Duration of a replacement position that must END by the running
    ///      loan's maturity: the obligation handover's incoming borrower offer
    ///      and the offset vehicle. Both are refused once `now + duration`
    ///      passes the loan's maturity, so a full-term duration is acceptable
    ///      only in the loan's first second. That holds in simulation, where
    ///      every call shares one timestamp, and fails on a real broadcast,
    ///      where each transaction is its own block (#1646). One day shorter
    ///      gives each a one-day window.
    uint256 internal constant HANDOVER_DURATION_DAYS = DURATION_DAYS - 1;
    int256 internal constant USDC_PRICE_E8 = 1e8;     // $1.00
    int256 internal constant WETH_PRICE_E8 = 2000e8;  // $2000.00

    // ── Scenario registry ───────────────────────────────────────────────
    /// @dev One scenario of a module.
    /// @param id     Its `PF-###` primary row, suffixed when two scenarios share one.
    /// @param title  What the scenario does, in the catalog's words.
    /// @param flows  Every catalog row it walks, the primary included.
    struct Scenario {
        string id;
        string title;
        string flows;
    }

    /// @dev Set by {_skip} while a scenario runs; read and cleared by the runner.
    string private _skipReason;

    /// @notice The module's name, for its log lines and summary.
    function moduleName() public pure virtual returns (string memory);

    /// @notice The module's scenarios, in the order a full run takes them.
    function scenarios() public pure virtual returns (Scenario[] memory);

    /// @dev Runs scenario `index` of {scenarios}.
    function _runScenario(uint256 index) internal virtual;

    /// @notice Standalone entry: every scenario of this module, or the one
    ///         `ONLY_SCENARIO` names. An `ONLY_SCENARIO` this module does not
    ///         carry is refused rather than run as nothing.
    function run() external returns (uint256 passed, uint256 skipped) {
        string memory only = vm.envOr("ONLY_SCENARIO", string(""));
        if (bytes(only).length != 0 && !hasScenario(only)) {
            revert(string.concat(moduleName(), ": unknown ONLY_SCENARIO ", only));
        }
        return runSelected(only);
    }

    /// @notice True when `id` is one of this module's scenarios.
    function hasScenario(string memory id) public pure returns (bool) {
        Scenario[] memory list = scenarios();
        for (uint256 i = 0; i < list.length; i++) {
            if (_eq(list[i].id, id)) return true;
        }
        return false;
    }

    /// @notice Runs every scenario (`only` empty) or the one `only` names,
    ///         after building the fixture. Returns without touching the chain
    ///         when `only` names none of this module's scenarios, which is how
    ///         {PositiveFlows} hands one selection to every module.
    function runSelected(string memory only) public returns (uint256 passed, uint256 skipped) {
        if (bytes(only).length != 0 && !hasScenario(only)) return (0, 0);

        _beginModule("");
        _deployFixture();
        _waitForFixture();
        return _runEach(only, _runScenario, "");
    }

    /// @dev Everything a module does before its fixture: the chain guard, the
    ///      actors, the Diamond, and the module's header line. `stage` names a
    ///      staged run's stage in that header (empty for a one-pass run).
    function _beginModule(string memory stage) internal {
        RehearsalChain.requireRehearsalChain(moduleName());
        _loadEnv();
        diamond = Deployments.readDiamond();
        console.log("");
        console.log(string.concat("=== ", moduleName(), _stageSuffix(stage), " ==="));
        console.log("Diamond:    ", diamond);
    }

    /// @dev Runs `step` for every scenario (`only` empty) or the one `only`
    ///      names, logging each one's id, title, flows and outcome, and
    ///      counting a {_skip} as a skip, never as a pass. `step` is
    ///      {_runScenario} for a one-pass run, or one stage of a staged one.
    function _runEach(string memory only, function(uint256) internal step, string memory stage)
        internal
        returns (uint256 passed, uint256 skipped)
    {
        Scenario[] memory list = scenarios();
        for (uint256 i = 0; i < list.length; i++) {
            if (bytes(only).length != 0 && !_eq(list[i].id, only)) continue;
            string memory tag = string.concat("[", list[i].id, "] ");
            console.log("");
            console.log(string.concat(tag, list[i].title));
            console.log(string.concat(tag, "  flows: ", list[i].flows));
            step(i);
            if (bytes(_skipReason).length != 0) {
                console.log(string.concat(tag, "SKIP ", _skipReason));
                delete _skipReason;
                skipped++;
            } else {
                console.log(string.concat(tag, "PASS"));
                passed++;
            }
        }

        console.log("");
        console.log(string.concat("=== ", moduleName(), _stageSuffix(stage), ": ", vm.toString(passed),
            " passed, ", vm.toString(skipped), " skipped ==="));
    }

    function _stageSuffix(string memory stage) private pure returns (string memory) {
        return bytes(stage).length == 0 ? "" : string.concat(" (", stage, " stage)");
    }

    /// @dev Marks the running scenario as skipped, with the reason the log
    ///      prints. The scenario returns right after calling it.
    function _skip(string memory reason) internal {
        _skipReason = reason;
    }

    /// @dev True once the running scenario has called {_skip}.
    function _skipPending() internal view returns (bool) {
        return bytes(_skipReason).length != 0;
    }

    /// @dev The reason the running scenario was skipped, cleared as it is
    ///      read; empty when it was not. For a runner other than {_runEach}
    ///      ({PositiveFlowsStaged}).
    function _takeSkipReason() internal returns (string memory reason) {
        reason = _skipReason;
        delete _skipReason;
    }

    // ─── Setup ────────────────────────────────────────────────────────────

    function _loadEnv() internal {
        deployerSigner = Signers.role("DEPLOYER");
        adminSigner = Signers.role("ADMIN");
        admin = adminSigner.addr;
        lenderKey = vm.envUint("LENDER_PRIVATE_KEY");
        lender = vm.envAddress("LENDER_ADDRESS");
        borrowerKey = vm.envUint("BORROWER_PRIVATE_KEY");
        borrower = vm.envAddress("BORROWER_ADDRESS");
        newLenderKey = vm.envUint("NEW_LENDER_PRIVATE_KEY");
        newLender = vm.envAddress("NEW_LENDER_ADDRESS");
        newBorrowerKey = vm.envUint("NEW_BORROWER_PRIVATE_KEY");
        newBorrower = vm.envAddress("NEW_BORROWER_ADDRESS");
    }

    /// @dev Deploys the module's own mocks, mints to every participant, and
    ///      points the Diamond at them. Every module calls it, and each call
    ///      deploys NEW token addresses and re-points the Diamond, so a module
    ///      never inherits another module's market.
    ///
    ///      Oracle: one price per asset, read by the feed AND the pool, so the
    ///      two sources the liquidity classifier compares cannot drift apart.
    ///      `OracleFacet`'s value-balance guard refuses a pool whose
    ///      feed-valued reserves do not balance (#856), and the floor-slippage
    ///      probe finds the pool only through the PAA quote set, which is why
    ///      that set names this fixture's WETH (#856, #848). The illiquid
    ///      tokens get neither a feed nor a pool, so they classify Illiquid.
    function _deployFixture() internal {
        _deployMocks();
        _pointDiamond();
        _acceptTermsInForce();
        _prepareRiskAccess();
    }

    /// @dev Where the Diamond has Terms in force, a wallet opens nothing until
    ///      it has accepted them (#3734). Each actor that has not accepts the
    ///      version and hash the Diamond names, from its own key, as a user
    ///      does in the app. A Diamond with no Terms published asks nobody.
    function _acceptTermsInForce() private {
        LegalFacet legal = LegalFacet(diamond);
        (uint32 version, bytes32 hash) = legal.getCurrentTos();
        uint256[4] memory keys = [lenderKey, borrowerKey, newLenderKey, newBorrowerKey];
        address[4] memory who = [lender, borrower, newLender, newBorrower];
        for (uint256 a = 0; a < who.length; a++) {
            if (legal.isTermsCurrent(who[a])) continue;
            vm.startBroadcast(keys[a]);
            legal.acceptTerms(version, hash);
            vm.stopBroadcast();
            console.log("Terms accepted by / version:", who[a], version);
        }
    }

    /// @notice A one-pass run under `--broadcast` reached the fixture's risk
    ///         access wait. A broadcast cannot wait; use the staged run. The
    ///         first scenario step could run from `readyAt`.
    error FixtureWaitNeedsStagedRun(uint256 readyAt);

    /// @dev The one-pass run's stand-in for the fixture's wait: in a
    ///      simulation the clock steps past it; under `--broadcast` it
    ///      refuses before any scenario step is sent.
    function _waitForFixture() private {
        if (fixtureReadyAt <= block.timestamp) return;
        if (vm.isContext(VmSafe.ForgeContext.ScriptBroadcast)) revert FixtureWaitNeedsStagedRun(fixtureReadyAt);
        vm.warp(fixtureReadyAt);
        vm.roll(block.number + 1);
    }

    /// @dev The illiquid pairs this module's scenarios open, exactly as their
    ///      offers name them (asset types and token ids included: a consent
    ///      binds to the exact pair). Empty unless a module overrides it. A
    ///      pair missing here fails its scenario with
    ///      `IlliquidPairNotConsented` on a Diamond whose gate is on.
    function _illiquidPairs() internal view virtual returns (LibRiskAccess.PairId[] memory) {
        return new LibRiskAccess.PairId[](0);
    }

    /// @dev An ERC-20 pair, for {_illiquidPairs}.
    function _erc20Pair(address lendAsset, address collAsset) internal pure returns (LibRiskAccess.PairId memory) {
        return LibRiskAccess.PairId({
            lendAsset: lendAsset,
            lendType: LibVaipakam.AssetType.ERC20,
            lendTokenId: 0,
            collAsset: collAsset,
            collType: LibVaipakam.AssetType.ERC20,
            collTokenId: 0,
            prepayAsset: address(0)
        });
    }

    /// @dev An NFT enters a vault only by its owner's own send (VLT-081): the
    ///      platform never takes one from a wallet, so an offer that gives an
    ///      NFT is posted after this. The send states the version of the
    ///      owner's vault settings (VLT-752) and names no commitment. Run
    ///      inside `owner`'s broadcast.
    function _sendNftToVault(address owner, LibVaipakam.AssetType kind, address nft, uint256 tokenId, uint256 units)
        internal
    {
        address vault = VaultFactoryFacet(diamond).getOrCreateUserVault(owner);
        bytes memory shown = abi.encode(bytes32(0), VaultFactoryFacet(diamond).settingsVersion(owner));
        if (kind == LibVaipakam.AssetType.ERC721) {
            ERC4907Mock(nft).safeTransferFrom(owner, vault, tokenId, shown);
        } else {
            ERC1155RentableMock(nft).safeTransferFrom(owner, vault, tokenId, units, shown);
        }
    }

    /// @dev On a Diamond whose risk access gate is on (#671; testnets switch
    ///      it on), every actor starts at the first level, so a scenario
    ///      that opens an illiquid pair is refused (`RiskTierTooLow`). Each
    ///      actor opts up to the illiquid tier and records a standing consent
    ///      for each pair {_illiquidPairs} names, the way a user does in the
    ///      app, from its own key. Both take effect only after the chain's
    ///      wait (`getRiskAccessUnlockCooldown`), so this sets
    ///      {fixtureReadyAt} and every scenario's first step waits for it.
    ///      Only what is not already in force is written: a tier or consent
    ///      still waiting is left alone (writing it again would restart its
    ///      wait), and its time is bounded by now plus the wait. Nothing here
    ///      is put back afterwards: an opt-up and a consent are the test
    ///      wallets' own choices, not Diamond settings.
    function _prepareRiskAccess() private {
        LibRiskAccess.PairId[] memory pairs = _illiquidPairs();
        if (pairs.length == 0 || !ConfigFacet(diamond).getRiskAccessGateEnabled()) return;
        RiskAccessFacet ra = RiskAccessFacet(diamond);
        uint8 illiquid = uint8(LibVaipakam.RiskAccessLevel.IlliquidCustom);
        uint256 waitUntil = block.timestamp + ra.getRiskAccessUnlockCooldown();
        uint256[4] memory keys = [lenderKey, borrowerKey, newLenderKey, newBorrowerKey];
        address[4] memory who = [lender, borrower, newLender, newBorrower];
        for (uint256 a = 0; a < who.length; a++) {
            vm.startBroadcast(keys[a]);
            if (ra.getEffectiveRiskTier(who[a]) < illiquid) {
                bool held = ra.getVaultRiskTier(who[a]) == illiquid
                    && ra.getVaultRiskTierVersion(who[a]) >= ra.getCurrentRiskTermsVersion();
                if (!held) ra.setVaultRiskTier(illiquid);
                uint256 at = ra.getRiskTierUnlockAt(who[a]);
                if (at > fixtureReadyAt) fixtureReadyAt = at;
            }
            for (uint256 i = 0; i < pairs.length; i++) {
                if (ra.hasIlliquidPairConsent(who[a], pairs[i])) continue;
                if (!ra.isPairConsentPending(who[a], pairs[i])) ra.setIlliquidPairConsent(pairs[i], true);
                if (waitUntil > fixtureReadyAt) fixtureReadyAt = waitUntil;
            }
            vm.stopBroadcast();
        }
        console.log("Risk access: actors opted up to the illiquid tier with consent to", pairs.length, "pairs");
        if (fixtureReadyAt > block.timestamp) {
            console.log("  the first scenario step waits until (unix):", fixtureReadyAt);
        }
    }

    /// @dev Binds the mocks a staged run's first stage deployed
    ///      ({fixtureAddresses}) and points the Diamond at them again. A
    ///      module run between its stages re-points the Diamond at its
    ///      own mocks, so the second stage cannot assume the Diamond still
    ///      reads the first stage's; every write in {_pointDiamond} is
    ///      idempotent, so pointing it again is safe either way. The mock
    ///      feeds report the block's own timestamp, so a clock step between
    ///      the stages leaves no price stale.
    function _attachFixture(FixtureAddresses memory f) internal {
        usdc = ERC20Mock(f.usdc);
        weth = ERC20Mock(f.weth);
        illiquidToken = ERC20Mock(f.illiquidToken);
        illiquidLending = ERC20Mock(f.illiquidLending);
        nft721 = ERC4907Mock(f.nft721);
        nft1155 = ERC1155RentableMock(f.nft1155);
        sanctions = MockSanctionsList(f.sanctions);
        registryRef = VaipakamFeedRegistry(f.registry);
        wethFeedRef = MockChainlinkFeed(f.wethFeed);
        univ3Ref = MockUniswapV3Factory(f.univ3);
        mockPoolRef = MockUniswapV3Pool(f.pool);
        for (uint256 i = 0; i < 11; i++) {
            require(_fixtureAddressAt(f, i).code.length != 0,
                "positive flows: a recorded fixture address has no code on this chain");
        }
        // The first stage registered its USDC feed; read it back.
        usdcFeedRef = registryRef.getFeed(address(usdc), registryRef.USD());
        require(usdcFeedRef != address(0), "positive flows: the first stage's USDC feed is not in the feed registry");
        console.log("Fixture attached: the first stage's mocks.");
        _pointDiamond();
    }

    /// @dev The fixture this run deployed or attached, by address.
    function fixtureAddresses() public view returns (FixtureAddresses memory) {
        return FixtureAddresses({
            usdc: address(usdc),
            weth: address(weth),
            illiquidToken: address(illiquidToken),
            illiquidLending: address(illiquidLending),
            nft721: address(nft721),
            nft1155: address(nft1155),
            sanctions: address(sanctions),
            registry: address(registryRef),
            wethFeed: address(wethFeedRef),
            univ3: address(univ3Ref),
            pool: address(mockPoolRef)
        });
    }

    function _fixtureAddressAt(FixtureAddresses memory f, uint256 i) private pure returns (address) {
        address[11] memory all = [f.usdc, f.weth, f.illiquidToken, f.illiquidLending, f.nft721, f.nft1155,
            f.sanctions, f.registry, f.wethFeed, f.univ3, f.pool];
        return all[i];
    }

    /// @dev Deploys the module's own mocks and mints to every participant.
    function _deployMocks() private {
        // ── Mocks and mints (deployer) ───────────────────────────────────
        // Every deploy is here, before any scenario: forge's broadcast
        // pre-check must see each token's CREATE before a later call
        // approves it, or it aborts with "transaction to address with no
        // code".
        Signers.start(deployerSigner);
        usdc = new ERC20Mock("Mock USDC", "mUSDC", 6);
        weth = new ERC20Mock("Mock WETH", "mWETH", 18);
        illiquidToken = new ERC20Mock("Illiquid Token", "ILLIQ", 18);
        illiquidLending = new ERC20Mock("Illiquid Lending", "ILLEND", 18);
        nft721 = new ERC4907Mock("Rentable NFT 721", "rNFT");
        nft1155 = new ERC1155RentableMock();
        sanctions = new MockSanctionsList();
        console.log("MockUSDC:         ", address(usdc));
        console.log("MockWETH:         ", address(weth));
        console.log("IlliquidToken:    ", address(illiquidToken));
        console.log("IlliquidLending:  ", address(illiquidLending));
        console.log("NFT721:           ", address(nft721));
        console.log("NFT1155:          ", address(nft1155));
        console.log("MockSanctionsList:", address(sanctions));

        address[4] memory users = [lender, borrower, newLender, newBorrower];
        for (uint256 u = 0; u < users.length; u++) {
            usdc.mint(users[u], 500_000e6);
            weth.mint(users[u], 100e18);
            illiquidToken.mint(users[u], 10_000e18);
            // ERC-721 ids: 100-109 lender, 110-119 borrower, 120-129
            // newLender, 130-139 newBorrower.
            for (uint256 i = 0; i < 10; i++) {
                nft721.mint(users[u], 100 + 10 * u + i);
            }
            nft1155.forceMint(users[u], 1, 100);
        }
        usdc.mint(admin, 100_000e6);
        illiquidLending.mint(lender, 10_000e18);
        illiquidLending.mint(borrower, 10_000e18);

        registryRef = VaipakamFeedRegistry(Deployments.readFeedRegistryOptional());
        require(
            address(registryRef).code.length != 0,
            "positive flows: no feedRegistry recorded for this chain - deploy the contracts phase first"
        );
        // Pair feeds: the registry checks each feed's `description()`.
        usdcFeedRef = address(new MockChainlinkPairFeed(USDC_PRICE_E8, 8, "USDC / USD"));
        wethFeedRef = new MockChainlinkPairFeed(WETH_PRICE_E8, 8, "ETH / USD");

        univ3Ref = new MockUniswapV3Factory();
        mockPoolRef = MockUniswapV3Pool(univ3Ref.createPool(
            address(usdc), address(weth), 3000, _mockPoolSqrtPriceX96At(uint256(WETH_PRICE_E8)), 1e24
        ));
        vm.stopBroadcast();
    }

    /// @dev Points the Diamond at the bound mocks: oracle, PAA set, risk
    ///      parameters, sanctions oracle, KYC tiers and countries, and funds
    ///      every participant's gas. Every write is idempotent.
    function _pointDiamond() private {
        // ── Role-gated config and gas (admin) ────────────────────────────
        Signers.start(adminSigner);
        // 0.05 ETH covers a full module on an L2 or a local Anvil.
        _fundIfNeeded(lender, 0.05 ether);
        _fundIfNeeded(borrower, 0.05 ether);
        _fundIfNeeded(newLender, 0.05 ether);
        _fundIfNeeded(newBorrower, 0.05 ether);

        // The feeds go into the chain's own feed registry (#2880) by an owner
        // proposal executed at once (a testnet's delay is 0); a pair already
        // on its feed is left out, so pointing again is a no-op.
        {
            TestnetFeedRegistration.Feed[] memory feeds = new TestnetFeedRegistration.Feed[](2);
            feeds[0] = TestnetFeedRegistration.Feed(address(usdc), registryRef.USD(), usdcFeedRef, "USDC / USD");
            feeds[1] = TestnetFeedRegistration.Feed(address(weth), registryRef.USD(), address(wethFeedRef), "ETH / USD");
            TestnetFeedRegistration.register(registryRef, feeds);
        }
        // #3272 part 2 - the price guard holds the pricing config, keyed at
        // deploy by this same registry's denominators; the chain's zero
        // delay applies each entry at once.
        {
            PriceGuard guard = PriceGuardConfig.guardOf(diamond);
            PriceGuardConfig.requireIdentity(guard, registryRef.USD(), registryRef.ETH());
            PriceGuardConfig.pointAt(guard, address(registryRef), address(weth), address(wethFeedRef));
        }
        OracleAdminFacet(diamond).setUniswapV3Factory(address(univ3Ref));
        // WETH plus a quote other than WETH, so WETH itself has a tier
        // route (#2747; the setter refuses WETH alone).
        address[] memory paa = new address[](2);
        paa[0] = address(weth);
        paa[1] = address(usdc);
        ConfigFacet(diamond).setPaaAssets(paa);

        RiskFacet(diamond).updateRiskParams(address(usdc), 8000);
        RiskFacet(diamond).updateRiskParams(address(weth), 8000);

        // KYC enforcement is off on retail; the tiers and the trade pair are
        // set defensively so the drive also runs on a deploy that has it on.
        ProfileFacet(diamond).updateKYCTier(lender, LibVaipakam.KYCTier.Tier2);
        ProfileFacet(diamond).updateKYCTier(borrower, LibVaipakam.KYCTier.Tier2);
        ProfileFacet(diamond).updateKYCTier(newLender, LibVaipakam.KYCTier.Tier2);
        ProfileFacet(diamond).updateKYCTier(newBorrower, LibVaipakam.KYCTier.Tier2);
        ProfileFacet(diamond).setTradeAllowance("US", "US", true);
        ProfileFacet(diamond).setSanctionsOracle(address(sanctions));
        vm.stopBroadcast();

        _setCountryIfUnset(lenderKey, lender, "US");
        _setCountryIfUnset(borrowerKey, borrower, "US");
        _setCountryIfUnset(newLenderKey, newLender, "US");
        _setCountryIfUnset(newBorrowerKey, newBorrower, "US");

        console.log("Fixture ready: mocks, oracle, PAA, risk params, KYC, sanctions oracle, countries.");
    }

    /// @dev The mock pool's sqrtPriceX96 for a WETH feed price of `pWethE8`,
    ///      priced so the pool's feed-valued reserves balance. The derivation
    ///      is {MockPoolPricing}'s, the one rule every mock-pool script shares.
    function _mockPoolSqrtPriceX96At(uint256 pWethE8) internal view returns (uint160) {
        return MockPoolPricing.sqrtPriceX96(
            address(usdc), uint256(USDC_PRICE_E8), usdc.decimals(), address(weth), pWethE8, weth.decimals()
        );
    }

    /// @dev Move the mock WETH price on BOTH sources the Diamond consults: the
    ///      Chainlink feed (which drives health factors) and the mock pool's
    ///      spot (which the liquidity classifier compares against that feed).
    ///
    ///      Moving only the feed silently de-prices the OTHER leg. The mock
    ///      USDC and WETH share one pool, and `OracleFacet`'s value-balance
    ///      guard requires the pool's reserves, valued at feed prices, to
    ///      balance. A 25% feed move ($2000 -> $1500) against a pool still
    ///      quoting $2000 fails that guard, the pool stops being a discoverable
    ///      route, and mock USDC (whose only route is this pool) classifies
    ///      Illiquid. A sale scenario then hits the #1655 unpriceable-leg
    ///      refusal (`SaleLegUnpriceable`) on the PRINCIPAL leg instead of the
    ///      solvency floor it exists to exercise.
    ///
    ///      Health factors are unaffected by the pool spot, so the drift a
    ///      scenario engineers still happens exactly as intended.
    function _setWethPriceConsistently(uint256 pWethE8) internal {
        wethFeedRef.setPrice(int256(pWethE8));
        mockPoolRef.setSqrtPriceX96(_mockPoolSqrtPriceX96At(pWethE8));
    }

    function _fundIfNeeded(address acct, uint256 amount) internal {
        if (acct.balance < amount) {
            payable(acct).transfer(amount);
            console.log("Funded", acct);
        }
    }

    function _setCountryIfUnset(uint256 key, address user, string memory country) internal {
        string memory cur = ProfileFacet(diamond).getUserCountry(user);
        if (bytes(cur).length == 0) {
            vm.startBroadcast(key);
            ProfileFacet(diamond).setUserCountry(country);
            vm.stopBroadcast();
        }
    }

    // ─── Shared flow helpers ──────────────────────────────────────────────

    /// @dev The single-value USDC-for-WETH lender offer most scenarios open with.
    function _lenderOfferStandard() internal view returns (LibVaipakam.CreateOfferParams memory) {
        return _offerStandard(LibVaipakam.OfferType.Lender);
    }

    /// @dev The borrower-side twin of {_lenderOfferStandard}.
    function _borrowerOfferStandard() internal view returns (LibVaipakam.CreateOfferParams memory) {
        return _offerStandard(LibVaipakam.OfferType.Borrower);
    }

    function _offerStandard(LibVaipakam.OfferType offerType)
        private
        view
        returns (LibVaipakam.CreateOfferParams memory)
    {
        return LibVaipakam.CreateOfferParams({
            integrator: address(0),
            lifecycleFlex: 0,
            offerType: offerType,
            lendingAsset: address(usdc),
            amount: LOAN_AMOUNT,
            interestRateBps: INTEREST_BPS,
            collateralAsset: address(weth),
            collateralAmount: COLLATERAL_AMOUNT,
            durationDays: DURATION_DAYS,
            assetType: LibVaipakam.AssetType.ERC20,
            tokenId: 0,
            quantity: 0,
            creatorRiskAndTermsConsent: true,
            prepayAsset: address(usdc),
            collateralAssetType: LibVaipakam.AssetType.ERC20,
            collateralTokenId: 0,
            collateralQuantity: 0,
            allowsPartialRepay: false,
            allowsPrepayListing: false,
            allowsParallelSale: false,
            amountMax: LOAN_AMOUNT,
            interestRateBpsMax: INTEREST_BPS,
            collateralAmountMax: COLLATERAL_AMOUNT,
            periodicInterestCadence: LibVaipakam.PeriodicInterestCadence.None,
            expiresAt: 0,
            fillMode: LibVaipakam.FillMode.Partial,
            refinanceTargetLoanId: 0,
            useFullTermInterest: false,
            linkKind: 0,
            linkMarginBps: 0,
            rateFarFromAverageAcknowledged: false,
            minLiquidationLtvBps: 0,
            maxLiqDiscountBps: 10_000,
            dueBy: 0
        });
    }

    /// @dev Accepts `offerId` as the holder of `key`: signs the acceptance
    ///      terms, approves `approveAmount` of `approveAsset`, and accepts.
    function _acceptAs(uint256 key, uint256 offerId, address approveAsset, uint256 approveAmount)
        internal
        returns (uint256 loanId)
    {
        LibAcceptTerms.AcceptTerms memory terms =
            LibAcceptTestSigner.buildTerms(diamond, vm.addr(key), offerId, true, 0);
        bytes memory sig = LibAcceptTestSigner.sign(diamond, terms, key);
        vm.startBroadcast(key);
        if (approveAmount != 0) ERC20Mock(approveAsset).approve(diamond, approveAmount);
        loanId = abi.decode(
            NamedSettings.send(
                diamond, terms.acceptor, abi.encodeCall(OfferAcceptFacet.acceptOffer, (offerId, terms, sig))
            ),
            (uint256)
        );
        vm.stopBroadcast();
    }

    /// @dev #1558 — a refinance pays the old loan off through the payoff
    ///      permit its request carries, never a standing allowance. `key`
    ///      (the request's creator) approves Permit2 for exactly the wallet's
    ///      share of the payoff `loanId` can reach by the permit's deadline
    ///      (#3042: the new lender's net principal pays the rest), signs an
    ///      exact-amount, single-use permit bound to `loanId` through request
    ///      `offerId`, and attaches it. Returns false, attaching nothing, on a
    ///      chain with no Permit2 (a bare Anvil node; `anvil-bootstrap.sh`
    ///      installs it), where the caller skips its scenario.
    function _attachPayoffPermit(uint256 key, uint256 loanId, uint256 offerId) internal returns (bool) {
        if (LibPermit2.PERMIT2.code.length == 0) return false;
        uint256 deadline = block.timestamp + 1 days;
        (address asset,,,, uint256 maxAmount,,,,,,) =
            RefinancePayoffFacet(diamond).getRefinancePayoff(loanId, offerId, deadline);
        uint256 nonce = uint256(keccak256(abi.encode("refinance payoff", loanId, offerId, block.timestamp)));
        bytes memory sig =
            RefinancePayoffPermitHelper.sign(key, diamond, asset, maxAmount, nonce, deadline, loanId, offerId);
        vm.startBroadcast(key);
        ERC20Mock(asset).approve(LibPermit2.PERMIT2, maxAmount);
        RefinancePayoffFacet(diamond).setRefinancePayoffPermit(offerId, maxAmount, nonce, deadline, sig);
        vm.stopBroadcast();
        console.log("Payoff permit attached to request:", offerId, maxAmount);
        return true;
    }

    /// @dev `key` posts the standard lender offer (`LOAN_AMOUNT` USDC).
    function _createLenderOffer(uint256 key) internal returns (uint256 offerId) {
        vm.startBroadcast(key);
        usdc.approve(diamond, LOAN_AMOUNT);
        offerId = OfferPostCommit.post(key, diamond, _lenderOfferStandard(), type(uint64).max);
        vm.stopBroadcast();
        console.log("Lender offer created:", offerId);
    }

    /// @dev What `who`'s vault holds of `token`. Value a position pays its
    ///      holder lands in the holder's vault, not its wallet (#3205 part 2):
    ///      an accept's net principal, and the collateral or repayment a
    ///      close-out returns to a position's current holder. A check of what
    ///      a party received reads this.
    /// @dev The matcher's slice of an initiation fee `fee` (#4226): a fixed
    ///      share of the whole fee charged, as the accept charge sizes it.
    ///      `principal` is no longer read: the slice no longer depends on a
    ///      floor of the principal.
    function _matcherShareOf(uint256 fee, uint256 /* principal */ ) internal view returns (uint256) {
        return (fee * ConfigFacet(diamond).getLifMatcherFeeBps()) / 10_000;
    }

    function _vaultBalance(ERC20Mock token, address who) internal view returns (uint256) {
        address vault = VaultFactoryFacet(diamond).getUserVaultAddress(who);
        return vault == address(0) ? 0 : token.balanceOf(vault);
    }

    /// @dev `key` repays the whole USDC debt of `loanId`.
    function _repayInFull(uint256 key, uint256 loanId) internal {
        vm.startBroadcast(key);
        _repayInFullBroadcasting(loanId);
    }

    /// @dev {_repayInFull} signed by a role (the admin as a third party).
    function _repayInFull(Signer memory s, uint256 loanId) internal {
        Signers.start(s);
        _repayInFullBroadcasting(loanId);
    }

    function _repayInFullBroadcasting(uint256 loanId) private {
        uint256 repayAmt = RepayFacet(diamond).calculateRepaymentAmount(loanId);
        usdc.approve(diamond, _repayAllowance(loanId, repayAmt));
        RepayFacet(diamond).repayLoan(loanId);
        vm.stopBroadcast();
        console.log("Loan repaid:", repayAmt);
    }

    /// @dev What to approve for a repayment of `loanId` the simulation priced
    ///      at `due`. Interest accrues by the second (#3169), and a broadcast
    ///      lands each transaction seconds after the simulation priced it, so
    ///      an allowance of exactly `due` is short by those seconds' interest.
    ///      One hour of interest at the loan's rate, rounded up, covers any
    ///      broadcast; the repayment itself still pulls only what is due when
    ///      it lands.
    function _repayAllowance(uint256 loanId, uint256 due) internal view returns (uint256) {
        LibVaipakam.Loan memory l = LoanFacet(diamond).getLoanDetails(loanId);
        return due + (l.principal * l.interestRateBps * 1 hours) / (365 days * 10_000) + 1;
    }

    /// @dev Both sides claim a settled loan. Every caller reaches this right
    ///      after a full repayment, where each side has a claim, so a claim
    ///      that reverts is a failed scenario and must stop the run. These
    ///      were try/catch-swallowed once, which hid such a failure in
    ///      simulation and then aborted the broadcast pass on it (#1646).
    function _claimBoth(uint256 lKey, uint256 bKey, uint256 loanId) internal {
        vm.startBroadcast(lKey);
        ClaimFacet(diamond).claimAsLender(loanId);
        vm.stopBroadcast();
        vm.startBroadcast(bKey);
        ClaimFacet(diamond).claimAsBorrower(loanId);
        vm.stopBroadcast();
        console.log("Both parties claimed for loanId:", loanId);
    }

    /// @dev Deploys a {FixedRateSwapAdapter} priced at the fixture's oracle
    ///      rate, funds it with the lending asset, and appends it to the
    ///      Diamond's swap list. Returns it and a route that names only it.
    ///      Because it sells at the oracle rate, a scenario knows a swap's
    ///      proceeds before it calls. Remove it with {_removeFixedRateAdapter}
    ///      before the scenario ends.
    function _registerFixedRateAdapter()
        internal
        returns (FixedRateSwapAdapter adapter, LibSwap.AdapterCall[] memory route)
    {
        Signers.start(deployerSigner);
        adapter = new FixedRateSwapAdapter(deployerSigner.addr, diamond);
        // 1e18 WETH at WETH_PRICE_E8 (8 decimals) buys that many 6-decimal USDC.
        adapter.setRate(address(weth), address(usdc), uint256(WETH_PRICE_E8) * 1e6 / 1e8, 1e18);
        usdc.mint(address(adapter), 10 * LOAN_AMOUNT);
        vm.stopBroadcast();

        Signers.start(adminSigner);
        AdminFacet(diamond).addSwapAdapter(address(adapter));
        vm.stopBroadcast();
        address[] memory adapters = AdminFacet(diamond).getSwapAdapters();
        require(adapters[adapters.length - 1] == address(adapter), "the adapter should be appended to the swap list");
        route = _swapRouteFor(address(adapter));
    }

    /// @dev Whether `adapter` is on the Diamond's swap list now.
    function _isSwapAdapter(address adapter) internal view returns (bool) {
        address[] memory adapters = AdminFacet(diamond).getSwapAdapters();
        for (uint256 i = 0; i < adapters.length; i++) {
            if (adapters[i] == adapter) return true;
        }
        return false;
    }

    /// @dev A route naming only `adapter`, at its index in the swap list as
    ///      it stands now. The index is read, not remembered: other runs add
    ///      and remove adapters, so it can move between a staged run's stages.
    function _swapRouteFor(address adapter) internal view returns (LibSwap.AdapterCall[] memory route) {
        address[] memory adapters = AdminFacet(diamond).getSwapAdapters();
        for (uint256 i = 0; i < adapters.length; i++) {
            if (adapters[i] != adapter) continue;
            route = new LibSwap.AdapterCall[](1);
            route[0] = LibSwap.AdapterCall({adapterIdx: i, data: ""});
            return route;
        }
        revert("the adapter is not on the Diamond's swap list");
    }

    function _removeFixedRateAdapter(FixedRateSwapAdapter adapter) internal {
        Signers.start(adminSigner);
        AdminFacet(diamond).removeSwapAdapter(address(adapter));
        vm.stopBroadcast();
    }

    /// @dev The treasury's USDC, under either topology: what the Diamond
    ///      records as held when it is its own treasury, otherwise the
    ///      external treasury's wallet balance.
    function _treasuryUsdc() internal view returns (uint256) {
        address treasury = AdminFacet(diamond).getTreasury();
        if (treasury == diamond) return TreasuryFacet(diamond).getTreasuryBalance(address(usdc));
        return usdc.balanceOf(treasury);
    }

    /// @dev Requires `data`, sent to the Diamond as `caller`, to be refused
    ///      with exactly `expectedRevert` (an error's selector and arguments;
    ///      `abi.encodeWithSelector(E.selector)` for an argument-free one).
    ///      Probed in the simulation only ({RevertProbe}), so the refusal
    ///      neither aborts the broadcast nor spends a nonce the chain never
    ///      sees; it still runs the deployed bytecode against chain state.
    function _requireRefused(address caller, bytes memory data, bytes memory expectedRevert, string memory failure)
        internal
    {
        (bool ok, bytes memory ret) = RevertProbe.call(caller, diamond, data);
        require(!ok && keccak256(ret) == keccak256(expectedRevert), failure);
    }

    /// @dev {_requireRefused} on the error's selector alone, for an error
    ///      whose arguments the scenario cannot know in advance.
    function _requireRefusedWithSelector(address caller, bytes memory data, bytes4 selector, string memory failure)
        internal
    {
        (bool ok, bytes memory ret) = RevertProbe.call(caller, diamond, data);
        require(!ok && ret.length >= 4 && bytes4(ret) == selector, failure);
    }

    function _eq(string memory a, string memory b) internal pure returns (bool) {
        return keccak256(bytes(a)) == keccak256(bytes(b));
    }
}
