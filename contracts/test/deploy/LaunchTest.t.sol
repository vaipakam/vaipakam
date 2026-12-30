// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {MockSeaport} from "../mocks/MockSeaport.sol";
import {MockConduitController} from "../mocks/MockConduitController.sol";
import {LibTestVaultBeacon} from "../helpers/LibTestVaultBeacon.sol";
import {VaultOutflowTypes} from "../../src/vault/VaultOutflowTypes.sol";
import {DeployDiamond} from "../../script/DeployDiamond.s.sol";
import {Launch} from "../../script/Launch.s.sol";
import {AdminFacet} from "../../src/facets/AdminFacet.sol";
import {ProfileFacet} from "../../src/facets/ProfileFacet.sol";
import {OracleAdminFacet} from "../../src/facets/OracleAdminFacet.sol";
import {OracleFacet} from "../../src/facets/OracleFacet.sol";
import {ConfigFacet} from "../../src/facets/ConfigFacet.sol";
import {RewardReporterFacet} from "../../src/facets/RewardReporterFacet.sol";
import {RewardCustodyFacet} from "../../src/facets/RewardCustodyFacet.sol";
import {ERC20Mock} from "../mocks/ERC20Mock.sol";
import {RewardCommitmentFacet} from "../../src/facets/RewardCommitmentFacet.sol";
import {RewardAggregatorFacet} from "../../src/facets/RewardAggregatorFacet.sol";
import {InteractionRewardsFacet} from "../../src/facets/InteractionRewardsFacet.sol";
import {AccessControlFacet} from "../../src/facets/AccessControlFacet.sol";
import {VPFITokenFacet} from "../../src/facets/VPFITokenFacet.sol";
import {IVaipakamErrors} from "../../src/interfaces/IVaipakamErrors.sol";
import {RiskAccessFacet} from "../../src/facets/RiskAccessFacet.sol";
import {OwnershipFacet} from "../../src/facets/OwnershipFacet.sol";
import {LibAccessControl} from "../../src/libraries/LibAccessControl.sol";
import {MockSanctionsList} from "../mocks/MockSanctionsList.sol";
import {HandoverPlan} from "../../script/lib/HandoverPlan.sol";
import {DeployLaunchGate} from "../../script/DeployLaunchGate.s.sol";
import {LaunchGateDeployment} from "../../script/lib/LaunchGateDeployment.sol";
import {LaunchGate} from "../../src/governance/LaunchGate.sol";
import {ILaunchGate} from "../../src/interfaces/ILaunchGate.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {LibVaipakam} from "../../src/libraries/LibVaipakam.sol";
import {LibLaunchReadiness} from "../../src/governance/LibLaunchReadiness.sol";
import {LibRetiredSelectors} from "../../src/libraries/LibRetiredSelectors.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";
import {VaipakamTimelock} from "../../src/governance/VaipakamTimelock.sol";
import {VaipakamFeedRegistry} from "../../src/oracle/VaipakamFeedRegistry.sol";
import {ProtocolRegistry} from "../../src/governance/ProtocolRegistry.sol";
import {RegistryKeys} from "../../src/governance/RegistryKeys.sol";
import {PriceGuard} from "../../src/oracle/PriceGuard.sol";
import {PriceGuardState} from "../../src/oracle/PriceGuardState.sol";
import {PriceGuardConfig} from "../../script/lib/PriceGuardConfig.sol";
import {LibTestPriceGuard} from "../helpers/LibTestPriceGuard.sol";
import {LibTestVaultBeacon} from "../helpers/LibTestVaultBeacon.sol";

/// @dev Whoever owns the Diamond, read live: the route mocks below answer
///      their authority reads with it unless a test overrides one.
interface ILaunchOwnerView {
    function owner() external view returns (address);
}

/// @dev Authority reads that follow the Diamond's owner by default.
abstract contract LaunchFollowsOwner {
    address internal followed;
    address internal ownerOverride;

    function follow(address diamond) external {
        followed = diamond;
    }

    function setOwner(address o) external {
        ownerOverride = o;
    }

    function owner() public view returns (address) {
        if (ownerOverride != address(0) || followed == address(0)) return ownerOverride;
        return ILaunchOwnerView(followed).owner();
    }
}

/// @dev A `VpfiPoolRateGovernor` stand-in: its owner and the pool it
///      administers.
contract LaunchMockGovernor is LaunchFollowsOwner {
    address public pool;
    address public pendingOwner;

    constructor(address pool_) {
        pool = pool_;
    }

    function setPendingOwner(address p) external {
        pendingOwner = p;
    }
}

/// @dev A CCIP pool stand-in: its lanes, and each lane's rate-limiter
///      buckets (enabled at the starting values by default), its owner and
///      its rate-limit admin.
contract LaunchMockPool is LaunchFollowsOwner {
    address internal rateLimitAdmin;

    function setRateLimitAdmin(address a) external {
        rateLimitAdmin = a;
    }

    function getRateLimitAdmin() external view returns (address) {
        return rateLimitAdmin;
    }

    /// @dev CCIP's `RateLimiter.TokenBucket`, field for field.
    struct Bucket {
        uint128 tokens;
        uint32 lastUpdated;
        bool isEnabled;
        uint128 capacity;
        uint128 rate;
    }

    uint64[] internal lanes;
    mapping(uint64 => mapping(bool => Bucket)) internal buckets;
    mapping(uint64 => bytes[]) internal remotePools;
    mapping(uint64 => bytes) internal remoteTokens;

    /// @dev The peer every lane reaches unless a test sets another: the
    ///      values `LaunchTest._decl` declares.
    address public constant REMOTE_POOL = address(0x9001);
    address public constant REMOTE_TOKEN = address(0x9002);

    function setLanes(uint64[] memory l) external {
        lanes = l;
        for (uint256 i; i < l.length; ++i) {
            buckets[l[i]][true] = Bucket(50_000 ether, 0, true, 50_000 ether, 6 ether);
            buckets[l[i]][false] = Bucket(50_000 ether, 0, true, 50_000 ether, 6 ether);
            delete remotePools[l[i]];
            remotePools[l[i]].push(abi.encode(REMOTE_POOL));
            remoteTokens[l[i]] = abi.encode(REMOTE_TOKEN);
        }
    }

    function setRemotePools(uint64 lane, bytes[] memory pools) external {
        delete remotePools[lane];
        for (uint256 i; i < pools.length; ++i) {
            remotePools[lane].push(pools[i]);
        }
    }

    function setRemoteToken(uint64 lane, bytes memory token) external {
        remoteTokens[lane] = token;
    }

    function getRemotePools(uint64 lane) external view returns (bytes[] memory) {
        return remotePools[lane];
    }

    function getRemoteToken(uint64 lane) external view returns (bytes memory) {
        return remoteTokens[lane];
    }

    function setLimit(uint64 lane, bool inbound, bool enabled, uint128 capacity, uint128 rate) external {
        buckets[lane][inbound] = Bucket(capacity, 0, enabled, capacity, rate);
    }

    function getSupportedChains() external view returns (uint64[] memory) {
        return lanes;
    }

    function getCurrentInboundRateLimiterState(uint64 lane) external view returns (Bucket memory) {
        return buckets[lane][true];
    }

    function getCurrentOutboundRateLimiterState(uint64 lane) external view returns (Bucket memory) {
        return buckets[lane][false];
    }
}

/// @dev A CCIP TokenAdminRegistry stand-in: `getPool(token)` and
///      `getTokenConfig(token)`, whose administrator follows the Diamond's
///      owner by default.
contract LaunchMockRegistry is LaunchFollowsOwner {
    struct TokenConfig {
        address administrator;
        address pendingAdministrator;
        address tokenPool;
    }

    mapping(address => address) internal pools;
    address internal pendingAdministrator;

    function setPendingAdministrator(address p) external {
        pendingAdministrator = p;
    }

    function getTokenConfig(address token) external view returns (TokenConfig memory) {
        return TokenConfig(owner(), pendingAdministrator, pools[token]);
    }

    function setPool(address token, address pool) external {
        pools[token] = pool;
    }

    function getPool(address token) external view returns (address) {
        return pools[token];
    }
}

/// @dev A Timelock stand-in: the reads `Launch` makes, nothing scheduled.
contract LaunchMockTimelock {
    function requiredDelay(bytes32, address[] calldata, uint256[] calldata, bytes[] calldata)
        external
        pure
        returns (uint256)
    {
        return 2 days;
    }

    function hashOperationBatch(
        address[] calldata targets,
        uint256[] calldata values,
        bytes[] calldata payloads,
        bytes32 predecessor,
        bytes32 salt
    ) external pure returns (bytes32) {
        return keccak256(abi.encode(targets, values, payloads, predecessor, salt));
    }

    function isOperationPending(bytes32) external pure returns (bool) {
        return false;
    }

    function isOperationReady(bytes32) external pure returns (bool) {
        return false;
    }

    function isOperationDone(bytes32) external pure returns (bool) {
        return false;
    }

    /// @dev A Timelock that has executed nothing (the launch tests drive
    ///      the Diamond by pranking this address, never through it).
    function executedCalls() external pure returns (uint64) {
        return 0;
    }

    address[] internal urgentApprovers;

    /// @dev #4273 — the accounts the stand-in reports as holding the urgent
    ///      approver role (none by default, as a handed-over Timelock).
    function setUrgentApprovers(address[] calldata a) external {
        urgentApprovers = a;
    }

    function getUrgentApprovers() external view returns (address[] memory) {
        return urgentApprovers;
    }
}

/// @dev A burn/mint mirror VPFI stand-in: its mint authority and its
///      pending owner (the owner follows the Diamond's by default).
contract LaunchMockMirrorToken is LaunchFollowsOwner {
    address public tokenPool;
    address public pendingOwner;

    function setTokenPool(address p) external {
        tokenPool = p;
    }

    function setPendingOwner(address p) external {
        pendingOwner = p;
    }
}

/// @dev Has code and implements nothing: registered as a feed, an oracle or
///      a swap adapter, it must NOT count.
contract LaunchCodeStub {}

/// @dev A "gate" that vouches for anything: its fallback answers every call,
///      `assertReady` included, without reading the Diamond.
contract LaunchPermissiveGate {
    fallback() external {}
}

/// @dev A facet a governance cut adds during the launch delay.
contract LaunchExtraFacet {
    function launchTestExtra() external pure returns (uint256) {
        return 1;
    }
}

/// @dev A governance target that, when the Timelock calls it, executes
///      another ready Timelock operation from INSIDE that call (Codex #2686
///      r15): a queued upgrade whose initializer runs the launch before its
///      own call has been counted. `swallow` catches the inner refusal, so
///      the outer call completes anyway.
contract LaunchReenterer {
    VaipakamTimelock internal tl;
    address[] internal targets;
    uint256[] internal values;
    bytes[] internal payloads;
    bytes32 internal salt;
    bool internal swallow;

    function arm(
        VaipakamTimelock tl_,
        address[] memory targets_,
        uint256[] memory values_,
        bytes[] memory payloads_,
        bytes32 salt_,
        bool swallow_
    ) external {
        tl = tl_;
        targets = targets_;
        values = values_;
        payloads = payloads_;
        salt = salt_;
        swallow = swallow_;
    }

    function reenter() external {
        if (swallow) {
            try tl.executeBatch(targets, values, payloads, bytes32(0), salt) {} catch {}
        } else {
            tl.executeBatch(targets, values, payloads, bytes32(0), salt);
        }
    }
}

/// @dev A WETH stand-in: a contract answering `decimals()` with 18, as every
///      chain's bridged WETH9 does.
contract LaunchWethStub {
    function decimals() external pure returns (uint8) {
        return 18;
    }
}

/// @dev #2747 — a Diamond stand-in answering only the reads the WETH
///      quote-route check makes, so the check can be read against a list the
///      real setter would refuse to write, and against a Diamond whose
///      quote-leg read fails.
contract LaunchPaaDiamondStub {
    /// @dev #3272 part 2 — the check reads WETH from the Diamond's price
    ///      guard; the stub answers as its own guard.
    address public weth;
    address[] internal paa;
    bool internal quoteReadReverts;

    constructor(address weth_, address[] memory paa_, bool quoteReadReverts_) {
        weth = weth_;
        paa = paa_;
        quoteReadReverts = quoteReadReverts_;
    }

    function getPriceGuard() external view returns (address) {
        return address(this);
    }

    function getPaaAssets() external view returns (address[] memory) {
        return paa;
    }

    function isLiquidityQuoteUsable(address) external view returns (bool) {
        require(!quoteReadReverts, "no quote-leg read");
        return true;
    }
}

/// @dev #2747 — a stable quote stand-in: a contract answering `decimals()`
///      with 6, as USDC does, until the test breaks it.
contract LaunchQuoteStub {
    bool internal broken;

    function breakDecimals() external {
        broken = true;
    }

    function decimals() external view returns (uint8) {
        require(!broken, "decimals unreadable");
        return 6;
    }
}

/// @dev #2747 / #2880 — the quote's price feed as the feed registry accepts
///      one: it names its pair, answers `decimals()` and reports a fresh
///      round at a peg price.
contract LaunchUsdcFeed {
    function description() external pure returns (string memory) {
        return "USDC / USD";
    }

    function decimals() external pure returns (uint8) {
        return 8;
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        return (1, 1e8, block.timestamp, block.timestamp, 1);
    }
}

/// @dev A price feed stand-in: answers `decimals()` and `latestRoundData()`
///      with a price.
/// @dev A network's sequencer uptime feed, up since the first second.
contract LaunchSequencerStub {
    function latestRoundData() external pure returns (uint80, int256, uint256, uint256, uint80) {
        return ((1 << 64) | 1, 0, 1, 1, (1 << 64) | 1);
    }

    function decimals() external pure returns (uint8) {
        return 0;
    }
}

contract LaunchFeedStub {
    int256 internal price = 2000e8;

    function setPrice(int256 p) external {
        price = p;
    }

    function decimals() external pure returns (uint8) {
        return 8;
    }

    /// @dev Updated "now", so the oracle's staleness rule passes at any
    ///      warp.
    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        return (1, price, block.timestamp, block.timestamp, 1);
    }
}

/// @dev A complete aggregator whose round is not well formed: the answer was
///      carried from an earlier round (`answeredInRound != roundId`), which
///      the oracle reads as stale.
contract LaunchCarriedRoundFeed {
    function decimals() external pure returns (uint8) {
        return 8;
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        return (2, 2000e8, block.timestamp, block.timestamp, 1);
    }
}

/// @dev Answers `latestRoundData()` with a price but has no `decimals()`:
///      the oracle layer reads both, so it is no aggregator.
contract LaunchDecimalLessFeed {
    function latestRoundData() external pure returns (uint80, int256, uint256, uint256, uint80) {
        return (1, 2000e8, 1, 1, 1);
    }
}

/// @dev Answers `latestRoundData()` with a round id wider than a `uint80`.
contract LaunchWideRoundFeed {
    function decimals() external pure returns (uint8) {
        return 8;
    }

    function latestRoundData() external pure returns (uint256, int256, uint256, uint256, uint256) {
        return (uint256(type(uint80).max) + 1, 2000e8, 1, 1, 1);
    }
}

/// @dev A swap adapter stand-in: answers `adapterName()` as a real one does.
contract LaunchAdapterStub {
    function adapterName() external pure returns (string memory) {
        return "stub";
    }
}

/// @dev One that also states it sells without an outside quote service.
contract LaunchOnChainAdapterStub is LaunchAdapterStub {
    function sellsWithoutOutsideQuote() external pure returns (bool) {
        return true;
    }
}

/// @dev Answers `adapterName()` with an empty string.
contract LaunchNamelessAdapter {
    function adapterName() external pure returns (string memory) {
        return "";
    }
}

/**
 * @title LaunchTest
 * @notice #945 / #946: the deploy leaves the Diamond paused, and the first
 *         unpause goes through `Launch.s.sol`, which reads every
 *         `LibLaunchReadiness` requirement off the chain and follows the
 *         chain's rule — local warns and unpauses, a testnet refuses a NOT
 *         MET check, a production chain refuses anything short of fully
 *         met and never broadcasts (the Timelock unpauses). The Timelock's
 *         launch batch re-checks every requirement through `LaunchGate`
 *         when it executes, and an unpause that did not come through that
 *         operation is never recorded as a launch.
 */
contract LaunchTest is Test {
    uint256 internal constant DEPLOYER_KEY = 1;
    uint256 internal constant ADMIN_KEY = 2;
    address internal constant PROPOSER = address(0x5AFE);
    address internal constant TREASURY = address(0xBEEF);
    address internal constant VPFI = address(0xF1F1);
    /// @dev The Pauser Safe stand-in the handover appoints.
    address internal constant GUARDIAN = address(0x6A2D);

    address internal diamond;
    address internal admin;
    address internal weth;
    /// @dev #2747 — the quote asset besides WETH every configured Diamond
    ///      here carries, priced through the chain's feed registry, so WETH
    ///      has a liquidity-tier route.
    address internal stableQuote;
    /// @dev #2880 — the chain's feed registry, wired by setUp as the
    ///      configure phase wires it and declared by {_d}.
    address internal feedRegistry;
    Launch internal launcher;

    function setUp() public {
        // Past the sequencer feed's recovery grace.
        vm.warp(1_000_000);
        admin = vm.addr(ADMIN_KEY);
        // forge-lint: disable-next-line(unsafe-cheatcode)
        vm.setEnv("DEPLOY_SKIP_ARTIFACTS", "true");
        DeployDiamond script = new DeployDiamond();
        script.runWith(admin, TREASURY, DEPLOYER_KEY);
        diamond = script.diamond();
        launcher = new Launch();
        new DeployLaunchGate().deploy(DEPLOYER_KEY);
        weth = address(new LaunchWethStub());
        // #2880 — the configure phase points the Diamond at the chain's feed
        // registry and takes both quote keys from it. #2747 — its quote-asset
        // list names WETH plus a quote besides it, priced through that
        // registry. A Diamond born paused still takes config writes.
        VaipakamFeedRegistry reg = new VaipakamFeedRegistry(admin, admin);
        feedRegistry = address(reg);
        stableQuote = address(new LaunchQuoteStub());
        address[] memory paa = new address[](2);
        paa[0] = weth;
        paa[1] = stableQuote;
        vm.startPrank(admin);
        reg.setDelay(0);
        ConfigFacet(diamond).setPaaAssets(paa);
        LibTestPriceGuard.setAddress(diamond, PriceGuardState.Kind.FeedRegistry, feedRegistry);
        vm.stopPrank();
        // #3272 part 2 — the deploy built the guard keyed by the registry's
        // quote constants, which every VaipakamFeedRegistry shares.
        PriceGuardConfig.requireIdentity(PriceGuardConfig.guardOf(diamond), reg.USD(), reg.ETH());
        _setUsdFeed(stableQuote, address(new LaunchUsdcFeed()));
    }

    /// @dev Register (or, with `feed` zero, remove) `base`'s USD feed in the
    ///      chain's feed registry: one owner proposal, executed at once under
    ///      the zero delay a test chain allows.
    function _setUsdFeed(address base, address feed) internal {
        VaipakamFeedRegistry reg = VaipakamFeedRegistry(feedRegistry);
        VaipakamFeedRegistry.Change[] memory cs = new VaipakamFeedRegistry.Change[](1);
        cs[0] = VaipakamFeedRegistry.Change({
            base: base,
            quote: reg.USD(),
            kind: VaipakamFeedRegistry.EntryKind.Price,
            expectedFeed: reg.getFeed(base, reg.USD()),
            feed: feed,
            feedDecimals: feed == address(0) ? 0 : 8,
            category: VaipakamFeedRegistry.Category.Low,
            heartbeat: 1 days,
            pair: feed == address(0) ? "" : "USDC / USD"
        });
        vm.startPrank(admin);
        uint256 id = reg.propose(cs, bytes32(0), 0);
        reg.execute(id, cs);
        vm.stopPrank();
    }

    // ─── Helpers ──────────────────────────────────────────────────────

    /// @dev The two venues a mainnet launch needs, one of them selling with
    ///      chain data alone.
    function _addAdapters() internal {
        _addAdapter(address(new LaunchAdapterStub()));
        _addAdapter(address(new LaunchOnChainAdapterStub()));
    }

    /// @dev A swap adapter the Diamond routes (#3431: the vault reads no
    ///      adapter list; a swap leaves a vault only through `swapOut`).
    function _addAdapter(address a) internal {
        AdminFacet(diamond).addSwapAdapter(a);
    }

    /// @dev What `ConfigureOracle` does on a main network with a sequencer:
    ///      its published uptime feed goes into the price guard.
    function _setPublishedSequencerFeed() internal {
        (, address feed) = LibLaunchReadiness.publishedSequencerFeed(block.chainid);
        if (feed == address(0)) return;
        vm.etch(feed, address(new LaunchSequencerStub()).code);
        LibTestPriceGuard.setAddress(diamond, PriceGuardState.Kind.SequencerFeed, feed);
    }

    /// @dev Configure the four Diamond-side requirements, and the VPFI token
    ///      the lane check reads the pool for.
    function _configure() internal {
        vm.startPrank(admin);
        ProfileFacet(diamond).setSanctionsOracle(address(new MockSanctionsList()));
        LibTestPriceGuard.setAddress(diamond, PriceGuardState.Kind.EthNumeraireFeed, address(new LaunchFeedStub()));
        _setPublishedSequencerFeed();
        _addAdapters();
        VPFITokenFacet(diamond).setVPFIToken(VPFI);
        LibTestPriceGuard.setAddress(diamond, PriceGuardState.Kind.Weth, weth);
        // #3717 — the deploy sets the wait from the chain it runs on; this
        // fixture deploys on the local chain (no wait) and then moves to the
        // chain under test, so it sets the mainnet figure itself.
        RiskAccessFacet(diamond).setRiskAccessUnlockCooldown(48 hours);
        _openAccessLevels();
        vm.stopPrank();
    }

    /// @dev PRC-529 — a main network launches with the access levels on and
    ///      WETH and a quote asset in the first level. The deploy turned the
    ///      levels on only for the chain it ran on (local here), and the tier
    ///      a level follows is the confidence suites' subject, so the level
    ///      read is answered here.
    function _openAccessLevels() internal {
        ConfigFacet(diamond).setRiskAccessGateEnabled(true);
        _setLevel(weth, LibVaipakam.RiskAccessLevel.BlueChipOnly);
        _setLevel(stableQuote, LibVaipakam.RiskAccessLevel.BlueChipOnly);
    }

    function _setLevel(address asset, LibVaipakam.RiskAccessLevel level) internal {
        vm.mockCall(diamond, abi.encodeCall(RiskAccessFacet.assetRiskLevel, (asset)), abi.encode(level));
    }

    /// @dev A TokenAdminRegistry mapping the Diamond's VPFI token to a pool
    ///      with one lane.
    function _registryWithLane() internal returns (address) {
        LaunchMockPool pool = new LaunchMockPool();
        uint64[] memory l = new uint64[](1);
        l[0] = 1;
        pool.setLanes(l);
        LaunchMockRegistry registry = new LaunchMockRegistry();
        registry.setPool(VPFI, address(pool));
        LaunchMockGovernor governor = new LaunchMockGovernor(address(pool));
        pool.setRateLimitAdmin(address(governor));
        pool.follow(diamond);
        registry.follow(diamond);
        governor.follow(diamond);
        wiredPool[address(registry)] = address(pool);
        wiredGovernor[address(registry)] = address(governor);
        return address(registry);
    }

    /// @dev What `_registryWithLane` wired, recorded test-side so `_d` makes
    ///      no external call (it is evaluated between `vm.expectRevert` and
    ///      the call under test).
    mapping(address => address) internal wiredPool;
    mapping(address => address) internal wiredGovernor;

    /// @dev What a launch declares for `registry`: the pool and lane
    ///      `_registryWithLane` wired for it (nothing for a registry built by
    ///      hand), and the fixture's WETH. The tests below that probe a
    ///      mismatch build their own.
    function _d(address registry) internal view returns (LibLaunchReadiness.Declared memory d) {
        d.tokenAdminRegistry = registry;
        d.weth = weth;
        d.feedRegistry = feedRegistry;
        d.vpfiPool = wiredPool[registry];
        d.rateGovernor = wiredGovernor[registry];
        if (d.vpfiPool != address(0)) d.lanes = _decl(1, 0);
        // The fixture runs no reward configure, so its Diamond is
        // Unconfigured: the declaration a deployment with no reward stack
        // makes (#2920).
        d.rewardRole = LibLaunchReadiness.RewardRoleIntent.None;
        // #4454: the operator declares the keeper's private, varied sends.
        d.keeperSend = LibLaunchReadiness.KeeperSendIntent.PrivateVaried;
        d.waitingPayments = LibLaunchReadiness.WaitingPaymentsIntent.Served;
    }

    function _epoch() internal view returns (uint64) {
        return launcher.pauseEpoch(diamond);
    }

    /// @dev The handover's end state: the Timelock holds the role root, every
    ///      Timelock role and the ownership; the admin key holds no role at
    ///      all. Ownership moves before the root is renounced, as the Diamond
    ///      requires.
    function _handOverUnpause(address timelock) internal {
        bytes32[] memory tl = HandoverPlan.timelockRoles();
        bytes32[] memory all = HandoverPlan.diamondRoles();
        vm.startPrank(admin);
        AccessControlFacet(diamond).grantRole(bytes32(0), timelock);
        for (uint256 i; i < tl.length; ++i) {
            AccessControlFacet(diamond).grantRole(tl[i], timelock);
        }
        AccessControlFacet(diamond).grantRole(LibAccessControl.PAUSER_ROLE, GUARDIAN);
        OwnershipFacet(diamond).transferOwnership(timelock);
        for (uint256 i = all.length; i > 0; --i) {
            if (AccessControlFacet(diamond).hasRole(all[i - 1], admin)) {
                AccessControlFacet(diamond).renounceRole(all[i - 1], admin);
            }
        }
        vm.stopPrank();
        for (uint256 i; i < all.length; ++i) {
            assertFalse(AccessControlFacet(diamond).hasRole(all[i], admin), "admin keeps no role");
        }
        // What the handover gate would prove here, as the wrapper hands it on.
        handedTo = timelock;
        provenEpoch = AccessControlFacet(diamond).roleEpoch();
        (, handedCalls) = LibLaunchReadiness.timelockCalls(timelock);
        launcher.setHandoverProof(provenEpoch, handedCalls);
    }

    /// @dev The last handover's end state, as a launch binds it. Call-free,
    ///      like `_d`.
    address internal handedTo;
    uint64 internal provenEpoch;
    uint64 internal handedCalls;

    function _h() internal view returns (ILaunchGate.Handover memory) {
        return ILaunchGate.Handover({deployKey: admin, owner: handedTo, roleEpoch: provenEpoch, timelockCalls: handedCalls});
    }

    // ─── The deploy leaves it paused ─────────────────────────────────

    function test_DeployLeavesDiamondPaused() public view {
        assertTrue(AdminFacet(diamond).paused());
    }

    // ─── Local anvil ─────────────────────────────────────────────────

    /// @dev Unconfigured, as a mock rig is: warned about, then unpaused.
    function test_Local_UnpausesDespiteUnmetChecks() public {
        Launch.Outcome o = launcher.launch(diamond, _d(address(0)), address(0), admin, ADMIN_KEY);
        assertEq(uint8(o), uint8(Launch.Outcome.Unpaused));
        assertFalse(AdminFacet(diamond).paused());
    }

    function test_AlreadyLive_IsLeftAlone() public {
        launcher.launch(diamond, _d(address(0)), address(0), admin, ADMIN_KEY);
        Launch.Outcome o = launcher.launch(diamond, _d(address(0)), address(0), admin, ADMIN_KEY);
        assertEq(uint8(o), uint8(Launch.Outcome.AlreadyLive));
    }

    // ─── Testnet ─────────────────────────────────────────────────────

    function test_Testnet_RefusesWithoutSanctionsOracle() public {
        vm.chainId(84532);
        vm.startPrank(admin);
        LibTestPriceGuard.setAddress(diamond, PriceGuardState.Kind.EthNumeraireFeed, address(new LaunchFeedStub()));
        _setPublishedSequencerFeed();
        _addAdapters();
        vm.stopPrank();
        vm.expectRevert(bytes("Launch: a readiness check is NOT MET - complete the deploy phase it names, then re-run"));
        launcher.launch(diamond, _d(address(0)), address(0), admin, ADMIN_KEY);
        assertTrue(AdminFacet(diamond).paused());
    }

    function test_Testnet_RefusesWithADisabledOnlySwapRoute() public {
        vm.chainId(84532);
        vm.startPrank(admin);
        ProfileFacet(diamond).setSanctionsOracle(address(new MockSanctionsList()));
        LibTestPriceGuard.setAddress(diamond, PriceGuardState.Kind.EthNumeraireFeed, address(new LaunchFeedStub()));
        _setPublishedSequencerFeed();
        address adapter = address(new LaunchAdapterStub());
        _addAdapter(adapter); // one venue, off
        AdminFacet(diamond).setSwapAdapterDisabled(adapter, true);
        vm.stopPrank();
        vm.expectRevert(bytes("Launch: a readiness check is NOT MET - complete the deploy phase it names, then re-run"));
        launcher.launch(diamond, _d(address(0)), address(0), admin, ADMIN_KEY);
    }

    /// @dev No CCIP registry given leaves the lane check NOT CHECKED, which
    ///      a testnet reports and a production chain refuses.
    function test_Testnet_ConfiguredUnpausesByAdmin() public {
        vm.chainId(84532);
        _configure();
        Launch.Outcome o = launcher.launch(diamond, _d(address(0)), address(0), admin, ADMIN_KEY);
        assertEq(uint8(o), uint8(Launch.Outcome.Unpaused));
        assertFalse(AdminFacet(diamond).paused());
    }

    /// @notice #3431 — the vault code's conduit key must resolve, through its
    ///         own Seaport's conduit controller, to the conduit it fixes; a
    ///         key that resolves elsewhere is refused, a matching one passes.
    function test_Testnet_RefusesAVaultConduitKeyThatResolvesElsewhere() public {
        vm.chainId(84532);
        _configure();
        MockConduitController controller = new MockConduitController();
        bytes32 key = keccak256("launch-conduit-key");
        controller.register(key, makeAddr("resolvedConduit"));
        VaultOutflowTypes.VaultEndpoints memory e = LibTestVaultBeacon.endpointsOf(diamond);
        e.seaport = address(new MockSeaport(address(controller)));
        e.conduitKey = key;
        e.conduit = makeAddr("otherConduit");
        LibTestVaultBeacon.setEndpoints(diamond, e);
        _executorFollows(e);
        vm.expectRevert(bytes("Launch: a readiness check is NOT MET - complete the deploy phase it names, then re-run"));
        launcher.launch(diamond, _d(address(0)), address(0), admin, ADMIN_KEY);

        e.conduit = makeAddr("resolvedConduit");
        LibTestVaultBeacon.setEndpoints(diamond, e);
        _executorFollows(e);
        Launch.Outcome o = launcher.launch(diamond, _d(address(0)), address(0), admin, ADMIN_KEY);
        assertEq(uint8(o), uint8(Launch.Outcome.Unpaused), "a key that resolves to the conduit passes");
    }

    /// @dev Deploy step 4: the deploy now creates the listing executor for
    ///      the vault code's Seaport and conduit. A test that swaps those
    ///      endpoints afterwards makes the executor answer for the new ones,
    ///      so only the check under test (the conduit key) can refuse.
    function _executorFollows(VaultOutflowTypes.VaultEndpoints memory e) internal {
        address executor = PrepayListingExecutorView(diamond).getCollateralListingExecutor();
        vm.mockCall(executor, abi.encodeWithSignature("seaport()"), abi.encode(e.seaport));
        vm.mockCall(executor, abi.encodeWithSignature("approvedConduits(address)", e.conduit), abi.encode(true));
    }

    function test_Testnet_RefusesALaneLessPool() public {
        vm.chainId(84532);
        _configure();
        LaunchMockRegistry registry = new LaunchMockRegistry();
        registry.setPool(VPFI, address(new LaunchMockPool()));
        vm.expectRevert(bytes("Launch: a readiness check is NOT MET - complete the deploy phase it names, then re-run"));
        launcher.launch(diamond, _d(address(registry)), address(0), admin, ADMIN_KEY);
    }

    function test_Testnet_AfterHandover_PrintsTimelockProposal() public {
        vm.chainId(84532);
        _configure();
        address timelock = address(new LaunchMockTimelock());
        _handOverUnpause(timelock);
        Launch.Outcome o = launcher.launch(diamond, _d(_registryWithLane()), timelock, admin, ADMIN_KEY);
        assertEq(uint8(o), uint8(Launch.Outcome.TimelockProposalPrinted));
        assertTrue(AdminFacet(diamond).paused(), "printing a proposal unpauses nothing");
    }

    // ─── Production ──────────────────────────────────────────────────

    function test_Production_RefusesANotCheckedPool() public {
        vm.chainId(8453);
        _configure();
        address timelock = address(new LaunchMockTimelock());
        _handOverUnpause(timelock);
        vm.expectRevert(
            bytes(
                "Launch: a production Diamond is unpaused only when every readiness check is met (NOT MET and NOT CHECKED both refuse)"
            )
        );
        launcher.launch(diamond, _d(address(0)), timelock, admin, 0);
    }

    function test_Production_RefusesBeforeHandover() public {
        vm.chainId(8453);
        _configure();
        address timelock = address(new LaunchMockTimelock());
        address registry = _registryWithLane();
        vm.expectRevert(bytes("Launch: the Timelock does not hold UNPAUSER_ROLE - run the handover and its gate first"));
        launcher.launch(diamond, _d(registry), timelock, admin, ADMIN_KEY);
        assertTrue(AdminFacet(diamond).paused());
    }

    /// @dev The Timelock holds the role but the admin key kept it too: the
    ///      handover is not complete, so the hot key could still unpause.
    function test_Production_RefusesWhileAdminStillHoldsUnpauser() public {
        vm.chainId(8453);
        _configure();
        address timelock = address(new LaunchMockTimelock());
        vm.startPrank(admin);
        AccessControlFacet(diamond).grantRole(LibAccessControl.UNPAUSER_ROLE, timelock);
        vm.stopPrank();
        address registry = _registryWithLane();
        vm.expectRevert(
            bytes("Launch: the admin key still holds a Diamond role - the handover is not complete")
        );
        launcher.launch(diamond, _d(registry), timelock, admin, ADMIN_KEY);
    }

    /// @dev Fully ready and handed over: the proposal is printed, nothing is
    ///      broadcast, and the Diamond stays paused even with a key supplied.
    function test_Production_PrintsProposalAndNeverUnpauses() public {
        vm.chainId(8453);
        _configure();
        address timelock = address(new LaunchMockTimelock());
        _handOverUnpause(timelock);
        Launch.Outcome o = launcher.launch(diamond, _d(_registryWithLane()), timelock, admin, ADMIN_KEY);
        assertEq(uint8(o), uint8(Launch.Outcome.TimelockProposalPrinted));
        assertTrue(AdminFacet(diamond).paused());
    }

    function test_Production_RefusesWithoutAdminAddress() public {
        vm.chainId(8453);
        _configure();
        address timelock = address(new LaunchMockTimelock());
        _handOverUnpause(timelock);
        address registry = _registryWithLane();
        vm.expectRevert(bytes("Launch: set ADMIN_ADDRESS so the run can prove the admin key holds no role"));
        launcher.launch(diamond, _d(registry), timelock, address(0), 0);
    }

    // ─── The swap route is a real adapter (Codex #2686 r1) ───────────

    function _configureWithAdapter(address adapter) internal {
        vm.startPrank(admin);
        ProfileFacet(diamond).setSanctionsOracle(address(new MockSanctionsList()));
        LibTestPriceGuard.setAddress(diamond, PriceGuardState.Kind.EthNumeraireFeed, address(new LaunchFeedStub()));
        _setPublishedSequencerFeed();
        LibTestPriceGuard.setAddress(diamond, PriceGuardState.Kind.Weth, weth);
        _addAdapter(adapter);
        RiskAccessFacet(diamond).setRiskAccessUnlockCooldown(48 hours);
        _openAccessLevels();
        vm.stopPrank();
    }

    function test_Testnet_RefusesAnEoaSwapAdapter() public {
        vm.chainId(84532);
        _configureWithAdapter(address(0xEEEE));
        vm.expectRevert(bytes("Launch: a readiness check is NOT MET - complete the deploy phase it names, then re-run"));
        launcher.launch(diamond, _d(address(0)), address(0), admin, ADMIN_KEY);
    }

    function test_Testnet_RefusesAContractThatIsNoAdapter() public {
        vm.chainId(84532);
        _configureWithAdapter(address(new LaunchCodeStub()));
        vm.expectRevert(bytes("Launch: a readiness check is NOT MET - complete the deploy phase it names, then re-run"));
        launcher.launch(diamond, _d(address(0)), address(0), admin, ADMIN_KEY);
    }

    function test_Testnet_RefusesANamelessAdapter() public {
        vm.chainId(84532);
        _configureWithAdapter(address(new LaunchNamelessAdapter()));
        vm.expectRevert(bytes("Launch: a readiness check is NOT MET - complete the deploy phase it names, then re-run"));
        launcher.launch(diamond, _d(address(0)), address(0), admin, ADMIN_KEY);
    }

    // ─── An unpause is recorded only on evidence (Codex #2686 r1) ────

    /// @dev Unpaused straight from the admin key on a production chain: the
    ///      Timelock never ran the launch operation, so the run refuses
    ///      rather than letting the wrapper record a launch.
    function test_Production_RefusesAnUnpauseOutsideTheLaunchStep() public {
        vm.chainId(8453);
        _configure();
        // The code refuses it; the script still checks the record, for a
        // Diamond whose code did not (a test network's id stands in for one).
        vm.prank(admin);
        vm.expectRevert(IVaipakamErrors.NotLaunched.selector);
        AdminFacet(diamond).unpause();
        vm.chainId(84532);
        vm.prank(admin);
        AdminFacet(diamond).unpause();
        vm.chainId(8453);
        address timelock = address(new LaunchMockTimelock());
        address registry = _registryWithLane();
        vm.expectRevert(
            bytes(
                string.concat(
                    "Launch: the Diamond was first unpaused by ",
                    vm.toString(admin),
                    ", not the Timelock - it went live outside the launch step; investigate before anything records a launch"
                )
            )
        );
        launcher.launch(diamond, _d(registry), timelock, admin, 0);
    }

    function test_Testnet_RefusesAnUnreadyDiamondAlreadyUnpaused() public {
        vm.chainId(84532);
        vm.prank(admin);
        AdminFacet(diamond).unpause();
        vm.expectRevert(
            bytes(
                "Launch: the Diamond is unpaused but a readiness check is NOT MET - it went live before it was ready; complete the phase named above, then re-run"
            )
        );
        launcher.launch(diamond, _d(address(0)), address(0), admin, ADMIN_KEY);
    }

    function test_Testnet_TimelockPathRefusesANotCheckedPool() public {
        vm.chainId(84532);
        _configure();
        address timelock = address(new LaunchMockTimelock());
        _handOverUnpause(timelock);
        vm.expectRevert(
            bytes(
                "Launch: a Timelock launch needs every readiness check met - the LaunchGate inside the batch refuses NOT CHECKED too"
            )
        );
        launcher.launch(diamond, _d(address(0)), timelock, admin, ADMIN_KEY);
    }

    function test_Production_RefusesWithoutTheGate() public {
        vm.chainId(8453);
        _configure();
        address timelock = address(new LaunchMockTimelock());
        _handOverUnpause(timelock);
        address registry = _registryWithLane();
        vm.etch(LaunchGateDeployment.predicted(), "");
        vm.expectRevert(
            bytes(
                "Launch: the LaunchGate is not deployed at its address - run script/DeployLaunchGate.s.sol (the contracts phase does)"
            )
        );
        launcher.launch(diamond, _d(registry), timelock, admin, 0);
    }

    // ─── The Timelock re-checks readiness when it executes (Codex #2686 r1)

    function _realTimelock() internal returns (VaipakamTimelock tl) {
        address[] memory proposers = new address[](1);
        proposers[0] = PROPOSER;
        address[] memory executors = new address[](1);
        executors[0] = address(0);
        tl = new VaipakamTimelock(2 days, 2 days, address(0), proposers, executors, new address[](0), new address[](0));
    }

    /// @dev The launch proposal is scheduled with the delay the Timelock
    ///      requires of THAT operation (Codex #3829 r1): with the restart
    ///      delay shorter than the standard one, the printed delay is the
    ///      standard delay, the restart delay is refused, and the standard
    ///      one schedules.
    function test_Production_LaunchProposalUsesTheStandardDelay() public {
        vm.chainId(8453);
        _configure();
        address registry = _registryWithLane();
        address[] memory proposers = new address[](1);
        proposers[0] = PROPOSER;
        address[] memory executors = new address[](1);
        executors[0] = address(0);
        VaipakamTimelock tl =
            new VaipakamTimelock(2 days, 7 days, address(0), proposers, executors, new address[](0), new address[](0));
        _handOverUnpause(address(tl));
        launcher.launch(diamond, _d(registry), address(tl), admin, 0);
        uint64 epoch = _epoch();
        uint256 delay = launcher.launchScheduleDelay(diamond, _d(registry), _h(), epoch, address(tl));
        assertEq(delay, 7 days, "launch waits the standard delay");
        assertTrue(delay != tl.getMinDelay(), "not the restart delay");

        (address[] memory targets, uint256[] memory values, bytes[] memory payloads) =
            launcher.launchBatch(diamond, _d(registry), _h(), epoch);
        bytes32 salt = launcher.launchSalt(diamond);
        bytes32 id = tl.hashOperationBatch(targets, values, payloads, bytes32(0), salt);
        vm.expectRevert(abi.encodeWithSelector(VaipakamTimelock.DelayBelowRequired.selector, id, 2 days, 7 days));
        vm.prank(PROPOSER);
        tl.scheduleBatch(targets, values, payloads, bytes32(0), salt, 2 days);
        vm.prank(PROPOSER);
        tl.scheduleBatch(targets, values, payloads, bytes32(0), salt, delay);
        assertTrue(tl.isOperationPending(id));
    }

    function _schedule(VaipakamTimelock tl, address registry, uint64 epoch) internal {
        (address[] memory targets, uint256[] memory values, bytes[] memory payloads) =
            launcher.launchBatch(diamond, _d(registry), _h(), epoch);
        bytes32 salt = launcher.launchSalt(diamond);
        vm.prank(PROPOSER);
        tl.scheduleBatch(targets, values, payloads, bytes32(0), salt, 2 days);
    }

    function _execute(VaipakamTimelock tl, address registry, uint64 epoch) internal {
        (address[] memory targets, uint256[] memory values, bytes[] memory payloads) =
            launcher.launchBatch(diamond, _d(registry), _h(), epoch);
        tl.executeBatch(targets, values, payloads, bytes32(0), launcher.launchSalt(diamond));
    }

    /// @dev A production Diamond, configured and handed over to a real
    ///      Timelock, with the launch batch scheduled at the current epoch
    ///      and its delay elapsed.
    function _scheduledLaunch() internal returns (VaipakamTimelock tl, address registry, uint64 epoch) {
        vm.chainId(8453);
        _configure();
        registry = _registryWithLane();
        tl = _realTimelock();
        _handOverUnpause(address(tl));
        Launch.Outcome printed = launcher.launch(diamond, _d(registry), address(tl), admin, 0);
        assertEq(uint8(printed), uint8(Launch.Outcome.TimelockProposalPrinted));
        epoch = _epoch();
        _schedule(tl, registry, epoch);
        vm.warp(block.timestamp + 2 days);
    }

    /// @dev The last swap adapter is disabled during the delay: the batch
    ///      reverts inside the gate and the Diamond stays paused. Once the
    ///      route is restored the same operation executes, and a re-run of
    ///      the launch step then records the launch from the Timelock's own
    ///      DONE state.
    function test_Production_TimelockExecutionRechecksReadiness() public {
        vm.chainId(8453);
        vm.startPrank(admin);
        ProfileFacet(diamond).setSanctionsOracle(address(new MockSanctionsList()));
        LibTestPriceGuard.setAddress(diamond, PriceGuardState.Kind.EthNumeraireFeed, address(new LaunchFeedStub()));
        _setPublishedSequencerFeed();
        address adapter = address(new LaunchAdapterStub());
        _addAdapter(adapter);
        _addAdapter(address(new LaunchOnChainAdapterStub()));
        VPFITokenFacet(diamond).setVPFIToken(VPFI);
        LibTestPriceGuard.setAddress(diamond, PriceGuardState.Kind.Weth, weth);
        RiskAccessFacet(diamond).setRiskAccessUnlockCooldown(48 hours); // #3717
        _openAccessLevels();
        vm.stopPrank();
        address registry = _registryWithLane();
        VaipakamTimelock tl = _realTimelock();
        _handOverUnpause(address(tl));

        Launch.Outcome printed = launcher.launch(diamond, _d(registry), address(tl), admin, 0);
        assertEq(uint8(printed), uint8(Launch.Outcome.TimelockProposalPrinted));
        uint64 epoch = _epoch();
        _schedule(tl, registry, epoch);
        vm.warp(block.timestamp + 2 days);

        // A governance action during the delay (the Timelock holds
        // ADMIN_ROLE after the handover) removes the only swap route.

        vm.prank(address(tl));
        AdminFacet(diamond).setSwapAdapterDisabled(adapter, true);
        (address[] memory targets, uint256[] memory values, bytes[] memory payloads) =
            launcher.launchBatch(diamond, _d(registry), _h(), epoch);
        bytes32 salt = launcher.launchSalt(diamond);
        vm.expectRevert(
            abi.encodeWithSelector(
                LaunchGate.LaunchNotReady.selector,
                "swap route registered",
                "NOT MET",
                "1 swap adapter(s) on, one or more selling without an outside quote service (a mainnet needs two on, one of them such)"
            )
        );
        tl.executeBatch(targets, values, payloads, bytes32(0), salt);
        assertTrue(AdminFacet(diamond).paused(), "a failed re-check leaves the Diamond paused");

        vm.prank(address(tl));
        AdminFacet(diamond).setSwapAdapterDisabled(adapter, false);
        _execute(tl, registry, epoch);
        assertFalse(AdminFacet(diamond).paused());

        Launch.Outcome o = launcher.launch(diamond, _d(registry), address(tl), admin, 0);
        assertEq(uint8(o), uint8(Launch.Outcome.AlreadyLive));
        launcher.checkLaunched(diamond, _d(registry), address(tl), admin);
    }

    /// @dev Configured, handed over to a mock Timelock, and the gate passes;
    ///      it refuses the same Diamond with the lane check left unanswered.
    function test_Gate_ReportsTheSameChecksAsTheScript() public {
        _configure();
        address timelock = address(new LaunchMockTimelock());
        _handOverUnpause(timelock);
        LaunchGate gate = LaunchGate(LaunchGateDeployment.predicted());
        gate.assertReady(diamond, _d(_registryWithLane()), _h());
        vm.expectRevert(
            abi.encodeWithSelector(
                LaunchGate.LaunchNotReady.selector,
                "VPFI routes through the declared pool, governed by the Diamond's owner",
                "NOT CHECKED",
                "no CCIP TokenAdminRegistry given (CCIP_TOKEN_ADMIN_REGISTRY), so the VPFI pool is unknown"
            )
        );
        gate.assertReady(diamond, _d(address(0)), _h());
    }

    // ─── Round 3 (Codex #2686 r3) ────────────────────────────────────

    /// @dev A guardian with PAUSER_ROLE, as the handover appoints one.
    ///      The handover appoints it, so the launch's role epoch covers it.
    function _guardian(VaipakamTimelock) internal pure returns (address) {
        return GUARDIAN;
    }

    /// @dev An incident pause recorded during the delay (a guardian pauses
    ///      the already-paused Diamond) moves the pause epoch: the scheduled
    ///      launch then reverts instead of clearing a pause it never saw,
    ///      and the Diamond stays paused.
    function test_Production_IncidentPauseDuringDelayRevertsTheLaunch() public {
        (VaipakamTimelock tl, address registry, uint64 epoch) = _scheduledLaunch();
        vm.prank(_guardian(tl));
        AdminFacet(diamond).pause();
        (address[] memory targets, uint256[] memory values, bytes[] memory payloads) =
            launcher.launchBatch(diamond, _d(registry), _h(), epoch);
        bytes32 salt = launcher.launchSalt(diamond);
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.PauseEpochMoved.selector, epoch, epoch + 1));
        tl.executeBatch(targets, values, payloads, bytes32(0), salt);
        assertTrue(AdminFacet(diamond).paused(), "the incident pause stands");
    }

    /// @dev The admin key gets a role back during the delay: the gate
    ///      refuses on execution, so the Diamond never goes live with a hot
    ///      key that can still act on it.
    function test_Production_AdminRegainingARoleDuringDelayRevertsTheLaunch() public {
        (VaipakamTimelock tl, address registry, uint64 epoch) = _scheduledLaunch();
        vm.prank(address(tl));
        AccessControlFacet(diamond).grantRole(LibAccessControl.PAUSER_ROLE, admin);
        (address[] memory targets, uint256[] memory values, bytes[] memory payloads) =
            launcher.launchBatch(diamond, _d(registry), _h(), epoch);
        bytes32 salt = launcher.launchSalt(diamond);
        vm.expectRevert(
            abi.encodeWithSelector(LaunchGate.DeployKeyHoldsRole.selector, admin, LibAccessControl.PAUSER_ROLE)
        );
        tl.executeBatch(targets, values, payloads, bytes32(0), salt);
        assertTrue(AdminFacet(diamond).paused());
    }

    function test_Gate_RefusesAZeroDeployKey() public {
        _configure();
        LaunchGate gate = LaunchGate(LaunchGateDeployment.predicted());
        address registry = _registryWithLane();
        vm.expectRevert(LaunchGate.NoDeployKey.selector);
        gate.assertReady(diamond, _d(registry), ILaunchGate.Handover(address(0), address(0), 0, 0));
    }

    /// @dev A launched production Diamond paused and unpaused again for an
    ///      incident still shows its launch: the evidence is the Timelock's
    ///      DONE operation at the epoch it was bound to, found by search.
    function test_Production_LaunchEvidenceSurvivesALaterIncident() public {
        (VaipakamTimelock tl, address registry, uint64 epoch) = _scheduledLaunch();
        _execute(tl, registry, epoch);
        vm.prank(_guardian(tl));
        AdminFacet(diamond).pause();
        assertEq(
            launcher.checkLaunched(diamond, _d(registry), address(tl), admin),
            string.concat(
                "first unpaused by ",
                vm.toString(address(tl)),
                _throughGate(),
                ", and PAUSED now: lifting that pause is incident response (GovernanceRunbook), not a launch"
            ),
            "an incident-paused Diamond is reported launched, never live"
        );
        vm.prank(address(tl));
        AdminFacet(diamond).unpause();
        assertEq(
            launcher.checkLaunched(diamond, _d(registry), address(tl), admin),
            string.concat("first unpaused by ", vm.toString(address(tl)), _throughGate(), ", and unpaused now")
        );
    }

    function test_Production_CheckLaunchedRefusesBeforeExecution() public {
        (VaipakamTimelock tl, address registry,) = _scheduledLaunch();
        vm.expectRevert(bytes("Launch: the Diamond has not launched"));
        launcher.checkLaunched(diamond, _d(registry), address(tl), admin);
    }

    function test_Testnet_CheckLaunchedRefusesAPausedDiamond() public {
        vm.chainId(84532);
        _configure();
        vm.expectRevert(bytes("Launch: the Diamond has not launched"));
        launcher.checkLaunched(diamond, _d(address(0)), address(0), admin);
        launcher.launch(diamond, _d(address(0)), address(0), admin, ADMIN_KEY);
        launcher.checkLaunched(diamond, _d(address(0)), address(0), admin);
    }

    function test_Testnet_RefusesARegistryWithNoPoolForVpfi() public {
        vm.chainId(84532);
        _configure();
        address registry = address(new LaunchMockRegistry());
        vm.expectRevert(bytes("Launch: a readiness check is NOT MET - complete the deploy phase it names, then re-run"));
        launcher.launch(diamond, _d(registry), address(0), admin, ADMIN_KEY);
    }

    /// @dev A lane-wired pool registered for some OTHER token does not stand
    ///      in for the Diamond's VPFI pool.
    function test_Testnet_RefusesAPoolRegisteredForAnotherToken() public {
        vm.chainId(84532);
        _configure();
        LaunchMockPool pool = new LaunchMockPool();
        uint64[] memory l = new uint64[](1);
        l[0] = 1;
        pool.setLanes(l);
        LaunchMockRegistry registry = new LaunchMockRegistry();
        registry.setPool(address(0xD00D), address(pool));
        vm.expectRevert(bytes("Launch: a readiness check is NOT MET - complete the deploy phase it names, then re-run"));
        launcher.launch(diamond, _d(address(registry)), address(0), admin, ADMIN_KEY);
    }

    function test_Testnet_RefusesWithoutAVpfiToken() public {
        vm.chainId(84532);
        vm.startPrank(admin);
        ProfileFacet(diamond).setSanctionsOracle(address(new MockSanctionsList()));
        LibTestPriceGuard.setAddress(diamond, PriceGuardState.Kind.EthNumeraireFeed, address(new LaunchFeedStub()));
        _setPublishedSequencerFeed();
        _addAdapters();
        vm.stopPrank();
        address registry = _registryWithLane();
        vm.expectRevert(bytes("Launch: a readiness check is NOT MET - complete the deploy phase it names, then re-run"));
        launcher.launch(diamond, _d(registry), address(0), admin, ADMIN_KEY);
    }

    /// @dev The price guard refuses a feed of the wrong shape when it is set
    ///      (#4003), so a feed that answers well is set and then takes the
    ///      broken body: the launch check is what finds a feed that broke
    ///      after it was set.
    function _setEthFeedThenBreak(address broken) internal {
        address feed = address(new LaunchFeedStub());
        LibTestPriceGuard.setAddress(diamond, PriceGuardState.Kind.EthNumeraireFeed, feed);
        vm.etch(feed, broken.code);
    }

    function test_Testnet_RefusesAFeedWithoutDecimals() public {
        vm.chainId(84532);
        vm.startPrank(admin);
        ProfileFacet(diamond).setSanctionsOracle(address(new MockSanctionsList()));
        _setEthFeedThenBreak(address(new LaunchDecimalLessFeed()));
        LibTestPriceGuard.setAddress(diamond, PriceGuardState.Kind.Weth, weth);
        _addAdapters();
        vm.stopPrank();
        vm.expectRevert(bytes("Launch: a readiness check is NOT MET - complete the deploy phase it names, then re-run"));
        launcher.launch(diamond, _d(address(0)), address(0), admin, ADMIN_KEY);
    }

    function test_Testnet_RefusesAFeedWithAnOutOfRangeRound() public {
        vm.chainId(84532);
        vm.startPrank(admin);
        ProfileFacet(diamond).setSanctionsOracle(address(new MockSanctionsList()));
        _setEthFeedThenBreak(address(new LaunchWideRoundFeed()));
        LibTestPriceGuard.setAddress(diamond, PriceGuardState.Kind.Weth, weth);
        _addAdapters();
        vm.stopPrank();
        vm.expectRevert(bytes("Launch: a readiness check is NOT MET - complete the deploy phase it names, then re-run"));
        launcher.launch(diamond, _d(address(0)), address(0), admin, ADMIN_KEY);
    }

    // ─── Every role leaves the admin key (Codex #2686 r2) ────────────

    /// @dev The handover completed, then the admin key got RISK_ADMIN back:
    ///      it could still retune the protocol, so the launch refuses.
    function test_Production_RefusesWhileAdminKeepsAnyRole() public {
        vm.chainId(8453);
        _configure();
        address timelock = address(new LaunchMockTimelock());
        _handOverUnpause(timelock);
        vm.prank(timelock);
        AccessControlFacet(diamond).grantRole(LibAccessControl.RISK_ADMIN_ROLE, admin);
        address registry = _registryWithLane();
        vm.expectRevert(bytes("Launch: the admin key still holds a Diamond role - the handover is not complete"));
        launcher.launch(diamond, _d(registry), timelock, admin, 0);
    }

    // ─── Contracts are probed, not just found (Codex #2686 r2) ───────

    function test_Testnet_RefusesAnOracleThatIsNoSanctionsList() public {
        vm.chainId(84532);
        vm.startPrank(admin);
        // #3929: the setter refuses a screen that cannot answer, so set an
        // answering one and then replace its code: the launch probe must
        // still catch a screen that stopped being a sanctions list.
        address screen = address(new MockSanctionsList());
        ProfileFacet(diamond).setSanctionsOracle(screen);
        vm.etch(screen, address(new LaunchCodeStub()).code);
        LibTestPriceGuard.setAddress(diamond, PriceGuardState.Kind.EthNumeraireFeed, address(new LaunchFeedStub()));
        _setPublishedSequencerFeed();
        LibTestPriceGuard.setAddress(diamond, PriceGuardState.Kind.Weth, weth);
        _addAdapters();
        vm.stopPrank();
        vm.expectRevert(bytes("Launch: a readiness check is NOT MET - complete the deploy phase it names, then re-run"));
        launcher.launch(diamond, _d(address(0)), address(0), admin, ADMIN_KEY);
    }

    function test_Testnet_RefusesAFeedThatIsNoFeed() public {
        vm.chainId(84532);
        vm.startPrank(admin);
        ProfileFacet(diamond).setSanctionsOracle(address(new MockSanctionsList()));
        _setEthFeedThenBreak(address(new LaunchCodeStub()));
        LibTestPriceGuard.setAddress(diamond, PriceGuardState.Kind.Weth, weth);
        _addAdapters();
        vm.stopPrank();
        vm.expectRevert(bytes("Launch: a readiness check is NOT MET - complete the deploy phase it names, then re-run"));
        launcher.launch(diamond, _d(address(0)), address(0), admin, ADMIN_KEY);
    }

    function test_Testnet_RefusesAFeedWithNoPrice() public {
        vm.chainId(84532);
        LaunchFeedStub feed = new LaunchFeedStub();
        feed.setPrice(0);
        vm.startPrank(admin);
        ProfileFacet(diamond).setSanctionsOracle(address(new MockSanctionsList()));
        LibTestPriceGuard.setAddress(diamond, PriceGuardState.Kind.EthNumeraireFeed, address(feed));
        LibTestPriceGuard.setAddress(diamond, PriceGuardState.Kind.Weth, weth);
        _addAdapters();
        vm.stopPrank();
        vm.expectRevert(bytes("Launch: a readiness check is NOT MET - complete the deploy phase it names, then re-run"));
        launcher.launch(diamond, _d(address(0)), address(0), admin, ADMIN_KEY);
    }

    // ─── Round 4 (Codex #2686 r4) ────────────────────────────────────

    function test_DeployLeavesNoLaunchRecord() public view {
        (address by, uint64 at) = launcher.firstUnpause(diamond);
        assertEq(by, address(0));
        assertEq(at, 0);
    }

    /// @dev Launched through the Timelock, then paused for an incident: a
    ///      re-run reports the launch and proposes NOTHING, so no fresh batch
    ///      bound to the incident's epoch is ever printed to lift it.
    function test_Production_RerunDuringAnIncidentProposesNothing() public {
        (VaipakamTimelock tl, address registry, uint64 epoch) = _scheduledLaunch();
        _execute(tl, registry, epoch);
        vm.prank(_guardian(tl));
        AdminFacet(diamond).pause();
        Launch.Decision memory d = launcher.decide(diamond, _d(registry), address(tl), admin, false);
        assertEq(uint8(d.path), uint8(Launch.Path.Launched));
        Launch.Outcome o = launcher.launch(diamond, _d(registry), address(tl), admin, 0);
        assertEq(uint8(o), uint8(Launch.Outcome.AlreadyLive));
        assertTrue(AdminFacet(diamond).paused(), "the incident pause stands");
    }

    /// @dev A testnet Diamond the admin launched and then paused: the
    ///      Diamond records the admin's launch, so a re-run reports it and
    ///      never lifts the pause.
    function test_Testnet_AdminWillNotLiftAPauseAfterLaunch() public {
        vm.chainId(84532);
        _configure();
        launcher.launch(diamond, _d(address(0)), address(0), admin, ADMIN_KEY);
        vm.prank(admin);
        AdminFacet(diamond).pause();
        Launch.Outcome o = launcher.launch(diamond, _d(address(0)), address(0), admin, ADMIN_KEY);
        assertEq(uint8(o), uint8(Launch.Outcome.AlreadyLive));
        assertTrue(AdminFacet(diamond).paused());
        (address by,) = launcher.firstUnpause(diamond);
        assertEq(by, admin);
    }

    /// @dev Paused again before it ever went live: there is no record, so
    ///      the chain itself says it never launched and the admin unpauses
    ///      with no acknowledgement needed.
    function test_Testnet_PausedAgainBeforeLaunchStillLaunches() public {
        vm.chainId(84532);
        _configure();
        vm.prank(admin);
        AdminFacet(diamond).pause();
        Launch.Outcome o = launcher.launch(diamond, _d(address(0)), address(0), admin, ADMIN_KEY);
        assertEq(uint8(o), uint8(Launch.Outcome.Unpaused));
        assertFalse(AdminFacet(diamond).paused());
    }

    /// @dev The report is the launch's own decision: before the handover a
    ///      production deployment is not launchable, whatever the checks say.
    function test_Decide_ProductionBeforeHandoverIsNotLaunchable() public {
        vm.chainId(8453);
        _configure();
        Launch.Decision memory d =
            launcher.decide(diamond, _d(_registryWithLane()), address(new LaunchMockTimelock()), admin, true);
        assertEq(uint8(d.path), uint8(Launch.Path.Refuse));
        assertEq(d.reason, "Launch: the Timelock does not hold UNPAUSER_ROLE - run the handover and its gate first");
    }

    function test_Testnet_RefusesWithoutWeth() public {
        vm.chainId(84532);
        vm.startPrank(admin);
        ProfileFacet(diamond).setSanctionsOracle(address(new MockSanctionsList()));
        LibTestPriceGuard.setAddress(diamond, PriceGuardState.Kind.EthNumeraireFeed, address(new LaunchFeedStub()));
        _setPublishedSequencerFeed();
        _addAdapters();
        vm.stopPrank();
        vm.expectRevert(bytes("Launch: a readiness check is NOT MET - complete the deploy phase it names, then re-run"));
        launcher.launch(diamond, _d(address(0)), address(0), admin, ADMIN_KEY);
    }

    /// @dev The Diamond's own oracle reads a carried-over round as stale, so
    ///      the launch does too.
    function test_Testnet_RefusesACarriedRound() public {
        vm.chainId(84532);
        vm.startPrank(admin);
        ProfileFacet(diamond).setSanctionsOracle(address(new MockSanctionsList()));
        LibTestPriceGuard.setAddress(diamond, PriceGuardState.Kind.EthNumeraireFeed, address(new LaunchCarriedRoundFeed()));
        LibTestPriceGuard.setAddress(diamond, PriceGuardState.Kind.Weth, weth);
        _addAdapters();
        vm.stopPrank();
        vm.expectRevert(bytes("Launch: a readiness check is NOT MET - complete the deploy phase it names, then re-run"));
        launcher.launch(diamond, _d(address(0)), address(0), admin, ADMIN_KEY);
    }

    // ─── Round 5/6 (Codex #2686): the launch is the Diamond's own record ──

    /// @dev Every `pause()` counts as a transition, even on a paused Diamond.
    function _inflateEpoch(address pauser, uint256 n) internal {
        vm.startPrank(pauser);
        for (uint256 i; i < n; ++i) {
            AdminFacet(diamond).pause();
        }
        vm.stopPrank();
    }

    /// @dev However far a Pauser pushes the epoch after the launch, the
    ///      record still says launched: nothing is searched.
    function test_Production_InflatedEpochDoesNotHideALaunch() public {
        (VaipakamTimelock tl, address registry, uint64 epoch) = _scheduledLaunch();
        _execute(tl, registry, epoch);
        _inflateEpoch(_guardian(tl), 300);
        Launch.Decision memory d = launcher.decide(diamond, _d(registry), address(tl), admin, false);
        assertEq(uint8(d.path), uint8(Launch.Path.Launched));
        Launch.Outcome o = launcher.launch(diamond, _d(registry), address(tl), admin, 0);
        assertEq(uint8(o), uint8(Launch.Outcome.AlreadyLive));
        assertTrue(AdminFacet(diamond).paused(), "the incident pause stands");
    }

    /// @dev Inflated before it ever launched: still no record, so the run
    ///      proposes the launch at the epoch it reads, with no acknowledgement.
    function test_Production_InflatedEpochBeforeLaunchStillProposes() public {
        vm.chainId(8453);
        _configure();
        address registry = _registryWithLane();
        VaipakamTimelock tl = _realTimelock();
        _handOverUnpause(address(tl));
        _inflateEpoch(_guardian(tl), 300);
        Launch.Outcome o = launcher.launch(diamond, _d(registry), address(tl), admin, 0);
        assertEq(uint8(o), uint8(Launch.Outcome.TimelockProposalPrinted));
        assertTrue(AdminFacet(diamond).paused());
    }

    /// @dev A Timelock operation that only unpauses (Codex #2686 r9): the
    ///      Diamond's record names the Timelock but no launch gate, so no
    ///      readiness check vouched for it. Production refuses to call that a
    ///      launch, and the wrapper never records one.
    function test_Production_PlainTimelockUnpauseIsNotALaunch() public {
        (VaipakamTimelock tl, address registry,) = _scheduledLaunch();
        address[] memory targets = new address[](1);
        targets[0] = diamond;
        bytes[] memory payloads = new bytes[](1);
        payloads[0] = abi.encodeCall(AdminFacet.unpause, ());
        vm.prank(PROPOSER);
        tl.scheduleBatch(targets, new uint256[](1), payloads, bytes32(0), bytes32("plain"), 2 days);
        vm.warp(block.timestamp + 2 days);
        uint256 id = vm.getChainId();
        vm.expectRevert(IVaipakamErrors.NotLaunched.selector);
        tl.executeBatch(targets, new uint256[](1), payloads, bytes32(0), bytes32("plain"));
        // The same batch on a Diamond whose code let it through.
        vm.chainId(84532);
        tl.executeBatch(targets, new uint256[](1), payloads, bytes32(0), bytes32("plain"));
        vm.chainId(id);
        (address by,) = launcher.firstUnpause(diamond);
        assertEq(by, address(tl));
        assertEq(launcher.firstUnpauseGate(diamond), address(0), "a plain unpause names no gate");
        string memory refusal = string.concat(
            "Launch: the Diamond was first unpaused by the Timelock, but not through a launch gate ",
            "(AdminFacet.launch) - no readiness check vouched for it in that call; investigate before ",
            "anything records a launch"
        );
        Launch.Decision memory d = launcher.decide(diamond, _d(registry), address(tl), admin, false);
        assertEq(uint8(d.path), uint8(Launch.Path.Refuse));
        assertEq(d.reason, refusal);
        vm.expectRevert(bytes(refusal));
        launcher.checkLaunched(diamond, _d(registry), address(tl), admin);
    }

    function _pool(address registry) internal view returns (LaunchMockPool) {
        return LaunchMockPool(LaunchMockRegistry(registry).getPool(VPFI));
    }

    /// @dev A lane landed with its limiter disabled (the state a wiring run
    ///      leaves when the limits transaction failed): the gate refuses.
    function test_Gate_RefusesALaneWithADisabledLimiter() public {
        _configure();
        _handOverUnpause(address(new LaunchMockTimelock()));
        address registry = _registryWithLane();
        _pool(registry).setLimit(1, false, false, 50_000 ether, 6 ether);
        vm.expectRevert(
            abi.encodeWithSelector(
                LaunchGate.LaunchNotReady.selector,
                "CCIP lanes are exactly the declared set, rate-limited",
                "NOT MET",
                "a lane's OUTBOUND rate limit is disabled or outside the governor's bounds: run the ccip-wire phase's rate limits"
            )
        );
        LaunchGate(LaunchGateDeployment.predicted()).assertReady(diamond, _d(registry), _h());
    }

    /// @dev Enabled but with a capacity past the governor's ceiling: as good
    ///      as no cap, and refused the same way.
    function test_Gate_RefusesALimiterOutsideTheBounds() public {
        _configure();
        _handOverUnpause(address(new LaunchMockTimelock()));
        address registry = _registryWithLane();
        _pool(registry).setLimit(1, true, true, type(uint128).max, 6 ether);
        vm.expectRevert(
            abi.encodeWithSelector(
                LaunchGate.LaunchNotReady.selector,
                "CCIP lanes are exactly the declared set, rate-limited",
                "NOT MET",
                "a lane's INBOUND rate limit is disabled or outside the governor's bounds: run the ccip-wire phase's rate limits"
            )
        );
        LaunchGate(LaunchGateDeployment.predicted()).assertReady(diamond, _d(registry), _h());
    }

    /// @dev A limiter disabled during the delay: the launch reverts on
    ///      execution and the Diamond stays paused.
    function test_Production_LimiterDisabledDuringDelayRevertsTheLaunch() public {
        (VaipakamTimelock tl, address registry, uint64 epoch) = _scheduledLaunch();
        _pool(registry).setLimit(1, true, false, 0, 0);
        (address[] memory targets, uint256[] memory values, bytes[] memory payloads) =
            launcher.launchBatch(diamond, _d(registry), _h(), epoch);
        bytes32 salt = launcher.launchSalt(diamond);
        vm.expectRevert(
            abi.encodeWithSelector(
                LaunchGate.LaunchNotReady.selector,
                "CCIP lanes are exactly the declared set, rate-limited",
                "NOT MET",
                "a lane's INBOUND rate limit is disabled or outside the governor's bounds: run the ccip-wire phase's rate limits"
            )
        );
        tl.executeBatch(targets, values, payloads, bytes32(0), salt);
        assertTrue(AdminFacet(diamond).paused());
    }

    // ─── Round 7 (Codex #2686): checked against what the launch declares ──

    function _gate() internal view returns (LaunchGate) {
        return LaunchGate(LaunchGateDeployment.predicted());
    }

    function _throughGate() internal view returns (string memory) {
        return string.concat(" through launch gate ", vm.toString(LaunchGateDeployment.predicted()), " (this checkout's gate)");
    }

    function _lanes(uint64 a, uint64 b) internal pure returns (uint64[] memory l) {
        l = new uint64[](b == 0 ? 1 : 2);
        l[0] = a;
        if (b != 0) l[1] = b;
    }

    /// @dev Declared lanes `a` (and `b`), each with the peer the mock pool
    ///      reaches by default.
    function _decl(uint64 a, uint64 b) internal pure returns (LibLaunchReadiness.Lane[] memory l) {
        l = new LibLaunchReadiness.Lane[](b == 0 ? 1 : 2);
        l[0] = LibLaunchReadiness.Lane(a, address(0x9001), address(0x9002));
        if (b != 0) l[1] = LibLaunchReadiness.Lane(b, address(0x9001), address(0x9002));
    }

    /// @dev A destination of the declared topology was never wired: the
    ///      pool's one in-bounds lane does not make the launch ready.
    function test_Gate_RefusesAMissingDeclaredLane() public {
        _configure();
        _handOverUnpause(address(new LaunchMockTimelock()));
        LibLaunchReadiness.Declared memory d = _d(_registryWithLane());
        d.lanes = _decl(1, 2);
        vm.expectRevert(
            abi.encodeWithSelector(
                LaunchGate.LaunchNotReady.selector,
                "CCIP lanes are exactly the declared set, rate-limited",
                "NOT MET",
                "declared lane 2 is not on the registry's VPFI pool: run the ccip-wire phase for every chain in CCIP_LANE_CHAIN_IDS"
            )
        );
        _gate().assertReady(diamond, d, _h());
    }

    /// @dev A lane nobody declared is an unreviewed route: refused too.
    function test_Gate_RefusesAnUndeclaredLane() public {
        _configure();
        _handOverUnpause(address(new LaunchMockTimelock()));
        address registry = _registryWithLane();
        LibLaunchReadiness.Declared memory d = _d(registry);
        _pool(registry).setLanes(_lanes(1, 2));
        vm.expectRevert(
            abi.encodeWithSelector(
                LaunchGate.LaunchNotReady.selector,
                "CCIP lanes are exactly the declared set, rate-limited",
                "NOT MET",
                "the registry's VPFI pool carries lane 2, which is not declared: an undeclared lane is an unreviewed route"
            )
        );
        _gate().assertReady(diamond, d, _h());
    }

    /// @dev Duplicates in the declaration do not stand in for a missing lane.
    function test_Gate_DuplicateDeclaredLanesDoNotHideAMissingOne() public {
        _configure();
        _handOverUnpause(address(new LaunchMockTimelock()));
        address registry = _registryWithLane();
        _pool(registry).setLanes(_lanes(1, 2));
        LibLaunchReadiness.Declared memory d = _d(registry);
        d.lanes = _decl(1, 1);
        vm.expectRevert(
            abi.encodeWithSelector(
                LaunchGate.LaunchNotReady.selector,
                "CCIP lanes are exactly the declared set, rate-limited",
                "NOT MET",
                "the registry's VPFI pool carries lane 2, which is not declared: an undeclared lane is an unreviewed route"
            )
        );
        _gate().assertReady(diamond, d, _h());
    }

    /// @dev The registry routes VPFI through a pool other than the declared
    ///      one (the pool the handover gate checked): refused.
    function test_Gate_RefusesARegistryPoolOtherThanTheDeclaredOne() public {
        _configure();
        _handOverUnpause(address(new LaunchMockTimelock()));
        LibLaunchReadiness.Declared memory d = _d(_registryWithLane());
        d.vpfiPool = address(0xA11CE);
        vm.expectRevert(
            abi.encodeWithSelector(
                LaunchGate.LaunchNotReady.selector,
                "VPFI routes through the declared pool, governed by the Diamond's owner",
                "NOT MET",
                "the TokenAdminRegistry routes the Diamond's VPFI token through a pool other than the declared one (the pool the handover gate checked)"
            )
        );
        _gate().assertReady(diamond, d, _h());
    }

    /// @dev The oracle prices whatever is stored as WETH, so a price alone
    ///      proves nothing: a WETH other than the declared one is refused.
    function test_Gate_RefusesAWethOtherThanTheDeclaredOne() public {
        _configure();
        _handOverUnpause(address(new LaunchMockTimelock()));
        LibLaunchReadiness.Declared memory d = _d(_registryWithLane());
        d.weth = address(new LaunchWethStub());
        vm.expectRevert(
            abi.encodeWithSelector(
                LaunchGate.LaunchNotReady.selector,
                "WETH is the declared token and priced",
                "NOT MET",
                "the configured WETH is not the declared one"
            )
        );
        _gate().assertReady(diamond, d, _h());
    }

    /// @dev The declared WETH is the reviewed list's, never the guard's own:
    ///      a guard holding another token fails the row and the run names both.
    function test_DeclaredWeth_IsTheListedOneNotTheGuards() public {
        vm.chainId(84532);
        _configure();
        LibLaunchReadiness.Declared memory d = _d(address(0));
        address listed = launcher.declaredFromEnv().weth;
        assertEq(listed, 0x4200000000000000000000000000000000000006);
        assertTrue(listed != weth, "the fixture's guard holds another token");
        d.weth = listed;
        assertEq(
            launcher.wethDifference(diamond, listed),
            string.concat(
                "WETH configured in the price guard: ",
                vm.toString(weth),
                "; declared (network-gas.json wrappedEth): ",
                vm.toString(listed)
            )
        );
        vm.expectRevert(bytes("Launch: a readiness check is NOT MET - complete the deploy phase it names, then re-run"));
        launcher.launch(diamond, d, address(0), admin, ADMIN_KEY);

        // The listed token in the guard: nothing to name.
        vm.etch(listed, weth.code);
        vm.startPrank(admin);
        LibTestPriceGuard.setAddress(diamond, PriceGuardState.Kind.Weth, listed);
        vm.stopPrank();
        assertEq(launcher.wethDifference(diamond, listed), "");

        // A network without a row declares none, whatever its guard holds.
        vm.chainId(11155111);
        assertEq(launcher.declaredFromEnv().weth, address(0));
    }

    /// @dev An EOA stored as WETH still "prices" through the ETH feed; it is
    ///      refused as no 18-decimal token.
    function test_Testnet_RefusesAnEoaWeth() public {
        vm.chainId(84532);
        _configure();
        vm.startPrank(admin);
        LibTestPriceGuard.setAddress(diamond, PriceGuardState.Kind.Weth, address(0xE7E7));
        vm.stopPrank();
        LibLaunchReadiness.Declared memory d = _d(address(0));
        d.weth = address(0xE7E7);
        vm.expectRevert(bytes("Launch: a readiness check is NOT MET - complete the deploy phase it names, then re-run"));
        launcher.launch(diamond, d, address(0), admin, ADMIN_KEY);
    }

    /// @dev WETH re-pointed during the delay: the batch pins the reviewed
    ///      one, so the execution reverts and the Diamond stays paused.
    function test_Production_WethChangedDuringDelayRevertsTheLaunch() public {
        (VaipakamTimelock tl, address registry, uint64 epoch) = _scheduledLaunch();
        address other = address(new LaunchWethStub());
        vm.startPrank(PriceGuard(LibTestPriceGuard.guardOf(diamond)).owner());
        LibTestPriceGuard.setAddress(diamond, PriceGuardState.Kind.Weth, other);
        vm.stopPrank();
        (address[] memory targets, uint256[] memory values, bytes[] memory payloads) =
            launcher.launchBatch(diamond, _d(registry), _h(), epoch);
        bytes32 salt = launcher.launchSalt(diamond);
        vm.expectRevert(
            abi.encodeWithSelector(
                LaunchGate.LaunchNotReady.selector,
                "WETH is the declared token and priced",
                "NOT MET",
                "the configured WETH is not the declared one"
            )
        );
        tl.executeBatch(targets, values, payloads, bytes32(0), salt);
        assertTrue(AdminFacet(diamond).paused());
    }

    /// @dev #2747 — the configured Diamond's list names a quote besides
    ///      WETH, so the quote-route check is met.
    function test_WethQuoteRoute_MetWithAQuoteBesidesWeth() public {
        _configure();
        LibLaunchReadiness.Check[] memory c = _gate().checks(diamond, _d(address(0)));
        assertEq(c[6].label, "WETH has a liquidity-tier quote route");
        assertTrue(c[6].checkable && c[6].met);
        assertEq(
            c[6].detail,
            "the quote-asset list names an asset besides WETH that the Diamond prices, so WETH can be tiered (its tier still depends on that pool's depth)"
        );
    }

    /// @dev Codex #2890 r1 — a listed quote the Diamond cannot price is no
    ///      route: the tier search skips it before looking at any pool, so
    ///      WETH would still resolve to tier 0. NOT MET, and the gate refuses.
    function test_WethQuoteRoute_NotMetWhenTheQuoteIsUnpriced() public {
        _configure();
        _setUsdFeed(stableQuote, address(0));
        assertFalse(OracleFacet(diamond).isLiquidityQuoteUsable(stableQuote));
        LibLaunchReadiness.Check[] memory c = _gate().checks(diamond, _d(address(0)));
        assertTrue(c[6].checkable);
        assertFalse(c[6].met);
        assertEq(
            c[6].detail,
            "the quote-asset list names assets besides WETH, but the Diamond prices none of them now (no feed for it in the feed registry, a stale or distrusted round, or unreadable decimals), and the tier search skips a quote it cannot price, so WETH would resolve to liquidity tier 0: wire the quote's price feed in the configure phase"
        );
    }

    /// @dev Codex #2890 r1 — a quote whose decimals cannot be read cannot
    ///      value its leg either: the same rule the tier search applies.
    function test_WethQuoteRoute_NotMetWhenTheQuoteHasNoDecimals() public {
        _configure();
        assertTrue(OracleFacet(diamond).isLiquidityQuoteUsable(stableQuote));
        LaunchQuoteStub(stableQuote).breakDecimals();
        assertFalse(OracleFacet(diamond).isLiquidityQuoteUsable(stableQuote));
        LibLaunchReadiness.Check[] memory c = _gate().checks(diamond, _d(address(0)));
        assertTrue(c[6].checkable);
        assertFalse(c[6].met);
    }

    /// @dev A Diamond that cannot answer the quote-leg read is not checked,
    ///      never met.
    function test_WethQuoteRoute_NotCheckableWhenTheQuoteReadFails() public {
        address[] memory paa = new address[](2);
        paa[0] = weth;
        paa[1] = address(0x05DC);
        address stub = address(new LaunchPaaDiamondStub(weth, paa, true));
        LibLaunchReadiness.Check[] memory c = _gate().checks(stub, _d(address(0)));
        assertFalse(c[6].checkable);
        assertFalse(c[6].met);
        assertEq(c[6].detail, "isLiquidityQuoteUsable() unreadable");
    }

    /// @dev #2747 — an unconfigured list (empty, which the Diamond reports as
    ///      WETH alone) and an explicit WETH-only list both leave WETH with no
    ///      tier route: NOT MET, so a testnet launch refuses and the gate
    ///      refuses.
    function test_WethQuoteRoute_NotMetWithWethAlone() public {
        address[] memory onlyWeth = new address[](1);
        onlyWeth[0] = weth;
        address stub = address(new LaunchPaaDiamondStub(weth, onlyWeth, false));
        LibLaunchReadiness.Check[] memory c = _gate().checks(stub, _d(address(0)));
        assertTrue(c[6].checkable);
        assertFalse(c[6].met);
        assertEq(
            c[6].detail,
            "the quote-asset list names no asset besides WETH, so WETH would resolve to liquidity tier 0: run the configure phase with a stable quote (<CHAIN>_PAA_QUOTE_ASSETS)"
        );
        address[] memory none = new address[](0);
        stub = address(new LaunchPaaDiamondStub(weth, none, false));
        c = _gate().checks(stub, _d(address(0)));
        assertTrue(c[6].checkable);
        assertFalse(c[6].met);
    }

    /// @dev #2880 — the Diamond prices through the declared registry, which
    ///      files a quote under both keys the oracle asks it under: met, with
    ///      the feed count reported rather than required.
    function test_FeedRegistry_MetWhenDeclaredAndKeyed() public {
        _configure();
        LibLaunchReadiness.Check[] memory c = _gate().checks(diamond, _d(address(0)));
        assertEq(c[7].label, "the declared feed registry keys every price lookup");
        assertTrue(c[7].checkable && c[7].met);
        assertEq(
            c[7].detail,
            "the Diamond prices through the declared registry, which files a quote under both keys and holds 1 feed(s)"
        );
    }

    /// @dev #2880 — no registry configured: only WETH would be priced, so
    ///      NOT MET, and a testnet launch refuses. The guard refuses a zero
    ///      registry once one is set (#3272), so a guard built without one is
    ///      stood in for by its read.
    function test_FeedRegistry_NotMetWhenUnset() public {
        vm.chainId(84532);
        _configure();
        vm.mockCall(
            LibTestPriceGuard.guardOf(diamond), abi.encodeWithSignature("feedRegistry()"), abi.encode(address(0))
        );
        LibLaunchReadiness.Check[] memory c = _gate().checks(diamond, _d(address(0)));
        assertTrue(c[7].checkable);
        assertFalse(c[7].met);
        assertEq(c[7].detail, "no feed registry configured in the price guard (its FeedRegistry entry), so only WETH is priced: run the configure phase");
        vm.expectRevert(bytes("Launch: a readiness check is NOT MET - complete the deploy phase it names, then re-run"));
        launcher.launch(diamond, _d(address(0)), address(0), admin, ADMIN_KEY);
    }

    /// @dev #2880 — a registry other than the declared one is refused, and
    ///      one with nothing declared to compare against is not checkable.
    function test_FeedRegistry_OtherThanDeclaredRefused_UndeclaredNotChecked() public {
        _configure();
        LibLaunchReadiness.Declared memory d = _d(address(0));
        d.feedRegistry = address(new VaipakamFeedRegistry(admin, admin));
        LibLaunchReadiness.Check[] memory c = _gate().checks(diamond, d);
        assertTrue(c[7].checkable);
        assertFalse(c[7].met);
        assertEq(c[7].detail, "the configured feed registry is not the declared one");
        d.feedRegistry = address(0);
        c = _gate().checks(diamond, d);
        assertFalse(c[7].checkable);
        assertEq(c[7].detail, "no feed registry declared to compare the configured one against");
    }

    /// @dev #2880 — a key the registry files nothing under means every
    ///      lookup under it misses: the primary key and the ETH key are each
    ///      checked. Both keys are the price guard's fixed identity (#3272
    ///      part 2), so the guard's answer is mocked to stand for a guard
    ///      built with a key the registry does not know.
    function test_FeedRegistry_NotMetWhenAKeyIsUnregistered() public {
        _configure();
        address guard = address(PriceGuardConfig.guardOf(diamond));
        vm.mockCall(guard, abi.encodeWithSignature("ETH_DENOMINATOR()"), abi.encode(address(0xEEEE)));
        LibLaunchReadiness.Check[] memory c = _gate().checks(diamond, _d(address(0)));
        assertFalse(c[7].met);
        assertEq(c[7].detail, "the registry files no quote under the oracle's ETH key, so every asset/ETH lookup misses");
        vm.clearMockedCalls();
        vm.mockCall(guard, abi.encodeWithSignature("PAD_DENOMINATOR()"), abi.encode(address(0x0349)));
        c = _gate().checks(diamond, _d(address(0)));
        assertFalse(c[7].met);
        assertEq(
            c[7].detail,
            "the registry files no quote under the oracle's primary key (the predominant or numeraire denominator), so every primary lookup misses"
        );
    }

    /// @dev #2909 — off the canonical reward chain no lapse schedule is set
    ///      here (Base's rides the broadcast), so the requirement is met as
    ///      not applicable, and the detail names the role found.
    function test_LapseSchedule_DoesNotApplyOffCanonical() public {
        _configure();
        LibLaunchReadiness.Check[] memory c = _gate().checks(diamond, _d(address(0)));
        assertEq(c[8].label, "zeroed-day lapse schedule in force");
        assertTrue(c[8].checkable && c[8].met);
        assertEq(
            c[8].detail,
            "does not apply: the reward role is Unconfigured, and only the canonical reward chain sets a lapse schedule"
        );
    }

    /// @dev #2909 — a canonical chain with no schedule would finalize every
    ///      day under version 0 (never lapses, no dispatch cutoff), which a
    ///      later schedule cannot reach: NOT MET, and a testnet refuses.
    function test_LapseSchedule_NotMetOnCanonicalWithoutOne() public {
        vm.chainId(84532);
        _configure();
        vm.prank(admin);
        RewardReporterFacet(diamond).setIsCanonicalRewardChain(true);
        LibLaunchReadiness.Check[] memory c = _gate().checks(diamond, _d(address(0)));
        assertTrue(c[8].checkable);
        assertFalse(c[8].met);
        assertEq(
            c[8].detail,
            "no lapse schedule is set: every day finalized now would never lapse and carry no dispatch cutoff"
        );
        vm.expectRevert(bytes("Launch: a readiness check is NOT MET - complete the deploy phase it names, then re-run"));
        launcher.launch(diamond, _d(address(0)), address(0), admin, ADMIN_KEY);
    }

    /// @dev #2909 — with a schedule in force the canonical chain meets it,
    ///      and the detail states the version and both values.
    function test_LapseSchedule_MetOnCanonicalWithOne() public {
        _configure();
        vm.startPrank(admin);
        RewardReporterFacet(diamond).setIsCanonicalRewardChain(true);
        RewardCommitmentFacet(diamond).setLapseSchedule(7 days, 24 hours);
        vm.stopPrank();
        LibLaunchReadiness.Check[] memory c = _gate().checks(diamond, _d(address(0)));
        assertTrue(c[8].checkable && c[8].met);
        assertEq(
            c[8].detail,
            "version 1: days lapse 604800s after finalizing, compensation dispatch closes 86400s before"
        );
    }

    /// @dev #2920 — the issue's case: a Base Diamond whose reward configure
    ///      never ran reads Unconfigured, so the lapse check says it does not
    ///      apply. Against the declared Canonical role it is NOT MET, and a
    ///      testnet launch refuses.
    function test_RewardRole_NotMetWhenBaseIsUnconfigured() public {
        vm.chainId(84532);
        _configure();
        LibLaunchReadiness.Declared memory d = _d(address(0));
        d.rewardRole = LibLaunchReadiness.RewardRoleIntent.Canonical;
        LibLaunchReadiness.Check[] memory c = _gate().checks(diamond, d);
        assertEq(c[9].label, "the reward role is the one the launch declares");
        assertTrue(c[9].checkable);
        assertFalse(c[9].met);
        assertEq(
            c[9].detail,
            "the reward role is Unconfigured, but the launch declares Canonical: run the reward configure step (ConfigureRewardReporter)"
        );
        assertTrue(c[8].met, "the lapse check alone still reads as not applicable");
        vm.expectRevert(bytes("Launch: a readiness check is NOT MET - complete the deploy phase it names, then re-run"));
        launcher.launch(diamond, d, address(0), admin, ADMIN_KEY);
    }

    /// @dev #2920 — each declaration is met by its own role: Canonical by a
    ///      Base Diamond, Mirror by one pointed at Base, None by an
    ///      Unconfigured one.
    function test_RewardRole_MetForEachDeclaredRole() public {
        _configure();
        LibLaunchReadiness.Declared memory d = _d(address(0));
        LibLaunchReadiness.Check[] memory c = _gate().checks(diamond, d);
        assertTrue(c[9].checkable && c[9].met);
        assertEq(
            c[9].detail,
            "the Diamond runs no rewards (Unconfigured), as declared for a deployment with no reward messenger"
        );

        vm.prank(admin);
        RewardReporterFacet(diamond).setBaseChainId(84532);
        d.rewardRole = LibLaunchReadiness.RewardRoleIntent.Mirror;
        c = _gate().checks(diamond, d);
        assertTrue(c[9].checkable && c[9].met);
        assertEq(c[9].detail, "the Diamond is a reward mirror, as declared");

        vm.prank(admin);
        RewardReporterFacet(diamond).setIsCanonicalRewardChain(true);
        d.rewardRole = LibLaunchReadiness.RewardRoleIntent.Canonical;
        c = _gate().checks(diamond, d);
        assertTrue(c[9].checkable && c[9].met);
        assertEq(c[9].detail, "the Diamond is the canonical reward chain, as declared");
    }

    /// @dev #2920 — a role the declaration does not name is NOT MET: a
    ///      configured role where the launch declares no reward stack, the
    ///      wrong one of the two, and Detached, which no launch intends.
    function test_RewardRole_NotMetForAnotherRole() public {
        _configure();
        vm.prank(admin);
        RewardReporterFacet(diamond).setIsCanonicalRewardChain(true);
        LibLaunchReadiness.Declared memory d = _d(address(0));
        LibLaunchReadiness.Check[] memory c = _gate().checks(diamond, d);
        assertTrue(c[9].checkable);
        assertFalse(c[9].met);
        assertEq(
            c[9].detail,
            "the reward role is Canonical, but the launch declares no reward stack (the deployment records no reward messenger)"
        );

        d.rewardRole = LibLaunchReadiness.RewardRoleIntent.Mirror;
        c = _gate().checks(diamond, d);
        assertFalse(c[9].met);
        assertEq(
            c[9].detail,
            "the reward role is Canonical, but the launch declares Mirror: run the reward configure step (ConfigureRewardReporter)"
        );

        vm.prank(admin);
        RewardReporterFacet(diamond).setIsCanonicalRewardChain(false);
        d.rewardRole = LibLaunchReadiness.RewardRoleIntent.Canonical;
        c = _gate().checks(diamond, d);
        assertTrue(c[9].checkable);
        assertFalse(c[9].met);
        assertEq(
            c[9].detail,
            "the reward role is Detached, but the launch declares Canonical: run the reward configure step (ConfigureRewardReporter)"
        );
    }

    /// @dev #3717 — a mainnet launch refuses a zero risk-access wait; a
    ///      testnet may launch with none, and the detail states the figure.
    function test_RiskAccessWait_ZeroIsNotMetOnAMainnetOnly() public {
        _configure();
        vm.prank(admin);
        RiskAccessFacet(diamond).setRiskAccessUnlockCooldown(0); // on the local chain
        LibLaunchReadiness.Check[] memory c = _gate().checks(diamond, _d(address(0)));
        assertEq(c[12].label, "risk access wait set");
        assertTrue(c[12].checkable && c[12].met, "a testnet may run no wait");
        vm.chainId(8453);
        c = _gate().checks(diamond, _d(address(0)));
        assertTrue(c[12].checkable);
        assertFalse(c[12].met);
        assertEq(c[12].detail, "getRiskAccessUnlockCooldown() is 0 seconds: a raised access level would be usable at once on a mainnet");
        vm.prank(admin);
        RiskAccessFacet(diamond).setRiskAccessUnlockCooldown(48 hours);
        c = _gate().checks(diamond, _d(address(0)));
        assertTrue(c[12].met);
        assertEq(c[12].detail, "getRiskAccessUnlockCooldown() is 172800 seconds");
    }

    /// @dev #3979 — a Diamond that routes any selector of the identity or
    ///      country-pair surface is not met, and the detail names it.
    function test_IdentitySurface_RoutedSelectorIsNotMet() public {
        _configure();
        LibLaunchReadiness.Check[] memory c = _gate().checks(diamond, _d(address(0)));
        assertEq(c[21].label, "no identity or country-pair surface routed");
        assertTrue(c[21].checkable && c[21].met, "the build routes none of them");

        bytes4[] memory surface = LibRetiredSelectors.identitySurface();
        address host = address(new LaunchExtraFacet());
        for (uint256 i; i < surface.length; ++i) {
            for (uint256 j; j < i; ++j) assertTrue(surface[i] != surface[j], "listed once");
            uint256 snap = vm.snapshotState();
            IDiamondCut.FacetCut[] memory cut = new IDiamondCut.FacetCut[](1);
            bytes4[] memory sel = new bytes4[](1);
            sel[0] = surface[i];
            cut[0] = IDiamondCut.FacetCut(host, IDiamondCut.FacetCutAction.Add, sel);
            vm.prank(admin);
            IDiamondCut(diamond).diamondCut(cut, address(0), "");

            c = _gate().checks(diamond, _d(address(0)));
            assertTrue(c[21].checkable);
            assertFalse(c[21].met);
            assertEq(
                c[21].detail,
                string.concat(
                    "selector ",
                    Strings.toHexString(uint256(uint32(surface[i])), 4),
                    " is routed: an identity or country-pair entry this build does not carry"
                )
            );
            vm.revertToState(snap);
        }
    }

    /// @dev #3266 — the setter allows a mainnet wait down to one hour, but a
    ///      launch refuses anything under 48 hours, and names the figure.
    function test_RiskAccessWait_UnderTheLaunchFloorIsNotMet() public {
        _configure();
        vm.chainId(8453);
        vm.prank(admin);
        RiskAccessFacet(diamond).setRiskAccessUnlockCooldown(48 hours - 1);
        LibLaunchReadiness.Check[] memory c = _gate().checks(diamond, _d(address(0)));
        assertTrue(c[12].checkable);
        assertFalse(c[12].met);
        assertEq(
            c[12].detail, "getRiskAccessUnlockCooldown() is 172799 seconds: a mainnet launches with at least 172800 seconds"
        );
    }

    /// @dev #3360 part B — a Diamond that runs no reward days (Unconfigured,
    ///      Detached) is outside the check, and the detail names the role.
    function test_RewardCapArmed_DoesNotApplyWithoutRewardDays() public {
        _configure();
        LibLaunchReadiness.Check[] memory c = _gate().checks(diamond, _d(address(0)));
        assertEq(c[11].label, "the fee-linked reward cap is armed before any loan");
        assertTrue(c[11].checkable && c[11].met);
        assertEq(c[11].detail, "does not apply: the reward role is Unconfigured, which runs no reward days");
    }

    /// @dev #3360 part B — a mirror's loans carry the cap too, so a mirror
    ///      that has not yet adopted D* from Base's broadcast is NOT MET, with
    ///      a mirror-specific instruction, and a testnet launch refuses.
    function test_RewardCapArmed_NotMetOnAMirrorBeforeBaseArmsIt() public {
        vm.chainId(421614);
        _configure();
        vm.prank(admin);
        RewardReporterFacet(diamond).setBaseChainId(84532);
        LibLaunchReadiness.Check[] memory c = _gate().checks(diamond, _d(address(0)));
        assertTrue(c[11].checkable);
        assertFalse(c[11].met);
        assertEq(
            c[11].detail,
            "this mirror has not received the reward cap's first armed day: arm it on Base (setGovernorCommitArmedFromDay) and launch after Base's next broadcast lands here"
        );
        LibLaunchReadiness.Declared memory d = _d(address(0));
        d.rewardRole = LibLaunchReadiness.RewardRoleIntent.Mirror;
        vm.expectRevert(bytes("Launch: a readiness check is NOT MET - complete the deploy phase it names, then re-run"));
        launcher.launch(diamond, d, address(0), admin, ADMIN_KEY);
    }

    /// @dev #3360 part B — a mirror holding D* (as adopted from Base's
    ///      broadcast) follows the same day rule as Base: NOT MET before D*,
    ///      met on it. D* is written here the only way a test can reach it
    ///      without a broadcast: armed while canonical, then the role moved
    ///      to mirror, which keeps the stored day.
    function test_RewardCapArmed_MirrorWaitsForTheFirstArmedDay() public {
        _configure();
        vm.startPrank(admin);
        RewardReporterFacet(diamond).setIsCanonicalRewardChain(true);
        InteractionRewardsFacet(diamond).setInteractionLaunchTimestamp(block.timestamp);
        RewardAggregatorFacet(diamond).setGovernorCommitArmedFromDay(2);
        RewardReporterFacet(diamond).setIsCanonicalRewardChain(false);
        RewardReporterFacet(diamond).setBaseChainId(84532);
        vm.stopPrank();
        assertEq(RewardReporterFacet(diamond).getRewardRole(), 1, "the Diamond is a mirror");

        LibLaunchReadiness.Check[] memory c = _gate().checks(diamond, _d(address(0)));
        assertTrue(c[11].checkable);
        assertFalse(c[11].met);
        assertEq(
            c[11].detail,
            "today is reward day 0, before the cap's first armed day 2: a loan opened now would earn under the legacy per-ETH cap; launch on that day or later"
        );

        vm.warp(block.timestamp + 2 days);
        c = _gate().checks(diamond, _d(address(0)));
        assertTrue(c[11].checkable && c[11].met);
    }

    /// @dev #3360 — a canonical chain launched with D* unset would run every
    ///      reward day under the legacy per-ETH cap, which self-loans can
    ///      profit from: NOT MET, and a testnet launch refuses.
    function test_RewardCapArmed_NotMetOnCanonicalWhenUnarmed() public {
        vm.chainId(84532);
        _configure();
        vm.prank(admin);
        RewardReporterFacet(diamond).setIsCanonicalRewardChain(true);
        LibLaunchReadiness.Check[] memory c = _gate().checks(diamond, _d(address(0)));
        assertTrue(c[11].checkable);
        assertFalse(c[11].met);
        assertEq(
            c[11].detail,
            "the reward cap is not armed (setGovernorCommitArmedFromDay): every reward day would run the legacy per-ETH cap, which self-loans can profit from"
        );
        vm.expectRevert(bytes("Launch: a readiness check is NOT MET - complete the deploy phase it names, then re-run"));
        launcher.launch(diamond, _d(address(0)), address(0), admin, ADMIN_KEY);
    }

    /// @dev #3360 — armed, but the launch would land before the first armed
    ///      day, so the days in between run the legacy cap: NOT MET until that
    ///      day arrives, then met.
    function test_RewardCapArmed_WaitsForTheFirstArmedDay() public {
        _configure();
        vm.startPrank(admin);
        RewardReporterFacet(diamond).setIsCanonicalRewardChain(true);
        InteractionRewardsFacet(diamond).setInteractionLaunchTimestamp(block.timestamp);
        RewardAggregatorFacet(diamond).setGovernorCommitArmedFromDay(2);
        vm.stopPrank();

        LibLaunchReadiness.Check[] memory c = _gate().checks(diamond, _d(address(0)));
        assertTrue(c[11].checkable);
        assertFalse(c[11].met);
        assertEq(
            c[11].detail,
            "today is reward day 0, before the cap's first armed day 2: a loan opened now would earn under the legacy per-ETH cap; launch on that day or later"
        );

        vm.warp(block.timestamp + 2 days);
        c = _gate().checks(diamond, _d(address(0)));
        assertTrue(c[11].checkable && c[11].met);
        assertEq(
            c[11].detail,
            "armed from reward day 2 and today is day 2, so every reward day a loan can reach is capped"
        );
    }

    /// @dev #3360 — D* set while the reward clock has not started: the first
    ///      armed day cannot have begun, so NOT MET.
    function test_RewardCapArmed_NotMetBeforeTheClockStarts() public {
        _configure();
        vm.startPrank(admin);
        RewardReporterFacet(diamond).setIsCanonicalRewardChain(true);
        RewardAggregatorFacet(diamond).setGovernorCommitArmedFromDay(1);
        vm.stopPrank();
        LibLaunchReadiness.Check[] memory c = _gate().checks(diamond, _d(address(0)));
        assertTrue(c[11].checkable);
        assertFalse(c[11].met);
        assertEq(
            c[11].detail,
            "the reward cap is armed from reward day 1, but the reward clock has not started (setInteractionLaunchTimestamp), so that day cannot have begun"
        );
    }

    /// @dev #2920 — nothing declared is never read as met: NOT CHECKED,
    ///      naming the role found, and a production launch refuses it.
    function test_RewardRole_UndeclaredIsNotChecked() public {
        _configure();
        LibLaunchReadiness.Declared memory d = _d(address(0));
        d.rewardRole = LibLaunchReadiness.RewardRoleIntent.Undeclared;
        LibLaunchReadiness.Check[] memory c = _gate().checks(diamond, d);
        assertFalse(c[9].checkable);
        assertFalse(c[9].met);
        assertEq(c[9].detail, "no reward role declared to compare the Diamond's (Unconfigured) against");
        assertFalse(LibLaunchReadiness.allMet(c));
    }

    /// @dev `--skip-vpfi`: no VPFI token and none declared. Both CCIP checks
    ///      are met as not applicable, so the testnet launches.
    function test_Testnet_NoVpfiDeploymentLaunches() public {
        vm.chainId(84532);
        vm.startPrank(admin);
        ProfileFacet(diamond).setSanctionsOracle(address(new MockSanctionsList()));
        LibTestPriceGuard.setAddress(diamond, PriceGuardState.Kind.EthNumeraireFeed, address(new LaunchFeedStub()));
        _setPublishedSequencerFeed();
        _addAdapters();
        LibTestPriceGuard.setAddress(diamond, PriceGuardState.Kind.Weth, weth);
        vm.stopPrank();
        LibLaunchReadiness.Check[] memory c = _gate().checks(diamond, _d(address(0)));
        assertTrue(LibLaunchReadiness.allMet(c), "every check met, the CCIP two as not applicable");
        assertEq(
            c[5].detail,
            "not applicable: the Diamond records no VPFI token and the launch declares no VPFI pool or lane, so this deployment carries no cross-chain VPFI"
        );
        Launch.Outcome o = launcher.launch(diamond, _d(address(0)), address(0), admin, ADMIN_KEY);
        assertEq(uint8(o), uint8(Launch.Outcome.Unpaused));
    }

    /// @dev A Diamond with a VPFI token but no lane set declared: the lane
    ///      check cannot say whether every destination is wired. A testnet
    ///      reports it and launches; a production chain refuses.
    function test_UndeclaredLanes_NotCheckedOnTestnet_RefusedOnProduction() public {
        _configure();
        LibLaunchReadiness.Declared memory d = _d(_registryWithLane());
        d.lanes = new LibLaunchReadiness.Lane[](0);
        LibLaunchReadiness.Check[] memory c = _gate().checks(diamond, d);
        assertFalse(c[5].checkable);
        assertEq(c[5].detail, "no lane set declared (CCIP_LANE_CHAIN_IDS), so whether every destination is wired is unknown");

        vm.chainId(8453);
        address timelock = address(new LaunchMockTimelock());
        _handOverUnpause(timelock);
        vm.expectRevert(
            bytes(
                "Launch: a production Diamond is unpaused only when every readiness check is met (NOT MET and NOT CHECKED both refuse)"
            )
        );
        launcher.launch(diamond, d, timelock, admin, 0);
    }

    function test_Testnet_UndeclaredLanesStillLaunch() public {
        vm.chainId(84532);
        _configure();
        LibLaunchReadiness.Declared memory d = _d(_registryWithLane());
        d.lanes = new LibLaunchReadiness.Lane[](0);
        Launch.Outcome o = launcher.launch(diamond, d, address(0), admin, ADMIN_KEY);
        assertEq(uint8(o), uint8(Launch.Outcome.Unpaused));
    }

    // ─── Round 8 (Codex #2686): the route's authorities at execution ────

    function _expectRouteRefused(string memory detail) internal {
        vm.expectRevert(
            abi.encodeWithSelector(
                LaunchGate.LaunchNotReady.selector,
                "VPFI routes through the declared pool, governed by the Diamond's owner",
                "NOT MET",
                detail
            )
        );
    }

    /// @dev The pool's rate-limit admin is re-pointed during the delay:
    ///      its in-bounds limits could then be lifted at once, so the launch
    ///      reverts and the Diamond stays paused.
    function test_Production_RateAdminRepointedDuringDelayRevertsTheLaunch() public {
        (VaipakamTimelock tl, address registry, uint64 epoch) = _scheduledLaunch();
        _pool(registry).setRateLimitAdmin(address(0xBAD));
        (address[] memory targets, uint256[] memory values, bytes[] memory payloads) =
            launcher.launchBatch(diamond, _d(registry), _h(), epoch);
        bytes32 salt = launcher.launchSalt(diamond);
        _expectRouteRefused(
            "the VPFI pool's rate-limit admin is not the declared rate governor, so its limits could be changed outside the governor's bounds"
        );
        tl.executeBatch(targets, values, payloads, bytes32(0), salt);
        assertTrue(AdminFacet(diamond).paused());
    }

    function test_Gate_RefusesAPoolOwnedByAnotherAccount() public {
        _configure();
        _handOverUnpause(address(new LaunchMockTimelock()));
        address registry = _registryWithLane();
        _pool(registry).setOwner(address(0xBAD));
        _expectRouteRefused("the VPFI pool's owner is not the Diamond's owner");
        _gate().assertReady(diamond, _d(registry), _h());
    }

    function test_Gate_RefusesAPendingRegistryAdministratorTransfer() public {
        _configure();
        _handOverUnpause(address(new LaunchMockTimelock()));
        address registry = _registryWithLane();
        LaunchMockRegistry(registry).setPendingAdministrator(address(0xBAD));
        _expectRouteRefused("the registry's VPFI administrator is not the Diamond's owner, or a transfer of it is pending");
        _gate().assertReady(diamond, _d(registry), _h());
    }

    function test_Gate_RefusesAGovernorWithAPendingOwner() public {
        _configure();
        _handOverUnpause(address(new LaunchMockTimelock()));
        address registry = _registryWithLane();
        LaunchMockGovernor(wiredGovernor[registry]).setPendingOwner(address(0xBAD));
        _expectRouteRefused(
            "the rate governor is not owned by the Diamond's owner, has an ownership transfer pending, or administers another pool"
        );
        _gate().assertReady(diamond, _d(registry), _h());
    }

    // ─── Round 9 (Codex #2686): the gated launch and the role epoch ─────

    /// @dev A role granted to a fresh account during the delay (here by a
    ///      governance call the Timelock executes): the holders the handover
    ///      gate proved no longer hold, so the launch reverts.
    function test_Production_RoleGrantedDuringDelayRevertsTheLaunch() public {
        (VaipakamTimelock tl, address registry, uint64 epoch) = _scheduledLaunch();
        vm.prank(address(tl));
        AccessControlFacet(diamond).grantRole(LibAccessControl.RISK_ADMIN_ROLE, address(0xE0A));
        (address[] memory targets, uint256[] memory values, bytes[] memory payloads) =
            launcher.launchBatch(diamond, _d(registry), _h(), epoch);
        bytes32 salt = launcher.launchSalt(diamond);
        vm.expectRevert(abi.encodeWithSelector(LaunchGate.RoleEpochMoved.selector, provenEpoch, provenEpoch + 1));
        tl.executeBatch(targets, values, payloads, bytes32(0), salt);
        assertTrue(AdminFacet(diamond).paused());
    }

    /// @dev Executed: the Diamond's record names the gate it went through,
    ///      and the evidence line says it is this checkout's.
    function test_Production_LaunchRecordsTheGate() public {
        (VaipakamTimelock tl, address registry, uint64 epoch) = _scheduledLaunch();
        _execute(tl, registry, epoch);
        assertEq(launcher.firstUnpauseGate(diamond), LaunchGateDeployment.predicted());
        assertEq(
            launcher.checkLaunched(diamond, _d(registry), address(tl), admin),
            string.concat("first unpaused by ", vm.toString(address(tl)), _throughGate(), ", and unpaused now")
        );
    }

    function test_Production_RefusesWithoutAHandoverProof() public {
        vm.chainId(8453);
        _configure();
        address timelock = address(new LaunchMockTimelock());
        _handOverUnpause(timelock);
        Launch unproven = new Launch();
        address registry = _registryWithLane();
        vm.expectRevert(
            bytes(
                "Launch: no role epoch from the handover gate (HANDOVER_ROLE_EPOCH) - run the handover-gate phase first; the deploy wrapper passes the epoch it proved"
            )
        );
        unproven.launch(diamond, _d(registry), timelock, admin, 0);
    }

    function test_Production_RefusesRolesChangedSinceTheProof() public {
        vm.chainId(8453);
        _configure();
        address timelock = address(new LaunchMockTimelock());
        _handOverUnpause(timelock);
        address registry = _registryWithLane();
        vm.prank(timelock);
        AccessControlFacet(diamond).grantRole(LibAccessControl.KEEPER_ROLE, address(0xC0FFEE));
        vm.expectRevert(
            bytes(
                string.concat(
                    "Launch: the Diamond's roles changed after the handover gate proved them (role epoch ",
                    vm.toString(uint256(provenEpoch)),
                    " proven, ",
                    vm.toString(uint256(provenEpoch) + 1),
                    " now) - re-run the handover-gate phase, then launch"
                )
            )
        );
        launcher.launch(diamond, _d(registry), timelock, admin, 0);
    }

    function test_Production_RefusesWhileTheOwnerIsNotTheTimelock() public {
        vm.chainId(8453);
        _configure();
        address timelock = address(new LaunchMockTimelock());
        _handOverUnpause(timelock);
        address registry = _registryWithLane();
        address elsewhere = address(new LaunchMockTimelock());
        vm.prank(timelock);
        AccessControlFacet(diamond).grantRole(bytes32(0), elsewhere);
        vm.prank(timelock);
        OwnershipFacet(diamond).transferOwnership(elsewhere);
        vm.expectRevert(bytes("Launch: the Diamond's owner is not the Timelock - the handover is not complete"));
        launcher.launch(diamond, _d(registry), timelock, admin, 0);
    }

    /// @dev A testnet rehearsal without the handover gate's output: the
    ///      proposal binds the live epoch and says it was not proven.
    function test_Testnet_ProposalWithoutAProofBindsTheLiveEpoch() public {
        vm.chainId(84532);
        _configure();
        address timelock = address(new LaunchMockTimelock());
        _handOverUnpause(timelock);
        Launch unproven = new Launch();
        Launch.Decision memory d = unproven.decide(diamond, _d(_registryWithLane()), timelock, admin, false);
        assertEq(uint8(d.path), uint8(Launch.Path.TimelockProposal));
        assertFalse(d.roleEpochProven);
        assertEq(d.handover.roleEpoch, AccessControlFacet(diamond).roleEpoch());
        assertEq(d.handover.owner, timelock);
        assertEq(d.handover.deployKey, admin);
    }

    function test_Gate_RefusesAMovedOwner() public {
        _configure();
        address timelock = address(new LaunchMockTimelock());
        _handOverUnpause(timelock);
        address registry = _registryWithLane();
        ILaunchGate.Handover memory h = _h();
        h.owner = address(0xBEEF);
        vm.expectRevert(abi.encodeWithSelector(LaunchGate.OwnerMoved.selector, address(0xBEEF), timelock));
        _gate().assertReady(diamond, _d(registry), h);
    }

    /// @dev The Diamond accepts only `assertReady` for itself: a gate call
    ///      naming another Diamond, or another function, vouches for nothing.
    function test_DiamondLaunch_RefusesAGateCallNotForItself() public {
        _configure();
        address timelock = address(new LaunchMockTimelock());
        _handOverUnpause(timelock);
        LibLaunchReadiness.Declared memory d = _d(_registryWithLane());
        address gate = LaunchGateDeployment.predicted();
        bytes memory forAnother = abi.encodeCall(ILaunchGate.assertReady, (address(0xD1A), d, _h()));
        bytes memory notAssert = abi.encodeCall(LaunchGate.checks, (diamond, d));
        uint64 epoch = _epoch();
        vm.startPrank(timelock);
        vm.expectRevert(IVaipakamErrors.LaunchGateCallInvalid.selector);
        AdminFacet(diamond).launch(epoch, gate, forAnother);
        vm.expectRevert(IVaipakamErrors.LaunchGateCallInvalid.selector);
        AdminFacet(diamond).launch(epoch, gate, notAssert);
        vm.expectRevert(IVaipakamErrors.LaunchGateCallInvalid.selector);
        AdminFacet(diamond).launch(epoch, gate, hex"1234");
        vm.stopPrank();
        assertTrue(AdminFacet(diamond).paused());
    }

    /// @dev A gate address with no code is refused, not read as "returned".
    function test_DiamondLaunch_RefusesAGateWithoutCode() public {
        _configure();
        address timelock = address(new LaunchMockTimelock());
        _handOverUnpause(timelock);
        bytes memory call_ = abi.encodeCall(ILaunchGate.assertReady, (diamond, _d(_registryWithLane()), _h()));
        uint64 epoch = _epoch();
        vm.prank(timelock);
        vm.expectRevert();
        AdminFacet(diamond).launch(epoch, address(0xC0DE), call_);
        assertTrue(AdminFacet(diamond).paused());
    }

    /// @dev A launch is the first unpause only: once live, lifting a pause
    ///      is incident response and `launch` refuses.
    function test_DiamondLaunch_RefusesOnceLive() public {
        (VaipakamTimelock tl, address registry, uint64 epoch) = _scheduledLaunch();
        _execute(tl, registry, epoch);
        vm.prank(GUARDIAN);
        AdminFacet(diamond).pause();
        bytes memory call_ = abi.encodeCall(ILaunchGate.assertReady, (diamond, _d(registry), _h()));
        uint64 now_ = _epoch();
        address gate = LaunchGateDeployment.predicted();
        vm.prank(address(tl));
        vm.expectRevert(IVaipakamErrors.AlreadyLaunched.selector);
        AdminFacet(diamond).launch(now_, gate, call_);
    }

    /// @dev The role epoch counts every change to the role table and
    ///      nothing else: a grant to a holder already holding it is no change.
    function test_RoleEpoch_CountsEveryRoleTableChange() public {
        uint64 e0 = AccessControlFacet(diamond).roleEpoch();
        address who = address(0xA0A0);
        vm.startPrank(admin);
        AccessControlFacet(diamond).grantRole(LibAccessControl.KEEPER_ROLE, who);
        assertEq(AccessControlFacet(diamond).roleEpoch(), e0 + 1, "grant");
        AccessControlFacet(diamond).grantRole(LibAccessControl.KEEPER_ROLE, who);
        assertEq(AccessControlFacet(diamond).roleEpoch(), e0 + 1, "a repeated grant changes nothing");
        AccessControlFacet(diamond).revokeRole(LibAccessControl.KEEPER_ROLE, who);
        assertEq(AccessControlFacet(diamond).roleEpoch(), e0 + 2, "revoke");
        AccessControlFacet(diamond).grantRole(LibAccessControl.KEEPER_ROLE, who);
        vm.stopPrank();
        vm.prank(who);
        AccessControlFacet(diamond).renounceRole(LibAccessControl.KEEPER_ROLE, who);
        assertEq(AccessControlFacet(diamond).roleEpoch(), e0 + 4, "renounce");
    }

    // ─── Round 10 (Codex #2686): only this checkout's gate vouches ───────

    /// @dev The Timelock launches through a contract whose fallback answers
    ///      `assertReady` without reading anything: the Diamond goes live and
    ///      records that gate, but production refuses to call it a launch.
    function test_Production_RefusesALaunchThroughAForeignGate() public {
        vm.chainId(8453);
        _configure();
        address timelock = address(new LaunchMockTimelock());
        _handOverUnpause(timelock);
        address registry = _registryWithLane();
        address foreign = address(new LaunchPermissiveGate());
        bytes memory call_ = abi.encodeCall(ILaunchGate.assertReady, (diamond, _d(registry), _h()));
        uint64 epoch = _epoch();
        vm.prank(timelock);
        AdminFacet(diamond).launch(epoch, foreign, call_);
        assertEq(launcher.firstUnpauseGate(diamond), foreign);
        string memory refusal = string.concat(
            "Launch: the Diamond was first unpaused through ",
            vm.toString(foreign),
            ", which is not this checkout's launch gate (",
            vm.toString(LaunchGateDeployment.predicted()),
            ") - what it checked is unknown to this run; verify its code, or re-run from the checkout that built it"
        );
        Launch.Decision memory d = launcher.decide(diamond, _d(registry), timelock, admin, false);
        assertEq(uint8(d.path), uint8(Launch.Path.Refuse));
        assertEq(d.reason, refusal);
        vm.expectRevert(bytes(refusal));
        launcher.checkLaunched(diamond, _d(registry), timelock, admin);
    }

    /// @dev A testnet admin unpause outside the launch step, then a pause,
    ///      on an unready Diamond: whether it was ready when it went live is
    ///      unknown, so it is not recorded as launched while paused either.
    function test_Testnet_RefusesAnUnreadyDiamondUnpausedOutOfBandThenPaused() public {
        vm.chainId(84532);
        vm.startPrank(admin);
        AdminFacet(diamond).unpause();
        AdminFacet(diamond).pause();
        vm.stopPrank();
        string memory refusal =
            "Launch: the Diamond was first unpaused outside a launch gate and a readiness check is NOT MET now - whether it was ready when it went live is unknown, so it is not recorded as launched; complete the phase named above, then re-run";
        Launch.Decision memory d = launcher.decide(diamond, _d(address(0)), address(0), admin, true);
        assertEq(uint8(d.path), uint8(Launch.Path.Refuse));
        assertEq(d.reason, refusal);
        vm.expectRevert(bytes(refusal));
        launcher.launch(diamond, _d(address(0)), address(0), admin, ADMIN_KEY);
        assertTrue(AdminFacet(diamond).paused(), "a refused record lifts no pause");
    }

    /// @dev Launched through this checkout's gate, then a requirement stops
    ///      holding: the launch stays recorded, and the verdict says which
    ///      check is NOT MET now instead of hiding it.
    function test_Production_LaunchedDiamondReportsADegradedCheck() public {
        (VaipakamTimelock tl, address registry, uint64 epoch) = _scheduledLaunch();
        _execute(tl, registry, epoch);
        _pool(registry).setLimit(1, true, false, 0, 0);
        Launch.Decision memory d = launcher.decide(diamond, _d(registry), address(tl), admin, false);
        assertEq(uint8(d.path), uint8(Launch.Path.Launched));
        assertGt(d.checks.length, 0, "the checks are read after launch");
        assertFalse(LibLaunchReadiness.noneUnmet(d.checks));
        assertEq(
            launcher.checkLaunched(diamond, _d(registry), address(tl), admin),
            string.concat(
                "first unpaused by ",
                vm.toString(address(tl)),
                _throughGate(),
                ", and unpaused now; a readiness check is NOT MET now (listed above) - restore it through governance"
            )
        );
    }

    // ─── Round 11 (Codex #2686): the code and the lanes' peers ──────────

    /// @dev Schedules and executes `payload` on `target` through the real
    ///      Timelock, after its delay: a governance action like any other.
    function _governs(VaipakamTimelock tl, address target, bytes memory payload, bytes32 salt) internal {
        vm.prank(PROPOSER);
        tl.schedule(target, 0, payload, bytes32(0), salt, 2 days);
        vm.warp(block.timestamp + 2 days);
        tl.execute(target, 0, payload, bytes32(0), salt);
    }

    /// @dev A `diamondCut` the Timelock executes during the delay: the
    ///      launch would run against code its proposal never saw, so it
    ///      reverts and the Diamond stays paused.
    function test_Production_DiamondCutDuringDelayRevertsTheLaunch() public {
        (VaipakamTimelock tl, address registry, uint64 epoch) = _scheduledLaunch();
        IDiamondCut.FacetCut[] memory cut = new IDiamondCut.FacetCut[](1);
        bytes4[] memory sel = new bytes4[](1);
        sel[0] = LaunchExtraFacet.launchTestExtra.selector;
        cut[0] = IDiamondCut.FacetCut(address(new LaunchExtraFacet()), IDiamondCut.FacetCutAction.Add, sel);
        _governs(tl, diamond, abi.encodeCall(IDiamondCut.diamondCut, (cut, address(0), "")), bytes32("cut"));
        (address[] memory targets, uint256[] memory values, bytes[] memory payloads) =
            launcher.launchBatch(diamond, _d(registry), _h(), epoch);
        bytes32 salt = launcher.launchSalt(diamond);
        vm.expectRevert(abi.encodeWithSelector(LaunchGate.TimelockActedDuringDelay.selector, 0, 1));
        tl.executeBatch(targets, values, payloads, bytes32(0), salt);
        assertTrue(AdminFacet(diamond).paused());
    }

    /// @dev Even a call that changes nothing the checks read (the Timelock
    ///      re-setting its own delay) makes the launch revert: the binding is
    ///      to governance having done NOTHING since the proposal, because
    ///      not every governance effect can be read back (a CCIP pool's
    ///      pending owner, an upgraded governor's code).
    function test_Production_AnyTimelockCallDuringDelayRevertsTheLaunch() public {
        (VaipakamTimelock tl, address registry, uint64 epoch) = _scheduledLaunch();
        _governs(tl, address(tl), abi.encodeCall(tl.updateDelay, (2 days)), bytes32("delay"));
        (address[] memory targets, uint256[] memory values, bytes[] memory payloads) =
            launcher.launchBatch(diamond, _d(registry), _h(), epoch);
        bytes32 salt = launcher.launchSalt(diamond);
        vm.expectRevert(abi.encodeWithSelector(LaunchGate.TimelockActedDuringDelay.selector, 0, 1));
        tl.executeBatch(targets, values, payloads, bytes32(0), salt);
        assertTrue(AdminFacet(diamond).paused());
    }

    /// @dev A Timelock call executed AFTER the handover gate's proof and
    ///      before the proposal is one the gate never saw (Codex #2686 r14:
    ///      a queued pool `transferOwnership`, whose pending owner its event
    ///      scan would have refused). The proposal binds the count the gate
    ///      PROVED, so it refuses instead of snapshotting the moved count.
    function test_Production_ProposalRefusesATimelockCallAfterTheProof() public {
        vm.chainId(8453);
        _configure();
        address registry = _registryWithLane();
        VaipakamTimelock tl = _realTimelock();
        _handOverUnpause(address(tl));
        _governs(tl, address(tl), abi.encodeCall(tl.updateDelay, (2 days)), bytes32("delay"));
        assertEq(tl.executedCalls(), 1);
        Launch.Decision memory d = launcher.decide(diamond, _d(registry), address(tl), admin, false);
        assertEq(uint8(d.path), uint8(Launch.Path.Refuse));
        assertEq(
            d.reason,
            "Launch: the Timelock executed a call after the handover gate proved the topology (0 calls proven, 1 now) - re-run the handover-gate phase, then launch"
        );
    }

    /// @dev Once the handover gate has run again, the proposal binds the
    ///      count it proved, and the launch it prints executes.
    function test_Production_ProposalBindsTheProvenTimelockCallCount() public {
        vm.chainId(8453);
        _configure();
        address registry = _registryWithLane();
        VaipakamTimelock tl = _realTimelock();
        _handOverUnpause(address(tl));
        _governs(tl, address(tl), abi.encodeCall(tl.updateDelay, (2 days)), bytes32("delay"));
        // The handover gate, run again, proves the topology after that call.
        handedCalls = tl.executedCalls();
        launcher.setHandoverProof(provenEpoch, handedCalls);
        Launch.Decision memory d = launcher.decide(diamond, _d(registry), address(tl), admin, false);
        assertEq(uint8(d.path), uint8(Launch.Path.TimelockProposal));
        assertTrue(d.roleEpochProven);
        assertEq(d.handover.timelockCalls, 1);
        _schedule(tl, registry, _epoch());
        vm.warp(block.timestamp + 2 days);
        _execute(tl, registry, _epoch());
        assertFalse(AdminFacet(diamond).paused());
    }

    /// @dev A governance call that runs the ready launch from inside itself
    ///      (a governor upgrade whose initializer re-enters the Timelock):
    ///      its own effects are in place but not yet counted, so the
    ///      completed-call count alone would admit the launch. The Timelock
    ///      refuses nested execution, so the whole outer call reverts and
    ///      the Diamond stays paused; the launch itself still executes on its
    ///      own afterwards.
    function test_Production_NestedLaunchInsideAGovernanceCallIsRefused() public {
        (VaipakamTimelock tl, address registry, uint64 epoch) = _scheduledLaunch();
        LaunchReenterer r = _armedReenterer(tl, registry, epoch, false);
        bytes memory payload = abi.encodeCall(LaunchReenterer.reenter, ());
        vm.prank(PROPOSER);
        tl.schedule(address(r), 0, payload, bytes32(0), bytes32("nest"), 2 days);
        vm.warp(block.timestamp + 2 days);
        vm.expectRevert(VaipakamTimelock.NestedExecution.selector);
        tl.execute(address(r), 0, payload, bytes32(0), bytes32("nest"));
        assertTrue(AdminFacet(diamond).paused(), "no launch from inside another call");
        assertEq(tl.executedCalls(), 0);
        _execute(tl, registry, epoch);
        assertFalse(AdminFacet(diamond).paused(), "the launch on its own still executes");
    }

    /// @dev The same call catching the refusal: it completes, is counted,
    ///      and the launch then reverts as acted-during-the-delay.
    function test_Production_SwallowedNestedLaunchStillBlocksTheLaunch() public {
        (VaipakamTimelock tl, address registry, uint64 epoch) = _scheduledLaunch();
        LaunchReenterer r = _armedReenterer(tl, registry, epoch, true);
        _governs(tl, address(r), abi.encodeCall(LaunchReenterer.reenter, ()), bytes32("nest"));
        assertTrue(AdminFacet(diamond).paused(), "the nested launch did not run");
        assertEq(tl.executedCalls(), 1);
        (address[] memory targets, uint256[] memory values, bytes[] memory payloads) =
            launcher.launchBatch(diamond, _d(registry), _h(), epoch);
        bytes32 salt = launcher.launchSalt(diamond);
        vm.expectRevert(abi.encodeWithSelector(LaunchGate.TimelockActedDuringDelay.selector, 0, 1));
        tl.executeBatch(targets, values, payloads, bytes32(0), salt);
        assertTrue(AdminFacet(diamond).paused());
    }

    function _armedReenterer(VaipakamTimelock tl, address registry, uint64 epoch, bool swallow)
        internal
        returns (LaunchReenterer r)
    {
        (address[] memory targets, uint256[] memory values, bytes[] memory payloads) =
            launcher.launchBatch(diamond, _d(registry), _h(), epoch);
        r = new LaunchReenterer();
        r.arm(tl, targets, values, payloads, launcher.launchSalt(diamond), swallow);
    }

    /// @dev The Timelock counts every call it completes, each call of a
    ///      batch included, and a running call does not count itself.
    function test_Timelock_CountsEveryExecutedCall() public {
        VaipakamTimelock tl = _realTimelock();
        address[] memory targets = new address[](2);
        targets[0] = address(tl);
        targets[1] = address(tl);
        bytes[] memory payloads = new bytes[](2);
        // The standard wait rises first: the restart wait may never exceed it.
        payloads[0] = abi.encodeCall(tl.updateStandardDelay, (3 days));
        payloads[1] = abi.encodeCall(tl.updateDelay, (3 days));
        vm.prank(PROPOSER);
        tl.scheduleBatch(targets, new uint256[](2), payloads, bytes32(0), bytes32("two"), 2 days);
        vm.warp(block.timestamp + 2 days);
        assertEq(tl.executedCalls(), 0);
        tl.executeBatch(targets, new uint256[](2), payloads, bytes32(0), bytes32("two"));
        assertEq(tl.executedCalls(), 2);
    }

    // ─── Round 12 (Codex #2686): a mirror token's mint authority ───────

    /// @dev Installs a mirror VPFI at the Diamond's VPFI address, minting
    ///      through `pool`, owned by the Diamond's owner.
    function _mirror(address pool) internal returns (LaunchMockMirrorToken t) {
        vm.etch(VPFI, address(new LaunchMockMirrorToken()).code);
        t = LaunchMockMirrorToken(VPFI);
        t.follow(diamond);
        t.setTokenPool(pool);
    }

    function _dMirror(address registry) internal view returns (LibLaunchReadiness.Declared memory d) {
        d = _d(registry);
        d.mirrorToken = true;
    }

    function _expectPoolRefused(string memory state, string memory detail) internal {
        vm.expectRevert(
            abi.encodeWithSelector(
                LaunchGate.LaunchNotReady.selector,
                "VPFI routes through the declared pool, governed by the Diamond's owner",
                state,
                detail
            )
        );
    }

    function test_Gate_AcceptsAMirrorMintingThroughTheRoutedPool() public {
        _configure();
        _handOverUnpause(address(new LaunchMockTimelock()));
        address registry = _registryWithLane();
        _mirror(address(_pool(registry)));
        _gate().assertReady(diamond, _dMirror(registry), _h());
    }

    /// @dev The mirror's mint authority names another pool: the route
    ///      cannot deliver, and whoever it names can mint.
    function test_Gate_RefusesAMirrorMintingThroughAnotherPool() public {
        _configure();
        _handOverUnpause(address(new LaunchMockTimelock()));
        address registry = _registryWithLane();
        _mirror(address(0xBAD));
        _expectPoolRefused(
            "NOT MET",
            "the mirror VPFI token's mint and burn authority (tokenPool) is not the routed pool: the route cannot deliver, and whoever it names can mint"
        );
        _gate().assertReady(diamond, _dMirror(registry), _h());
    }

    function test_Gate_RefusesAMirrorWithAPendingOwner() public {
        _configure();
        _handOverUnpause(address(new LaunchMockTimelock()));
        address registry = _registryWithLane();
        _mirror(address(_pool(registry))).setPendingOwner(address(0xBAD));
        _expectPoolRefused(
            "NOT MET",
            "the mirror VPFI token is not owned by the Diamond's owner, or a transfer of it is pending, so its mint authority could be re-pointed"
        );
        _gate().assertReady(diamond, _dMirror(registry), _h());
    }

    /// @dev A mirror whose authority cannot be read is never taken as met.
    function test_Gate_AMirrorWithoutAMintAuthorityIsNotChecked() public {
        _configure();
        _handOverUnpause(address(new LaunchMockTimelock()));
        address registry = _registryWithLane();
        _expectPoolRefused("NOT CHECKED", "the mirror VPFI token's mint authority (tokenPool) or its owner is unreadable");
        _gate().assertReady(diamond, _dMirror(registry), _h());
    }

    function _expectLaneRefused(string memory state, string memory detail) internal {
        vm.expectRevert(
            abi.encodeWithSelector(
                LaunchGate.LaunchNotReady.selector, "CCIP lanes are exactly the declared set, rate-limited", state, detail
            )
        );
    }

    function _one(address a) internal pure returns (bytes[] memory p) {
        p = new bytes[](1);
        p[0] = abi.encode(a);
    }

    /// @dev The lane exists and is rate-limited, but reaches another pool.
    function test_Gate_RefusesALaneWithAWrongRemotePool() public {
        _configure();
        _handOverUnpause(address(new LaunchMockTimelock()));
        address registry = _registryWithLane();
        _pool(registry).setRemotePools(1, _one(address(0xBAD)));
        _expectLaneRefused(
            "NOT MET",
            "lane 1: its remote pools are not exactly the declared one (missing, wrong, or an extra pool the review never saw): run the ccip-wire phase"
        );
        _gate().assertReady(diamond, _d(registry), _h());
    }

    /// @dev The last remote pool was removed: the selector stays supported
    ///      and its limiter in bounds, but every inbound message would fail.
    function test_Gate_RefusesALaneWithNoRemotePool() public {
        _configure();
        _handOverUnpause(address(new LaunchMockTimelock()));
        address registry = _registryWithLane();
        _pool(registry).setRemotePools(1, new bytes[](0));
        _expectLaneRefused(
            "NOT MET",
            "lane 1: its remote pools are not exactly the declared one (missing, wrong, or an extra pool the review never saw): run the ccip-wire phase"
        );
        _gate().assertReady(diamond, _d(registry), _h());
    }

    /// @dev A second remote pool beside the declared one is an inbound
    ///      source the review never saw.
    function test_Gate_RefusesALaneWithAnExtraRemotePool() public {
        _configure();
        _handOverUnpause(address(new LaunchMockTimelock()));
        address registry = _registryWithLane();
        bytes[] memory two = new bytes[](2);
        two[0] = abi.encode(address(0x9001));
        two[1] = abi.encode(address(0xBAD));
        _pool(registry).setRemotePools(1, two);
        _expectLaneRefused(
            "NOT MET",
            "lane 1: its remote pools are not exactly the declared one (missing, wrong, or an extra pool the review never saw): run the ccip-wire phase"
        );
        _gate().assertReady(diamond, _d(registry), _h());
    }

    function test_Gate_RefusesALaneWithAWrongRemoteToken() public {
        _configure();
        _handOverUnpause(address(new LaunchMockTimelock()));
        address registry = _registryWithLane();
        _pool(registry).setRemoteToken(1, abi.encode(address(0xBAD)));
        _expectLaneRefused(
            "NOT MET",
            "lane 1: its remote token is not the declared one, so outbound transfers would mint or release another asset: run the ccip-wire phase"
        );
        _gate().assertReady(diamond, _d(registry), _h());
    }

    /// @dev A lane declared without a peer (the remote chain's artifact
    ///      records none) cannot be compared: NOT CHECKED, never met.
    function test_Gate_ALaneWithoutADeclaredPeerIsNotChecked() public {
        _configure();
        _handOverUnpause(address(new LaunchMockTimelock()));
        address registry = _registryWithLane();
        LibLaunchReadiness.Declared memory d = _d(registry);
        d.lanes[0].remotePool = address(0);
        _expectLaneRefused(
            "NOT CHECKED",
            "lane 1: no remote pool or token declared (that chain's artifact records none) to compare its peer against"
        );
        _gate().assertReady(diamond, d, _h());
    }

    // ─── #4454: confidence read reach + keeper send route ────────────

    /// @dev The default band and probe slippage keep a 0.05% pool's reach
    ///      inside one pool's read bound, and the row says the figure.
    function test_ReadReach_DefaultsAreMet() public {
        _configure();
        LibLaunchReadiness.Check[] memory c = _gate().checks(diamond, _d(address(0)));
        assertEq(c[15].label, "confidence read reach");
        assertTrue(c[15].checkable && c[15].met);
        assertEq(c[15].detail, "0.05% tier reach 80 reads, ceiling 160");
    }

    /// @dev A Diamond whose settings put the reach past the ceiling (set
    ///      by a mocked read here: the setters refuse it) is NOT MET.
    function test_ReadReach_PastCeilingIsNotMet() public {
        _configure();
        vm.mockCall(
            diamond,
            abi.encodeWithSignature("getDepthTierConfigBundle()"),
            abi.encode(true, uint256(1000), uint256(1800), uint256(1000), 0, 0, 0, 0, 0, 0, 0)
        );
        LibLaunchReadiness.Check[] memory c = _gate().checks(diamond, _d(address(0)));
        assertTrue(c[15].checkable);
        assertFalse(c[15].met);
        assertEq(c[15].detail, "0.05% tier reach 343 reads, ceiling 160");
    }

    /// @dev The keeper send route: undeclared is NOT CHECKED, public is NOT
    ///      MET on a mainnet and met on a testnet, private is met.
    function test_KeeperSend_DeclarationDecides() public {
        _configure();
        LibLaunchReadiness.Declared memory d = _d(address(0));
        LibLaunchReadiness.Check[] memory c = _gate().checks(diamond, d);
        assertEq(c[16].label, "keeper readings sent privately");
        assertTrue(c[16].checkable && c[16].met);
        d.keeperSend = LibLaunchReadiness.KeeperSendIntent.Undeclared;
        c = _gate().checks(diamond, d);
        assertFalse(c[16].checkable);
        assertEq(c[16].detail, "keeper send route not declared");
        d.keeperSend = LibLaunchReadiness.KeeperSendIntent.Public;
        vm.chainId(1);
        c = _gate().checks(diamond, d);
        assertTrue(c[16].checkable);
        assertFalse(c[16].met);
        vm.chainId(84532);
        c = _gate().checks(diamond, d);
        assertTrue(c[16].met);
    }

    /// @dev Waiting payments: undeclared is NOT CHECKED, not served is NOT
    ///      MET on a mainnet and met on a testnet, served is met.
    function test_WaitingPayments_DeclarationDecides() public {
        _configure();
        LibLaunchReadiness.Declared memory d = _d(address(0));
        LibLaunchReadiness.Check[] memory c = _gate().checks(diamond, d);
        assertEq(c[17].label, "waiting payments looked after");
        assertTrue(c[17].checkable && c[17].met);
        d.waitingPayments = LibLaunchReadiness.WaitingPaymentsIntent.Undeclared;
        c = _gate().checks(diamond, d);
        assertFalse(c[17].checkable);
        d.waitingPayments = LibLaunchReadiness.WaitingPaymentsIntent.NotServed;
        vm.chainId(1);
        c = _gate().checks(diamond, d);
        assertTrue(c[17].checkable);
        assertFalse(c[17].met);
        vm.chainId(84532);
        c = _gate().checks(diamond, d);
        assertTrue(c[17].met);
    }

    /// @dev PRC-529 — a mainnet does not open with the access levels off, or
    ///      while WETH or every other quote asset is outside the first level.
    ///      A testnet states the same facts and may open.
    function test_AccessLevels_EachGapIsNotMetOnAMainnetOnly() public {
        _configure();
        LibLaunchReadiness.Declared memory d = _d(address(0));
        vm.chainId(1);
        LibLaunchReadiness.Check[] memory c = _gate().checks(diamond, d);
        assertEq(c[20].label, "access levels on, first level open");
        assertTrue(c[20].checkable && c[20].met, "both assets in the first level");

        _setLevel(stableQuote, LibVaipakam.RiskAccessLevel.BroadLiquid);
        _expectLevelsNotMet(
            d, "no quote asset besides WETH is in the first level: their readings have not confirmed the tier yet"
        );
        _setLevel(weth, LibVaipakam.RiskAccessLevel.BroadLiquid);
        _expectLevelsNotMet(d, "WETH is not in the first level: its readings have not confirmed the tier yet");
        vm.prank(admin);
        ConfigFacet(diamond).setRiskAccessGateEnabled(false);
        _expectLevelsNotMet(d, "the access levels are off (setRiskAccessGateEnabled)");

        vm.chainId(84532);
        c = _gate().checks(diamond, d);
        assertTrue(c[20].checkable && c[20].met);
        assertEq(c[20].detail, "the access levels are off (setRiskAccessGateEnabled)");
    }

    /// @dev A level read that fails is no answer: the row is NOT CHECKED.
    function test_AccessLevels_AFailedReadIsNotChecked() public {
        _configure();
        vm.mockCallRevert(diamond, abi.encodeCall(RiskAccessFacet.assetRiskLevel, (weth)), "down");
        LibLaunchReadiness.Check[] memory c = _gate().checks(diamond, _d(address(0)));
        assertFalse(c[20].checkable);
        assertFalse(c[20].met);
        assertEq(c[20].detail, "assetRiskLevel() unreadable");
    }

    function _expectLevelsNotMet(LibLaunchReadiness.Declared memory d, string memory why) internal {
        LibLaunchReadiness.Check[] memory c = _gate().checks(diamond, d);
        assertTrue(c[20].checkable);
        assertFalse(c[20].met);
        assertEq(c[20].detail, why);
    }

    /// @dev A mainnet does not open while an announced fee rise waits; a
    ///      testnet states it and may open.
    function test_FeeRiseWaiting_IsNotMetOnAMainnetOnly() public {
        _configure();
        LibLaunchReadiness.Declared memory d = _d(address(0));
        LibLaunchReadiness.Check[] memory c = _gate().checks(diamond, d);
        assertEq(c[18].label, "no fee rise is waiting");
        assertTrue(c[18].checkable && c[18].met);
        assertEq(c[18].detail, "every fee is in force");
        vm.mockCall(diamond, abi.encodeWithSignature("isFeeRiseWaiting()"), abi.encode(true));
        vm.chainId(1);
        c = _gate().checks(diamond, d);
        assertTrue(c[18].checkable);
        assertFalse(c[18].met);
        assertEq(c[18].detail, "a fee rise is announced and not in force yet");
        vm.chainId(84532);
        c = _gate().checks(diamond, d);
        assertTrue(c[18].met);
    }

    // ─── The sequencer uptime feed ───────────────────────────────────

    /// @dev PRC-135: a main network with a sequencer is ready only with its
    ///      published feed, one without only with none, an unlisted chain is
    ///      not answered, and a testnet may run any feed.
    /// @custom:spec PRC-135 functional
    function test_SequencerFeed_ThePublishedOneOnEachNetwork() public {
        _configure();
        uint256[3] memory with = [uint256(42161), 8453, 10];
        for (uint256 i; i < with.length; ++i) {
            vm.chainId(with[i]);
            _setSequencerFeed(address(new LaunchSequencerStub()));
            _assertSequencerRow(true, false, "the price guard reads another feed, or none (its SequencerFeed entry)");
            vm.startPrank(admin);
            _setPublishedSequencerFeed();
            vm.stopPrank();
            _assertSequencerRow(true, true, "the price guard reads it");
        }
        uint256[3] memory without = [uint256(1), 56, 137];
        for (uint256 i; i < without.length; ++i) {
            vm.chainId(without[i]);
            _assertSequencerRow(
                true, false, "this network has no sequencer, but the price guard reads a feed (its SequencerFeed entry)"
            );
        }
        vm.chainId(421614);
        _assertSequencerRow(true, true, "a testnet with a feed set");
        _setSequencerFeed(address(0));
        _assertSequencerRow(true, true, "a testnet with no feed set");
        for (uint256 i; i < without.length; ++i) {
            vm.chainId(without[i]);
            _assertSequencerRow(true, true, "none, and this network has no sequencer");
        }
        vm.chainId(999_999);
        _assertSequencerRow(
            false, false, "no published answer is listed for this chain id: add it to publishedSequencerFeed"
        );
    }

    /// @dev The guard's sequencer feed, changed as its owner.
    function _setSequencerFeed(address feed) internal {
        vm.startPrank(admin);
        LibTestPriceGuard.setAddress(diamond, PriceGuardState.Kind.SequencerFeed, feed);
        vm.stopPrank();
    }

    function _assertSequencerRow(bool checkable, bool met, string memory detail) internal {
        LibLaunchReadiness.Check memory c = _gate().checks(diamond, _d(address(0)))[19];
        assertEq(c.label, "sequencer uptime feed is the published one");
        assertEq(c.checkable, checkable, detail);
        assertEq(c.met, met, detail);
        assertEq(c.detail, detail);
    }

    // ─── #3971: reward custody is active ─────────────────────────────

    /// @dev #3971 — a Diamond that keeps no reward custody (Unconfigured,
    ///      Detached) is outside the check, and the detail names the role.
    function test_RewardCustody_DoesNotApplyWithoutAReward() public {
        _configure();
        LibLaunchReadiness.Check[] memory c = _gate().checks(diamond, _d(address(0)));
        assertEq(c.length, 22);
        assertEq(c[13].label, "reward custody is active");
        assertTrue(c[13].checkable && c[13].met);
        assertEq(c[13].detail, "does not apply: the reward role is Unconfigured, which keeps no reward custody");
    }

    /// @dev A reward chain's configure sets a real VPFI token before the
    ///      role: activation reads the custody balance from it, so the
    ///      fixture's VPFI address gets token code.
    function _realVpfi() internal {
        vm.etch(VPFI, address(new ERC20Mock("VPFI", "VPFI", 18)).code);
    }

    /// @dev #3971 — a canonical Diamond whose custody was never activated is
    ///      NOT MET, and a testnet launch refuses; the configure step's
    ///      activation makes it met.
    function test_RewardCustody_CanonicalNotMetUntilActivated() public {
        vm.chainId(84532);
        _configure();
        _realVpfi();
        vm.prank(admin);
        RewardReporterFacet(diamond).setIsCanonicalRewardChain(true);
        LibLaunchReadiness.Check[] memory c = _gate().checks(diamond, _d(address(0)));
        assertTrue(c[13].checkable);
        assertFalse(c[13].met);
        assertEq(
            c[13].detail,
            "the Canonical chain's reward custody is not active: reward reads and debits would run on the Diamond's own balance; run the configure step's activation (ActivateRewardCustody fresh) while the Diamond is paused"
        );
        LibLaunchReadiness.Declared memory d = _d(address(0));
        d.rewardRole = LibLaunchReadiness.RewardRoleIntent.Canonical;
        vm.expectRevert(bytes("Launch: a readiness check is NOT MET - complete the deploy phase it names, then re-run"));
        launcher.launch(diamond, d, address(0), admin, ADMIN_KEY);

        uint64 epoch = _epoch();
        vm.prank(admin);
        RewardCustodyFacet(diamond).activateRewardCustody(epoch, false);
        c = _gate().checks(diamond, _d(address(0)));
        assertTrue(c[13].checkable && c[13].met);
        assertEq(c[13].detail, "the Canonical chain's reward custody is active");
    }

    /// @dev #3971 — a mirror follows the same rule.
    function test_RewardCustody_MirrorNotMetUntilActivated() public {
        _configure();
        _realVpfi();
        vm.prank(admin);
        RewardReporterFacet(diamond).setBaseChainId(84532);
        LibLaunchReadiness.Check[] memory c = _gate().checks(diamond, _d(address(0)));
        assertTrue(c[13].checkable);
        assertFalse(c[13].met);
        uint64 epoch = _epoch();
        vm.prank(admin);
        RewardCustodyFacet(diamond).activateRewardCustody(epoch, false);
        c = _gate().checks(diamond, _d(address(0)));
        assertTrue(c[13].met);
        assertEq(c[13].detail, "the Mirror chain's reward custody is active");
    }
    // ─── #4273: the Timelock's urgent route is off ───────────────────

    function _urgentTimelock(address holder) internal returns (address timelock) {
        LaunchMockTimelock t = new LaunchMockTimelock();
        if (holder != address(0)) {
            address[] memory h = new address[](1);
            h[0] = holder;
            t.setUrgentApprovers(h);
        }
        timelock = address(t);
        _handOverUnpause(timelock);
    }

    /// @dev Before the handover the owner is the deploy key: no Timelock,
    ///      so no urgent route exists (the handover checks govern ownership).
    function test_UrgentRoute_MetBeforeHandover() public {
        _configure();
        LibLaunchReadiness.Check[] memory c = _gate().checks(diamond, _d(address(0)));
        assertEq(c.length, 22);
        assertEq(c[14].label, "the Timelock's urgent route is off");
        assertTrue(c[14].checkable && c[14].met);
        assertEq(c[14].detail, "owner has no code: no urgent route");
    }

    /// @dev An owner contract that does not report its urgent approvers is
    ///      not answered, never read as "none".
    function test_UrgentRoute_NotCheckedWhenOwnerCannotReport() public {
        vm.chainId(8453);
        _configure();
        _handOverUnpause(address(new LaunchCodeStub()));
        LibLaunchReadiness.Check[] memory c = _gate().checks(diamond, _d(address(0)));
        assertFalse(c[14].checkable);
        assertEq(c[14].detail, "getUrgentApprovers() unreadable");
    }

    /// @dev No holder: met on a production chain.
    function test_UrgentRoute_MetWithNoHolder() public {
        vm.chainId(8453);
        _configure();
        _urgentTimelock(address(0));
        LibLaunchReadiness.Check[] memory c = _gate().checks(diamond, _d(address(0)));
        assertTrue(c[14].checkable && c[14].met);
        assertEq(c[14].detail, "0 urgent approver(s)");
    }

    /// @dev A holder the launch's exception does not name: NOT MET on a
    ///      production chain, and the production launch refuses.
    function test_UrgentRoute_UndeclaredHolderNotMetOnProduction() public {
        vm.chainId(8453);
        _configure();
        address holder = makeAddr("urgentApprover");
        address timelock = _urgentTimelock(holder);
        LibLaunchReadiness.Check[] memory c = _gate().checks(diamond, _d(address(0)));
        assertTrue(c[14].checkable);
        assertFalse(c[14].met);
        assertEq(
            c[14].detail,
            string.concat(
                vm.toLowercase(vm.toString(holder)),
                " is an urgent approver not in urgent-approver-exception.json: revoke it"
            )
        );
        LibLaunchReadiness.Declared memory d = _d(_registryWithLane());
        vm.expectRevert(
            bytes(
                "Launch: a production Diamond is unpaused only when every readiness check is met (NOT MET and NOT CHECKED both refuse)"
            )
        );
        launcher.launch(diamond, d, timelock, admin, ADMIN_KEY);
    }

    /// @dev A holder the owner's exception names: met, and the detail
    ///      names it.
    function test_UrgentRoute_DeclaredHolderMetAndNamed() public {
        vm.chainId(8453);
        _configure();
        address holder = makeAddr("urgentApprover");
        _urgentTimelock(holder);
        LibLaunchReadiness.Declared memory d = _d(address(0));
        d.urgentApprovers = new address[](1);
        d.urgentApprovers[0] = holder;
        LibLaunchReadiness.Check[] memory c = _gate().checks(diamond, d);
        assertTrue(c[14].checkable && c[14].met);
        assertEq(c[14].detail, "1 urgent approver(s), all in the exception");
    }

    /// @dev A testnet may run the urgent route.
    function test_UrgentRoute_TestnetMetWithHolder() public {
        vm.chainId(84532);
        _configure();
        _urgentTimelock(makeAddr("urgentApprover"));
        LibLaunchReadiness.Check[] memory c = _gate().checks(diamond, _d(address(0)));
        assertTrue(c[14].checkable && c[14].met);
        assertEq(c[14].detail, "1 urgent approver(s)");
    }

}

interface PrepayListingExecutorView {
    function getCollateralListingExecutor() external view returns (address);
}
