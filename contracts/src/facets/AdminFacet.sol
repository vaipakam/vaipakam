// src/facets/AdminFacet.sol (new file or extend OwnershipFacet)
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibTreasury} from "../libraries/LibTreasury.sol";
import {LibPausable} from "../libraries/LibPausable.sol";
import {LibAssetPause} from "../libraries/LibAssetPause.sol";
import {LibFeatureSwitch} from "../libraries/LibFeatureSwitch.sol";
import {LibAccessControl, DiamondAccessControl} from "../libraries/LibAccessControl.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {ILaunchGate} from "../interfaces/ILaunchGate.sol";
import {IPauseRecord} from "../interfaces/IPauseRecord.sol";
import {IProtocolRegistryReader} from "../interfaces/IProtocolRegistryReader.sol";
import {RegistryKeys} from "../governance/RegistryKeys.sol";
import {TestnetChains} from "../compliance/TestnetChains.sol";
import {Address} from "@openzeppelin/contracts/utils/Address.sol";

/**
 * @title AdminFacet
 * @author Vaipakam Developer Team
 * @notice Role-restricted admin functions for configuration, including setting treasury and pause controls.
 * @dev Part of Diamond Standard. Uses LibAccessControl for role-based access.
 *      ADMIN_ROLE for configuration, PAUSER_ROLE for pause,
 *      UNPAUSER_ROLE for unpause (asymmetric-asymmetric split — see
 *      LibAccessControl.UNPAUSER_ROLE rationale).
 */
contract AdminFacet is DiamondAccessControl, IVaipakamErrors {
    /// @dev Accepts either ADMIN_ROLE or PAUSER_ROLE. Used for per-asset
    ///      PAUSE so incident response stays actionable once ADMIN_ROLE
    ///      is handed to a time-locked governance executor — PAUSER_ROLE
    ///      can remain a fast-key multisig. Mirror modifier
    ///      {onlyAdminOrUnpauser} gates the inverse (asset unpause).
    /// @dev Extracted modifier body — the modifier stays a thin wrapper
    ///      so each call site inlines one function call instead of the
    ///      full role check, deduping bytecode.
    function _checkAdminOrPauser() private view {
        if (
            !LibAccessControl.hasRole(LibAccessControl.ADMIN_ROLE, msg.sender) &&
            !LibAccessControl.hasRole(LibAccessControl.PAUSER_ROLE, msg.sender)
        ) {
            revert LibAccessControl.AccessControlUnauthorizedAccount(
                msg.sender,
                LibAccessControl.PAUSER_ROLE
            );
        }
    }

    modifier onlyAdminOrPauser() {
        _checkAdminOrPauser();
        _;
    }

    /// @dev Accepts either ADMIN_ROLE or UNPAUSER_ROLE. Mirrors
    ///      {onlyAdminOrPauser} for the asymmetric inverse — admin's
    ///      time-locked surface is the natural unpause-with-delay
    ///      lever, and UNPAUSER_ROLE is the explicit deliberate-reset
    ///      key. Splitting unpause off PAUSER_ROLE means a compromised
    ///      Pauser cannot un-do its own mistaken pause without going
    ///      through the slower UNPAUSER (Timelock) surface, giving
    ///      on-call operators a review window to confirm the incident
    ///      is genuinely resolved.
    /// @dev Extracted modifier body — same wrapper pattern as
    ///      {_checkAdminOrPauser} above.
    function _checkAdminOrUnpauser() private view {
        if (
            !LibAccessControl.hasRole(LibAccessControl.ADMIN_ROLE, msg.sender) &&
            !LibAccessControl.hasRole(LibAccessControl.UNPAUSER_ROLE, msg.sender)
        ) {
            revert LibAccessControl.AccessControlUnauthorizedAccount(
                msg.sender,
                LibAccessControl.UNPAUSER_ROLE
            );
        }
    }

    modifier onlyAdminOrUnpauser() {
        _checkAdminOrUnpauser();
        _;
    }

    /// @notice Emitted when the 0x proxy used for liquidation swaps is updated.
    /// @param newTreasury The newly-set 0x proxy address (parameter kept as
    ///        `newTreasury` for ABI stability — do not rename post-launch).
    /// @custom:event-category informational/config
    event ZeroExProxySet(address indexed newTreasury);

    /// @notice Emitted when the 0x allowance-target is updated.
    /// @param newAllowanceTargetSet The newly-set 0x allowance-target address.
    /// @custom:event-category informational/config
    event AllowanceTargetSet(address indexed newAllowanceTargetSet);

    /// @notice Emitted when the Phase 1 KYC pass-through flag is toggled.
    /// @param enforced True => KYC checks enforce tiered thresholds; false =>
    ///        pass-through (the Phase 1 launch default per README §16).
    /// @custom:event-category informational/config
    event KYCEnforcementSet(bool enforced);

    /// @notice Emitted when a swap adapter is appended to the liquidation
    ///         failover chain. Phase 7a.
    /// @param index   Slot the adapter occupies after the append (its
    ///                priority — lower runs first).
    /// @param adapter The {ISwapAdapter} contract address.
    /// @custom:event-category informational/config
    event SwapAdapterAdded(uint256 indexed index, address indexed adapter);

    /// @notice Emitted when a swap adapter is removed from the failover
    ///         chain. Remaining adapters shift down to close the gap.
    /// @param index   Slot the adapter occupied before removal.
    /// @param adapter The removed {ISwapAdapter} address.
    /// @custom:event-category informational/config
    event SwapAdapterRemoved(uint256 indexed index, address indexed adapter);

    /// @notice Emitted when the swap adapter chain is reordered. The
    ///         full new ordering is emitted so off-chain monitors can
    ///         pick it up atomically. Phase 7a.
    /// @param adapters The adapter array after reordering, index 0 first.
    /// @custom:event-category informational/config
    event SwapAdaptersReordered(address[] adapters);

    // InvalidAddress inherited from IVaipakamErrors

    /// @notice Thrown when attempting to add an adapter that's already
    ///         registered — we keep the list de-duplicated so reorder
    ///         operations are unambiguous.
    error SwapAdapterAlreadyRegistered();

    /// @notice Thrown when a reorder receives a permutation that doesn't
    ///         match the currently-registered set (different length or
    ///         different members).
    error SwapAdapterReorderMismatch();

    // #3569 — `setTreasury` is retired. The treasury is the vault code's
    // immutable `TREASURY`; moving it is new vault code registered on the
    // vault beacon, which waits the beacon's code delay. See {getTreasury}.

    /// @notice Sets the 0x ExchangeProxy address used by RiskFacet /
    ///         DefaultedFacet for liquidation swaps.
    /// @dev ADMIN_ROLE-only. Reverts with InvalidAddress on zero. Emits
    ///      ZeroExProxySet. Must be paired with {setallowanceTarget} — the
    ///      allowance-target may differ from the proxy address on some chains.
    /// @param newProxy The new 0x ExchangeProxy address (must be non-zero).
    function setZeroExProxy(address newProxy) external onlyRole(LibAccessControl.ADMIN_ROLE) {
        if (newProxy == address(0)) revert InvalidAddress();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        s.zeroExProxy = newProxy;
        emit ZeroExProxySet(newProxy);
    }

    /// @notice Sets the 0x allowance-target address (the address that actually
    ///         pulls tokens during a swap — may differ from the ExchangeProxy).
    /// @dev ADMIN_ROLE-only. Reverts with InvalidAddress on zero. Emits
    ///      AllowanceTargetSet. Name kept lower-case for ABI stability.
    /// @param newAllowanceTargetSet The new 0x allowance-target address
    ///        (must be non-zero).
    function setallowanceTarget(address newAllowanceTargetSet) external onlyRole(LibAccessControl.ADMIN_ROLE) {
        if (newAllowanceTargetSet == address(0)) revert InvalidAddress();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        s.allowanceTarget = newAllowanceTargetSet;
        emit AllowanceTargetSet(newAllowanceTargetSet);
    }

    // ─── Phase 7a: swap adapter failover chain ──────────────────────────
    //
    // The liquidation path (RiskFacet / DefaultedFacet / ClaimFacet
    // retry) drives a priority-ordered failover across registered
    // {ISwapAdapter} contracts via {LibSwap.swapWithFailover}. Index 0
    // runs first; each subsequent slot is tried only if the previous
    // one reverted. An empty chain blocks liquidation entirely so
    // every live deployment must populate this array before enabling
    // loan settlement. Adapter addresses are deployment-specific
    // (different DEX addresses per chain) — governance registers the
    // chain-correct set at configuration time.

    /// @notice Append a swap adapter to the end of the failover chain.
    /// @dev ADMIN_ROLE-only. Rejects the zero address and duplicates.
    ///      Emits {SwapAdapterAdded}. Does NOT sanity-check the
    ///      adapter's contract interface — admin is trusted to register
    ///      only {ISwapAdapter} implementations.
    /// @param adapter The adapter contract to register.
    function addSwapAdapter(address adapter) external onlyRole(LibAccessControl.ADMIN_ROLE) {
        if (adapter == address(0)) revert InvalidAddress();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 n = s.swapAdapters.length;
        for (uint256 i = 0; i < n; ++i) {
            if (s.swapAdapters[i] == adapter) revert SwapAdapterAlreadyRegistered();
        }
        s.swapAdapters.push(adapter);
        emit SwapAdapterAdded(n, adapter);
    }

    /// @notice Remove a swap adapter from the failover chain.
    /// @dev ADMIN_ROLE-only. Preserves the relative order of the
    ///      remaining adapters (shift-down). Emits
    ///      {SwapAdapterRemoved}. Reverts if the adapter is not
    ///      currently registered.
    /// @param adapter The adapter contract to de-register.
    function removeSwapAdapter(address adapter) external onlyRole(LibAccessControl.ADMIN_ROLE) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 n = s.swapAdapters.length;
        for (uint256 i = 0; i < n; ++i) {
            if (s.swapAdapters[i] == adapter) {
                for (uint256 j = i; j < n - 1; ++j) {
                    s.swapAdapters[j] = s.swapAdapters[j + 1];
                }
                s.swapAdapters.pop();
                emit SwapAdapterRemoved(i, adapter);
                return;
            }
        }
        revert LibFeatureSwitch.SwapAdapterNotRegistered();
    }

    // ─── Feature switches: a fast stop, a slow start (#3824 rule 4) ─────
    //
    // The six switches below share one rule, {LibFeatureSwitch}: the pause
    // wallet (PAUSER_ROLE) or the admin stops at once; only the admin starts,
    // which after the handover waits the Timelock. A stopped feature that ran
    // before can also be started by {restartFeature}, which names the stop it
    // ends. Every event states the count of stops and who acted.

    /// @notice #633 — turn one swap venue off or on, without removing it.
    /// @dev PAUSER_ROLE or ADMIN_ROLE to turn it off, ADMIN_ROLE to turn it
    ///      on. Keyed by the adapter's ADDRESS, so it survives a reorder. A
    ///      sale skips a venue that is off, and that is never recorded as a
    ///      failed sale; with every venue off a sale refuses by name
    ///      (`NoEnabledSwapRoute`). Default: on.
    ///
    ///      With the best venue off, a large sale may fail on the others and
    ///      end in kind sooner. Unlike the platform pause, this gives nobody
    ///      more time. {swapVenuesOn} says how many are left.
    /// @param adapter  The registered adapter.
    /// @param disabled True to turn it off, false to turn it on.
    function setSwapAdapterDisabled(address adapter, bool disabled) external {
        LibFeatureSwitch.set(LibVaipakam.FeatureSwitch.SwapVenue, adapter, !disabled);
    }

    /// @notice Start a stopped feature again, if `expectedStops` is still its
    ///         last stop. One decided for an earlier stop reverts
    ///         (`FeatureStopCountMoved`) and changes nothing.
    /// @dev ADMIN_ROLE. On the Timelock's restart list, so it may wait the
    ///      shorter restart delay. A feature that never ran is refused
    ///      (`FeatureNeverRan`): its first start is its own setter's, with the
    ///      standard wait.
    /// @param feature       The switch.
    /// @param subject       The venue for `SwapVenue`, otherwise zero.
    /// @param expectedStops The count {featureStopState} gave for the stop.
    function restartFeature(LibVaipakam.FeatureSwitch feature, address subject, uint64 expectedStops)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        LibFeatureSwitch.restart(feature, subject, expectedStops);
    }

    /// @notice Whether {restartFeature} could start `feature` now, and how
    ///         often it has been stopped (the count that call must name).
    /// @dev False while it runs, and for one that never ran.
    function featureStopState(LibVaipakam.FeatureSwitch feature, address subject)
        external
        view
        returns (bool restartable, uint64 stops)
    {
        return LibFeatureSwitch.stopState(feature, subject);
    }

    /// @notice How many registered sale venues are on, and how many are
    ///         registered. With none on, no sale of collateral can run.
    function swapVenuesOn() external view returns (uint256 on, uint256 registered) {
        return LibFeatureSwitch.swapVenues();
    }

    /// @notice #633 — whether a swap venue is currently paused (skipped by routing).
    function isSwapAdapterDisabled(address adapter) external view returns (bool) {
        return LibVaipakam.storageSlot().swapAdapterDisabled[adapter];
    }

    /// @notice #4325 — `keeper` was stopped (true) or released (false) for
    ///         every account, by `by`.
    event KeeperStopSet(address indexed keeper, bool stopped, address indexed by);

    /// @notice Pause/unpause the #398 ERC-4626 aggregator-adapter feature
    ///         (new-adapter onboarding + adapter-intent fills).
    /// @dev PAUSER_ROLE or ADMIN_ROLE to pause, ADMIN_ROLE to unpause.
    function setAggregatorAdaptersPaused(bool value) external {
        LibFeatureSwitch.set(LibVaipakam.FeatureSwitch.AggregatorAdapters, address(0), !value);
    }

    /// @notice Pause/unpause every DELEGATED keeper action (position holders
    ///         can still act directly; liquidations anyone may run are
    ///         unaffected).
    /// @dev PAUSER_ROLE or ADMIN_ROLE to pause, ADMIN_ROLE to unpause.
    function setKeepersPaused(bool value) external {
        LibFeatureSwitch.set(LibVaipakam.FeatureSwitch.Keepers, address(0), !value);
    }

    /// @notice #4325 — stop one keeper address for every account (VLT-420):
    ///         it passes no delegated keeper check (every loan step, every
    ///         principal step and the vault's lock-only approval), no
    ///         `KEEPER_ROLE` gate and no aggregator adapter's keeper gate, and
    ///         no one may newly approve it. Users' own approvals stay recorded,
    ///         so the app can say the keeper they approved is stopped.
    /// @dev    Protective, so the pause Safe may do it at once (PAUSER_ROLE),
    ///         as may the admin. Releasing is {unstopKeeper}, admin only.
    ///         A stop is a public transaction a thief can see coming: where
    ///         the network has a public mempool, send it privately.
    function stopKeeper(address keeper) external onlyAdminOrPauser {
        if (keeper == address(0)) revert InvalidAddress();
        LibVaipakam.storageSlot().keeperStopped[keeper] = true;
        emit KeeperStopSet(keeper, true, msg.sender);
    }

    /// @notice #4325 — release a stopped keeper address. A loosening, so
    ///         admin only: after handover it waits the Timelock.
    function unstopKeeper(address keeper) external onlyRole(LibAccessControl.ADMIN_ROLE) {
        LibVaipakam.storageSlot().keeperStopped[keeper] = false;
        emit KeeperStopSet(keeper, false, msg.sender);
    }

    /// @notice #4325 — whether governance stopped `keeper` for every account.
    function isKeeperStopped(address keeper) external view returns (bool) {
        return LibVaipakam.storageSlot().keeperStopped[keeper];
    }

    /// @notice #633 — the global delegated-keeper pause flag. External so the
    ///         aggregator adapters (which gate their keeper forwarders on it) and
    ///         the frontend can read it.
    function keepersPaused() external view returns (bool) {
        return LibVaipakam.storageSlot().protocolCfg.keepersPaused;
    }

    /// @notice #1637 — whether the #398 aggregator-adapter feature is paused
    ///         (new-adapter onboarding and adapter-intent fills refused). The
    ///         read an operator uses to confirm {setAggregatorAdaptersPaused}
    ///         took effect.
    function aggregatorAdaptersPaused() external view returns (bool) {
        return LibVaipakam.cfgAggregatorAdaptersPaused();
    }

    /// @notice #1637 — whether peer-protocol LTV reads are paused. While they
    ///         are, a tier's limit is the lower of our own default and the
    ///         last reading ({setPeerLtvReadsPaused}).
    function peerLtvReadsPaused() external view returns (bool) {
        return LibVaipakam.cfgPeerLtvReadsPaused();
    }

    /// @notice Pause/unpause the readings of what outside lending products
    ///         lend against each tier.
    /// @dev PAUSER_ROLE or ADMIN_ROLE to pause, ADMIN_ROLE to unpause. A pause
    ///      never raises a limit: a last reading below our own default keeps
    ///      binding while it lasts. The readings are dropped when the pause
    ///      ends (#633), so none taken before it is trusted again; our default
    ///      then holds until `refreshTierLtvCache` records a new one.
    function setPeerLtvReadsPaused(bool value) external {
        LibFeatureSwitch.set(LibVaipakam.FeatureSwitch.PeerLtvReads, address(0), !value);
    }

    /// @notice Replace the adapter order with an explicit permutation.
    /// @dev ADMIN_ROLE-only. `newOrder` must contain exactly the same
    ///      set of addresses currently registered (same length, same
    ///      members, no duplicates) — any mismatch reverts
    ///      {SwapAdapterReorderMismatch}. Emits {SwapAdaptersReordered}
    ///      with the new ordering on success.
    /// @param newOrder Permutation of the current adapter set; element 0
    ///        becomes the new priority-0 adapter.
    function reorderSwapAdapters(address[] calldata newOrder)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 n = s.swapAdapters.length;
        if (newOrder.length != n) revert SwapAdapterReorderMismatch();

        // Membership check: every entry in `newOrder` must already be
        // registered, and no duplicates allowed.
        for (uint256 i = 0; i < n; ++i) {
            address candidate = newOrder[i];
            if (candidate == address(0)) revert InvalidAddress();
            // Reject duplicates within the supplied permutation.
            for (uint256 j = 0; j < i; ++j) {
                if (newOrder[j] == candidate) revert SwapAdapterReorderMismatch();
            }
            // Must be currently registered.
            bool found = false;
            for (uint256 k = 0; k < n; ++k) {
                if (s.swapAdapters[k] == candidate) {
                    found = true;
                    break;
                }
            }
            if (!found) revert SwapAdapterReorderMismatch();
        }

        for (uint256 i = 0; i < n; ++i) {
            s.swapAdapters[i] = newOrder[i];
        }
        emit SwapAdaptersReordered(newOrder);
    }

    /// @notice Read the current priority-ordered swap adapter chain.
    /// @return adapters Registered adapters, index 0 first (highest priority).
    function getSwapAdapters() external view returns (address[] memory adapters) {
        return LibVaipakam.storageSlot().swapAdapters;
    }

    // ─── Phase 7b: multi-venue liquidity check (3-V3-clone OR-logic) ──
    //
    // UniswapV3, PancakeSwap V3, and SushiSwap V3 are all Uniswap V3
    // forks at the contract layer — same `getPool(token0, token1, fee)`
    // factory lookup, same `slot0()` / `liquidity()` pool views. The
    // OracleFacet liquidity probe runs the SAME depth-probe helper
    // against each registered factory and OR-combines: an asset is
    // classified Liquid iff at least one factory exposes a pool with
    // sufficient depth. Zero per-asset governance config — pool
    // discovery is on-chain via the factory.
    //
    // Setting a factory address to zero disables that leg; the OR-
    // combine collapses to whichever other factories are configured.
    // BNB Chain and Polygon zkEVM (no UniV3 deployment) rely on
    // PancakeV3 + SushiV3 instead.

    /// @notice Emitted when the PancakeSwap V3 factory address is updated.
    /// @custom:event-category informational/config
    event PancakeswapV3FactorySet(address indexed previous, address indexed current);
    /// @notice Emitted when the SushiSwap V3 factory address is updated.
    /// @custom:event-category informational/config
    event SushiswapV3FactorySet(address indexed previous, address indexed current);

    /// @notice Set the chain's PancakeSwap V3 factory address.
    /// @dev ADMIN_ROLE-only. Pass `address(0)` to disable PancakeV3's
    ///      leg of the liquidity OR-logic.
    function setPancakeswapV3Factory(address newFactory) external onlyRole(LibAccessControl.ADMIN_ROLE) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        address prev = s.pancakeswapV3Factory;
        s.pancakeswapV3Factory = newFactory;
        emit PancakeswapV3FactorySet(prev, newFactory);
    }

    /// @notice Read the PancakeSwap V3 factory address. Zero disables
    ///         PancakeV3's leg of the liquidity OR-logic.
    function getPancakeswapV3Factory() external view returns (address) {
        return LibVaipakam.storageSlot().pancakeswapV3Factory;
    }

    /// @notice Set the chain's SushiSwap V3 factory address.
    /// @dev ADMIN_ROLE-only. Pass `address(0)` to disable SushiV3's
    ///      leg of the liquidity OR-logic.
    function setSushiswapV3Factory(address newFactory) external onlyRole(LibAccessControl.ADMIN_ROLE) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        address prev = s.sushiswapV3Factory;
        s.sushiswapV3Factory = newFactory;
        emit SushiswapV3FactorySet(prev, newFactory);
    }

    /// @notice Read the SushiSwap V3 factory address. Zero disables
    ///         SushiV3's leg of the liquidity OR-logic.
    function getSushiswapV3Factory() external view returns (address) {
        return LibVaipakam.storageSlot().sushiswapV3Factory;
    }

    // #3354 — the Uni-V2-fork factory setters are retired. A V2 pair keeps
    // no time-weighted record of its reserves, so the route search no
    // longer reads one (see `OracleFacet._foldRoutes`).

    /// @notice Returns the protocol treasury: the `TREASURY` the current
    ///         vault code names (#3569).
    /// @dev There is no other copy. A fee the Diamond moves goes here; a fee
    ///      drawn from a vault goes to the treasury that vault's own code
    ///      names, which differs only for a vault pinned to an older version.
    /// @return treasury The current vault code's treasury, or zero when no
    ///         vault beacon is set.
    function getTreasury() external view returns (address treasury) {
        return LibTreasury.currentOrZero();
    }

    // ─── Phase 1 KYC Pass-Through ──────────────────────────────────────────
    //
    // README §16 requires that all KYC-related protocol checks pass through
    // under an explicit Phase 1 flag or equivalent configuration path. The
    // flag defaults to false (pass-through) so unconfigured deployments are
    // spec-compliant; governance may flip it to true in a later phase to
    // activate the retained tiered-KYC framework without a diamond cut.

    /// @notice Enables or disables tiered KYC enforcement for
    ///         ProfileFacet.meetsKYCRequirement and isKYCVerified.
    /// @dev ADMIN_ROLE-only. Emits {KYCEnforcementSet}. When false (the
    ///      Phase 1 default), both KYC view functions return true so no
    ///      user flow is blocked. The underlying tier / threshold storage
    ///      and {ProfileFacet.updateKYCTier} remain operational regardless.
    /// @param enforced True to activate tiered enforcement, false to keep
    ///        (or return to) Phase 1 pass-through.
    // forge-lint: disable-next-line(mixed-case-function)
    function setKYCEnforcement(bool enforced) external onlyRole(LibAccessControl.ADMIN_ROLE) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        s.kycEnforcementEnabled = enforced;
        emit KYCEnforcementSet(enforced);
    }

    /// ─── T-092 (#508) — auto-lifecycle admin kill switches ──────────
    /// Both default `false` on a fresh deploy (#3691 retired the auto-lend
    /// switch: Auto-lend is the funded standing intent). Setters live on
    /// AdminFacet (not ConfigFacet) because ConfigFacet's runtime
    /// bytecode is already near the EIP-170 24,576-byte ceiling.

    /// @notice Toggle the AUTOMATED refinance completion route. When
    ///         `false`, the range-order matcher filling a refinance-tagged
    ///         borrower offer reverts `AutoRefinanceDisabled` (refused at
    ///         admission, backstopped at execution). A lender directly
    ///         accepting the holder's refinance-tagged offer is never
    ///         blocked by it (#2349) — no matcher is involved. (#3042
    ///         retired the after-the-fact completion a delegated keeper
    ///         could also drive.) Defaults `false` on a fresh deployment.
    /// @dev PAUSER_ROLE or ADMIN_ROLE to turn it off, ADMIN_ROLE to turn it on.
    function setAutoRefinanceEnabled(bool enabled) external {
        LibFeatureSwitch.set(LibVaipakam.FeatureSwitch.AutoRefinance, address(0), enabled);
    }

    /// @notice Toggle the AUTOMATED in-place extension. When `false`, a
    ///         keeper acting for the borrower in
    ///         `AutoLifecycleFacet.extendLoanInPlace` reverts
    ///         `AutoExtendDisabled`; the borrower-position holder extending
    ///         directly (within both sides' caps) and funding the extension
    ///         reserve are never blocked by it, like the auto-refinance
    ///         switch (#3175, owner decision 2026-11-05). The global pause
    ///         stops a defect in the extension itself.
    /// @dev PAUSER_ROLE or ADMIN_ROLE to turn it off, ADMIN_ROLE to turn it on.
    function setAutoExtendEnabled(bool enabled) external {
        LibFeatureSwitch.set(LibVaipakam.FeatureSwitch.AutoExtend, address(0), enabled);
    }

    /// @notice Codex round-1 P2 — getter pair so the dapp + keeper
    ///         bots can decide whether to surface / submit the
    ///         relevant auto-lifecycle action. Matches the
    ///         `getPartialFillEnabled` precedent (write-only flags
    ///         would force consumers to simulate failed sends to
    ///         discover state).
    function getAutoRefinanceEnabled() external view returns (bool) {
        return LibVaipakam.storageSlot().protocolCfg.cfgAutoRefinanceEnabled;
    }

    function getAutoExtendEnabled() external view returns (bool) {
        return LibVaipakam.storageSlot().protocolCfg.cfgAutoExtendEnabled;
    }

    /// @notice Returns whether KYC enforcement is currently active.
    /// @return enforced False under Phase 1 pass-through (default), true when
    ///         governance has activated tiered enforcement.
    // forge-lint: disable-next-line(mixed-case-function)
    function isKYCEnforcementEnabled() external view returns (bool enforced) {
        return LibVaipakam.storageSlot().kycEnforcementEnabled;
    }

    // ─── Pause Controls ─────────────────────────────────────────────────────

    /// @notice Pauses the protocol. Every facet entry point guarded by
    ///         `whenNotPaused` will revert LibPausable.EnforcedPause until
    ///         {unpause} is called.
    /// @dev PAUSER_ROLE-only. Emits LibPausable.Paused. Admin / role-mgmt /
    ///      diamond-cut / oracle-admin / vault-upgrade paths intentionally
    ///      remain callable while paused — see PauseGatingTest for the full
    ///      gated surface. Under owner decision D2 (#668 / #935) repay
    ///      (`repayLoan`, `repayPartial`) and `addCollateral` also stay open,
    ///      so a borrower can always lower their risk, and the paused time is
    ///      added to every open loan's due date and grace end
    ///      ({LibLoanClock}); the interval is recorded on the pause log
    ///      ({getPauseIntervals}).
    function pause() external onlyRole(LibAccessControl.PAUSER_ROLE) {
        LibPausable.pause();
        _notePause();
    }

    /// @notice Whether the platform is paused now, manually or automatically,
    ///         and the pause epoch {unpauseIfPauseEpoch} must name to lift
    ///         that pause.
    /// @dev The Timelock reads this when an unpause is queued
    ///      (`VaipakamTimelock.isRestartCall`).
    function pauseState() external view returns (bool paused_, uint64 epoch) {
        return (LibPausable.paused(), LibPausable.pauseTransitions());
    }

    /// @dev The first opening is the launch ({launch}), which asks the
    ///      readiness gate; no other unpause may stand in for it. Test
    ///      networks open without the gate (`TestnetChains`).
    function _requireOpenedBefore() private view {
        if (!LibPausable.everUnpaused() && !TestnetChains.isTestnet(block.chainid)) {
            revert IVaipakamErrors.NotLaunched();
        }
    }

    /// @notice Lifts the pause, re-enabling all `whenNotPaused` entry points,
    ///         whichever pause is in force. Refused before the launch.
    /// @dev UNPAUSER_ROLE-only — split off PAUSER_ROLE to enforce the
    ///      asymmetric pause pattern. PAUSER_ROLE is the
    ///      fast incident lever; UNPAUSER_ROLE is the deliberate reset
    ///      gate, held by the Timelock at handover so a real-incident
    ///      unpause waits its review window. This one names no pause, so
    ///      the Timelock gives it the standard wait; {unpauseIfPauseEpoch}
    ///      is the ordinary way back. It stays for the case that one cannot
    ///      serve: a pause renewed again and again, which moves the count
    ///      each time. Emits LibPausable.Unpaused.
    function unpause() external onlyRole(LibAccessControl.UNPAUSER_ROLE) {
        _requireOpenedBefore();
        LibPausable.unpause();
        _notePause();
    }

    /// @notice Lift the pause ONLY if the pause epoch — the pause library's
    ///         transition count — still equals `expectedEpoch`.
    /// @dev UNPAUSER_ROLE. For a scripted run that paused a live Diamond and
    ///      means to restore it: the run passes the count it expects right
    ///      after its own pause, so an incident pause a watcher or a Pauser
    ///      raised meanwhile — which moves the count — makes THIS
    ///      transaction revert on chain, whatever a simulation decided to
    ///      put on the broadcast list (#1566 slice 4 PR A, Codex #2158
    ///      post-cap P1). The Diamond then stays paused for a fresh decision.
    ///      A governance unpause names its pause the same way: queued for one
    ///      incident, it can never lift a later one. Refused before the
    ///      launch.
    /// @param expectedEpoch The transition count the caller expects to find.
    function unpauseIfPauseEpoch(uint64 expectedEpoch) external onlyRole(LibAccessControl.UNPAUSER_ROLE) {
        _requireOpenedBefore();
        uint64 live = LibPausable.pauseTransitions();
        if (live != expectedEpoch) revert IVaipakamErrors.PauseEpochMoved(expectedEpoch, live);
        LibPausable.unpause();
        _notePause();
    }

    /// @notice The pause record did not take note of a pause or an unpause.
    ///         The step itself stands; anyone may send the record's `note`
    ///         afterwards. `record` is zero when the registry names none.
    /// @custom:event-category informational/admin
    event PauseNotRecorded(address indexed record);

    /// @dev The gas the pause record is given: it reads this Diamond once and
    ///      writes one slot and two events.
    uint256 private constant PAUSE_NOTE_GAS = 150_000;

    /// @dev Tell the pause record (#4230) that a manual pause began or ended.
    ///      The one place this is done, for every step that pauses or
    ///      unpauses by hand. A failure never stops the step: it is stated by
    ///      {PauseNotRecorded}. An automatic window is not told, because the
    ///      record holds manual pauses only.
    function _notePause() private {
        address registry = LibVaipakam.storageSlot().protocolRegistry;
        address rec;
        if (registry.code.length != 0) {
            try IProtocolRegistryReader(registry).pointer(RegistryKeys.PAUSE_RECORD) returns (address a) {
                rec = a;
            } catch {}
        }
        bool noted;
        if (rec.code.length != 0) {
            (noted,) = rec.call{gas: PAUSE_NOTE_GAS}(abi.encodeCall(IPauseRecord.note, ()));
        }
        if (!noted) emit PauseNotRecorded(rec);
    }

    /// @notice A Diamond's launch: its first unpause, made only once `gate`
    ///         has vouched that this Diamond is ready.
    /// @custom:event-category informational/admin
    event LaunchedThroughGate(address indexed gate, address indexed by);

    /// @notice The launch: the FIRST unpause of a Diamond born paused, made
    ///         only after the readiness gate `gate` has returned from
    ///         `gateCall`, in this same call (#945, Codex #2686 r9 P1).
    /// @dev UNPAUSER_ROLE (the Timelock, after handover). In order:
    ///      1. refuses {IVaipakamErrors.AlreadyLaunched} once the Diamond
    ///         has ever been live;
    ///      2. refuses {IVaipakamErrors.LaunchGateCallInvalid} unless
    ///         `gateCall` is `ILaunchGate.assertReady` with THIS Diamond as
    ///         its first argument — a gate's success vouches only for the
    ///         Diamond it read;
    ///      3. makes the call as a static call, and reverts with the gate's
    ///         own reason when it does (or when `gate` has no code);
    ///      4. refuses {IVaipakamErrors.PauseEpochMoved} unless the pause
    ///         epoch is still `expectedEpoch`, as {unpauseIfPauseEpoch} does;
    ///      5. unpauses, and the first-unpause record names `gate` beside
    ///         the caller and the time.
    ///      The Diamond does not decide which gate is the right one: it
    ///      records the one it was given. The launch tooling compares that
    ///      record with the gate the proposal named, and a first unpause
    ///      through {unpause} leaves no gate on record, which production
    ///      refuses to count as a launch.
    /// @param expectedEpoch The pause epoch the launch decision read.
    /// @param gate          The readiness gate to consult.
    /// @param gateCall      The `ILaunchGate.assertReady` calldata, with the
    ///                      declared values the Safe reviewed.
    function launch(uint64 expectedEpoch, address gate, bytes calldata gateCall)
        external
        onlyRole(LibAccessControl.UNPAUSER_ROLE)
    {
        if (LibPausable.everUnpaused()) revert IVaipakamErrors.AlreadyLaunched();
        if (
            gateCall.length < 36 || bytes4(gateCall[:4]) != ILaunchGate.assertReady.selector
                || abi.decode(gateCall[4:36], (address)) != address(this)
        ) revert IVaipakamErrors.LaunchGateCallInvalid();
        Address.functionStaticCall(gate, gateCall);
        uint64 live = LibPausable.pauseTransitions();
        if (live != expectedEpoch) revert IVaipakamErrors.PauseEpochMoved(expectedEpoch, live);
        LibPausable.unpauseThroughGate(gate);
        _notePause();
        emit LaunchedThroughGate(gate, msg.sender);
    }

    /// @notice Returns whether the protocol is currently paused.
    /// @return True iff a {pause} call is currently in effect, OR an
    ///         auto-pause window is still active.
    function paused() external view returns (bool) {
        return LibPausable.paused();
    }

    /// @notice Total time the protocol had been paused before `timestamp`
    ///         (#668 / #935, owner decision D2). An open loan's deadlines
    ///         move by `pausedSecondsAt(now) - pausedSecondsAt(startTime)`.
    /// @dev    Counts only pauses recorded on the pause-interval log, which
    ///         starts empty on a Diamond upgraded in place: a pause that ended
    ///         before the upgrade is not counted.
    function pausedSecondsAt(uint256 timestamp) external view returns (uint256) {
        return LibPausable.pausedSecondsAt(timestamp);
    }

    /// @notice Pages the pause-interval log, oldest first (#668 / #935).
    /// @dev    `end == type(uint64).max` marks the interval of a manual pause
    ///         still in force. An auto-pause interval carries its window's own
    ///         end, which may still be in the future. `pausedBefore` is the
    ///         total paused time of every earlier interval.
    /// @param from  Index of the first interval to return.
    /// @param count Maximum number of intervals to return.
    /// @return intervals The page, possibly shorter than `count`.
    /// @return total Number of intervals on the log.
    function getPauseIntervals(uint256 from, uint256 count)
        external
        view
        returns (LibPausable.PauseInterval[] memory intervals, uint256 total)
    {
        total = LibPausable.pauseIntervalCount();
        uint256 n = from >= total ? 0 : total - from;
        if (n > count) n = count;
        intervals = new LibPausable.PauseInterval[](n);
        for (uint256 i; i < n; ++i) {
            intervals[i] = LibPausable.pauseIntervalAt(from + i);
        }
    }

    /// @notice Auto-pause primitive used by the off-chain anomaly
    ///         watcher (Phase 1 follow-up). Freezes the protocol for
    ///         `LibVaipakam.cfgAutoPauseDurationSeconds()` while
    ///         humans investigate. Time-bounded; auto-clears at
    ///         `block.timestamp + duration` without a manual
    ///         unpause tx. Admin can still short-circuit via
    ///         {unpause}.
    /// @dev WATCHER_ROLE-only — write-only-pause; UNPAUSER_ROLE
    ///      retains the unpause lever, so the worst case for a
    ///      compromised watcher is one max-length window (capped at
    ///      `MAX_AUTO_PAUSE_SECONDS = 7200`, 2 hours) per cooldown, not
    ///      indefinite lockup.
    ///
    ///      Never extends a window: while one is active the call is a
    ///      no-op. A window that would freeze a live protocol may open
    ///      only {autoPauseCooldownSeconds} after the end of the last
    ///      such window (#2744); earlier, the call reverts
    ///      `LibPausable.AutoPauseCoolingDown(availableAt)`. Without
    ///      the cooldown a watcher key could open the next window the
    ///      moment the last one lapsed, and every paused second also
    ///      moves every open loan's deadlines (#668 / #935). Under the
    ///      manual pause the window is recorded (a trace for the pause
    ///      epoch) and neither waits for nor starts a cooldown.
    /// @param reason Free-form string for indexers + alerting; surfaces
    ///               in the `LibPausable.AutoPaused` event so on-call
    ///               can see what triggered.
    function autoPause(string calldata reason)
        external
        onlyRole(LibAccessControl.WATCHER_ROLE)
    {
        LibPausable.autoPause(
            LibVaipakam.cfgAutoPauseDurationSeconds(),
            reason
        );
    }

    /// @notice Block-timestamp at which an active auto-pause window
    ///         expires. Zero when no auto-pause is currently active.
    ///         Frontends use this to render a countdown.
    function pausedUntil() external view returns (uint256) {
        return LibPausable.pausedUntil();
    }

    /// @notice The gap, in seconds, that must pass after an auto-pause
    ///         window that froze a live protocol before the watcher may
    ///         open the next one (#2744). Default 24 hours.
    function autoPauseCooldownSeconds() external view returns (uint256) {
        return LibPausable.autoPauseCooldownSeconds();
    }

    /// @notice The first timestamp at which {autoPause} may freeze a live
    ///         protocol again: the end of the last window that did, plus
    ///         the cooldown as it is set now. Zero when no auto-pause has
    ///         ever frozen a live protocol.
    function autoPauseAvailableAt() external view returns (uint256) {
        return LibPausable.autoPauseAvailableAt();
    }

    /// @notice Set the cooldown between auto-pause windows (#2744).
    /// @dev    ADMIN_ROLE-only, which the Timelock holds after handover, so
    ///         the cooldown can be shortened only through a governance
    ///         proposal and its delay. Bounded inside [1 hour, 7 days]: the
    ///         floor keeps it from being switched off. Pass 0 to restore the
    ///         default (24 hours). Takes effect at once, including for the
    ///         cooldown already running. Emits
    ///         `LibPausable.AutoPauseCooldownSet`.
    /// @param newSeconds The new cooldown in seconds, or 0.
    function setAutoPauseCooldownSeconds(uint32 newSeconds)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        LibPausable.setAutoPauseCooldownSeconds(newSeconds);
    }

    /// @notice Set the escape period: how long a manual pause must run, after
    ///         launch, before a protected account's escape route opens (#3173).
    /// @dev    ADMIN_ROLE-only, which the Timelock holds after handover.
    ///         Bounded inside [7 days, 10 days]: the floor is the vault code
    ///         delay, so a vault fix registered when the pause starts is live
    ///         before the escape opens (#3441), and it is longer than the
    ///         timelock's 48-hour delay. Pass 0 to restore the default
    ///         (7 days). Applies to manual pauses that START after this
    ///         call; a pause already running keeps the period it started with,
    ///         so a change can neither open nor close its escape. Emits
    ///         `LibPausable.EscapeGraceSet`.
    /// @param newSeconds The new period in seconds, or 0.
    function setEscapeGraceSeconds(uint32 newSeconds)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        LibPausable.setEscapeGraceSeconds(newSeconds);
    }

    /// @notice #3173 — the escape period: `nextPause` is what a manual pause
    ///         starting now would get; `currentPause` is the period of the
    ///         manual pause in force (0 when none). See {setEscapeGraceSeconds}.
    function getEscapeGraceSeconds() external view returns (uint256 nextPause, uint256 currentPause) {
        return (LibPausable.escapeGraceSeconds(), LibPausable.escapeGraceOfCurrentPause());
    }

    // ─── Per-Asset Pause (governance-controlled reserve pause) ─────────────
    //
    // Pausing an asset blocks every CREATION path that would add new
    // exposure through it (createOffer, acceptOffer, a refinance accept,
    // offsetWithNewOffer, slots, takeover), and, on an open loan whose
    // principal or collateral asset it is (#3887), every step that lets
    // backing leave the loan (partial collateral withdrawal) or opens a new
    // term (the in-place extension). Steps that add backing or pay the loan
    // down (a collateral top-up, the loan reserves and the standing
    // instructions that draw them) and every EXIT path (repay,
    // triggerLiquidation, triggerDefault, claim, withdraw, stake) stay
    // callable. Enforcement is centralised in {LibFacet.requireAssetNotPaused}
    // and, for an open loan, {LibFacet.requireLoanAssetsNotPaused}.

    /// @notice Pauses a single asset on one of the listed grounds (#3978).
    ///         Pausing one already paused is a new pause: it records its own
    ///         ground and notice and moves the count
    ///         {unpauseAssetIfPauseCount} names, so an unpause queued for the
    ///         earlier one can't lift it. The time the asset was first paused
    ///         stays.
    /// @dev ADMIN_ROLE *or* PAUSER_ROLE. Post-launch ADMIN_ROLE sits behind
    ///      a timelock, so PAUSER_ROLE (a fast-key multisig) is the
    ///      practical incident-response surface. Refuses the zero address,
    ///      `None`, and a `WrongReading` pause without its notice. A
    ///      `HostileTokenCode` or `PosingAsAnother` pause may carry a zero
    ///      notice and attach it once later ({attachAssetPauseNotice}). On an
    ///      open loan that references the asset it refuses only a partial
    ///      collateral withdrawal and the in-place extension (#3887); a
    ///      top-up, a pay-down and every exit path remain callable. Emits
    ///      `LibAssetPause.AssetPauseEnabled`.
    /// @param asset  The asset to pause.
    /// @param ground The listed ground.
    /// @param notice keccak-256 of the public notice exactly as committed to
    ///        the pause log, or zero when it is to follow.
    function pauseAsset(address asset, LibVaipakam.AssetPauseGround ground, bytes32 notice)
        external
        onlyAdminOrPauser
    {
        LibAssetPause.pause(asset, ground, notice);
    }

    /// @notice Attaches the notice of a pause placed without one (#3978).
    /// @dev The pausing roles (ADMIN_ROLE or PAUSER_ROLE). Once per pause:
    ///      refused when no standing pause is in force, when it already
    ///      carries a notice, or for a zero notice. Emits
    ///      `LibAssetPause.AssetPauseNoticeAttached`.
    /// @param asset  The paused asset.
    /// @param notice keccak-256 of the notice exactly as committed to the
    ///        pause log.
    function attachAssetPauseNotice(address asset, bytes32 notice) external onlyAdminOrPauser {
        LibAssetPause.attachNotice(asset, notice);
    }

    /// @notice Lifts every pause of an asset, whichever is in force, with the
    ///         lift's public notice (#3978). It names no pause, so the
    ///         Timelock gives it the standard wait; {unpauseAssetIfPauseCount}
    ///         is the ordinary way back.
    /// @dev ADMIN_ROLE *or* UNPAUSER_ROLE — the asymmetric inverse of
    ///      {pauseAsset}. PAUSER_ROLE is intentionally NOT accepted
    ///      here so a compromised fast-key multisig cannot un-do its
    ///      own mistaken pause without going through ADMIN_ROLE
    ///      (time-locked) or UNPAUSER_ROLE (also Timelock at
    ///      handover). A lift names no ground: it emits the ground in
    ///      force and the time of the first pause. It ends an open watcher's
    ///      window too. Refuses an asset that is not paused and a zero
    ///      notice. Emits `LibAssetPause.AssetPauseDisabled`.
    /// @param asset      The asset to unpause.
    /// @param liftNotice keccak-256 of the lift's notice exactly as
    ///        committed to the pause log.
    function unpauseAsset(address asset, bytes32 liftNotice) external onlyAdminOrUnpauser {
        LibAssetPause.lift(asset, liftNotice);
    }

    /// @notice {unpauseAsset}, ONLY if the asset's pause count still equals
    ///         `expectedCount`, the count {assetPauseState} read when the
    ///         decision was made. A pause or a watcher's window raised since
    ///         then makes it revert.
    /// @dev ADMIN_ROLE *or* UNPAUSER_ROLE, like {unpauseAsset}. The per-asset
    ///      form of {unpauseIfPauseEpoch}.
    /// @param asset         The asset to unpause.
    /// @param expectedCount The pause count the caller expects to find.
    /// @param liftNotice    keccak-256 of the lift's notice exactly as
    ///        committed to the pause log.
    function unpauseAssetIfPauseCount(address asset, uint64 expectedCount, bytes32 liftNotice)
        external
        onlyAdminOrUnpauser
    {
        LibAssetPause.liftIfCount(asset, expectedCount, liftNotice);
    }

    /// @notice The watcher's timed pause of ONE asset (#4498), the asset twin
    ///         of {autoPause}. The asset reads as paused until the window ends
    ///         by itself.
    /// @dev WATCHER_ROLE only. The window is {autoPause}'s duration. Does
    ///      nothing while a window is open. Refuses a missing signal, an
    ///      empty reason and one over 160 bytes. The asset's next window opens
    ///      only one auto-pause cooldown after this one's end
    ///      (`AssetAutoPauseCoolingDown` before then), and only so many open
    ///      per cooldown period ({assetAutoPauseLimits},
    ///      `AssetAutoPauseCeilingReached` past it). The period's last place is
    ///      kept for `PricesDisagree`: any other signal opens a window only
    ///      while fewer than the ceiling less one have opened. Under the asset's standing
    ///      pause or the platform's manual pause it is recorded, moves the
    ///      asset's pause count, and none of those limits applies. The watcher
    ///      can neither end nor extend it: {unpauseAsset} ends it early. Emits
    ///      `LibAssetPause.AssetAutoPaused`.
    /// @param asset  The asset to pause.
    /// @param signal The listed signal that tripped it.
    /// @param reason The figures and the block behind it, 1 to 160 bytes.
    function autoPauseAsset(address asset, LibVaipakam.AssetPauseSignal signal, string calldata reason)
        external
        onlyRole(LibAccessControl.WATCHER_ROLE)
    {
        LibAssetPause.openWindow(asset, signal, reason);
    }

    /// @notice Sets how many timed asset pauses the watcher may open per
    ///         auto-pause cooldown period (#4498).
    /// @dev ADMIN_ROLE only (the Timelock after handover). Inside [1, 10]; 0
    ///      restores the default (3). A signal other than `PricesDisagree` may
    ///      use one place fewer, so at 1 only `PricesDisagree` can pause. Emits
    ///      `LibAssetPause.AssetAutoPauseCeilingSet`.
    /// @param newCeiling The new ceiling, or 0.
    function setAssetAutoPauseCeiling(uint8 newCeiling) external onlyRole(LibAccessControl.ADMIN_ROLE) {
        LibAssetPause.setCeiling(newCeiling);
    }

    /// @notice The two pauses of an asset side by side (#3978, #4498): the
    ///         standing one with its ground, the time the asset was first
    ///         paused and its notice (zero while it is to follow); the
    ///         watcher's open window with its signal and end; and the pause
    ///         count a lift names.
    function getAssetPause(address asset) external view returns (LibVaipakam.AssetPauseView memory) {
        return LibAssetPause.read(asset);
    }

    /// @notice What bounds the watcher's next timed pause (#4498).
    /// @param asset The asset asked about.
    /// @return availableAt  When a window on this asset may open again, by its
    ///         own cooldown (0 = none has run).
    /// @return ceiling      How many windows may open per period. The last is
    ///         kept for `PricesDisagree`; any other signal has one fewer.
    /// @return usedInPeriod How many opened in the current period.
    /// @return periodEndsAt When the current period ends (0 = none runs).
    function assetAutoPauseLimits(address asset)
        external
        view
        returns (uint64 availableAt, uint256 ceiling, uint256 usedInPeriod, uint256 periodEndsAt)
    {
        return LibAssetPause.windowLimits(asset);
    }

    /// @notice Whether `asset` is paused now, by either pause, and how many
    ///         times it has been paused: the count {unpauseAssetIfPauseCount}
    ///         must name.
    /// @dev The Timelock reads this when an asset unpause is queued
    ///      (`VaipakamTimelock.isRestartCall`).
    function assetPauseState(address asset) external view returns (bool paused_, uint64 count) {
        return (LibAssetPause.isPaused(asset), LibVaipakam.storageSlot().assetPause[asset].count);
    }

    /// @notice Returns whether an asset is currently paused for creation.
    /// @param asset The asset to query.
    /// @return True while {pauseAsset}'s standing pause holds or a watcher's
    ///         window ({autoPauseAsset}) is open.
    function isAssetPaused(address asset) external view returns (bool) {
        return LibAssetPause.isPaused(asset);
    }
}
