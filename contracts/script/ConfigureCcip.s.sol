// script/ConfigureCcip.s.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Script} from "forge-std/Script.sol";
import {console} from "forge-std/console.sol";

import {RateLimiter} from "@chainlink/contracts-ccip/contracts/libraries/RateLimiter.sol";
import {TokenPool} from "@chainlink/contracts-ccip/contracts/pools/TokenPool.sol";
import {TokenAdminRegistry} from
    "@chainlink/contracts-ccip/contracts/tokenAdminRegistry/TokenAdminRegistry.sol";
import {RegistryModuleOwnerCustom} from
    "@chainlink/contracts-ccip/contracts/tokenAdminRegistry/RegistryModuleOwnerCustom.sol";
import {IOwner} from "@chainlink/contracts-ccip/contracts/interfaces/IOwner.sol";

import {CcipMessenger} from "../src/crosschain/CcipMessenger.sol";
import {VPFIMirrorToken} from "../src/crosschain/VPFIMirrorToken.sol";
import {VpfiPoolRateGovernor} from "../src/crosschain/VpfiPoolRateGovernor.sol";
import {VpfiPoolRateBounds} from "../src/crosschain/VpfiPoolRateBounds.sol";
import {VaipakamRewardMessenger} from "../src/crosschain/VaipakamRewardMessenger.sol";
import {GuardianPausable} from "../src/crosschain/GuardianPausable.sol";
import {Deployments} from "./lib/Deployments.sol";
import {Signers, Signer} from "./lib/Signers.sol";
import {LibInteractionRewards} from "../src/libraries/LibInteractionRewards.sol";
import {EnvNumbers} from "./lib/EnvNumbers.sol";

/// @dev T-087 Sub 3.A — minimal selector surface for the
///      `TreasuryFacet` setters this script needs. Avoids dragging
///      the full TreasuryFacet contract through this script's import
///      tree (it pulls every diamond facet).
interface ITreasuryFacetCcip {
    function setCrossChainMessenger(address messenger) external;
    function setBuybackRemittanceReceiver(address receiver) external;
}

/// @dev #776 — the `RewardRemittanceFacet` setter this script needs on a
///      mirror Diamond (authorizes the mirror-side receiver's ingress call).
interface IRewardRemittanceConfig {
    function setRewardRemittanceReceiver(address receiver) external;
}

/// @dev #1568 C2 — the `RepatriationFacet` endpoint setter: arms the C2
///      transport (the facet is dark until its side's endpoint is set).
///      A mirror sets the sender; Base sets the receiver; each side leaves
///      the other zero.
interface IRepatriationConfig {
    function setRepatriationEndpoints(address sender_, address receiver_)
        external;

    function setRepatriationTokenAdminRegistry(address registry_) external;
}

/**
 * @title ConfigureCcip
 * @notice T-068 Phase 6 — wires the Chainlink CCIP cross-chain stack on
 *         ONE chain after `DeployCrosschain.s.sol` has run on it (and on
 *         every chain it talks to). Run once per chain, in a second pass
 *         AFTER every chain in the deployment has been deployed — the
 *         lane / channel-peer wiring reads each remote chain's
 *         `deployments/<slug>/addresses.json`.
 *
 * @dev    Idempotent: every step is a "set" or is guarded by an on-chain
 *         read, so a re-run after a partial failure is safe.
 *
 *         Canonical (Base) vs mirror is decided by `block.chainid`, the
 *         same rule `DeployCrosschain.s.sol` uses: 8453 / 84532 are
 *         canonical; every other chain is a mirror.
 *
 *         What it wires, EVERY chain:
 *           - `CcipMessenger` — chainId↔CCIP-selector, the remote
 *             messenger allowlist, the `vpfi-reward`, `vpfi-buyback`,
 *             and `vpfi-reward-budget` channels (local handler + remote
 *             peers), the guardian.
 *           - The VPFI CCIP `TokenPool` — accepts the pending ownership
 *             handover from the deployer, registers the governor as
 *             `rateLimitAdmin`, adds a lane per remote chain
 *             (`applyChainUpdates`) with its rate limits already on
 *             (#3539), then re-asserts them through `VpfiPoolRateGovernor`
 *             (the bounds-checked path every later retune uses).
 *           - Registers the VPFI token + its pool in the CCIP
 *             `TokenAdminRegistry` (CCT enablement).
 *         Canonical only:
 *           - `VaipakamRewardMessenger.setBroadcastDestinations` — the
 *             mirror chain-id list the daily reward broadcast fans out to.
 *         Mirror only:
 *           - `VPFIMirrorToken.setTokenPool` — points the mirror VPFI at
 *             its Burn/Mint pool (the only contract allowed to mint/burn).
 *
 *         Channel topology is hub-and-spoke: the reward / buyback /
 *         reward-budget channels always pair a mirror with canonical Base,
 *         never mirror↔mirror. The TokenPool *lane* topology, by contrast,
 *         is whatever `CCIP_LANE_CHAIN_IDS` lists — pass Base-only on each
 *         mirror for a hub-spoke token graph, or the full chain set for a
 *         full mesh (direct mirror↔mirror VPFI transfers).
 *
 *         Required env:
 *           - ADMIN_PRIVATE_KEY              : the admin EOA — owner of
 *             every deployed proxy, and (after the handover this script
 *             accepts) of the TokenPool. On a testnet rehearsal this is
 *             the same key as the deployer; on mainnet the equivalent
 *             calls are a multisig batch — see the cutover runbook.
 *           - CCIP_TOKEN_ADMIN_REGISTRY      : this chain's CCIP
 *             `TokenAdminRegistry`.
 *           - CCIP_REGISTRY_MODULE_OWNER_CUSTOM : this chain's CCIP
 *             `RegistryModuleOwnerCustom` (the owner-based CCT registrar).
 *           - CCIP_LANE_CHAIN_IDS            : comma-separated EVM chain
 *             ids of every REMOTE chain to wire a TokenPool lane to.
 *         Mirror chains also need:
 *           - BASE_CHAIN_ID                  : EVM chain id of canonical
 *             Base — the hub the reward / buyback channels peer with.
 *         Required:
 *           - CCIP_GUARDIAN     : guardian address set on every
 *             `GuardianPausable` contract. Reverts up-front if unset or
 *             zero (#857) so no chain is left with an un-guarded stack.
 *         Optional:
 *           - CCIP_RATE_CAPACITY: per-lane token-bucket capacity
 *             (default 50,000 VPFI — design §10).
 *           - CCIP_RATE_REFILL  : per-lane refill rate, VPFI/s
 *             (default 5.8 VPFI/s — design §10).
 *
 *         Every deployed-contract address is read from the per-chain
 *         artifacts `DeployCrosschain.s.sol` wrote.
 *
 *         Usage:
 *           CCIP_LANE_CHAIN_IDS=11155111,421614 \
 *           forge script script/ConfigureCcip.s.sol \
 *             --rpc-url $RPC_URL --broadcast -vvv
 */
contract ConfigureCcip is Script {
    /// @dev The `ICrossChainMessenger` channel ids. These MUST match the
    ///      canonical constant in `VaipakamRewardMessenger` (`vpfi-reward`) —
    ///      the channel id is a `keccak256` of a fixed string in both, and the
    ///      wiring here pins the same value. (#687-A removed the `vpfi-buy`
    ///      channel along with the cross-chain VPFI sale.)
    bytes32 internal constant VPFI_REWARD_CHANNEL =
        keccak256("vaipakam.ccip.channel.vpfi-reward");
    /// @dev T-087 Sub 3.A — buyback remittance channel. On every
    ///      mirror, the Diamond is the source-sender (registered as
    ///      the handler so `CcipMessenger.sendMessage`'s
    ///      `channelOf[msg.sender]` lookup picks the right channel);
    ///      on Base, the `BuybackRemittanceReceiver` is the inbound
    ///      handler.
    bytes32 internal constant VPFI_BUYBACK_CHANNEL =
        keccak256("vaipakam.ccip.channel.vpfi-buyback");
    /// @dev #776 — reward-budget remittance channel (Base→mirror). On Base the
    ///      Diamond is the source-sender (registered as the handler so
    ///      `CcipMessenger.sendMessage`'s `channelOf[msg.sender]` lookup routes
    ///      correctly — safe because the Base Diamond is NOT the buyback handler
    ///      there); on each mirror the `RewardRemittanceReceiver` is the inbound
    ///      handler (a distinct address from the mirror Diamond, which holds the
    ///      buyback channel — so the one-to-one `channelOf[handler]` binding
    ///      never collides).
    bytes32 internal constant VPFI_REWARD_BUDGET_CHANNEL =
        keccak256("vaipakam.ccip.channel.vpfi-reward-budget");
    /// @dev #1568 C2 — the SHARED mirror→Base return channel (cut once;
    ///      Mode A rides it now, Mode B/#1434 R4 later — per-mode payload
    ///      kinds discriminate, see `ReturnWire`). On a mirror the handler
    ///      is the local `VpfiReturnSender` (send leg); on Base it is the
    ///      `VpfiReturnReceiver` (kind-dispatching inbound). Neither
    ///      Diamond can be the handler — each is already bound to another
    ///      channel and `channelOf` is one-to-one.
    bytes32 internal constant VPFI_RETURN_CHANNEL =
        keccak256("vaipakam.ccip.channel.vpfi-return");

    /// @dev Everything `run()` resolves once, threaded through the wiring
    ///      steps — keeps each step a small, readable unit.
    struct Ctx {
        address admin;
        bool canonical;
        uint256 baseChainId;
        address messenger;
        address pool;
        address rateGovernor;
        address rewardMessenger;
        address localToken;
        // T-087 Sub 3.A — on Base this is the BuybackRemittanceReceiver
        // (the inbound CCIP handler); on mirrors this is the Diamond
        // itself (the source-sender for outbound `remitBuyback`).
        address localBuybackHandler;
        // #776 — reward-budget channel handler on THIS chain. On Base the
        // Diamond (source-sender for `remitRewardBudget`); on a mirror the
        // local RewardRemittanceReceiver (inbound handler + the address the
        // Diamond's `setRewardRemittanceReceiver` authorizes).
        address localRewardBudgetHandler;
        // #1568 C2 — the shared vpfi-return channel handler on THIS chain:
        // the VpfiReturnSender on a mirror, the VpfiReturnReceiver on Base.
        // Also the address `setRepatriationEndpoints` arms on the Diamond.
        address localReturnHandler;
        address registry;
        address moduleOwner;
        address guardian;
        uint128 rateCapacity;
        uint128 rateRefill;
        uint256[] laneChainIds;
    }

    /// @notice #918 — the lane pre-flight: the per-lane rate-limit capacity
    ///         this run would set must hold the largest fresh reward day slice
    ///         ({LibInteractionRewards.maxFreshDaySlice}), so a full lane
    ///         carries any day's FRESH component in one send. A day's recycled
    ///         component is not bounded by the schedule, so a day with a large
    ///         one can still go in parts. Public and pure so a test pins it
    ///         without a broadcast.
    function requireLaneFitsFreshDaySlice(uint256 capacity) public pure {
        require(
            capacity >= LibInteractionRewards.maxFreshDaySlice(),
            "ConfigureCcip: CCIP_RATE_CAPACITY is below the largest fresh reward day slice (LibInteractionRewards.maxFreshDaySlice, both halves of day 1) - raise it so a full lane carries a day's fresh slice in one send (#918)"
        );
    }

    /// @notice #3539 — the rate limit every pool lane carries from the
    ///         moment it exists: enabled, at `capacity` / `rate`, which must
    ///         lie within the governor's bounds so its later calls only
    ///         retune it. {run} checks it before any broadcast.
    function laneRateLimit(uint128 capacity, uint128 rate) public pure returns (RateLimiter.Config memory) {
        require(
            capacity >= VpfiPoolRateBounds.MIN_CAPACITY && capacity <= VpfiPoolRateBounds.MAX_CAPACITY,
            "ConfigureCcip: CCIP_RATE_CAPACITY is outside the rate governor's bounds (VpfiPoolRateBounds) - a lane is created with this limit on, so it must be one the governor accepts (#3539)"
        );
        require(
            rate >= VpfiPoolRateBounds.MIN_RATE && rate <= VpfiPoolRateBounds.MAX_RATE,
            "ConfigureCcip: CCIP_RATE_REFILL is outside the rate governor's bounds (VpfiPoolRateBounds) - a lane is created with this limit on, so it must be one the governor accepts (#3539)"
        );
        return RateLimiter.Config({isEnabled: true, capacity: capacity, rate: rate});
    }

    /// @notice #3539 — the one-lane `applyChainUpdates` argument that adds
    ///         the lane to `selector` with both buckets already enabled at
    ///         {laneRateLimit}. A lane is never observable without a limit:
    ///         before, it was added with both buckets off and limited by the
    ///         governor in a later transaction.
    function laneAdd(
        uint64 selector,
        address remotePool,
        address remoteToken,
        uint128 capacity,
        uint128 rate
    ) public pure returns (TokenPool.ChainUpdate[] memory adds) {
        RateLimiter.Config memory on = laneRateLimit(capacity, rate);
        adds = new TokenPool.ChainUpdate[](1);
        adds[0] = TokenPool.ChainUpdate({
            remoteChainSelector: selector,
            remotePoolAddresses: _wrap(abi.encode(remotePool)),
            remoteTokenAddress: abi.encode(remoteToken),
            outboundRateLimiterConfig: on,
            inboundRateLimiterConfig: on
        });
    }

    function run() external {
        Signer memory adminSigner = Signers.role("ADMIN");

        Ctx memory c;
        c.admin = adminSigner.addr;
        c.canonical = block.chainid == 8453 || block.chainid == 84532;
        c.baseChainId = c.canonical ? block.chainid : vm.envUint("BASE_CHAIN_ID");
        c.registry = vm.envAddress("CCIP_TOKEN_ADMIN_REGISTRY");
        c.moduleOwner = vm.envAddress("CCIP_REGISTRY_MODULE_OWNER_CUSTOM");
        c.laneChainIds = vm.envUint("CCIP_LANE_CHAIN_IDS", ",");
        c.guardian = vm.envOr("CCIP_GUARDIAN", address(0));
        c.rateCapacity =
            EnvNumbers.u128Or("CCIP_RATE_CAPACITY", 50_000 ether);
        c.rateRefill =
            EnvNumbers.u128Or("CCIP_RATE_REFILL", 5.8 ether);

        // #857 — validate CCIP_GUARDIAN HERE, before ANY vm.startBroadcast. The
        // guardian is wired late in this multi-broadcast script (_setGuardians
        // runs after pool-ownership accept + lane/channel wiring), so failing
        // there would leave those earlier txns already broadcast — a partially
        // wired CCIP stack with no guardian. Gating it up-front, before any
        // broadcast, is the fail-loud-but-clean path (the redundant assert in
        // _setGuardians stays as belt-and-suspenders).
        require(
            c.guardian != address(0),
            "ConfigureCcip: CCIP_GUARDIAN unset (or zero) - required to wire the incident guardian onto every GuardianPausable contract before handover"
        );
        // #918 — a lane narrower than the largest fresh day slice still works
        // (the reward remittance sends a day in several parts), but every
        // early high-emission day would then cost several sends and several
        // CCIP fees, and the mirror would hold the day until the last part
        // lands. Refused here, before ANY broadcast, for the guardian check's
        // reason: a half-wired stack is worse than a clean refusal. Launch
        // readiness reports the same figure as advisory, since by then the
        // lane exists and parts keep it correct.
        requireLaneFitsFreshDaySlice(c.rateCapacity);
        // #3539 — lanes are created with this limit on, so it is checked
        // against the governor's bounds here, before any broadcast.
        laneRateLimit(c.rateCapacity, c.rateRefill);

        // Local deployed addresses — written by `DeployCrosschain.s.sol`.
        c.messenger =
            Deployments.readAddress(".ccipMessenger", "CCIP_MESSENGER_ADDRESS");
        c.pool =
            Deployments.readAddress(".vpfiTokenPool", "VPFI_TOKEN_POOL_ADDRESS");
        c.rateGovernor = Deployments.readAddress(
            ".vpfiPoolRateGovernor", "VPFI_POOL_RATE_GOVERNOR_ADDRESS"
        );
        // Typed reader: tries `.rewardMessenger` first, falls back to
        // the LayerZero-era `.rewardOApp` for pre-PR-#272 artifacts.
        // Without the typed reader (the prior generic
        // `readAddress(".rewardMessenger", env)` call) ConfigureCcip
        // would hard-fail every wiring against a legacy artifact even
        // though the address is unchanged.
        c.rewardMessenger = Deployments.readRewardMessenger();
        if (c.canonical) {
            c.localToken = Deployments.readVpfiToken();
            // T-087 Sub 3.A — on Base, the inbound buyback channel
            // handler is the BuybackRemittanceReceiver.
            c.localBuybackHandler = Deployments.readAddress(
                ".buybackRemittanceReceiver",
                "BUYBACK_REMITTANCE_RECEIVER"
            );
            // #776 — on Base, the reward-budget SEND handler is the Diamond.
            c.localRewardBudgetHandler =
                Deployments.readAddress(".diamond", "DIAMOND_ADDRESS");
            // #1568 C2 — on Base, the return-channel inbound handler.
            c.localReturnHandler = Deployments.readAddress(
                ".vpfiReturnReceiver",
                "VPFI_RETURN_RECEIVER"
            );
        } else {
            c.localToken =
                Deployments.readAddress(".vpfiMirror", "VPFI_MIRROR_ADDRESS");
            // T-087 Sub 3.A — on mirrors, the Diamond is the
            // source-sender for `remitBuyback`; register it as the
            // buyback channel handler so `CcipMessenger`'s
            // `channelOf[msg.sender]` lookup routes correctly.
            c.localBuybackHandler =
                Deployments.readAddress(".diamond", "DIAMOND_ADDRESS");
            // #776 — on a mirror, the reward-budget inbound handler is the
            // local RewardRemittanceReceiver.
            c.localRewardBudgetHandler = Deployments.readAddress(
                ".rewardRemittanceReceiver",
                "REWARD_REMITTANCE_RECEIVER"
            );
            // #1568 C2 — on a mirror, the return-channel send handler.
            c.localReturnHandler = Deployments.readAddress(
                ".vpfiReturnSender",
                "VPFI_RETURN_SENDER"
            );
        }

        require(c.laneChainIds.length > 0, "ConfigureCcip: no lanes given");

        // On a mirror the reward / buyback channels peer with canonical Base,
        // so the messenger MUST get Base's chain-selector + remote-messenger
        // wired — and that only happens for chain ids listed in
        // CCIP_LANE_CHAIN_IDS. A lane list that omits Base still passes
        // `ccip-wire` and `verify`, but then every outbound reward / buyback
        // send reverts `UnconfiguredChain(baseChainId)`. Fail loud here.
        if (!c.canonical) {
            bool baseInLanes;
            for (uint256 i; i < c.laneChainIds.length; ++i) {
                if (c.laneChainIds[i] == c.baseChainId) {
                    baseInLanes = true;
                    break;
                }
            }
            require(
                baseInLanes,
                "ConfigureCcip: CCIP_LANE_CHAIN_IDS must include BASE_CHAIN_ID on a mirror chain"
            );
        }

        console.log("=== T-068 Phase 6 - CCIP wiring ===");
        console.log("Chain id:        ", block.chainid);
        console.log("Canonical:       ", c.canonical);
        console.log("Admin:           ", c.admin);
        console.log("CcipMessenger:   ", c.messenger);
        console.log("VPFI TokenPool:  ", c.pool);
        console.log("Rate governor:   ", c.rateGovernor);
        console.log("Reward messenger:", c.rewardMessenger);
        console.log("Local VPFI token:", c.localToken);
        console.log("Lanes to wire:   ", c.laneChainIds.length);

        Signers.start(adminSigner);

        _acceptPoolOwnership(c);
        _wireMessengerLanes(c);
        _registerChannels(c);
        _wireChannelPeers(c);
        _setGuardians(c);
        _pointMirrorTokenAtPool(c);
        _wirePoolLanes(c);
        _registerCct(c);
        _setBroadcastDestinations(c);
        _wireDiamondBuybackConfig(c);
        _wireDiamondRewardBudgetConfig(c);
        _wireDiamondRepatriationConfig(c);

        vm.stopBroadcast();

        console.log("");
        console.log("CCIP wiring complete for this chain.");
        console.log("Re-run on every other chain in CCIP_LANE_CHAIN_IDS.");
    }

    // ── Steps ────────────────────────────────────────────────────────────

    /// @dev Complete the `Ownable2Step` handover `DeployCrosschain.s.sol`
    ///      opened: the pool was deployed by the EOA and `transferOwnership`'d
    ///      to `admin`; `admin` now accepts it. Skipped if already owned.
    function _acceptPoolOwnership(Ctx memory c) internal {
        if (TokenPool(c.pool).owner() == c.admin) {
            console.log("Pool ownership: already admin-owned, skip.");
            return;
        }
        TokenPool(c.pool).acceptOwnership();
        console.log("Pool ownership: accepted by admin.");
    }

    /// @dev Map every remote chain id → its CCIP selector and register
    ///      that chain's `CcipMessenger` as the allowlisted peer. Done for
    ///      every lane uniformly — an unused selector/messenger entry is
    ///      harmless; the channel-peer wiring below decides who actually
    ///      talks to whom.
    function _wireMessengerLanes(Ctx memory c) internal {
        CcipMessenger m = CcipMessenger(c.messenger);
        for (uint256 i; i < c.laneChainIds.length; ++i) {
            uint256 cid = c.laneChainIds[i];
            uint64 selector = Deployments.ccipSelectorForChainId(cid);
            address remoteMessenger =
                Deployments.readAddressForChain(cid, ".ccipMessenger");
            m.setChainSelector(cid, selector);
            m.setRemoteMessenger(cid, remoteMessenger);
            console.log("  messenger lane wired -> chain", cid);
        }
    }

    /// @dev Register the local handler for each channel: the reward messenger
    ///      on `vpfi-reward`, the buyback handler on `vpfi-buyback`. Both ends
    ///      of a channel must be configured for the messenger to accept its
    ///      traffic.
    function _registerChannels(Ctx memory c) internal {
        CcipMessenger m = CcipMessenger(c.messenger);
        m.registerChannel(VPFI_REWARD_CHANNEL, c.rewardMessenger);
        m.registerChannel(VPFI_BUYBACK_CHANNEL, c.localBuybackHandler);
        // #776 — reward-budget channel: Base Diamond (send) / mirror receiver
        // (recv). No collision with buyback: on Base the Diamond is not the
        // buyback handler, on a mirror the handler is the receiver (distinct
        // address from the Diamond).
        m.registerChannel(VPFI_REWARD_BUDGET_CHANNEL, c.localRewardBudgetHandler);
        // #1568 C2 — the shared return channel: sender satellite on a
        // mirror, receiver satellite on Base. Distinct addresses from every
        // other handler on both chain classes, so `channelOf`'s one-to-one
        // binding holds.
        m.registerChannel(VPFI_RETURN_CHANNEL, c.localReturnHandler);
        console.log(
            "Channels registered: vpfi-reward, vpfi-buyback, vpfi-reward-budget, vpfi-return."
        );
    }

    /// @dev Set the remote business peer for each channel. Hub-and-spoke:
    ///      canonical Base peers with every mirror; a mirror peers only
    ///      with Base.
    function _wireChannelPeers(Ctx memory c) internal {
        CcipMessenger m = CcipMessenger(c.messenger);
        if (c.canonical) {
            for (uint256 i; i < c.laneChainIds.length; ++i) {
                uint256 cid = c.laneChainIds[i];
                if (_isCanonical(cid)) continue; // Base ↔ mirror only.
                m.setChannelPeer(
                    VPFI_REWARD_CHANNEL,
                    cid,
                    // Typed reader: legacy `.rewardOApp` fallback per PR #272.
                    Deployments.readRewardMessengerForChain(cid)
                );
                // T-087 Sub 3.A — Base peers with each mirror's
                // Diamond (the source-sender for buyback remittance).
                m.setChannelPeer(
                    VPFI_BUYBACK_CHANNEL,
                    cid,
                    Deployments.readAddressForChain(cid, ".diamond")
                );
                // #776 — Base peers with each mirror's RewardRemittanceReceiver
                // (the inbound handler its reward-budget sends deliver to).
                m.setChannelPeer(
                    VPFI_REWARD_BUDGET_CHANNEL,
                    cid,
                    Deployments.readAddressForChain(cid, ".rewardRemittanceReceiver")
                );
                // #1568 C2 — Base peers the return channel with each
                // mirror's VpfiReturnSender (the send leg its inbound
                // repatriation returns originate from).
                m.setChannelPeer(
                    VPFI_RETURN_CHANNEL,
                    cid,
                    Deployments.readAddressForChain(cid, ".vpfiReturnSender")
                );
                console.log("  channel peers wired -> mirror", cid);
            }
        } else {
            m.setChannelPeer(
                VPFI_REWARD_CHANNEL,
                c.baseChainId,
                // Typed reader: legacy `.rewardOApp` fallback per PR #272.
                Deployments.readRewardMessengerForChain(c.baseChainId)
            );
            // T-087 Sub 3.A — mirrors peer with the Base receiver.
            m.setChannelPeer(
                VPFI_BUYBACK_CHANNEL,
                c.baseChainId,
                Deployments.readAddressForChain(
                    c.baseChainId, ".buybackRemittanceReceiver"
                )
            );
            // #776 — mirrors peer the reward-budget channel with the Base
            // Diamond (the source-sender for `remitRewardBudget`).
            m.setChannelPeer(
                VPFI_REWARD_BUDGET_CHANNEL,
                c.baseChainId,
                Deployments.readAddressForChain(c.baseChainId, ".diamond")
            );
            // #1568 C2 — mirrors peer the return channel with the Base
            // receiver satellite.
            m.setChannelPeer(
                VPFI_RETURN_CHANNEL,
                c.baseChainId,
                Deployments.readAddressForChain(
                    c.baseChainId, ".vpfiReturnReceiver"
                )
            );
            console.log("  channel peers wired -> Base", c.baseChainId);
        }
    }

    /// @dev Set the guardian — the detect-to-freeze fast lever — on every
    ///      cross-chain `GuardianPausable` contract on this chain.
    ///      Skipped when `CCIP_GUARDIAN` is unset (the guardian can
    ///      always be set later, owner-only).
    ///
    ///      Coverage map per chain class:
    ///        - Canonical (Base): `CcipMessenger`, `VaipakamRewardMessenger`.
    ///          The canonical VPFI ERC-20 (`VPFIToken`) does NOT extend
    ///          `GuardianPausable` — it's the long-lived OFT token, paused via
    ///          its own AccessControl path, not the cross-chain guardian. The
    ///          rate governor (`VpfiPoolRateGovernor`) is the
    ///          rate-limit admin only — no runtime send/receive path
    ///          of its own, no `GuardianPausable` inheritance (see
    ///          ADR-0004's "*VpfiPoolRateGovernor exception*" note).
    ///        - Mirrors: `CcipMessenger`, `VaipakamRewardMessenger`, plus the
    ///          mirror VPFI ERC-20 (`VPFIMirrorToken`), which DOES extend
    ///          `GuardianPausable`. Pre-#200 the mirror token was
    ///          left to the operator's memory; #200 wires it here.
    ///      (#687-A removed the `VpfiBuyAdapter`/`VpfiBuyReceiver` from this
    ///      coverage map along with the cross-chain VPFI sale.)
    function _setGuardians(Ctx memory c) internal {
        // #857 — REQUIRE the guardian on every entrypoint, not just the
        // deploy-{mainnet,testnet}.sh wrappers. Previously an unset CCIP_GUARDIAN
        // was a silent skip, so a direct/recovery `forge script ConfigureCcip`
        // (the path deploy-chain.sh points one-shot operators at) could wire the
        // whole CCIP stack, mark ccip-wire successful, and leave every
        // GuardianPausable contract with NO guardian — after handover only the
        // timelock could pause them, defeating the fast incident-containment
        // path. Setting a guardian is owner-only, so it MUST land here while
        // ADMIN still owns the contracts. Fail loud instead of skipping.
        require(
            c.guardian != address(0),
            "ConfigureCcip: CCIP_GUARDIAN unset (or zero) - required to wire the incident guardian onto every GuardianPausable contract before handover"
        );
        GuardianPausable(c.messenger).setGuardian(c.guardian);
        GuardianPausable(c.rewardMessenger).setGuardian(c.guardian);
        if (!c.canonical) {
            // #200 — mirror-only: `VPFIMirrorToken` extends
            // `GuardianPausable` for the same incident-response
            // fast-pause reason the messenger does. Wiring it here
            // closes the operator-memory footgun documented in #201.
            GuardianPausable(c.localToken).setGuardian(c.guardian);
            // #776 — the mirror-only `RewardRemittanceReceiver` also extends
            // `GuardianPausable`; wire the same guardian onto its inbound path.
            GuardianPausable(c.localRewardBudgetHandler).setGuardian(c.guardian);
            // #1568 C2 — the mirror-side VpfiReturnSender extends
            // GuardianPausable; same fast-pause on the repatriation send leg.
            GuardianPausable(c.localReturnHandler).setGuardian(c.guardian);
            console.log(
                "Guardian set on messenger / reward / mirrorToken / rewardReceiver / returnSender:",
                c.guardian
            );
        } else {
            // Codex Sub 3.A round-4 P2 #2 — the Base-side
            // BuybackRemittanceReceiver also extends GuardianPausable;
            // wire the same guardian so the buyback inbound surface
            // gets the same incident-response fast-pause.
            GuardianPausable(c.localBuybackHandler).setGuardian(c.guardian);
            // #1568 C2 — the Base-side VpfiReturnReceiver extends
            // GuardianPausable; same fast-pause on the repatriation
            // inbound leg.
            GuardianPausable(c.localReturnHandler).setGuardian(c.guardian);
            console.log(
                "Guardian set on messenger / reward / buybackReceiver / returnReceiver:",
                c.guardian
            );
            // #937 — the canonical `VPFIToken` is GuardianPausable too, so
            // the Pauser Safe can freeze it without the Timelock's delay.
            // `setGuardian` is owner-only. On a fresh deploy the token's
            // owner is ADMIN, which broadcasts here. A REUSED token may
            // already belong to the Timelock; then this pass cannot set it
            // and says so, and the handover gate refuses the chain until
            // the owner has set it (`HandoverPlan` flags the token as a
            // guardian target).
            address tokenOwner = IOwner(c.localToken).owner();
            if (tokenOwner == c.admin) {
                GuardianPausable(c.localToken).setGuardian(c.guardian);
                console.log("Guardian set on canonical VPFIToken:", c.guardian);
            } else {
                console.log("VPFIToken guardian: NOT SET - the broadcasting admin is not the token owner.");
                console.log("  VPFI token:  ", c.localToken);
                console.log("  token owner: ", tokenOwner);
                console.log("  The token owner must call setGuardian(", c.guardian, ");");
                console.log("  the handover gate refuses this chain until it does.");
            }
        }
    }

    /// @dev Mirror only: point the mirror VPFI ERC20 at its Burn/Mint
    ///      pool — the pool is the sole address allowed to mint/burn it.
    function _pointMirrorTokenAtPool(Ctx memory c) internal {
        if (c.canonical) return;
        VPFIMirrorToken(c.localToken).setTokenPool(c.pool);
        console.log("Mirror VPFI token pool set:", c.pool);
    }

    /// @dev Wire the TokenPool lanes: register the governor as
    ///      `rateLimitAdmin`, add a lane per remote chain with its limits on,
    ///      then re-assert them through the bounds-checked governor.
    function _wirePoolLanes(Ctx memory c) internal {
        TokenPool pool = TokenPool(c.pool);

        if (pool.getRateLimitAdmin() != c.rateGovernor) {
            pool.setRateLimitAdmin(c.rateGovernor);
            console.log("Pool rateLimitAdmin set:", c.rateGovernor);
        }

        // #3539 — each lane is added with both buckets ON at the configured
        // limit (inside the governor's bounds), so it carries a limit from
        // the transaction that creates it. The governor call below re-asserts
        // the same figures through its bounds-checked path, and is how the
        // limit is retuned later.
        RateLimiter.Config memory on = laneRateLimit(c.rateCapacity, c.rateRefill);

        for (uint256 i; i < c.laneChainIds.length; ++i) {
            uint256 cid = c.laneChainIds[i];
            uint64 selector = Deployments.ccipSelectorForChainId(cid);

            if (!pool.isSupportedChain(selector)) {
                pool.applyChainUpdates(
                    new uint64[](0),
                    laneAdd(selector, _remotePool(cid), _remoteToken(cid), c.rateCapacity, c.rateRefill)
                );
                console.log("  pool lane added -> chain", cid);
            }

            // Idempotent: re-asserts the limits on every run.
            VpfiPoolRateGovernor(c.rateGovernor).setLaneRateLimits(
                selector, on, on
            );
            console.log("  pool lane rate limits set -> chain", cid);
        }
    }

    /// @dev Enable VPFI as a Cross-Chain Token: register `admin` as the
    ///      token's CCIP administrator (via the owner-based module),
    ///      accept the role, and point the registry at the pool. Each
    ///      sub-step is guarded so a re-run after a partial failure is
    ///      safe.
    function _registerCct(Ctx memory c) internal {
        TokenAdminRegistry reg = TokenAdminRegistry(c.registry);

        // `registerAdminViaOwner` requires the caller to be the token's
        // `owner()`. The mirror VPFI is owned by `admin`, so that holds;
        // but the canonical `VPFIToken`'s owner can be a separate
        // governance / timelock key — in which case the call would revert
        // mid-broadcast and block `ccip-wire`. Pre-check ownership: if the
        // broadcasting admin is not the token owner, skip CCT registration
        // with a clear instruction (the token owner runs it separately —
        // see the cutover runbook §8) rather than reverting the whole pass.
        address tokenOwner = IOwner(c.localToken).owner();
        if (tokenOwner != c.admin) {
            console.log("CCT: SKIPPED - broadcasting admin is not the token owner.");
            console.log("  VPFI token:  ", c.localToken);
            console.log("  token owner: ", tokenOwner);
            console.log("  broadcaster: ", c.admin);
            console.log("  Register VPFI as a CCT as the token owner:");
            console.log("  registerAdminViaOwner, acceptAdminRole, setPool.");
            return;
        }

        TokenAdminRegistry.TokenConfig memory cfg =
            reg.getTokenConfig(c.localToken);

        if (cfg.administrator == address(0) && cfg.pendingAdministrator == address(0)) {
            RegistryModuleOwnerCustom(c.moduleOwner).registerAdminViaOwner(
                c.localToken
            );
            console.log("CCT: admin proposed via owner module.");
            cfg = reg.getTokenConfig(c.localToken);
        }

        if (cfg.pendingAdministrator == c.admin) {
            reg.acceptAdminRole(c.localToken);
            console.log("CCT: admin role accepted.");
        }

        if (reg.getPool(c.localToken) != c.pool) {
            reg.setPool(c.localToken, c.pool);
            console.log("CCT: registry pool set:", c.pool);
        } else {
            console.log("CCT: registry pool already set, skip.");
        }
    }

    /// @dev Canonical Base only: record the mirror chain ids the daily
    ///      reward broadcast fans out to. On Base every lane *is* a
    ///      mirror; the filter is belt-and-braces.
    function _setBroadcastDestinations(Ctx memory c) internal {
        if (!c.canonical) return;

        uint256 n;
        for (uint256 i; i < c.laneChainIds.length; ++i) {
            if (!_isCanonical(c.laneChainIds[i])) ++n;
        }
        uint256[] memory mirrors = new uint256[](n);
        uint256 k;
        for (uint256 i; i < c.laneChainIds.length; ++i) {
            if (!_isCanonical(c.laneChainIds[i])) {
                mirrors[k++] = c.laneChainIds[i];
            }
        }
        VaipakamRewardMessenger(payable(c.rewardMessenger))
            .setBroadcastDestinations(mirrors);
        console.log("Reward broadcast destinations set:", n);
    }

    /// @dev T-087 Sub 3.A — point the Diamond's TreasuryFacet at the
    ///      CCIP messenger + (on Base) at the BuybackRemittanceReceiver.
    ///      Without these calls, `remitBuyback` would revert
    ///      `CrossChainMessengerNotSet` even though the CcipMessenger
    ///      has the channel registered, and `absorbRemittance` would
    ///      reject every inbound delivery because the registered
    ///      receiver is unset (Codex Sub 3.A round-3 P1 #1).
    function _wireDiamondBuybackConfig(Ctx memory c) internal {
        address diamond =
            Deployments.readAddress(".diamond", "DIAMOND_ADDRESS");
        ITreasuryFacetCcip(diamond).setCrossChainMessenger(c.messenger);
        if (c.canonical) {
            ITreasuryFacetCcip(diamond).setBuybackRemittanceReceiver(
                c.localBuybackHandler
            );
            console.log("Diamond buyback receiver wired ->", c.localBuybackHandler);
        }
        console.log("Diamond crossChainMessenger wired ->", c.messenger);
    }

    /// @dev #776 — mirror only: authorize the local RewardRemittanceReceiver
    ///      as the caller of the Diamond's `onRewardBudgetReceivedD8` ingress.
    ///      Without this, the receiver forwards the VPFI but the ingress call
    ///      reverts `NotRewardRemittanceReceiver`, so CCIP parks the message as
    ///      re-executable (no funds lost) until it is wired. Base sends and so
    ///      needs no receiver — the `crossChainMessenger` it remits over is
    ///      already wired by {_wireDiamondBuybackConfig}.
    function _wireDiamondRewardBudgetConfig(Ctx memory c) internal {
        if (c.canonical) return;
        address diamond =
            Deployments.readAddress(".diamond", "DIAMOND_ADDRESS");
        IRewardRemittanceConfig(diamond).setRewardRemittanceReceiver(
            c.localRewardBudgetHandler
        );
        console.log(
            "Diamond reward-budget receiver wired ->",
            c.localRewardBudgetHandler
        );
    }

    /// @dev #1568 C2 — arm the Diamond's repatriation transport endpoint
    ///      for this chain's role: the receiver satellite on Base, the
    ///      sender satellite on a mirror (each side leaves the other
    ///      zero). Until this call the `RepatriationFacet` is dark by
    ///      design — every entry point reverts and the availability draw
    ///      pair stays inert.
    function _wireDiamondRepatriationConfig(Ctx memory c) internal {
        address diamond =
            Deployments.readAddress(".diamond", "DIAMOND_ADDRESS");
        // #1568 C2 (Codex #1618 r1→r7) — the lane-capacity bounds resolve
        // registry → active pool → lane membership → live bucket at every
        // check, so the only wiring either chain class needs is the CCIP
        // TokenAdminRegistry address (permanent Chainlink infrastructure).
        // No per-lane ceilings to derive, no capacity artifacts to record,
        // no cross-chain arming order, and a CCT pool rotation
        // auto-tracks: nothing can go stale, and the mainnet Safe path
        // (which reproduces on-chain calls but not local file writes) has
        // nothing to persist.
        IRepatriationConfig(diamond).setRepatriationTokenAdminRegistry(
            c.registry
        );
        console.log("Diamond repatriation registry armed ->", c.registry);
        if (c.canonical) {
            IRepatriationConfig(diamond).setRepatriationEndpoints(
                address(0), c.localReturnHandler
            );
            console.log(
                "Diamond repatriation receiver armed ->", c.localReturnHandler
            );
        } else {
            IRepatriationConfig(diamond).setRepatriationEndpoints(
                c.localReturnHandler, address(0)
            );
            console.log(
                "Diamond repatriation sender armed ->", c.localReturnHandler
            );
        }
    }

    // ── Helpers ──────────────────────────────────────────────────────────

    function _isCanonical(uint256 chainId) internal pure returns (bool) {
        return Deployments.isCanonicalVpfiChainId(chainId);
    }

    /// @dev A remote chain's VPFI token address — `.vpfiToken` on a
    ///      canonical chain, `.vpfiMirror` on a mirror — from the derivation
    ///      the launch declares the lane's peer with, so the two never
    ///      disagree. A cross-chain wire fails loud on a missing one.
    function _remoteToken(uint256 chainId) internal view returns (address t) {
        t = Deployments.vpfiLaneTokenOptionalForChain(chainId);
        require(
            t != address(0),
            string.concat("ConfigureCcip: chain ", vm.toString(chainId), "'s artifact records no VPFI token")
        );
    }

    /// @dev A remote chain's VPFI pool, from the same derivation.
    function _remotePool(uint256 chainId) internal view returns (address p) {
        p = Deployments.vpfiLanePoolOptionalForChain(chainId);
        require(
            p != address(0),
            string.concat("ConfigureCcip: chain ", vm.toString(chainId), "'s artifact records no vpfiTokenPool")
        );
    }

    /// @dev Wrap one `bytes` value into a single-element `bytes[]` — the
    ///      shape `TokenPool.ChainUpdate.remotePoolAddresses` expects.
    function _wrap(bytes memory b) internal pure returns (bytes[] memory arr) {
        arr = new bytes[](1);
        arr[0] = b;
    }
}
