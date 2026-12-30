// src/facets/ProtectedAccountFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibSettingsVersion} from "../libraries/LibSettingsVersion.sol";
import {LibVaultWaiting} from "../vault/LibVaultWaiting.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {EnumerableSet} from "@openzeppelin/contracts/utils/structs/EnumerableSet.sol";
import {VaultBeacon} from "../VaultBeacon.sol";
import {LibProtectedAccount, IVaultProtectionRead} from "../libraries/LibProtectedAccount.sol";
import {LibPositionNFT, IPositionNFTCore} from "../libraries/LibPositionNFT.sol";
import {LibAuth} from "../libraries/LibAuth.sol";
import {LibRiskAccess} from "../libraries/LibRiskAccess.sol";
import {LibBorrowing} from "../libraries/LibBorrowing.sol";
import {LibStandingInstructions} from "../libraries/LibStandingInstructions.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {DiamondPausable, LibPausable} from "../libraries/LibPausable.sol";

/// @dev #3379 B2 — the one vault write the Diamond makes to a protected
///      record: a lock (tightening only), through the vault's protection code.
interface IVaultProtect {
    function protect(bytes calldata data) external returns (bytes memory);
}

interface IVaultProtectionLock {
    function lockByPlatform(address by) external;
}

/**
 * @title ProtectedAccountFacet
 * @author Vaipakam Developer Team
 * @notice #3379 Stage B2 — protected account mode is held by each vault
 *         (`VaultProtection`, run by the vault on its own record): switching it
 *         on and off, the delay, the allowlist (each destination with its
 *         #3415 "verified" flag), the secondary signers, the lock and the
 *         replacement of a lost or stolen primary wallet are written there,
 *         by the owner's or a signer's own call or signature. The Diamond only
 *         reads that record.
 *
 *         What stays here is what only the platform can do, applied FROM the
 *         vault's record and only ever tightening:
 *         - {applyProtection}: permissionless. On a switch-on, a lock or a
 *           replacement it voids every change pending at the VaultBeacon and
 *           the PositionNFT core, raises their delays toward the account's,
 *           holds the account's position NFTs (on a lock or a replacement) and
 *           cancels every queued payout row.
 *         - the co-sign requirement (on at once; off waits the vault's delay)
 *           and putting the position NFTs under the core's holder lock;
 *         - {lockVaultFor}: a keeper the owner granted locks the vault (a LOCK
 *           from the owner's linked chat);
 *         - the views, read from the vault.
 * @dev    `LibVaipakam.protectedAccount` keeps only the platform-side state:
 *         the posture last applied (so {applyProtection} acts once per change)
 *         and the co-sign setting. Its other fields, the signer and allowlist
 *         sets and the replacement proposal in Diamond storage are RETIRED by
 *         B2 and no longer written or read.
 */
contract ProtectedAccountFacet is DiamondReentrancyGuard, DiamondPausable {
    using LibVaultWaiting for LibVaultWaiting.Waiting;
    using EnumerableSet for EnumerableSet.AddressSet;

    /// @notice Pending setting kinds, for {cancelSettingChange}.
    uint8 internal constant CHANGE_COSIGN_OFF = 4;
    /// @dev #3204 — what waits for the account's vault at the VaultBeacon: a pin
    ///      change, a shorter pin delay or both. Cancelling it here cancels it
    ///      at the beacon; it is applied there, not here.
    uint8 internal constant CHANGE_UNPIN = 6;

    // ─── Events ──────────────────────────────────────────────────────────

    /// @notice The platform applied a protected posture it read from the
    ///         vault: `enabled`, `locked`, `retired` as the vault now holds them.
    /// @custom:event-category state-change/vault-mutation
    event ProtectionApplied(address indexed account, bool enabled, bool locked, bool retired, uint32 delaySeconds);
    /// @custom:event-category state-change/vault-mutation
    event SettingChangeRequested(address indexed account, uint8 indexed kind, uint256 value, uint256 effectiveAt);
    /// @custom:event-category state-change/vault-mutation
    event SettingChangeCancelled(address indexed account, uint8 indexed kind, address by);
    /// @custom:event-category state-change/vault-mutation
    event SettingChangeApplied(address indexed account, uint8 indexed kind);
    /// @custom:event-category state-change/vault-mutation
    event ProtectNftsSet(address indexed account, bool on);
    /// @custom:event-category state-change/vault-mutation
    event CosignRequirementSet(address indexed account, bool on);

    // ─── Applying the vault's posture ────────────────────────────────────

    /**
     * @notice Apply, on the platform side, the protected posture `account`'s
     *         vault holds now. Permissionless and idempotent; it only
     *         tightens, so it also runs during a pause.
     * @dev    Acts once per change of posture (recorded as the posture last
     *         applied): a switch-on voids every pending change at the beacon
     *         and the PositionNFT core and raises both delays toward the
     *         account's; a lock and a replacement also cancel every queued
     *         payout row (the position NFTs are held by the vault's own
     *         answer, which the token contract asks for itself); a raised delay is carried to
     *         the beacon and the core. A replacement also records which
     *         account the new owner manages.
     */
    function applyProtection(address account) external nonReentrant {
        if (!_apply(account)) revert LibProtectedAccount.ChangeNotRequested();
    }

    /// @dev Apply `account`'s vault posture; false when nothing changed.
    ///      All or nothing: every part lands or the whole call reverts. A
    ///      vault's lock waits for this step only when it failed whole
    ///      (`VaultProtectionBase._applyPlatformOrWait`), so never add a call
    ///      here whose failure is caught and passed over.
    function _apply(address account) private returns (bool changed) {
        LibProtectedAccount.Core memory c = LibProtectedAccount.core(account);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.ProtectedAccount storage a = s.protectedAccount[account];
        if (c.enabled && !a.enabled) {
            _voidBeaconPending(account);
            _voidCoreLockPending(account);
            changed = true;
        }
        {
            // The delay the platform measures its own waiting change by, and
            // its one writer. One that has lapsed by the delay this replaces
            // ends first, as at the vault (`VaultProtectionBase._setDelay`).
            uint32 delay = c.enabled ? c.delay : 0;
            if (delay != a.delaySeconds) {
                if (a.cosignOff.lapsed(c.lockCount, a.delaySeconds)) {
                    delete a.cosignOff;
                    emit SettingChangeCancelled(account, CHANGE_COSIGN_OFF, address(0));
                }
                LibVaipakam.DelayChange storage d = delay > a.delaySeconds ? a.lastRaise : a.lastLowering;
                // Two in one second are one change, from the first's delay.
                if (d.at != block.timestamp) d.before = a.delaySeconds;
                d.at = uint64(block.timestamp);
                a.delaySeconds = delay;
                changed = true;
            }
        }
        // Codex #3489 r8 — compared with each endpoint's LIVE delay, not the
        // last recorded figure: an endpoint lowered on its own (the beacon's
        // pin delay, the PositionNFT lock delay) is raised again whenever the
        // vault's delay is above it.
        if (c.enabled) {
            if (_raiseBeaconPinDelay(account, c.delay)) changed = true;
            if (_raiseCoreLockDelay(account, c.delay)) changed = true;
        }
        // Codex #3489 r1 — a HANDOVER is any move of the owner record to a
        // wallet not applied yet (a first replacement, or a later one from
        // one controller to the next), not only the first move to retired:
        // the outgoing manager's queued rows and pending changes die with it.
        bool handover = c.retired && a.controller != c.manager;
        // Codex #3489 r5 — every lock the vault took since the last apply,
        // counted, not inferred from the lock bit: a lock after an unlock
        // the platform never saw still cancels what was queued since.
        bool newLock = c.lockCount != a.lockCountApplied;
        if (newLock || handover) {
            _voidBeaconPending(account);
            _voidCoreLockPending(account);
            // Codex #3489 r12 — a lock invalidates what was pending WHEN it
            // was taken, not what was asked after a later unlock: rows and a
            // co-sign switch-off carry the lock number they were made under.
            // A handover drops everything the outgoing manager queued.
            if (handover) LibProtectedAccount.cancelAllRows(account, address(this));
            else LibProtectedAccount.cancelRowsBeforeLock(account, c.lockCount, address(this));
            if (handover || a.cosignOff.epoch < c.lockCount) delete a.cosignOff;
            // Borrowing A — what the owner's borrowings will act on is held
            // too: every gather, every exit-instruction change and every
            // raise of the renewal limits waiting a
            // delay is cancelled, due or not (a lock ends any change that
            // waited but did not apply). Bounded per owner. The index key is
            // the account itself, which a replacement never changes.
            LibBorrowing.cancelPendingGathers(s, account, address(this));
            LibStandingInstructions.cancelExitChangesOnLock(s, account, address(this));
            changed = true;
        }
        if (handover) {
            // A manager may hold several replaced accounts (Codex #3489 r5):
            // the outgoing manager loses only this one.
            if (a.controller != address(0)) s.protectedManagedAccounts[a.controller].remove(account);
            s.protectedManagedAccounts[c.manager].add(account);
            a.controller = c.manager;
            // VLT-412 — the replaced wallet's asset-access level goes back to
            // the first one with it.
            if (s.userRiskAccess[account] != LibVaipakam.RiskAccessLevel.BlueChipOnly) {
                LibRiskAccess.writeTier(s, account, LibVaipakam.RiskAccessLevel.BlueChipOnly, false);
            }
            changed = true;
        }
        // The co-sign requirement binds only while the account has a signer:
        // removing the last one clears it (as the platform-held rule did), so
        // no payout waits on a co-signature nobody can give.
        // Codex #3489 r14 — the same rule the release reads: a requirement the
        // signer set has emptied under no longer binds, signers added or not.
        if (a.requireCosign && c.enabled && !LibProtectedAccount.cosignSettingInForce(account)) {
            a.requireCosign = false;
            delete a.cosignOff;
            emit CosignRequirementSet(account, false);
            changed = true;
        }
        if (!c.enabled && a.enabled) {
            _voidBeaconPending(account);
            _voidCoreLockPending(account);
            a.requireCosign = false;
            delete a.cosignOff;
            changed = true;
        }
        if (c.locked != a.locked || c.enabled != a.enabled || c.retired != a.retired) changed = true;
        a.enabled = c.enabled;
        a.locked = c.locked;
        a.retired = c.retired;
        a.lockCountApplied = c.lockCount;
        if (changed) emit ProtectionApplied(account, c.enabled, c.locked, c.retired, c.delay);
    }

    /**
     * @notice A keeper the owner granted `KEEPER_ACTION_LOCK_VAULT` locks the
     *         owner's vault, protection on or off (a LOCK command from the
     *         owner's linked chat; VLT-710), and
     *         the lock is applied here at once. The lock counts as the
     *         owner's own. Works during a pause.
     */
    function lockVaultFor(address account) external nonReentrant {
        LibAuth.requireKeeperForPrincipal(LibVaipakam.KEEPER_ACTION_LOCK_VAULT, account);
        address vault = LibVaipakam.storageSlot().userVaipakamVaults[account];
        if (vault == address(0)) revert LibProtectedAccount.NoVaultToLock(account);
        IVaultProtect(vault).protect(abi.encodeCall(IVaultProtectionLock.lockByPlatform, (account)));
        _apply(account);
    }

    // ─── NFT protection, co-sign ─────────────────────────────────────────

    /// @notice Put `account`'s position NFTs under the PositionNFT core's
    ///         holder lock now (#3205), with the lock delay raised toward the
    ///         account's delay. Turning it off is asked and applied at the
    ///         account's vault while protected mode is on; the Diamond cannot.
    ///         Stays open while the platform is paused (#3969, VLT-413): it
    ///         only stops value leaving.
    function lockPositionNfts(address account) external nonReentrant {
        LibProtectedAccount.Core memory c = _requireManager(account);
        _raiseCoreLockDelay(account, c.delay);
        _lockPositionNfts(account);
        emit ProtectNftsSet(account, true);
    }

    /// @notice Require a secondary signer's co-sign on every release (on is
    ///         immediate and needs at least one signer; off waits the vault's
    ///         delay). #3415 — a payout to an unverified destination needs a
    ///         co-sign whenever the account has signers, whatever this says.
    ///         Turning it on only tightens, so it stays open while the
    ///         platform is paused; asking to turn it off is a loosening change
    ///         and is refused in a pause (#3969, VLT-413).
    function setRequireCosign(address account, bool on) external nonReentrant {
        if (!on) LibPausable.requireNotPaused();
        LibProtectedAccount.Core memory c = _requireManager(account);
        LibVaipakam.ProtectedAccount storage a = LibVaipakam.storageSlot().protectedAccount[account];
        if (on) {
            (,,,,, address[] memory signers,) = IVaultProtectionRead(c.vault).protectionState();
            if (signers.length == 0) revert LibProtectedAccount.NotEnoughSigners(0, 1);
            a.requireCosign = true;
            delete a.cosignOff;
            a.cosignSignerGen = IVaultProtectionRead(c.vault).protectionSignersEmptied();
            emit CosignRequirementSet(account, true);
            return;
        }
        _requireLoosenable(account, c);
        emit SettingChangeRequested(
            account, CHANGE_COSIGN_OFF, 0, a.cosignOff.ask(c.delay, c.lockCount, c.delay)
        );
    }

    /**
     * @notice Cancel a pending co-sign switch-off, or what waits for the
     *         account's vault at the beacon: a pin change, a shorter pin delay
     *         or both. Stays open while the platform is paused (VLT-413).
     * @dev    Caller: the manager or any secondary signer.
     */
    function cancelSettingChange(address account, uint8 kind) external nonReentrant {
        _requireManagerOrSigner(account);
        LibVaipakam.ProtectedAccount storage a = LibVaipakam.storageSlot().protectedAccount[account];
        if (kind == CHANGE_COSIGN_OFF) {
            LibProtectedAccount.Core memory c = LibProtectedAccount.core(account);
            if (!a.cosignOff.alive(c.lockCount, c.delay)) revert LibProtectedAccount.ChangeNotRequested();
            delete a.cosignOff;
        } else if (kind == CHANGE_UNPIN) {
            if (!_cancelBeaconPin(account)) revert LibProtectedAccount.ChangeNotRequested();
        } else {
            revert LibProtectedAccount.ChangeNotRequested();
        }
        emit SettingChangeCancelled(account, kind, msg.sender);
    }

    /// @notice Apply a co-sign switch-off that has waited. The manager only
    ///         (VLT-411), within one further delay: after that it has lapsed
    ///         and is asked again. A lock taken since it was asked ends it,
    ///         and no unlock revives it.
    function finalizeSettingChanges(address account) external nonReentrant whenNotPaused {
        LibProtectedAccount.Core memory c = _requireManager(account);
        LibVaipakam.ProtectedAccount storage a = LibVaipakam.storageSlot().protectedAccount[account];
        a.cosignOff.requireReady(c.lockCount, c.delay);
        _requireLoosenable(account, c);
        a.requireCosign = false;
        delete a.cosignOff;
        LibSettingsVersion.loosened(account); // VLT-752: fewer signers are asked for
        emit CosignRequirementSet(account, false);
        emit SettingChangeApplied(account, CHANGE_COSIGN_OFF);
    }

    // ─── Views ───────────────────────────────────────────────────────────

    /// @notice `account`'s vault (where its protected record lives), and the
    ///         platform-side co-sign setting. `pendingCosignOffAt` is when a
    ///         waiting switch-off may be applied, by the delay in force; it
    ///         lapses one delay later (0 = none waits).
    function getProtection(address account)
        external
        view
        returns (address vault, bool requireCosign, uint64 pendingCosignOffAt)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.ProtectedAccount storage a = s.protectedAccount[account];
        // The co-sign setting as it binds: it never binds an account with no
        // signer, even before `applyProtection` clears the stored flag
        // (Codex #3489 r2).
        // A switch-off that lapsed, or that a later lock ended, reads as none.
        uint64 pending;
        address vault = s.userVaipakamVaults[account];
        if (vault != address(0)) {
            LibProtectedAccount.Core memory c = LibProtectedAccount.core(account);
            if (a.cosignOff.alive(c.lockCount, c.delay)) pending = a.cosignOff.readyAt(c.delay);
        }
        return (vault, LibProtectedAccount.cosignSettingInForce(account), pending);
    }

    /// @notice Whether a listing `seller` authored may pay `recipient`
    ///         directly at fill ({LibProtectedAccount.listingLegAllowed}).
    ///         The collateral-listing executor reads it at every fill, for
    ///         each fee leg and for the seller itself (`recipient == seller`
    ///         answers whether a locked or retired account is selling).
    function isListingLegAllowed(address seller, address recipient) external view returns (bool) {
        return LibProtectedAccount.listingLegAllowed(seller, recipient);
    }

    /// @notice Every replaced account `manager` now manages (empty if none;
    ///         a manager may hold several). Recorded when each replacement is
    ///         applied ({applyProtection}).
    function getRetiredAccountsOf(address manager) external view returns (address[] memory) {
        return LibVaipakam.storageSlot().protectedManagedAccounts[manager].values();
    }

    /// @notice #3379 B2 — the hosts of the protected-mode reads every rule
    ///         self-calls (`LibProtectedAccount.isProtected`, `manager`,
    ///         `requireCanOpen`), so the vault read is compiled here only.
    /// @dev Protected mode governs the account's payouts: switched on, or
    ///      permanently once a replacement retired it ({LibProtectedAccount.isProtected}).
    function isProtectionOn(address account) external view returns (bool) {
        return LibProtectedAccount.governs(LibProtectedAccount.core(account));
    }

    /// @notice How a position may leave `account` by a protocol sale or
    ///         handover ({LibProtectedAccount.PositionExit}, #3339): 0 free,
    ///         1 under the payout delay (protected, holder-locked), 2 held.
    function positionExitOf(address account) external view returns (uint8) {
        return uint8(LibProtectedAccount.positionExitLocal(account));
    }

    /// @notice Which rule the platform follows for the positions of a locked
    ///         account: 1, they stay with it, by sale, by handover and by a
    ///         plain move ({positionExitOf}, `LibPositionMoveVerdict`). Read
    ///         by the launch check.
    function positionLockRule() external pure returns (uint256) {
        return 1;
    }

    /// @notice What keeps `account` from raising a standing setting now
    ///         ({LibProtectedAccount.RaiseHold}): 0 nothing, 1 its vault is
    ///         locked or the account was recovered, 2 its position tokens are
    ///         locked without protected mode.
    function raiseHoldOf(address account) external view returns (uint8) {
        return uint8(LibProtectedAccount.raiseHoldLocal(account));
    }

    /// @notice The lock generation of `account` (#3790 K2, #3900): the
    ///         PositionNFT holder-lock epoch plus the protected vault's lock
    ///         count. It rises on every lock of either kind and never falls,
    ///         so a standing setting stamped with it ends at the next lock.
    function lockGenerationOf(address account) external view returns (uint256) {
        return LibProtectedAccount.lockGenerationLocal(account);
    }

    /// @notice The wallet that manages `account`: its vault's owner record.
    function protectionManagerOf(address account) external view returns (address) {
        return LibProtectedAccount.core(account).manager;
    }

    /// @notice Refuse a NEW position for a locked or retired account.
    function requireCanOpenFor(address account) external view {
        LibProtectedAccount.requireCanOpenLocal(account);
    }

    /// @notice The bounds of the delay, in seconds.
    function getProtectedDelayBounds() external pure returns (uint256 minDelay, uint256 maxDelay) {
        return (LibProtectedAccount.MIN_DELAY, LibProtectedAccount.MAX_DELAY);
    }

    // ─── Internals ───────────────────────────────────────────────────────

    function _requireManager(address account) private view returns (LibProtectedAccount.Core memory c) {
        c = LibProtectedAccount.core(account);
        if (!c.enabled) revert LibProtectedAccount.ProtectedModeOff(account);
        if (msg.sender != c.manager) revert LibProtectedAccount.NotAccountManager(account, msg.sender);
    }

    /// @dev Codex #3489 r1 — THE gate every platform-side loosening passes
    ///      (asking for co-sign off, and applying it): refused while the vault
    ///      is locked or during a new owner's cool-down, read from the vault.
    function _requireLoosenable(address account, LibProtectedAccount.Core memory c) private view {
        if (c.locked) revert LibProtectedAccount.ProtectedVaultLocked(account);
        (,,, uint64 cooldownUntil,,,) = IVaultProtectionRead(c.vault).protectionState();
        if (block.timestamp < cooldownUntil) revert LibProtectedAccount.PrimaryInCooldown(cooldownUntil);
    }

    function _requireManagerOrSigner(address account) private view {
        LibProtectedAccount.Core memory c = LibProtectedAccount.core(account);
        if (!c.enabled) revert LibProtectedAccount.ProtectedModeOff(account);
        if (msg.sender != c.manager && !LibProtectedAccount.isSigner(account, msg.sender)) {
            revert LibProtectedAccount.NotManagerOrSigner(account, msg.sender);
        }
    }

    /// @dev #3205 — the PositionNFT core, or 0 before it is set.
    function _positionCore() private view returns (IPositionNFTCore) {
        return IPositionNFTCore(LibPositionNFT._storage().core);
    }

    function _voidCoreLockPending(address account) private {
        IPositionNFTCore c = _positionCore();
        if (address(c) == address(0)) return;
        c.voidPending(account);
    }

    function _lockPositionNfts(address account) private {
        IPositionNFTCore c = _positionCore();
        if (address(c) == address(0)) return;
        c.lockFor(account);
    }

    /// @dev Raise the PositionNFT lock delay to `delaySeconds` (capped) when
    ///      the live delay is below it; true when it raised.
    function _raiseCoreLockDelay(address account, uint256 delaySeconds) private returns (bool) {
        IPositionNFTCore c = _positionCore();
        if (address(c) == address(0)) return false;
        uint256 cap = c.MAX_DIAMOND_LOCK_DELAY();
        uint256 d = delaySeconds > cap ? cap : delaySeconds;
        (, uint256 current,,,,,) = c.lockOf(account);
        if (d <= current) return false;
        c.raiseLockDelay(account, d);
        return true;
    }

    function _beaconAndVault(address account) private view returns (VaultBeacon beacon, address vault) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        beacon = VaultBeacon(s.vaultBeacon);
        vault = s.userVaipakamVaults[account];
    }

    function _voidBeaconPending(address account) private {
        (VaultBeacon beacon, address vault) = _beaconAndVault(account);
        if (vault == address(0) || address(beacon) == address(0)) return;
        beacon.voidPending(vault);
    }

    function _cancelBeaconPin(address account) private returns (bool) {
        (VaultBeacon beacon, address vault) = _beaconAndVault(account);
        if (vault == address(0) || address(beacon) == address(0)) return false;
        (, uint256 pinAt) = beacon.pendingPinOf(vault);
        (, uint256 delayAt) = beacon.pendingPinDelayOf(vault);
        if (pinAt == 0 && delayAt == 0) return false;
        beacon.cancelPin(vault, 0, "");
        return true;
    }

    /// @dev Raise the beacon's pin delay for `account`'s vault to
    ///      `delaySeconds` (capped) when the live delay is below it; true
    ///      when it raised.
    function _raiseBeaconPinDelay(address account, uint256 delaySeconds) private returns (bool) {
        (VaultBeacon beacon, address vault) = _beaconAndVault(account);
        if (vault == address(0) || address(beacon) == address(0)) return false;
        uint256 cap = beacon.MAX_DIAMOND_PIN_DELAY();
        uint256 d = delaySeconds > cap ? cap : delaySeconds;
        if (d <= beacon.pinDelay(vault)) return false;
        beacon.raisePinDelay(vault, d);
        return true;
    }
}
