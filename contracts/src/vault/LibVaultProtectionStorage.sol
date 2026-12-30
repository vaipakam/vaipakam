// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaultWaiting as W} from "./LibVaultWaiting.sol";

/// @dev The vault's own reads of its token contract and its account.
interface IVaultPositionTokens {
    function POSITION_NFT() external view returns (address);
    function vaultCreationOwner() external view returns (address);
}

/// @dev The holder lock of the position-token contract (`PositionNFT`).
interface IPositionTokenLock {
    function isLocked(address holder) external view returns (bool);
    function lockEpochOf(address holder) external view returns (uint256);
    function unlockByVault(address holder) external;
}

/**
 * @title  LibVaultProtectionStorage
 * @author Vaipakam Developer Team
 * @notice #3379 Stage B2 — a vault's own protected-mode record: its delay,
 *         lock, secondary signers, allowlist (each entry with its "verified"
 *         flag, #3415), the open primary-replacement proposal and the
 *         per-key, per-purpose signature nonces.
 * @dev    Lives in each vault's OWN storage (a BeaconProxy), at an ERC-7201
 *         namespace, so the vault's sequential layout is untouched. It is
 *         written ONLY by `VaultProtection`, the code every vault delegatecalls
 *         for protected-mode writes; the vault and the Diamond read it. No
 *         platform code can write it: the Diamond reaches a vault only through
 *         the vault's own entries, and none of them writes this record.
 *         APPEND-ONLY, like every layout that survives a code change.
 */
library LibVaultProtectionStorage {
    /// @dev keccak256(abi.encode(uint256(keccak256("vaipakam.vault.protection.v1")) - 1)) & ~bytes32(uint256(0xff))
    bytes32 internal constant SLOT = 0x41a947aa841e2e7064188a7fe6de99c3832fc4d4ec61a78beb8352f3b0d4c600;

    /// @notice The kinds of change that wait here and are applied by the
    ///         owner's further step: a setting, a destination or a signer.
    uint8 internal constant CHANGE_DELAY = 2;
    uint8 internal constant CHANGE_DISABLE = 3;
    uint8 internal constant CHANGE_UNLOCK = 4;
    uint8 internal constant CHANGE_REPLACE_DELAY = 5;
    uint8 internal constant CHANGE_DESTINATION_ADD = 6;
    uint8 internal constant CHANGE_SIGNER_ADD = 7;
    uint8 internal constant CHANGE_SIGNER_REMOVE = 8;
    uint8 internal constant CHANGE_CLAIM = 9;
    /// @notice The account's position tokens unlocked at their own contract.
    uint8 internal constant CHANGE_POSITION_UNLOCK = 10;

    /// @notice Nothing of the kind named waits.
    error NotRequested();

    /// @notice One secondary signer: its addition waits, needs the signer's
    ///         own acceptance and the owner's further step; `active` after.
    ///         `removal` is set while a removal waits.
    struct Signer {
        W.Waiting addition;
        W.Waiting removal;
        bool accepted;
        bool active;
    }

    /// @notice One allowlisted destination. `addition` is set while it waits;
    ///         `active` once applied. `verified` (#3415) is set only by the
    ///         destination's own authorization.
    struct Entry {
        W.Waiting addition;
        bool active;
        bool verified;
        /// @dev This activation's generation (a fresh value from `allowGen`
        ///      each time the entry becomes active).
        uint64 gen;
        /// @dev Codex #3489 r16 — the addition request this entry stands
        ///      for (a fresh value from `allowRequests` at each request). A
        ///      destination's signed verification names it, so a signature
        ///      given for one request never verifies another. Appended.
        uint64 request;
    }

    /// @notice A signer as the vault reports it, with the dates of the change
    ///         that waits (0 = none, or it lapsed or ended). The dates follow
    ///         the delay now in force, so a raise moves them.
    struct SignerView {
        uint64 addAt;
        uint64 removeAt;
        uint64 lapsesAt;
        bool accepted;
        bool active;
    }

    /// @notice A destination as the vault reports it, with its dates as in
    ///         {SignerView}.
    struct EntryView {
        uint64 readyAt;
        uint64 lapsesAt;
        bool active;
        bool verified;
        uint64 gen;
        uint64 request;
    }

    struct Layout {
        // Settings and lock.
        bool enabled;
        bool locked;
        uint32 delay;
        /// @dev The lower delay that waits, while `lowering` does.
        uint32 pendingDelay;
        uint64 lockedAt;
        uint64 cooldownUntil;
        /// @dev Bumped by a lock, a replacement and a switch-off: every pending
        ///      change carries the epoch it was asked in and dies with it.
        uint64 epoch;
        address lockedBy;
        W.Waiting lowering;
        W.Waiting unlocking;
        W.Waiting switchOff;
        // Secondary signers.
        address[] signers;
        mapping(address => Signer) signer;
        // Allowlist.
        address[] allowlist;
        mapping(address => Entry) allow;
        // The open replacement proposal.
        address nominee;
        address proposedBy;
        uint32 round;
        /// @dev From the owner's proposal, or from the majority of the signers.
        W.Waiting replacing;
        mapping(uint32 => mapping(address => bool)) approved;
        // Signature nonces: key => purpose => next nonce.
        mapping(address => mapping(uint8 => uint256)) nonces;
        // Pending additions per epoch (listed, and at most five of each wait).
        mapping(uint64 => address[]) pendingAllow;
        mapping(uint64 => address[]) pendingSigners;
        /// @dev Codex #3489 r4 — set by the first finalized replacement and
        ///      NEVER cleared: the account is retired for good, whatever its
        ///      owner record later says. The Diamond's protected-mode rules
        ///      read this, not a comparison of the owner record.
        bool retired;
        /// @dev Codex #3489 r5 — how many locks this record has taken (each
        ///      `lock` / `lockByPlatform` call, repeat locks included). The
        ///      Diamond applies a lock's platform effects once per count, so
        ///      a lock taken after an unlock the Diamond never saw still
        ///      cancels the rows and changes queued since.
        uint64 lockCount;
        /// @dev Codex #3489 r11 — the last destination generation handed out;
        ///      every finalized allowlist addition takes the next one.
        ///      Appended.
        uint64 allowGen;
        /// @dev Codex #3489 r14 — how many times the signer set has gone
        ///      from non-empty to empty. The Diamond's co-sign requirement
        ///      binds only under the number it was set at, so removing the
        ///      last signer clears it for good, even before the platform
        ///      applies the removal: a signer added later never revives it.
        ///      Appended.
        uint64 signersEmptied;
        /// @dev Codex #3489 r16 — the last allowlist request number handed
        ///      out; every `addAllowlisted` takes the next one. Appended.
        uint64 allowRequests;
        // ─── #3246 part 2 — the recovery address and the clawback ───────
        /// @dev The recovery address in force (0 = none). Written only when a
        ///      pending setting matures into it ({VaultProtection}), or by a
        ///      clear while protected mode is off. A pending setting whose wait
        ///      has passed also counts as in force before it is written here
        ///      ({recoveryInForce} below). Appended.
        address recovery;
        /// @dev A pending first setting or change, the time it comes into
        ///      force, and the epoch it was asked in: a lock, a replacement, a
        ///      switch-off and a clawback advance the epoch, which drops it.
        ///      Appended.
        address pendingRecovery;
        uint64 pendingRecoveryAt;
        uint64 pendingRecoveryEpoch;
        /// @dev Set by the first clawback and never cleared: the account stays
        ///      locked, opens nothing and its positions cannot leave it.
        ///      Appended.
        bool recovered;
        uint64 recoveredAt;
        // ─── #3246 part 2 — a replaced account's positions to the new wallet
        /// @dev The waiting move of this replaced account's position tokens
        ///      to the wallet that replaced it (the owner record).
        W.Waiting positionMove;
        /// @dev #3756 — the recovery claim (`RecoveryClaimDesign.md`): whether
        ///      the recovery address may ask for the account, and the wait
        ///      between its request and the earliest run (both in force).
        ///      Off by default. Appended.
        bool claimAllowed;
        uint32 claimWait;
        /// @dev A switch-on or a shortening of the wait that waits, and the
        ///      wait it sets. A switch-off and a lengthening apply at once.
        uint32 pendingClaimWait;
        W.Waiting claimLoosening;
        /// @dev #3756 — the open claim: the recovery address that asked, when,
        ///      the earliest run, the lapse (the run window's end) and the
        ///      epoch it was asked in. `claimRequestedAt == 0` = none. Its
        ///      dates never move once asked.
        address claimBy;
        uint64 claimRequestedAt;
        uint64 claimRunnableAt;
        uint64 claimLapsesAt;
        uint64 claimEpoch;
        /// @dev #3756 — no new request before this time (30 days after a
        ///      claim was cancelled or dropped; a lapse starts none).
        uint64 claimPauseUntil;
        // ─── #3350 — the replacement delay ──────────────────────────────
        /// @dev The owner's own wait for a replacement a signer majority
        ///      carried (0 = unset: the payout delay applies). Written only
        ///      when a raise applies or the owner applies a lowering. Appended.
        uint32 replaceDelay;
        /// @dev A lowering that waits, and the wait it sets (0 = unset).
        uint32 pendingReplaceDelay;
        W.Waiting replaceLowering;
        // ─── The position tokens' own lock ──────────────────────────────
        /// @dev An unlock of the account's position tokens that waits, and
        ///      the holder's lock count at the token contract when it was
        ///      asked: a lock taken there since ends it.
        W.Waiting positionUnlock;
        uint256 positionLockEpoch;
        /// @dev #4534 — when the account was last unlocked by its owner's
        ///      unlock (0 = never). A refill waits an hour after it.
        ///      Appended.
        uint64 unlockedAt;
        // ─── #4230 — the clock of the owner's own withdrawal settings ───
        /// @dev When each epoch ended (0 = it runs), and the epoch the last
        ///      replacement or recovery started: a looser withdrawal setting
        ///      or a trusted address from before it is none
        ///      ({LibVaultOwnLimits}). Written only where the epoch moves.
        ///      Appended.
        mapping(uint64 => uint64) epochEndedAt;
        uint64 looseReset;
        /// @dev VLT-752 — how many changes that loosen this vault have applied
        ///      and are not counted by time alone: the vault's part of its
        ///      settings version ({LibVaultOwnLimits.loosenedCount} adds those
        ///      that are). Never falls. Appended.
        uint64 loosened;
    }

    /// @notice #3350 — how long a replacement a signer majority carried
    ///         waits: the replacement delay in force, never less than the
    ///         payout delay (the payout delay when unset).
    function replacementWait(Layout storage l) internal view returns (uint64) {
        uint32 r = l.replaceDelay;
        return r > l.delay ? r : l.delay;
    }

    /// @notice #3246 part 2 — THE rule for the recovery address in force:
    ///         a pending setting or change counts once its wait has passed,
    ///         but only while the epoch it was asked in is still current (a
    ///         lock, a replacement, a switch-off or a clawback advance the
    ///         epoch, which drops it), else the written address. 0 = none.
    ///         The protection code, the vault's own destination check and
    ///         every Diamond read use this one function.
    function recoveryInForce(Layout storage l) internal view returns (address) {
        address p = l.pendingRecovery;
        if (p != address(0) && l.pendingRecoveryEpoch == l.epoch && block.timestamp >= l.pendingRecoveryAt) {
            return p;
        }
        return l.recovery;
    }

    /// @notice The pending setting or change still alive (its epoch is the
    ///         current one and its wait has not passed), or 0.
    function recoveryPending(Layout storage l) internal view returns (address) {
        address p = l.pendingRecovery;
        if (p != address(0) && l.pendingRecoveryEpoch == l.epoch && block.timestamp < l.pendingRecoveryAt) {
            return p;
        }
        return address(0);
    }

    /// @notice The record of the change `kind` names: `who` is the destination
    ///         or the signer it concerns, 0 for a setting.
    function change(Layout storage l, uint8 kind, address who) internal view returns (W.Waiting storage) {
        if (kind == CHANGE_DESTINATION_ADD) return l.allow[who].addition;
        if (kind == CHANGE_SIGNER_ADD) return l.signer[who].addition;
        if (kind == CHANGE_SIGNER_REMOVE) return l.signer[who].removal;
        if (who == address(0)) {
            if (kind == CHANGE_DELAY) return l.lowering;
            if (kind == CHANGE_UNLOCK) return l.unlocking;
            if (kind == CHANGE_DISABLE) return l.switchOff;
            if (kind == CHANGE_REPLACE_DELAY) return l.replaceLowering;
            if (kind == CHANGE_CLAIM) return l.claimLoosening;
            if (kind == CHANGE_POSITION_UNLOCK) return l.positionUnlock;
        }
        revert NotRequested();
    }

    /// @notice Where the change `w` stands now. The one reader of a change
    ///         that waits on this record: its lapse, the raise of a delay and
    ///         the end of an epoch are answered by {LibVaultWaiting}.
    function state(Layout storage l, W.Waiting storage w) internal view returns (W.State) {
        return W.state(w, l.epoch, l.delay);
    }

    /// @notice True while `w` waits, or has waited and has not lapsed.
    function alive(Layout storage l, W.Waiting storage w) internal view returns (bool) {
        return W.alive(w, l.epoch, l.delay);
    }

    /// @notice When `w` may be applied and when it lapses, or 0 and 0 when it
    ///         is not alive.
    function dates(Layout storage l, W.Waiting storage w) internal view returns (uint64 readyAt, uint64 lapsesAt) {
        if (!alive(l, w)) return (0, 0);
        return (W.readyAt(w, l.delay), W.lapsesAt(w, l.delay));
    }

    /// @notice Whether the waiting change `kind` of `who` is alive. A position
    ///         unlock is also ended by a lock taken at the token contract
    ///         since it was asked, which is read there: `self` is the vault.
    function changeAlive(Layout storage l, uint8 kind, address who, address self) internal view returns (bool) {
        return alive(l, change(l, kind, who))
            && (kind != CHANGE_POSITION_UNLOCK || positionLockCount(self) == l.positionLockEpoch);
    }

    /// @notice How many locks the position-token contract has taken for this
    ///         vault's account.
    function positionLockCount(address self) internal view returns (uint256) {
        IVaultPositionTokens v = IVaultPositionTokens(self);
        return IPositionTokenLock(v.POSITION_NFT()).lockEpochOf(v.vaultCreationOwner());
    }

    /// @notice Whether a replacement is proposed and has not lapsed. One the
    ///         signers named waits for its majority without a limit. A lock
    ///         does not end theirs, so its wait is read in its own epoch.
    function proposalOpen(Layout storage l) internal view returns (bool) {
        if (l.nominee == address(0)) return false;
        W.Waiting storage w = l.replacing;
        return w.askedAt == 0 || W.alive(w, w.epoch, l.delay);
    }

    /// @notice THE rule for moving a replaced account's position tokens to
    ///         the wallet that replaced it: open only on a replaced account
    ///         that is neither recovered nor locked, while a request has
    ///         waited and has not lapsed. The protection code and the vault's
    ///         view that `PositionNFT` reads use this one function.
    function positionMoveOpen(Layout storage l) internal view returns (bool) {
        return l.retired && !l.recovered && !l.locked && state(l, l.positionMove) == W.State.Ready;
    }

    /// @notice When the waiting move may be made, or 0 when none is alive.
    function positionMovePending(Layout storage l) internal view returns (uint64 readyAt) {
        (readyAt,) = dates(l, l.positionMove);
    }

    /// @notice #3756 — the open claim's request time, or 0. A claim counts
    ///         only while its epoch is the record's current one, until it
    ///         lapses, and while the address that asked is still the recovery
    ///         address in force: a lapsed claim, or one asked by an address a
    ///         change has since replaced, is void (RecoveryClaimDesign 4.5).
    function claimOpen(Layout storage l) internal view returns (uint64) {
        uint64 at = l.claimRequestedAt;
        return at != 0 && l.claimEpoch == l.epoch && block.timestamp <= l.claimLapsesAt
            && l.claimBy == recoveryInForce(l) ? at : 0;
    }

    function layout() internal pure returns (Layout storage l) {
        bytes32 slot = SLOT;
        assembly {
            l.slot := slot
        }
    }
}
