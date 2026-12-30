// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibAccessControl} from "../libraries/LibAccessControl.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibPoolRange} from "../libraries/LibPoolRange.sol";
import {LibRetiredSelectors} from "../libraries/LibRetiredSelectors.sol";
import {LibLaunchCrossChainReadiness} from "./LibLaunchCrossChainReadiness.sol";
import {IOnChainVenue} from "../interfaces/IOnChainVenue.sol";
import {TestnetChains} from "../compliance/TestnetChains.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";

/// @dev The Timelock read the urgent-route check makes (#4273).
interface ILaunchUrgentApprovers {
    function getUrgentApprovers() external view returns (address[] memory);
}

/// @dev The Diamond reads the launch requirements need. Declared here rather
///      than imported from the facets so the readiness rule depends on the
///      Diamond's public surface only, never on a facet's implementation.
interface ILaunchReadableDiamond {
    function getTreasury() external view returns (address);
    function getSanctionsOracle() external view returns (address);
    function getPriceGuard() external view returns (address);
    function getSwapAdapters() external view returns (address[] memory);
    function getPaaAssets() external view returns (address[] memory);
    function isSwapAdapterDisabled(address adapter) external view returns (bool);
    function isLiquidityQuoteUsable(address quote) external view returns (bool);
    // forge-lint: disable-next-line(mixed-case-function)
    function getVPFIToken() external view returns (address);
    function getVaultBeacon() external view returns (address);
    function getRiskAccessUnlockCooldown() external view returns (uint64);
    function getRiskAccessGateEnabled() external view returns (bool);
    function assetRiskLevel(address asset) external view returns (uint8);
    function isFeeRiseWaiting() external view returns (bool);
    function getFusionLimitOrderProtocol() external view returns (address);
    function getCollateralListingExecutor() external view returns (address);
    function facetAddress(bytes4 selector) external view returns (address);
    function hasRole(bytes32 role, address account) external view returns (bool);
    function owner() external view returns (address);
    function roleEpoch() external view returns (uint64);
    function getRewardRole() external view returns (uint8 role);
    function getCurrentLapseScheduleVersion() external view returns (uint32);
    function getLapseSchedule(uint32 version)
        external
        view
        returns (uint64 lapseWindowSeconds, uint64 dispatchCutoffGap);
    function getInteractionHalfPoolForDay(uint256 day) external view returns (uint256);
    function getGovernorCommitState()
        external
        view
        returns (uint256 armedFromDay, uint256 outstandingFresh, uint256 outstandingRecycled, uint256 paidOutRecycled);
    function getInteractionCurrentDay() external view returns (uint256 day, bool active);
    function rewardCustodyActivated() external view returns (bool);
    function getDepthTierConfigBundle()
        external
        view
        returns (
            bool depthTieredLtvEnabled,
            uint256 liquiditySlippageBps,
            uint256 twapWindowSec,
            uint256 twapConsistencyBps,
            uint256 floorSizePad,
            uint256 tier1SizePad,
            uint256 tier2SizePad,
            uint256 tier3SizePad,
            uint256 tier1MaxInitLtvBps,
            uint256 tier2MaxInitLtvBps,
            uint256 tier3MaxInitLtvBps
        );
}

/**
 * @title LibLaunchReadiness
 * @notice The ONE statement of what a Diamond must have before it may be
 *         unpaused for the first time (#945, #946).
 *
 * @dev A Diamond is born paused and `DeployDiamond` leaves it paused. The
 *      value-configuring work happens in later deploy phases, so unpausing
 *      at the end of the contracts phase opened `createOffer` /
 *      `acceptOffer` to the public while no price feed was wired, no
 *      sanctions screen was set and no liquidation route existed.
 *
 *      Two readers share this list, so they can never disagree:
 *        - `Launch.s.sol` (and the deploy scripts' verify phases) read it
 *          off the live chain to decide whether to unpause or to print the
 *          Timelock proposal;
 *        - {LaunchGate} reads it again ON-CHAIN, inside the Timelock's
 *          execution of that proposal, so the first unpause of a
 *          Timelock-governed Diamond lands only if every requirement still
 *          holds at that moment, not merely when the proposal was printed
 *          a delay earlier.
 *      Both get the list from {compose}; the two cross-chain entries are
 *      read by {LibLaunchCrossChainReadiness}, which the gate hosts in a
 *      companion contract to stay within EIP-170 (#2975).
 *
 *      An address is never accepted on the strength of having code: each
 *      contract the Diamond depends on is probed through the interface it is
 *      registered for, because the Diamond's own reads fail OPEN on a wrong
 *      contract (a failing `isSanctioned` reads as "not sanctioned").
 *
 *      Nor is a configuration accepted on the strength of reading back
 *      itself. Which WETH, which VPFI pool and which CCIP lanes the chain
 *      should carry are DECLARED ({Declared}) and the chain is compared with
 *      them; the Timelock proposal carries the declaration in its calldata,
 *      so what the Governance Safe reviews is what the gate enforces.
 *
 *      A check is one of three things, and none is ever read as another:
 *        - met;
 *        - NOT met — the chain was read and the requirement is missing;
 *        - not checkable — the chain could not answer (no CCIP registry
 *          given, a read that reverted or returned a malformed answer), or
 *          nothing was declared to compare it against. Never read as met:
 *          the gate and a production launch refuse it, a testnet launch
 *          reports it.
 */
/// @dev #3205 part 2 — what the readiness check reads of the vault code and
///      the protocol registry it is built against.
interface ILaunchVaultBeacon {
    function implementation() external view returns (address);
}

/// @dev #3431 — the endpoints a vault implementation fixes in its code.
interface ILaunchVaultCode {
    function TREASURY() external view returns (address);
    function SEAPORT() external view returns (address);
    function ORDER_PROTOCOL() external view returns (address);
    function CONDUIT() external view returns (address);
    function CONDUIT_KEY() external view returns (bytes32);
    function PRICE_GUARD() external view returns (address);
    function PROTECTION() external view returns (address);
}

/// @dev Seaport's conduit controller, reached through the vault's Seaport.
interface ILaunchSeaport {
    function information() external view returns (string memory, bytes32, address);
}

interface ILaunchConduitController {
    function getConduit(bytes32 conduitKey) external view returns (address conduit, bool exists);
}

/// @dev The listing executor's Seaport and conduit allow-list.
interface ILaunchListingExecutor {
    function seaport() external view returns (address);
    function approvedConduits(address conduit) external view returns (bool);
}

/// @dev #3272 — what the readiness check reads of the price guard, the one
///      place WETH and the feed registry are configured.
interface ILaunchPriceGuard {
    function weth() external view returns (address);
    function feedRegistry() external view returns (address);
    function sequencerFeed() external view returns (address);
    // forge-lint: disable-next-line(mixed-case-function)
    function PAD_DENOMINATOR() external view returns (address);
    // forge-lint: disable-next-line(mixed-case-function)
    function ETH_DENOMINATOR() external view returns (address);
}

library LibLaunchReadiness {
    /// @dev Gas each interface probe of a third-party contract may spend (an
    ///      adapter's `adapterName()`, the oracle's `isSanctioned`, the CCIP
    ///      registry's `getPool` and the pool's lanes). A real
    ///      implementation answers well inside it; the bound keeps one
    ///      misbehaving registration from consuming the whole execution.
    uint256 internal constant PROBE_GAS = 200_000;

    /// @notice #3266 — the least risk-access wait a mainnet may launch with:
    ///         the wait between a wallet raising its own asset access (or
    ///         consenting to an illiquid pair) and the first deal that uses
    ///         it. The deploy sets this figure and the launch refuses less.
    ///         The setter's own floor (one hour on a mainnet) is lower on
    ///         purpose, so governance may shorten the wait after launch
    ///         through its delayed route; a launch never starts below it.
    uint64 internal constant MIN_LAUNCH_RISK_ACCESS_WAIT = 48 hours;

    /// @notice One readiness requirement and what the chain said about it.
    struct Check {
        string label;
        /// @dev The chain answered (the read succeeded and was well formed).
        bool checkable;
        /// @dev The requirement holds. Only meaningful when `checkable`.
        bool met;
        string detail;
    }

    /// @notice What the chain is checked AGAINST: the expectations the
    ///         launch declares, which the Timelock proposal carries in its
    ///         calldata for the Governance Safe to review (Codex #2686 r7).
    /// @dev A requirement read back from the configuration it is meant to
    ///      validate proves nothing: any lane set, any pool and any WETH
    ///      pass a check that only asks the chain about itself. So the
    ///      identity and completeness questions are answered against these
    ///      declared values, and only the on-chain shape (a bounded limiter,
    ///      an 18-decimal token, a price) is read from the chain alone.
    struct Declared {
        /// @dev The chain's CCIP `TokenAdminRegistry`; zero leaves the VPFI
        ///      pool unknown, so both CCIP checks are NOT CHECKED.
        address tokenAdminRegistry;
        /// @dev The VPFI pool the deployment artifact records
        ///      (`vpfiTokenPool`): the pool whose Timelock ownership and
        ///      rate-governor wiring the handover gate proved. Zero declares
        ///      no cross-chain VPFI.
        address vpfiPool;
        /// @dev The artifact's `VpfiPoolRateGovernor`: the only rate-limit
        ///      admin the declared pool may have, so every limit change stays
        ///      inside the governor's bounds.
        address rateGovernor;
        /// @dev Every lane the pool must carry, exactly (`CCIP_LANE_CHAIN_IDS`,
        ///      the list the ccip-wire phase wires), each with the peer it
        ///      must reach. Empty declares none.
        Lane[] lanes;
        /// @dev The WETH the proposal names for review. No on-chain record
        ///      says which token is the chain's bridged WETH9 (the
        ///      WETH policy (the price guard's Weth entry) names the bridge registry as the
        ///      source), so its identity is the reviewers' to establish; the
        ///      check refuses any other configured WETH.
        address weth;
        /// @dev The feed registry the artifact records (`feedRegistry`,
        ///      #2880): the chain's `VaipakamFeedRegistry`, whose owner and
        ///      veto the handover gate proved. The Diamond must price
        ///      through it and no other. Zero declares none.
        address feedRegistry;
        /// @dev The Diamond's VPFI is a burn/mint MIRROR (every chain but the
        ///      canonical one). A mirror token carries its own mint and burn
        ///      authority (`tokenPool()`), separate from the registry's
        ///      route, so the check also requires that slot to name the
        ///      routed pool and the token to be governed by the Diamond's
        ///      owner (Codex #2686 r12).
        bool mirrorToken;
        /// @dev The reward role the deployment intends for this chain
        ///      (#2920). The stored role is the configure step's output, so
        ///      reading it back alone cannot tell a Base Diamond whose reward
        ///      configure never ran from a chain that runs no rewards. The
        ///      zero value is {RewardRoleIntent.Undeclared}, never a role, so
        ///      a launch that forgets to declare is NOT CHECKED, not met.
        RewardRoleIntent rewardRole;
        /// @dev #4273 — the accounts the owner has decided may hold the
        ///      Timelock's urgent approver role at a production launch, from
        ///      the chain's reviewed exception file
        ///      (`deployments/<chain>/urgent-approver-exception.json`). Empty
        ///      (the default, and the owner's 2026-12-01 decision) declares the
        ///      urgent route off: any holder is then NOT MET on a production
        ///      chain. The proposal prints each declared account.
        address[] urgentApprovers;
        /// @dev How the keeper sends its confidence readings (#4454, launch
        ///      condition with PRC-546/553): privately, at varied times
        ///      within each hour. No chain record can show how a transaction
        ///      travelled, so this is the operator's declaration, carried in
        ///      the proposal for the Governance Safe to review against the
        ///      runbook. The zero value is {KeeperSendIntent.Undeclared}, so
        ///      a launch that forgets to declare is NOT CHECKED, not met.
        KeeperSendIntent keeperSend;
        /// @dev Whether payments that wait are looked after: a payment a
        ///      token refused stays in the paying side's vault, recorded for
        ///      whom it is owed to, until someone sends it on. Anyone may, but
        ///      a main network launches only with the keeper doing it and the
        ///      apps telling the party. Neither can be read from the chain, so
        ///      this is the operator's declaration for the Governance Safe to
        ///      review against the runbook. The zero value is
        ///      {WaitingPaymentsIntent.Undeclared}: NOT CHECKED, not met.
        WaitingPaymentsIntent waitingPayments;
    }

    /// @notice How a launch declares that payments a token refused are looked
    ///         after. `Served`: the keeper's passes that send them on are
    ///         armed for this network, and the apps tell the party that a
    ///         payment waits. `NotServed`: either is missing.
    enum WaitingPaymentsIntent {
        Undeclared,
        Served,
        NotServed
    }

    /// @notice How a launch declares the keeper sends its confidence
    ///         readings (#4454). `PrivateVaried`: a private route, at varied
    ///         times within each hour, and a skipped reading (with an alert)
    ///         when that route is down, never a public send. `Public`:
    ///         anything else.
    enum KeeperSendIntent {
        Undeclared,
        PrivateVaried,
        Public
    }

    /// @notice The reward role a launch declares for its chain (#2920).
    /// @dev Kept separate from `LibVaipakam.RewardRole` on purpose: its zero
    ///      member is `Canonical`, so an undeclared field would read as a
    ///      declaration that the chain is Base. `None` declares a deployment
    ///      with no reward stack, whose Diamond stays `Unconfigured`; no
    ///      launch may intend `Detached`.
    enum RewardRoleIntent {
        Undeclared,
        Canonical,
        Mirror,
        None
    }

    /// @notice One declared CCIP lane: the remote chain and the peer the
    ///         pool must reach there (Codex #2686 r11). A lane is a route only
    ///         with its peer: a selector whose remote pool is missing or wrong
    ///         fails every inbound message or sends outbound tokens to the
    ///         wrong asset, whatever its rate limits say.
    struct Lane {
        /// @dev The remote chain's CCIP selector.
        uint64 selector;
        /// @dev The pool on that chain the lane must accept, and only it
        ///      (that chain's artifact `vpfiTokenPool`). Zero declares none.
        address remotePool;
        /// @dev The VPFI token on that chain (`vpfiToken` on the canonical
        ///      chain, `vpfiMirror` on a mirror). Zero declares none.
        address remoteToken;
    }

    /// @notice How many calls `timelock` has executed
    ///         (`VaipakamTimelock.executedCalls`), as the launch binds it: a
    ///         launch proposed at one count executes only while no other
    ///         Timelock call has completed (Codex #2686 r12). `readable` is
    ///         false when the account does not answer with one word that
    ///         fits a uint64.
    function timelockCalls(address timelock) internal view returns (bool readable, uint64 calls) {
        (bool ok, bytes memory ret) =
            timelock.staticcall{gas: PROBE_GAS}(abi.encodeWithSignature("executedCalls()"));
        if (!ok || ret.length != 32 || uint256(bytes32(ret)) > type(uint64).max) return (false, 0);
        return (true, uint64(uint256(bytes32(ret))));
    }

    /// @notice Reads every launch requirement off the live chain.
    /// @param diamond The Diamond to read.
    /// @param declared What the chain must match (see {Declared}). The VPFI
    ///        pool is read FROM the registry, for the token the Diamond
    ///        itself records, and then compared with the declared one, so
    ///        no pool address is ever taken on trust.
    function check(address diamond, Declared memory declared) internal view returns (Check[] memory checks) {
        return compose(
            diamond, declared, LibLaunchCrossChainReadiness.checks(diamond, declared), priceChecks(diamond, declared)
        );
    }

    /// @notice The price and route requirements, in the order {compose}
    ///         places them: the price feed, the swap route, the WETH quote
    ///         route, the feed registry, the confidence read reach, the
    ///         sequencer uptime feed, then the access levels.
    /// @dev A group of its own only so that {LaunchGate} can host it in a
    ///      companion contract ({LaunchPriceChecks}), as it does the
    ///      cross-chain pair: the whole list in one contract exceeds EIP-170.
    ///      {check} reads it in-line, so the script and the gate read the
    ///      same rows in the same order.
    function priceChecks(address diamond, Declared memory declared) internal view returns (Check[7] memory p) {
        p[0] = _priceFeed(diamond, declared.weth);
        p[1] = _swapRoute(diamond);
        p[2] = _wethQuoteRoute(diamond);
        p[3] = _feedRegistry(diamond, declared.feedRegistry);
        p[4] = _readReach(diamond);
        p[5] = _sequencerFeed(diamond);
        p[6] = _accessLevels(diamond);
    }

    /// @notice The ONE list: the Diamond's own requirements read here, with
    ///         the two cross-chain ones ({LibLaunchCrossChainReadiness})
    ///         placed in their slots.
    /// @dev {check} passes the cross-chain pair read in-line; {LaunchGate}
    ///      passes the pair its companion contract read, because one
    ///      contract carrying every check exceeds EIP-170 (#2975). Either
    ///      way the list, its order and every other entry come from here.
    /// @param crossChain The VPFI pool check, then the CCIP lanes check, as
    ///        {LibLaunchCrossChainReadiness.checks} returns them.
    /// @param price The price and route rows, as {priceChecks} returns them
    ///        ({LaunchGate} passes the ones its second companion read).
    function compose(address diamond, Declared memory declared, Check[2] memory crossChain, Check[7] memory price)
        internal
        view
        returns (Check[] memory checks)
    {
        checks = new Check[](22);
        checks[0] = _treasury(diamond);
        checks[1] = _sanctions(diamond);
        checks[2] = price[0];
        checks[3] = price[1];
        checks[4] = crossChain[0];
        checks[5] = crossChain[1];
        checks[6] = price[2];
        checks[7] = price[3];
        checks[8] = _lapseSchedule(diamond);
        checks[9] = _rewardRole(diamond, declared.rewardRole);
        checks[10] = _vaultEndpoints(diamond);
        checks[11] = _rewardCapArmed(diamond);
        checks[12] = _riskAccessWait(diamond);
        checks[13] = _rewardCustodyActive(diamond);
        checks[14] = _urgentRouteOff(diamond, declared.urgentApprovers);
        checks[15] = price[4];
        checks[16] = _keeperSend(declared.keeperSend);
        checks[17] = _waitingPayments(declared.waitingPayments);
        checks[18] = _noFeeRiseWaiting(diamond);
        checks[19] = price[5];
        checks[20] = price[6];
        checks[21] = _noIdentitySurface(diamond);
    }

    /// @notice Whether every check was answered and met.
    function allMet(Check[] memory checks) internal pure returns (bool) {
        for (uint256 i; i < checks.length; ++i) {
            if (!checks[i].checkable || !checks[i].met) return false;
        }
        return true;
    }

    /// @notice Whether every ANSWERED check was met (unanswered ones aside).
    function noneUnmet(Check[] memory checks) internal pure returns (bool) {
        for (uint256 i; i < checks.length; ++i) {
            if (checks[i].checkable && !checks[i].met) return false;
        }
        return true;
    }

    /// @notice The first Diamond role (`LibAccessControl.knownRoles()`)
    ///         `account` holds, if any. A handed-over Diamond's deploy key
    ///         holds none (#669); the launch refuses until that is so.
    function firstRoleHeld(address diamond, address account) internal view returns (bool held, bytes32 role) {
        bytes32[] memory roles = LibAccessControl.knownRoles();
        for (uint256 i; i < roles.length; ++i) {
            if (ILaunchReadableDiamond(diamond).hasRole(roles[i], account)) return (true, roles[i]);
        }
    }

    /// @notice The one-word state a check is printed with.
    function verdict(Check memory c) internal pure returns (string memory) {
        if (!c.checkable) return "NOT CHECKED";
        return c.met ? "met" : "NOT MET";
    }

    // ─── The requirements ──────────────────────────────────────────────

    /// @dev #3717 — the wait between a wallet raising its own asset access (or
    ///      consenting to an illiquid pair) and the first deal that uses it.
    ///      At zero, a website can walk a new user through "raise access, then
    ///      deal" in one sitting, which is the one case the wait exists for.
    ///      The setting's storage default is zero, so a mainnet launch
    ///      refuses until the deploy has set it, and it refuses any value
    ///      under {MIN_LAUNCH_RISK_ACCESS_WAIT} (#3266), not only zero: the
    ///      setter allows a mainnet value down to one hour, which is not the
    ///      wait the launch promises. A testnet may run any value and is
    ///      reported met with the figure.
    function _riskAccessWait(address diamond) private view returns (Check memory c) {
        c.label = "risk access wait set";
        try ILaunchReadableDiamond(diamond).getRiskAccessUnlockCooldown() returns (uint64 wait) {
            c.checkable = true;
            c.met = wait >= MIN_LAUNCH_RISK_ACCESS_WAIT || TestnetChains.isTestnet(block.chainid);
            c.detail = string.concat(
                "getRiskAccessUnlockCooldown() is ",
                Strings.toString(wait),
                c.met
                    ? " seconds"
                    : wait == 0
                        ? " seconds: a raised access level would be usable at once on a mainnet"
                        : string.concat(
                            " seconds: a mainnet launches with at least ",
                            Strings.toString(MIN_LAUNCH_RISK_ACCESS_WAIT),
                            " seconds"
                        )
            );
        } catch {
            c.detail = "getRiskAccessUnlockCooldown() unreadable";
        }
    }

    /// @dev A network opens at the fees it shows. An announced rise that has
    ///      not applied yet would reach loans opened after its date, so the
    ///      launch waits until it applies or is withdrawn. On a testnet the
    ///      row states it and is met.
    function _noFeeRiseWaiting(address diamond) private view returns (Check memory c) {
        c.label = "no fee rise is waiting";
        try ILaunchReadableDiamond(diamond).isFeeRiseWaiting() returns (bool waiting) {
            c.checkable = true;
            c.met = !waiting || TestnetChains.isTestnet(block.chainid);
            c.detail = waiting ? "a fee rise is announced and not in force yet" : "every fee is in force";
        } catch {
            c.detail = "isFeeRiseWaiting() unreadable";
        }
    }

    /// @dev #4454 — the band and the probe slippage must keep a 0.05% pool's
    ///      whole reach within one pool's read bound
    ///      (`LibPoolRange.READ_CEILING`), or a confidence reading could stop
    ///      short on the finest common fee tier. ConfigFacet refuses such a
    ///      setting when it is made; this reads the settings as they stand.
    function _readReach(address diamond) private view returns (Check memory c) {
        c.label = "confidence read reach";
        try ILaunchReadableDiamond(diamond).getDepthTierConfigBundle() returns (
            bool, uint256 slip, uint256, uint256 band, uint256, uint256, uint256, uint256, uint256, uint256, uint256
        ) {
            uint256 reach = LibPoolRange.fiveBpReach(band, slip);
            c.checkable = true;
            c.met = reach <= LibPoolRange.READ_CEILING;
            c.detail = string.concat(
                "0.05% tier reach ",
                Strings.toString(reach),
                " reads, ceiling ",
                Strings.toString(LibPoolRange.READ_CEILING)
            );
        } catch {
            c.detail = "getDepthTierConfigBundle() unreadable";
        }
    }

    /// @dev #4454 — keeper readings go by private send at varied times in
    ///      each hour on a mainnet (a public send lets a watcher move
    ///      liquidity around the reading). Declared, not read: see
    ///      {Declared.keeperSend}. A testnet is met with any declaration.
    function _keeperSend(KeeperSendIntent intent) private view returns (Check memory c) {
        c.label = "keeper readings sent privately";
        if (intent == KeeperSendIntent.Undeclared) {
            c.detail = "keeper send route not declared";
            return c;
        }
        c.checkable = true;
        c.met = intent == KeeperSendIntent.PrivateVaried || TestnetChains.isTestnet(block.chainid);
        c.detail = intent == KeeperSendIntent.PrivateVaried
            ? "declared private, varied times"
            : "declared public: a mainnet needs private sends";
    }

    /// @dev Payments a token refused are sent on by the keeper and shown to
    ///      the party. Declared, not read: see {Declared.waitingPayments}. A
    ///      testnet is met with any declaration.
    function _waitingPayments(WaitingPaymentsIntent intent) private view returns (Check memory c) {
        c.label = "waiting payments looked after";
        if (intent == WaitingPaymentsIntent.Undeclared) {
            c.detail = "not declared";
            return c;
        }
        c.checkable = true;
        c.met = intent == WaitingPaymentsIntent.Served || TestnetChains.isTestnet(block.chainid);
        c.detail = intent == WaitingPaymentsIntent.Served
            ? "declared: the keeper sends them on, the apps say so"
            : "declared not served: a mainnet needs the keeper passes and the apps' notice";
    }

    /// @dev #3431 — every vault pays or approves only the endpoints fixed in
    ///      its CODE. One that differs from the Diamond's own setting would
    ///      refuse every fee, swap-to-repay fill or listing fill, each with a
    ///      named error but only once a user tried. So the launch refuses
    ///      first: its order protocol must be the Diamond's 1inch protocol, and, once a listing
    ///      executor is configured, its Seaport the executor's and its conduit
    ///      one the executor allows. Its conduit key must resolve, through its
    ///      Seaport's conduit controller, to its conduit. The treasury is not
    ///      compared: since #3569 the Diamond's treasury IS the vault code's
    ///      `TREASURY`, so there is no second copy to disagree; the code must
    ///      still be readable, and "treasury set" checks it is not zero.
    function _vaultEndpoints(address diamond) private view returns (Check memory c) {
        c.label = "vault endpoints match";
        ILaunchReadableDiamond d = ILaunchReadableDiamond(diamond);
        address impl;
        try d.getVaultBeacon() returns (address beacon) {
            try ILaunchVaultBeacon(beacon).implementation() returns (address i) {
                impl = i;
            } catch {
                c.detail = "the vault beacon's implementation() is unreadable";
                return c;
            }
        } catch {
            c.detail = "getVaultBeacon() unreadable";
            return c;
        }
        ILaunchVaultCode v = ILaunchVaultCode(impl);
        try v.TREASURY() returns (address) {
            c.checkable = true;
        } catch {
            c.detail = "the vault code fixes no endpoints (TREASURY() unreadable)";
            return c;
        }
        try d.getFusionLimitOrderProtocol() returns (address lop) {
            if (lop != address(0) && lop != v.ORDER_PROTOCOL()) {
                c.detail = "the vault code's ORDER_PROTOCOL is not the Diamond's 1inch order protocol: every swap-to-repay commit would be refused";
                return c;
            }
        } catch {}
        // #3272 part 2 — the vault code's price guard is the one the Diamond
        // prices through (the registry's PRICE_GUARD, read by the Diamond).
        try d.getPriceGuard() returns (address g) {
            if (g != v.PRICE_GUARD()) {
                c.detail = "the vault code's PRICE_GUARD is not the guard the Diamond prices through";
                return c;
            }
        } catch {}
        // #3379 B2 — the protected-mode code every vault delegatecalls.
        address protection = v.PROTECTION();
        if (protection == address(0) || protection.code.length == 0) {
            c.detail = "the vault code fixes no VaultProtection code: protected mode would refuse every write";
            return c;
        }
        if (!_conduitKeyResolves(v)) {
            c.detail = "the vault code's CONDUIT_KEY does not resolve to its CONDUIT: every listing would be refused";
            return c;
        }
        try d.getCollateralListingExecutor() returns (address executor) {
            if (executor != address(0)) {
                ILaunchListingExecutor x = ILaunchListingExecutor(executor);
                if (x.seaport() != v.SEAPORT()) {
                    c.detail = "the vault code's SEAPORT is not the listing executor's: no listing could be signed";
                    return c;
                }
                if (!x.approvedConduits(v.CONDUIT())) {
                    c.detail = "the listing executor does not allow the vault code's CONDUIT: every listing would be refused";
                    return c;
                }
            }
        } catch {}
        c.met = true;
        c.detail = "the vault code's order protocol, price guard, Seaport and conduit match the Diamond's";
    }

    /// @dev #3431 — whether the vault code's conduit key resolves, through
    ///      its own Seaport's conduit controller, to the conduit it fixes. A
    ///      Seaport without code (a local chain) has nothing to resolve against
    ///      and passes; any failed read does not.
    function _conduitKeyResolves(ILaunchVaultCode v) private view returns (bool) {
        address seaport = v.SEAPORT();
        if (seaport.code.length == 0) return true;
        try ILaunchSeaport(seaport).information() returns (string memory, bytes32, address controller) {
            try ILaunchConduitController(controller).getConduit(v.CONDUIT_KEY()) returns (address conduit, bool exists) {
                return exists && conduit != address(0) && conduit == v.CONDUIT();
            } catch {
                return false;
            }
        } catch {
            return false;
        }
    }

    function _treasury(address diamond) private view returns (Check memory c) {
        c.label = "treasury set";
        try ILaunchReadableDiamond(diamond).getTreasury() returns (address t) {
            c.checkable = true;
            c.met = t != address(0);
            c.detail = c.met ? "getTreasury() is set" : "getTreasury() is the zero address";
        } catch {
            c.detail = "getTreasury() unreadable";
        }
    }

    /// @dev #2909 — on the canonical reward chain every day freezes the lapse
    ///      schedule in force when it finalizes, and keeps it. Version 0
    ///      means "never lapses, no dispatch cutoff": a zeroed day nobody
    ///      compensates would stay open for good, holding the claim cursor
    ///      behind it, and Base would enforce no cutoff on manual
    ///      compensation. A schedule set after launch cannot reach the days
    ///      already finalized, so it is a launch requirement, not a tuning
    ///      step. Only Base sets one (it rides the kind-10 broadcast to
    ///      every mirror), so on any other role the requirement does not
    ///      apply, and the detail names the role it found.
    function _lapseSchedule(address diamond) private view returns (Check memory c) {
        c.label = "zeroed-day lapse schedule in force";
        uint8 role;
        try ILaunchReadableDiamond(diamond).getRewardRole() returns (uint8 r) {
            role = r;
        } catch {
            c.detail = "getRewardRole() unreadable";
            return c;
        }
        if (role != 0) {
            c.checkable = true;
            c.met = true;
            c.detail = string.concat(
                "does not apply: the reward role is ",
                _roleName(role),
                ", and only the canonical reward chain sets a lapse schedule"
            );
            return c;
        }
        try ILaunchReadableDiamond(diamond).getCurrentLapseScheduleVersion() returns (uint32 v) {
            if (v == 0) {
                c.checkable = true;
                c.detail = "no lapse schedule is set: every day finalized now would never lapse and carry no dispatch cutoff";
                return c;
            }
            try ILaunchReadableDiamond(diamond).getLapseSchedule(v) returns (uint64 window, uint64 gap) {
                c.checkable = true;
                c.met = true;
                c.detail = string.concat(
                    "version ",
                    Strings.toString(v),
                    ": days lapse ",
                    Strings.toString(window),
                    "s after finalizing, compensation dispatch closes ",
                    Strings.toString(gap),
                    "s before"
                );
            } catch {
                c.detail = "getLapseSchedule(version) unreadable";
            }
        } catch {
            c.detail = "getCurrentLapseScheduleVersion() unreadable";
        }
    }

    /// @dev #2920 — the reward role is the configure step's output, so it is
    ///      compared with the role the launch DECLARES for the chain, never
    ///      with itself. Read alone, a Base Diamond whose reward configure
    ///      did not run, or stopped partway, reads `Unconfigured` and every
    ///      reward check downstream of it (the lapse schedule above among
    ///      them) says it does not apply, which is true of the stored role
    ///      and hides that the role is wrong for the chain. `Detached` is
    ///      never an intended state, so it is NOT MET under every
    ///      declaration.
    function _rewardRole(address diamond, RewardRoleIntent intent) private view returns (Check memory c) {
        c.label = "the reward role is the one the launch declares";
        uint8 role;
        try ILaunchReadableDiamond(diamond).getRewardRole() returns (uint8 r) {
            role = r;
        } catch {
            c.detail = "getRewardRole() unreadable";
            return c;
        }
        if (role > 3) {
            c.detail = "getRewardRole() returned an unknown role";
            return c;
        }
        if (intent == RewardRoleIntent.Undeclared) {
            c.detail = string.concat(
                "no reward role declared to compare the Diamond's (", _roleName(role), ") against"
            );
            return c;
        }
        // The stored role each declaration expects: Canonical 0, Mirror 1,
        // and a deployment with no reward stack stays Unconfigured (2).
        uint8 expected = intent == RewardRoleIntent.Canonical ? 0 : intent == RewardRoleIntent.Mirror ? 1 : 2;
        c.checkable = true;
        c.met = role == expected;
        if (c.met) {
            c.detail = intent == RewardRoleIntent.Canonical
                ? "the Diamond is the canonical reward chain, as declared"
                : intent == RewardRoleIntent.Mirror
                    ? "the Diamond is a reward mirror, as declared"
                    : "the Diamond runs no rewards (Unconfigured), as declared for a deployment with no reward messenger";
            return c;
        }
        c.detail = intent == RewardRoleIntent.None
            ? string.concat(
                "the reward role is ",
                _roleName(role),
                ", but the launch declares no reward stack (the deployment records no reward messenger)"
            )
            : string.concat(
                "the reward role is ",
                _roleName(role),
                ", but the launch declares ",
                intent == RewardRoleIntent.Canonical ? "Canonical" : "Mirror",
                ": run the reward configure step (ConfigureRewardReporter)"
            );
    }

    /// @dev #3360 — on the canonical reward chain every reward day that can
    ///      carry a loan must be an ARMED day (`governorCommitArmedFromDay`,
    ///      D*), where each loan's reward is bounded by its own fee-linked
    ///      loan-side cap. A day before D* runs the legacy per-ETH cap, under
    ///      which a wallet lending to its own second wallet earns more VPFI
    ///      than it pays in fees once VPFI is worth a few cents. The Diamond
    ///      is paused until this launch, so no loan exists before it: the
    ///      check asks that D* is set, that the reward clock runs, and that
    ///      today is D* or later. D* can only be set to a future day, so the
    ///      clock must start at least that many days before the launch.
    ///      Since #3360 part B a MIRROR's loans carry the same cap, so the
    ///      check applies there too, with one difference: a mirror does not
    ///      set D*, it adopts it from the first broadcast of Base's that
    ///      carries it (`RewardReporterFacet`). So a mirror launches only once
    ///      Base has armed the cap AND that broadcast has landed, and on or
    ///      after D*; otherwise its first loans would earn under the legacy
    ///      cap there. An Unconfigured or Detached Diamond runs no reward
    ///      days, and the check does not apply.
    function _rewardCapArmed(address diamond) private view returns (Check memory c) {
        c.label = "the fee-linked reward cap is armed before any loan";
        ILaunchReadableDiamond d = ILaunchReadableDiamond(diamond);
        uint8 role;
        try d.getRewardRole() returns (uint8 r) {
            role = r;
        } catch {
            c.detail = "getRewardRole() unreadable";
            return c;
        }
        if (role > 1) {
            c.checkable = true;
            c.met = true;
            c.detail = string.concat(
                "does not apply: the reward role is ",
                _roleName(role),
                ", which runs no reward days"
            );
            return c;
        }
        uint256 armedFrom;
        try d.getGovernorCommitState() returns (uint256 a, uint256, uint256, uint256) {
            armedFrom = a;
        } catch {
            c.detail = "getGovernorCommitState() unreadable";
            return c;
        }
        (bool clockRead, uint256 today, bool active) = _rewardDay(d);
        if (!clockRead) {
            c.detail = "getInteractionCurrentDay() unreadable";
            return c;
        }
        c.checkable = true;
        if (armedFrom == 0) {
            c.detail = role == 0
                ? "the reward cap is not armed (setGovernorCommitArmedFromDay): every reward day would run the legacy per-ETH cap, which self-loans can profit from"
                : "this mirror has not received the reward cap's first armed day: arm it on Base (setGovernorCommitArmedFromDay) and launch after Base's next broadcast lands here";
            return c;
        }
        if (!active) {
            c.detail = string.concat(
                "the reward cap is armed from reward day ",
                Strings.toString(armedFrom),
                ", but the reward clock has not started (setInteractionLaunchTimestamp), so that day cannot have begun"
            );
            return c;
        }
        if (today < armedFrom) {
            c.detail = string.concat(
                "today is reward day ",
                Strings.toString(today),
                ", before the cap's first armed day ",
                Strings.toString(armedFrom),
                ": a loan opened now would earn under the legacy per-ETH cap; launch on that day or later"
            );
            return c;
        }
        c.met = true;
        c.detail = string.concat(
            "armed from reward day ",
            Strings.toString(armedFrom),
            " and today is day ",
            Strings.toString(today),
            ", so every reward day a loan can reach is capped"
        );
    }

    /// @dev #3971 — on a chain with reward days (Canonical or Mirror) the
    ///      platform's custody of reward tokens must be ACTIVE before the
    ///      first unpause. Until it is, the reward reads and debits run on
    ///      the Diamond's own balance, where any VPFI that reached the
    ///      Diamond outside a step would be spendable by a reward path; once
    ///      it is, they run on the bound holder's attributed rows only. The
    ///      fresh deploy's configure step activates it while the Diamond is
    ///      still paused (`ActivateRewardCustody.fresh`); a chain whose
    ///      reward ledger already moved uses the ceremony instead
    ///      (`ActivateRewardCustody.run` / `stage`). A Diamond that runs no
    ///      reward days (Unconfigured, Detached) keeps Diamond custody by
    ///      design, and the check does not apply; Detached is refused by the
    ///      reward role check.
    function _rewardCustodyActive(address diamond) private view returns (Check memory c) {
        c.label = "reward custody is active";
        ILaunchReadableDiamond d = ILaunchReadableDiamond(diamond);
        uint8 role;
        try d.getRewardRole() returns (uint8 r) {
            role = r;
        } catch {
            c.detail = "getRewardRole() unreadable";
            return c;
        }
        if (role > 3) {
            c.detail = "getRewardRole() returned an unknown role";
            return c;
        }
        if (role > 1) {
            c.checkable = true;
            c.met = true;
            c.detail = string.concat(
                "does not apply: the reward role is ",
                _roleName(role),
                ", which keeps no reward custody"
            );
            return c;
        }
        bool activated;
        try d.rewardCustodyActivated() returns (bool a) {
            activated = a;
        } catch {
            c.detail = "rewardCustodyActivated() unreadable";
            return c;
        }
        c.checkable = true;
        c.met = activated;
        c.detail = activated
            ? string.concat("the ", _roleName(role), " chain's reward custody is active")
            : string.concat(
                "the ",
                _roleName(role),
                " chain's reward custody is not active: reward reads and debits would run on the Diamond's own balance; run the configure step's activation (ActivateRewardCustody fresh) while the Diamond is paused"
            );
    }

    /// @dev #4273 — the Timelock's urgent route stays off at a production
    ///      launch (owner decision 2026-12-01: off until the Safes have
    ///      separate signers). Reads the holders of the urgent approver role
    ///      from the Timelock that owns the Diamond, never from the
    ///      environment, so a Timelock deployed with the route on is caught
    ///      however it was made. A holder passes only when the launch's
    ///      reviewed exception names it (the printed proposal names the
    ///      allowed accounts). An owner with no code is no Timelock, so it
    ///      has no urgent route at all; who owns the Diamond is the handover
    ///      checks' question, and a production launch refuses before the
    ///      handover anyway. An owner contract that cannot report its holders
    ///      is NOT CHECKED, never read as none. A testnet may run the route.
    function _urgentRouteOff(address diamond, address[] memory allowed) private view returns (Check memory c) {
        c.label = "the Timelock's urgent route is off";
        address timelock;
        try ILaunchReadableDiamond(diamond).owner() returns (address o) {
            timelock = o;
        } catch {
            c.detail = "owner() unreadable";
            return c;
        }
        if (timelock.code.length == 0) {
            c.checkable = true;
            c.met = true;
            c.detail = "owner has no code: no urgent route";
            return c;
        }
        address[] memory holders;
        try ILaunchUrgentApprovers(timelock).getUrgentApprovers{gas: PROBE_GAS}() returns (address[] memory h) {
            holders = h;
        } catch {
            c.detail = "getUrgentApprovers() unreadable";
            return c;
        }
        c.checkable = true;
        c.met = true;
        c.detail = string.concat(Strings.toString(holders.length), " urgent approver(s)");
        if (holders.length == 0 || TestnetChains.isTestnet(block.chainid)) return c;
        for (uint256 i; i < holders.length; ++i) {
            if (!_contains(allowed, holders[i])) {
                c.met = false;
                c.detail = string.concat(
                    Strings.toHexString(holders[i]),
                    " is an urgent approver not in urgent-approver-exception.json: revoke it"
                );
                return c;
            }
        }
        c.detail = string.concat(c.detail, ", all in the exception");
    }

    function _contains(address[] memory list, address a) private pure returns (bool) {
        for (uint256 i; i < list.length; ++i) {
            if (list[i] == a) return true;
        }
        return false;
    }

    /// @dev The reward clock, read in its own frame. `read` is false when the
    ///      Diamond does not answer.
    function _rewardDay(ILaunchReadableDiamond d) private view returns (bool read, uint256 today, bool active) {
        try d.getInteractionCurrentDay() returns (uint256 day, bool a) {
            return (true, day, a);
        } catch {
            return (false, 0, false);
        }
    }

    /// @dev `LibVaipakam.RewardRole` by number, as `getRewardRole` returns
    ///      it: 0 Canonical, 1 Mirror, 2 Unconfigured, 3 Detached.
    function _roleName(uint8 role) private pure returns (string memory) {
        return role == 0
            ? "Canonical"
            : role == 1 ? "Mirror" : role == 2 ? "Unconfigured" : role == 3 ? "Detached" : "unknown";
    }

    /// @dev The build carries no identity tiers and no country-pair rule. A
    ///      Diamond that routes any selector of that surface was built from
    ///      another tree and is refused. Read through the loupe, one selector
    ///      at a time; the detail names the first one found.
    function _noIdentitySurface(address diamond) private view returns (Check memory c) {
        c.label = "no identity or country-pair surface routed";
        bytes4[] memory retired = LibRetiredSelectors.identitySurface();
        for (uint256 i; i < retired.length; ++i) {
            try ILaunchReadableDiamond(diamond).facetAddress(retired[i]) returns (address host) {
                if (host != address(0)) {
                    c.checkable = true;
                    c.detail = string.concat(
                        "selector ",
                        Strings.toHexString(uint256(uint32(retired[i])), 4),
                        " is routed: an identity or country-pair entry this build does not carry"
                    );
                    return c;
                }
            } catch {
                c.detail = "facetAddress(bytes4) unreadable";
                return c;
            }
        }
        c.checkable = true;
        c.met = true;
        c.detail = "none of the identity or country-pair selectors is routed";
    }

    /// @dev Until a sanctions oracle is set, every wallet reads as not
    ///      sanctioned (#946). Required on every chain the retail product
    ///      runs on. The Diamond asks it two questions, the whole screen
    ///      (`isSanctioned`, opening steps) and its own record alone
    ///      (`listedByOwnList`, every other step, PLT-067), and reads a failed
    ///      or malformed answer as an outage. So the oracle must answer both,
    ///      for the Diamond's own address, with a well-formed boolean.
    function _sanctions(address diamond) private view returns (Check memory c) {
        c.label = "sanctions oracle set";
        try ILaunchReadableDiamond(diamond).getSanctionsOracle() returns (address o) {
            c.checkable = true;
            if (o == address(0)) {
                c.detail = "getSanctionsOracle() is the zero address: every wallet would read as unsanctioned";
            } else if (o.code.length == 0) {
                c.detail = "getSanctionsOracle() names an address with no code";
            } else if (!_answersIsSanctioned(o, diamond, "isSanctioned(address)") || !_answersIsSanctioned(o, diamond, "listedByOwnList(address)")) {
                c.detail = "getSanctionsOracle() names a contract that does not answer isSanctioned(address) and listedByOwnList(address) with a boolean: the Diamond would read its list as unreadable";
            } else {
                c.met = true;
                c.detail = "getSanctionsOracle() answers both reads";
            }
        } catch {
            c.detail = "getSanctionsOracle() unreadable";
        }
    }

    /// @dev The ETH reference feed is the anchor every price conversion in
    ///      the risk engine goes through: it prices WETH directly, and every
    ///      asset/ETH fallback multiplies against it. So the requirement is
    ///      that the Diamond's OWN oracle prices WETH now, read through
    ///      `getAssetPriceStatus` — the classification every flow reads —
    ///      rather than a restatement of the oracle's acceptance rules (round
    ///      shape, timestamps, staleness, the sequencer, the secondary quorum,
    ///      the Pyth cross-check) that would drift from them. A price that is
    ///      missing, stale or distrusted at the moment of the read is NOT
    ///      MET: the Diamond could not price anything ETH-anchored then.
    ///
    ///      That price alone says nothing about WHICH token is configured:
    ///      the oracle prices whatever address is stored as WETH from the
    ///      ETH feed without touching it (Codex #2686 r7). So the configured
    ///      WETH must first be the declared one, and a contract answering
    ///      `decimals()` with 18, which an EOA or an unrelated contract
    ///      stored by mistake does not.
    function _priceFeed(address diamond, address declaredWeth) private view returns (Check memory c) {
        c.label = "WETH is the declared token and priced";
        (bool found, address weth) = _guardWeth(diamond);
        if (!found) {
            c.detail = "the Diamond's price guard or its WETH is unreadable (getPriceGuard)";
            return c;
        }
        if (weth == address(0)) {
            c.checkable = true;
            c.detail = "no WETH configured in the price guard (its Weth entry): run the configure phase";
            return c;
        }
        if (declaredWeth == address(0)) {
            c.detail = "no WETH declared to compare the configured one against";
            return c;
        }
        c.checkable = true;
        if (weth != declaredWeth) {
            c.detail = "the configured WETH is not the declared one";
            return c;
        }
        if (!_answersEighteenDecimals(weth)) {
            c.detail = "the configured WETH is not a contract answering decimals() with 18";
            return c;
        }
        (bool ok, bytes memory ret) = diamond.staticcall(abi.encodeWithSignature("getAssetPriceStatus(address)", weth));
        if (!ok || ret.length != 96) {
            c.checkable = false;
            c.detail = "getAssetPriceStatus(weth) unreadable";
            return c;
        }
        uint256 status = abi.decode(ret, (uint256));
        if (status > 2) {
            c.checkable = false;
            c.detail = "getAssetPriceStatus(weth) returned an unknown status";
            return c;
        }
        c.met = status == 0;
        c.detail = status == 0
            ? "the declared WETH is configured, and the Diamond's oracle prices it from the ETH reference feed"
            : status == 1
                ? "the Diamond's oracle has no usable WETH price now (ETH feed unset, stale or not positive, or the sequencer down): run the configure phase, or wait for a fresh round"
                : "the Diamond's oracle distrusts the WETH price (the secondary oracles or the Pyth cross-check disagree)";
    }

    /// @dev A liquidation with no working swap adapter has nowhere to sell.
    ///      `addSwapAdapter` checks only for zero and duplicates, so a
    ///      registration is counted only when it is on, has code, and answers
    ///      `ISwapAdapter.adapterName()` with a non-empty string — an EOA or
    ///      an unrelated contract registered by mistake is not a route.
    ///
    ///      One venue may be turned off in an incident, and an outside quote
    ///      service may fail. So a mainnet needs two that are on, one of them
    ///      selling with chain data alone ({IOnChainVenue}). A testnet needs
    ///      one.
    function _swapRoute(address diamond) private view returns (Check memory c) {
        c.label = "swap route registered";
        bool testnet = TestnetChains.isTestnet(block.chainid);
        try ILaunchReadableDiamond(diamond).getSwapAdapters() returns (address[] memory adapters) {
            uint256 on;
            bool onChain;
            for (uint256 i; i < adapters.length; ++i) {
                try ILaunchReadableDiamond(diamond).isSwapAdapterDisabled(adapters[i]) returns (bool disabled) {
                    if (disabled || !_answersAdapterName(adapters[i])) continue;
                    ++on;
                    onChain = onChain || _sellsWithoutOutsideQuote(adapters[i]);
                } catch {
                    c.detail = "isSwapAdapterDisabled() unreadable";
                    return c;
                }
            }
            c.checkable = true;
            c.met = testnet ? on != 0 : on > 1 && onChain;
            c.detail = on == 0
                ? "no swap adapter that is on and answers adapterName(): run the swap-adapters phase"
                : string.concat(
                    Strings.toString(on),
                    " swap adapter(s) on, ",
                    onChain ? "one or more" : "none",
                    " selling without an outside quote service",
                    testnet ? "" : " (a mainnet needs two on, one of them such)"
                );
        } catch {
            c.detail = "getSwapAdapters() unreadable";
        }
    }

    /// @dev #2747 — WETH has a liquidity-tier route only through a quote
    ///      asset other than itself that the Diamond can price: the tier
    ///      search never quotes an asset against itself, the empty list of a
    ///      Diamond whose configure phase has not set one resolves to WETH
    ///      alone, and the search skips a quote it cannot price before it
    ///      looks at any pool. With no such quote, WETH resolves to tier 0
    ///      whatever its market depth, which stamps the most conservative
    ///      liquidation threshold on every WETH-collateral loan, refuses it
    ///      the discounted liquidation and, once depth-tiered LTV is on,
    ///      refuses every new WETH-collateral loan.
    ///
    ///      The check reads the list the tier search uses and asks the
    ///      Diamond, through `isLiquidityQuoteUsable`, the same quote-leg
    ///      question the search asks (Codex #2890 r1), rather than keeping a
    ///      copy of its rule: a listed quote with no price feed (a peg
    ///      reference (the guard's StableRef entry) prices nothing) is not a
    ///      route. The answer is read live, so a quote whose round is stale
    ///      or distrusted at that moment is NOT MET until it recovers. Whether
    ///      the quote's pools are deep enough for a higher tier is a market
    ///      measurement made per loan, not a launch requirement, and the
    ///      detail says so.
    function _wethQuoteRoute(address diamond) private view returns (Check memory c) {
        c.label = "WETH has a liquidity-tier quote route";
        (bool found, address weth) = _guardWeth(diamond);
        if (!found) {
            c.detail = "the Diamond's price guard or its WETH is unreadable (getPriceGuard)";
            return c;
        }
        address[] memory quotes;
        try ILaunchReadableDiamond(diamond).getPaaAssets() returns (address[] memory q) {
            quotes = q;
        } catch {
            c.detail = "getPaaAssets() unreadable";
            return c;
        }
        bool listed;
        for (uint256 i; i < quotes.length; ++i) {
            if (quotes[i] == address(0) || quotes[i] == weth) continue;
            listed = true;
            try ILaunchReadableDiamond(diamond).isLiquidityQuoteUsable(quotes[i]) returns (bool usable) {
                if (usable) {
                    c.checkable = true;
                    c.met = true;
                    c.detail = "the quote-asset list names an asset besides WETH that the Diamond prices, so WETH can be tiered (its tier still depends on that pool's depth)";
                    return c;
                }
            } catch {
                c.detail = "isLiquidityQuoteUsable() unreadable";
                return c;
            }
        }
        c.checkable = true;
        c.detail = listed
            ? "the quote-asset list names assets besides WETH, but the Diamond prices none of them now (no feed for it in the feed registry, a stale or distrusted round, or unreadable decimals), and the tier search skips a quote it cannot price, so WETH would resolve to liquidity tier 0: wire the quote's price feed in the configure phase"
            : "the quote-asset list names no asset besides WETH, so WETH would resolve to liquidity tier 0: run the configure phase with a stable quote (<CHAIN>_PAA_QUOTE_ASSETS)";
    }

    /// @dev PRC-529, PRC-661 — a mainnet opens with the access levels on, and
    ///      with WETH and at least one other quote asset in the first level.
    ///      The first level follows each asset's measured, confirmed tier and
    ///      names no asset, so a network whose readings have not run yet
    ///      would open with nothing a new account may borrow or pledge. The
    ///      level is asked of the Diamond's own rule, never worked out here.
    ///      A testnet reports the same facts and is met.
    function _accessLevels(address diamond) private view returns (Check memory c) {
        c.label = "access levels on, first level open";
        ILaunchReadableDiamond d = ILaunchReadableDiamond(diamond);
        try d.getRiskAccessGateEnabled() returns (bool on) {
            if (!on) {
                return _levelVerdict(c, false, "the access levels are off (setRiskAccessGateEnabled)");
            }
        } catch {
            c.detail = "getRiskAccessGateEnabled() unreadable";
            return c;
        }
        (bool found, address weth) = _guardWeth(diamond);
        if (!found) {
            c.detail = "the Diamond's price guard or its WETH is unreadable (getPriceGuard)";
            return c;
        }
        (bool answered, bool first) = _inFirstLevel(d, weth);
        if (!answered) {
            c.detail = "assetRiskLevel() unreadable";
            return c;
        }
        if (!first) return _levelVerdict(c, false, "WETH is not in the first level: its readings have not confirmed the tier yet");
        address[] memory quotes;
        try d.getPaaAssets() returns (address[] memory q) {
            quotes = q;
        } catch {
            c.detail = "getPaaAssets() unreadable";
            return c;
        }
        for (uint256 i; i < quotes.length; ++i) {
            if (quotes[i] == address(0) || quotes[i] == weth) continue;
            (answered, first) = _inFirstLevel(d, quotes[i]);
            if (!answered) {
                c.detail = "assetRiskLevel() unreadable";
                return c;
            }
            if (first) {
                return _levelVerdict(
                    c, true, "the access levels are on; WETH and a quote asset are in the first level"
                );
            }
        }
        return _levelVerdict(
            c, false, "no quote asset besides WETH is in the first level: their readings have not confirmed the tier yet"
        );
    }

    /// @dev {_accessLevels}'s answer, once the chain gave one.
    function _levelVerdict(Check memory c, bool met, string memory detail) private view returns (Check memory) {
        c.checkable = true;
        c.met = met || TestnetChains.isTestnet(block.chainid);
        c.detail = detail;
        return c;
    }

    /// @dev Whether the Diamond admits `asset` to the first level. A read
    ///      that fails is no answer, which leaves the row NOT CHECKED.
    function _inFirstLevel(ILaunchReadableDiamond d, address asset) private view returns (bool answered, bool first) {
        try d.assetRiskLevel(asset) returns (uint8 level) {
            return (true, level == uint8(LibVaipakam.RiskAccessLevel.BlueChipOnly));
        } catch {}
    }

    /// @dev #2880 — every asset but WETH is priced through the chain's feed
    ///      registry, so a Diamond pointed at no registry, or at one other
    ///      than the chain's own, prices WETH alone or prices through feeds
    ///      nobody reviewed. The registry must be the declared one and must
    ///      have a quote registered under each key the oracle asks it under
    ///      (the primary key and the ETH key of the asset/ETH fallback), or
    ///      every lookup under that key misses. How many feeds it holds is
    ///      reported, not required: WETH prices without it, and the feed
    ///      service fills it under the registry's own delay.
    function _feedRegistry(address diamond, address declaredRegistry) private view returns (Check memory c) {
        c.label = "the declared feed registry keys every price lookup";
        (bool found, address registry, address padKey, address ethKey) = _guardFeedLookup(diamond);
        if (!found) {
            c.detail = "the Diamond's price guard or its feed lookup is unreadable (getPriceGuard)";
            return c;
        }
        if (registry == address(0)) {
            c.checkable = true;
            c.detail = "no feed registry configured in the price guard (its FeedRegistry entry), so only WETH is priced: run the configure phase";
            return c;
        }
        if (declaredRegistry == address(0)) {
            c.detail = "no feed registry declared to compare the configured one against";
            return c;
        }
        c.checkable = true;
        if (registry != declaredRegistry) {
            c.detail = "the configured feed registry is not the declared one";
            return c;
        }
        if (!_quoteRegistered(registry, padKey)) {
            c.detail = "the registry files no quote under the oracle's primary key (the predominant or numeraire denominator), so every primary lookup misses";
            return c;
        }
        if (!_quoteRegistered(registry, ethKey)) {
            c.detail = "the registry files no quote under the oracle's ETH key, so every asset/ETH lookup misses";
            return c;
        }
        c.met = true;
        (bool ok, bytes memory ret) = registry.staticcall{gas: PROBE_GAS}(abi.encodeWithSignature("entryCount()"));
        c.detail = ok && ret.length == 32
            ? string.concat(
                "the Diamond prices through the declared registry, which files a quote under both keys and holds ",
                Strings.toString(abi.decode(ret, (uint256))),
                " feed(s)"
            )
            : "the Diamond prices through the declared registry, which files a quote under both keys (its feed count is unreadable)";
    }

    /// @dev #3272 — the price guard the Diamond reads, and its WETH. `found`
    ///      is false when either read fails.
    function _guardWeth(address diamond) private view returns (bool found, address weth) {
        address guard;
        try ILaunchReadableDiamond(diamond).getPriceGuard() returns (address g) {
            guard = g;
        } catch {
            return (false, address(0));
        }
        try ILaunchPriceGuard(guard).weth() returns (address w) {
            return (true, w);
        } catch {
            return (false, address(0));
        }
    }

    /// @notice The published L2 sequencer uptime feed of `chainId`, and
    ///         whether that is known: zero for a main network with no
    ///         sequencer. An unlisted chain is not known.
    /// @dev    The published addresses are the feed's proxies on Arbitrum One,
    ///         Base and OP Mainnet; the fork test reads each on its network.
    function publishedSequencerFeed(uint256 chainId) internal pure returns (bool known, address feed) {
        if (chainId == 42161) return (true, 0xFdB631F5EE196F0ed6FAa767959853A9F217697D);
        if (chainId == 8453) return (true, 0xBCF85224fc0756B9Fa45aA7892530B47e10b6433);
        if (chainId == 10) return (true, 0x371EAD81c9102C9BF4874A9075FFFf170F2Ee389);
        // Ethereum, BNB Chain and Polygon PoS have no sequencer.
        known = chainId == 1 || chainId == 56 || chainId == 137;
    }

    /// @dev PRC-135: a network with a sequencer launches only with its
    ///      published uptime feed in the price guard, and one without launches
    ///      with none. Whether that feed says up now is the price row's
    ///      question. A testnet may run any feed, or none, and is reported.
    function _sequencerFeed(address diamond) private view returns (Check memory c) {
        c.label = "sequencer uptime feed is the published one";
        address feed;
        try ILaunchReadableDiamond(diamond).getPriceGuard() returns (address g) {
            try ILaunchPriceGuard(g).sequencerFeed() returns (address f) {
                feed = f;
            } catch {
                c.detail = "the price guard's sequencerFeed() is unreadable";
                return c;
            }
        } catch {
            c.detail = "the Diamond's price guard is unreadable (getPriceGuard)";
            return c;
        }
        if (TestnetChains.isTestnet(block.chainid)) {
            (c.checkable, c.met) = (true, true);
            c.detail = feed == address(0) ? "a testnet with no feed set" : "a testnet with a feed set";
            return c;
        }
        (bool known, address published) = publishedSequencerFeed(block.chainid);
        if (!known) {
            c.detail = "no published answer is listed for this chain id: add it to publishedSequencerFeed";
            return c;
        }
        c.checkable = true;
        c.met = feed == published;
        c.detail = c.met
            ? (published == address(0) ? "none, and this network has no sequencer" : "the price guard reads it")
            : published == address(0)
                ? "this network has no sequencer, but the price guard reads a feed (its SequencerFeed entry)"
                : "the price guard reads another feed, or none (its SequencerFeed entry)";
    }

    /// @dev #3272 — the price guard's feed registry and the two keys its
    ///      price read asks the registry under: the predominant denominator
    ///      (the numeraire's own on retail) and the ETH denominator of the
    ///      asset/ETH fallback. `found` is false when any read fails.
    function _guardFeedLookup(address diamond)
        private
        view
        returns (bool found, address registry, address padKey, address ethKey)
    {
        address guard;
        try ILaunchReadableDiamond(diamond).getPriceGuard() returns (address g) {
            guard = g;
        } catch {
            return (false, address(0), address(0), address(0));
        }
        try ILaunchPriceGuard(guard).feedRegistry() returns (address r) {
            registry = r;
        } catch {
            return (false, address(0), address(0), address(0));
        }
        try ILaunchPriceGuard(guard).PAD_DENOMINATOR() returns (address p) {
            padKey = p;
        } catch {
            return (false, address(0), address(0), address(0));
        }
        try ILaunchPriceGuard(guard).ETH_DENOMINATOR() returns (address e) {
            ethKey = e;
        } catch {
            return (false, address(0), address(0), address(0));
        }
        found = true;
    }

    /// @dev Whether `registry` answers `quoteSymbol(quote)` with a
    ///      well-formed, non-empty string. A zero key is never registered.
    function _quoteRegistered(address registry, address quote) private view returns (bool) {
        if (quote == address(0) || registry.code.length == 0) return false;
        (bool ok, bytes memory ret) =
            registry.staticcall{gas: PROBE_GAS}(abi.encodeWithSignature("quoteSymbol(address)", quote));
        if (!ok) return false;
        (bool wellFormed, uint256 len) = dynamicLength(ret, false);
        return wellFormed && len != 0;
    }

    /// @dev Whether `adapter` is a contract that answers `adapterName()`
    ///      with a well-formed, non-empty string.
    function _answersAdapterName(address adapter) private view returns (bool) {
        if (adapter.code.length == 0) return false;
        (bool ok, bytes memory ret) =
            adapter.staticcall{gas: PROBE_GAS}(abi.encodeWithSignature("adapterName()"));
        if (!ok) return false;
        (bool wellFormed, uint256 len) = dynamicLength(ret, false);
        return wellFormed && len != 0;
    }

    /// @dev Whether `adapter` states that it needs no outside quote service.
    ///      No answer, or any other answer, is "it needs one".
    function _sellsWithoutOutsideQuote(address adapter) private view returns (bool) {
        (bool ok, bytes memory ret) =
            adapter.staticcall{gas: PROBE_GAS}(abi.encodeCall(IOnChainVenue.sellsWithoutOutsideQuote, ()));
        return ok && ret.length == 32 && abi.decode(ret, (uint256)) == 1;
    }

    /// @dev Whether `oracle` answers `question(subject)` with exactly one
    ///      ABI word holding 0 or 1.
    function _answersIsSanctioned(address oracle, address subject, string memory question) private view returns (bool) {
        (bool ok, bytes memory ret) =
            oracle.staticcall{gas: PROBE_GAS}(abi.encodeWithSignature(question, subject));
        if (!ok || ret.length != 32) return false;
        return abi.decode(ret, (uint256)) <= 1;
    }

    /// @dev Whether `token` is a contract answering `decimals()` with exactly
    ///      one ABI word holding 18, as every chain's bridged WETH9 does.
    function _answersEighteenDecimals(address token) private view returns (bool) {
        if (token.code.length == 0) return false;
        (bool ok, bytes memory ret) = token.staticcall{gas: PROBE_GAS}(abi.encodeWithSignature("decimals()"));
        return ok && ret.length == 32 && abi.decode(ret, (uint256)) == 18;
    }

    /// @dev Reads the length of a single ABI-encoded dynamic return value
    ///      (`string` / `bytes`, or a `T[]` of one-word elements when
    ///      `wordElements`)
    ///      without `abi.decode`, which would revert the whole read on
    ///      malformed data instead of reporting it. Well formed means the
    ///      head points at the standard offset and the returned bytes hold
    ///      every element the length claims.
    function dynamicLength(bytes memory ret, bool wordElements) internal pure returns (bool, uint256) {
        if (ret.length < 64) return (false, 0);
        (uint256 offset, uint256 length) = abi.decode(ret, (uint256, uint256));
        if (offset != 32) return (false, 0);
        uint256 room = ret.length - 64;
        if (length > (wordElements ? room / 32 : room)) return (false, 0);
        return (true, length);
    }
}
