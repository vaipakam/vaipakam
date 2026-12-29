// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {
    LibVaultProtectionStorage as P,
    IPositionTokenLock,
    IVaultPositionTokens
} from "./LibVaultProtectionStorage.sol";
import {LibVaultWaiting as W} from "./LibVaultWaiting.sol";
import {VaultProtectionBase, IProtectedVaultSelf, IPayoutRowsView} from "./VaultProtectionBase.sol";
import {VaultRecovery} from "./VaultRecovery.sol";
import {VaultReplacement} from "./VaultReplacement.sol";
import {VaultOwnLimits} from "./VaultOwnLimits.sol";

/**
 * @title  VaultProtection
 * @author Vaipakam Developer Team
 * @notice #3379 Stage B2 — the protected-mode rules of every Vaipakam vault,
 *         run by the vault itself (it delegatecalls this code) on the record in
 *         its own storage (`LibVaultProtectionStorage`). The vault is the only
 *         writer of that record; the Diamond reads it.
 * @dev    Stateless and not upgradeable. Its address is fixed in the vault
 *         code like the vault's other endpoints, so changing these rules is
 *         new vault code through the VaultBeacon's delay. Every write refuses a
 *         direct call ({onlyDelegateCall}).
 *
 *         **Who may act.** Each write names the key it acts for: the vault's
 *         owner, a secondary signer, or (for a verification) a destination.
 *         The key authorizes it in one of two forms:
 *         - a direct call from the key itself (an EOA or a contract wallet);
 *         - an EIP-712 signature by the key, submitted by anyone, checked
 *           through ERC-1271 for a contract wallet. Each purpose has its own
 *           typehash; every signature is bound to the chain and the vault (the
 *           domain), to the key's next nonce for that purpose, and to an
 *           expiry. A used nonce is spent; a key may burn its next nonce to
 *           void a signature it gave out.
 *
 *         **What it carries over unchanged from today's protected mode.** A
 *         2–5 day delay; at most five signers and five allowlisted
 *         destinations; a loosening change waits the delay, is then applied
 *         by a further step of the owner ({applyChange}) and lapses one
 *         further delay later; any signer may cancel a pending change; a lock (by the owner or a signer, also signed and relayed)
 *         drops every pending change, and unlocking waits the delay; a
 *         replacement waits the delay from the owner's own proposal, or the
 *         replacement delay (#3350, {VaultReplacement.setReplacementDelay}; the
 *         delay when unset) from the moment a majority of at least three
 *         signers is reached.
 *
 *         **One event per record write**, named for what it changed.
 *
 *         **The recovery address and the clawback** live in {VaultRecovery},
 *         and **the replacement of the owner wallet** in {VaultReplacement},
 *         both fixed in this code: a selector of theirs is delegatecalled
 *         there, still inside the vault, so the vault keeps one entry
 *         (`protect`) and one record.
 */
contract VaultProtection is VaultProtectionBase {
    /// @notice The recovery-address and clawback code (#3246 part 2), fixed
    ///         here like every other endpoint of the vault code.
    address public immutable RECOVERY;

    /// @notice The code of the owner wallet's replacement, fixed here.
    address public immutable REPLACEMENT;

    /// @notice The code of the owner's own withdrawal settings, trusted
    ///         addresses (#4230) and withdrawal destinations, fixed here.
    address public immutable OWN_LIMITS;

    /// @notice One of the other code addresses holds no code.
    error ProtectionCodeMissing(address code);

    /// @notice A selector neither this code nor the listed endpoints of
    ///         {VaultRecovery}, {VaultReplacement} and {VaultOwnLimits} carry. Refused here, by
    ///         name, before anything runs.
    error UnknownProtectionSelector(bytes4 selector);

    constructor(address recovery, address replacement_, address ownLimits) {
        if (recovery.code.length == 0) revert ProtectionCodeMissing(recovery);
        if (replacement_.code.length == 0) revert ProtectionCodeMissing(replacement_);
        RECOVERY = recovery;
        REPLACEMENT = replacement_;
        if (ownLimits.code.length == 0) revert ProtectionCodeMissing(ownLimits);
        OWN_LIMITS = ownLimits;
    }

    /// @dev The endpoints of the other three code contracts run there, still
    ///      inside the vault (a nested delegatecall keeps its storage and
    ///      caller). Any other selector is refused by name, so one added
    ///      there reaches nothing until it is listed here too. Refused on
    ///      this contract's own storage.
    fallback() external {
        if (address(this) == SELF) revert NotDelegateCall();
        (bool ok, bytes memory ret) = _codeOf(msg.sig).delegatecall(msg.data);
        // `ret` is a memory bytes this function already holds; both blocks
        // read only inside it and end the call.
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 0x20), mload(ret))
            }
        }
        assembly ("memory-safe") {
            return(add(ret, 0x20), mload(ret))
        }
    }

    /// @dev The code contract that carries `sel`.
    function _codeOf(bytes4 sel) private view returns (address) {
        if (
            sel == VaultRecovery.requestRecoveryAddress.selector
                || sel == VaultRecovery.cancelRecoveryAddress.selector
                || sel == VaultRecovery.clearRecoveryAddress.selector
                || sel == VaultRecovery.settleRecoveryAddress.selector
                || sel == VaultRecovery.clawback.selector
                || sel == VaultRecovery.setRecoveryClaim.selector
                || sel == VaultRecovery.cancelRecoveryClaimSetting.selector
                || sel == VaultRecovery.requestRecoveryClaim.selector
                || sel == VaultRecovery.cancelRecoveryClaim.selector
                || sel == VaultRecovery.runRecoveryClaim.selector
        ) return RECOVERY;
        if (
            sel == VaultReplacement.replacement.selector
                || sel == VaultReplacement.completeReplacement.selector
                || sel == VaultReplacement.setReplacementDelay.selector
                || sel == VaultReplacement.replacementDelayState.selector
                || sel == VaultReplacement.requestPositionMove.selector
                || sel == VaultReplacement.cancelPositionMove.selector
                || sel == VaultReplacement.requestPositionUnlock.selector
        ) return REPLACEMENT;
        if (
            sel == VaultOwnLimits.setOwnLimit.selector || sel == VaultOwnLimits.cancelOwnLimit.selector
                || sel == VaultOwnLimits.trustAddress.selector || sel == VaultOwnLimits.removeTrusted.selector
                || sel == VaultOwnLimits.addAllowlisted.selector || sel == VaultOwnLimits.cancelAllowlisted.selector
                || sel == VaultOwnLimits.removeAllowlisted.selector
                || sel == VaultOwnLimits.verifyDestination.selector
        ) return OWN_LIMITS;
        revert UnknownProtectionSelector(sel);
    }

    // ─── Settings ───────────────────────────────────────────────────────

    /// @notice Turn protected mode on with `delay` (the owner).
    function enable(uint32 delay, Auth calldata auth) external onlyDelegateCall {
        P.Layout storage l = P.layout();
        if (l.enabled) revert AlreadyEnabled();
        _checkDelay(delay);
        // #3246 part 2 — protected mode needs its exit first: a recovery
        // address set, pending or in force (3.5).
        if (!_hasRecovery(l)) revert RecoveryRequired();
        _asOwner(auth, PURPOSE_SETTINGS, keccak256(abi.encode(SETTINGS_TYPEHASH, SETTINGS_ENABLE, uint256(delay), _nonce(auth.key, PURPOSE_SETTINGS), auth.expiry)));
        l.enabled = true;
        _setDelay(l, delay);
        emit ProtectionEnabled(_account(), delay, auth.key);
        // Codex #3489 r16 / #3679 — the switch-on lands with its platform
        // side, like every other change of posture ({_applyPlatform}).
        _applyPlatform();
    }

    /// @notice Change the delay (the owner): a raise applies at once, a
    ///         lowering waits the current delay.
    function setDelay(uint32 delay, Auth calldata auth) external onlyDelegateCall {
        P.Layout storage l = _enabled();
        _checkDelay(delay);
        _asOwner(auth, PURPOSE_SETTINGS, keccak256(abi.encode(SETTINGS_TYPEHASH, SETTINGS_DELAY, uint256(delay), _nonce(auth.key, PURPOSE_SETTINGS), auth.expiry)));
        if (delay >= l.delay) {
            _setDelay(l, delay);
            // A raise withdraws the lowering that waits.
            if (P.alive(l, l.lowering)) emit ProtectionSettingCancelled(_account(), SETTINGS_DELAY, auth.key);
            delete l.lowering;
            emit ProtectionSettingApplied(_account(), SETTINGS_DELAY, delay);
            // Codex #3489 r16 / #3679 — a raise lifts the code-pin and NFT-lock
            // delays with it, in the same transaction; a platform whose
            // delays are already as long has nothing to apply.
            _applyPlatform();
            return;
        }
        _loosenable(l);
        l.pendingDelay = delay;
        emit ProtectionSettingRequested(_account(), SETTINGS_DELAY, delay, _ask(l, l.lowering), auth.key);
    }

    /// @dev THE one writer of the account's delay. What has lapsed by the
    ///      delay this replaces ends first, at a switch-on too, when an unlock
    ///      may wait from before ({VaultReplacement.endLapsedChanges}). The platform's copy of the
    ///      delay follows the same rule for the change it holds
    ///      (`ProtectedAccountFacet.applyProtection`).
    function _setDelay(P.Layout storage l, uint32 delay) private {
        (bool ok, bytes memory ret) = REPLACEMENT.delegatecall(abi.encodeCall(VaultReplacement.endLapsedChanges, ()));
        if (!ok) {
            // `ret` is a memory bytes this function already holds; the block
            // reads only inside it and ends the call.
            assembly ("memory-safe") {
                revert(add(ret, 0x20), mload(ret))
            }
        }
        // VLT-752 — a shorter delay, and protection switched off, loosen.
        if (delay < l.delay) ++l.loosened;
        l.delay = delay;
    }

    /// @dev Switch-off: the record returns to empty; nonces are kept, so no
    ///      signature given before can be replayed after a re-enable.
    function _clear(P.Layout storage l) private {
        while (l.allowlist.length != 0) _dropAllow(l, l.allowlist[l.allowlist.length - 1]);
        if (l.signers.length != 0) ++l.signersEmptied;
        while (l.signers.length != 0) {
            address s = l.signers[l.signers.length - 1];
            delete l.signer[s];
            l.signers.pop();
        }
        _clearProposal(l);
        bool claimWasOn = l.claimAllowed || P.alive(l, l.claimLoosening);
        l.enabled = false;
        l.locked = false;
        l.lockedBy = address(0);
        l.lockedAt = 0;
        _setDelay(l, 0);
        // #3756 4.1 — switching protected mode off switches the claim off and
        // ends an open one; switching it on again leaves it off.
        _endClaim(l, address(0), CLAIM_END_PROTECTION_OFF);
        l.claimAllowed = false;
        l.claimWait = 0;
        if (claimWasOn) emit RecoveryClaimSettingChanged(_account(), false, 0);
        // #3246 part 2 — the recovery address in force is kept (ruling 7,
        // 2026-11-18); a pending one is dropped with every other change.
        _advanceEpoch(l, address(0), CLAIM_END_PROTECTION_OFF);
        // #3350 — the replacement delay returns to unset.
        if (l.replaceDelay != 0) {
            emit ReplacementDelaySet(_account(), l.replaceDelay, 0);
            l.replaceDelay = 0;
        }
    }

    /// @notice Ask to switch protected mode off (the owner); waits the delay.
    function requestDisable(Auth calldata auth) external onlyDelegateCall {
        P.Layout storage l = _enabled();
        // Codex #3489 r5 — a replaced account stays protected for good: its
        // payouts keep their vault routing AND their delay (spec,
        // REPLACEMENT), so its protection cannot be switched off.
        if (l.retired) revert RetiredAccount();
        // #3246 part 2 — and a recovered one, whose recovered state never
        // clears (4.4).
        if (l.recovered) revert RecoveredAccount();
        _loosenable(l);
        _asOwner(auth, PURPOSE_SETTINGS, keccak256(abi.encode(SETTINGS_TYPEHASH, SETTINGS_DISABLE, uint256(0), _nonce(auth.key, PURPOSE_SETTINGS), auth.expiry)));
        emit ProtectionSettingRequested(_account(), SETTINGS_DISABLE, 0, _ask(l, l.switchOff), auth.key);
    }

    /// @notice Ask to unlock (the owner); waits the account's delay, or with
    ///         protection off the withdrawal delay in force now, which no
    ///         later change of it shortens (VLT-710).
    function requestUnlock(Auth calldata auth) external onlyDelegateCall {
        P.Layout storage l = P.layout();
        if (!l.locked) revert NotLocked();
        // #3246 part 2 — a recovered account's lock never lifts (4.4).
        if (l.recovered) revert RecoveredAccount();
        _noCooldown(l);
        _asOwner(auth, PURPOSE_SETTINGS, keccak256(abi.encode(SETTINGS_TYPEHASH, SETTINGS_UNLOCK, uint256(0), _nonce(auth.key, PURPOSE_SETTINGS), auth.expiry)));
        uint32 wait = l.enabled ? l.delay : _withdrawalDelay();
        emit ProtectionSettingRequested(
            _account(), SETTINGS_UNLOCK, 0, W.ask(l.unlocking, wait, l.epoch, l.delay), auth.key
        );
    }

    /// @notice Cancel a pending lowering of the delay or of the replacement
    ///         delay, an unlock of the vault or of the position tokens, or a
    ///         switch-off (the owner or any signer, as an allowlist cancel).
    ///         Refused when none is asked, or it lapsed or ended.
    function cancelSetting(uint8 action, Auth calldata auth) external onlyDelegateCall {
        P.Layout storage l = _enabledUnlessUnlock(action);
        _asOwnerOrSigner(auth, PURPOSE_ALLOWLIST_CANCEL, keccak256(abi.encode(SETTING_CANCEL_TYPEHASH, action, _nonce(auth.key, PURPOSE_ALLOWLIST_CANCEL), auth.expiry)));
        if (
            action != SETTINGS_DELAY && action != SETTINGS_UNLOCK && action != SETTINGS_DISABLE
                && action != SETTINGS_REPLACE_DELAY && action != SETTINGS_POSITION_UNLOCK
        ) revert P.NotRequested();
        if (!P.changeAlive(l, action, address(0), address(this))) revert P.NotRequested();
        delete P.change(l, action, address(0)).askedAt;
        emit ProtectionSettingCancelled(_account(), action, auth.key);
    }

    /**
     * @notice Apply a change that has waited (the owner, by a direct call or
     *         a signature anyone submits): a lower delay, an unlock, a
     *         switch-off, a lower replacement delay, the recovery claim
     *         switched on or its wait shortened, the position tokens' unlock, a
     *         destination, or a signer's addition or removal
     *         (`kind`; `who` is the destination or the signer, 0 for a
     *         setting). It lapses one further delay after its wait ended.
     * @dev    The one place a waiting change of this contract takes effect, so
     *         the owner's step, the lapse, the lock, the cool-down and the
     *         pause are answered once. An unlock is the one change applied
     *         while locked and in a pause. The position move and the recovery
     *         address, which counts by time alone, have their own steps
     *         ({VaultReplacement}, {VaultRecovery}); a replacement is completed by the new wallet
     *         ({VaultReplacement.completeReplacement}).
     */
    function applyChange(uint8 kind, address who, Auth calldata auth) external onlyDelegateCall {
        P.Layout storage l = _enabledUnlessUnlock(kind);
        if (kind != SETTINGS_UNLOCK) _loosenable(l);
        W.Waiting storage w = P.change(l, kind, who);
        W.requireReady(w, l.epoch, l.delay);
        _asOwner(auth, PURPOSE_APPLY, keccak256(abi.encode(APPLY_CHANGE_TYPEHASH, kind, who, w.askedAt, _nonce(auth.key, PURPOSE_APPLY), auth.expiry)));
        delete w.askedAt;
        if (kind == SETTINGS_DELAY) {
            _setDelay(l, l.pendingDelay);
            emit ProtectionSettingApplied(_account(), SETTINGS_DELAY, l.delay);
            // The platform measures the change it holds by the same delay.
            _applyPlatform();
        } else if (kind == SETTINGS_UNLOCK) {
            l.locked = false;
            l.lockedBy = address(0);
            l.lockedAt = 0;
            l.unlockedAt = uint64(block.timestamp);
            emit ProtectionSettingApplied(_account(), SETTINGS_UNLOCK, 0);
            // The platform's side of an unlock and of a switch-off lands in
            // the same transaction, or neither does ({_applyPlatform}).
            _applyPlatform();
        } else if (kind == SETTINGS_DISABLE) {
            // Applied only once no payout waits (VLT-515). An unreadable count
            // reads as rows open, so a platform fault only makes it wait.
            if (!_noOpenRows()) revert PendingRowsExist();
            _clear(l);
            emit ProtectionDisabled(_account());
            _applyPlatform();
        } else if (kind == SETTINGS_REPLACE_DELAY) {
            // An open recovery's wait never moves.
            if (P.proposalOpen(l)) revert ReplacementOpen();
            emit ReplacementDelaySet(_account(), l.replaceDelay, l.pendingReplaceDelay);
            l.replaceDelay = l.pendingReplaceDelay;
        } else if (kind == CHANGE_CLAIM) {
            l.claimAllowed = true;
            l.claimWait = l.pendingClaimWait;
            emit RecoveryClaimSettingChanged(_account(), true, l.claimWait);
        } else if (kind == CHANGE_DESTINATION_ADD) {
            _activateDestination(l, who);
        } else if (kind == CHANGE_SIGNER_ADD) {
            _activateSigner(l, who);
        } else if (kind == SETTINGS_POSITION_UNLOCK) {
            // A lock taken at the token contract since it was asked ended it.
            if (P.positionLockCount(address(this)) != l.positionLockEpoch) revert W.NothingWaiting(0);
            IVaultPositionTokens self = IVaultPositionTokens(address(this));
            // The token contract unlocks in this transaction, or nothing here
            // changes.
            IPositionTokenLock(self.POSITION_NFT()).unlockByVault(self.vaultCreationOwner());
            emit ProtectionSettingApplied(_account(), SETTINGS_POSITION_UNLOCK, 0);
        } else {
            P.Signer storage sg = l.signer[who];
            sg.active = false;
            sg.accepted = false;
            _dropSigner(l, who);
            emit SignerRemoved(_account(), who);
            emit ProtectionRoleChanged(_account(), ROLE_SIGNER, who, address(0));
        }
    }

    function _noOpenRows() private view returns (bool) {
        IProtectedVaultSelf self = IProtectedVaultSelf(address(this));
        try IPayoutRowsView(self.vaultDiamond()).getPendingPayoutIds(self.vaultCreationOwner()) returns (
            uint256[] memory ids
        ) {
            return ids.length == 0;
        } catch {
            return false;
        }
    }

    /// @dev {applyChange}'s half for a destination. The recovery address is
    ///      checked again here (3.1).
    function _activateDestination(P.Layout storage l, address destination) private {
        if (_isRecovery(l, destination)) revert BadDestination(destination);
        if (l.allowlist.length >= MAX_ALLOWLIST) revert TooMany();
        P.Entry storage e = l.allow[destination];
        e.active = true;
        // A fresh generation each time: a payout queued to an earlier
        // activation of this address never pays this one.
        e.gen = ++l.allowGen;
        _remove(l.pendingAllow[l.epoch], destination);
        l.allowlist.push(destination);
        emit AllowlistAdded(_account(), destination);
    }

    // ─── Secondary signers ──────────────────────────────────────────────

    /// @notice Signer changes: the owner adds, the nominee accepts with its own
    ///         key, the owner asks a removal, the owner or any signer cancels a
    ///         pending one. Each addition or removal waits the delay and is
    ///         applied by {applyChange}.
    function signerChange(uint8 action, address who, Auth calldata auth) external onlyDelegateCall {
        P.Layout storage l = _enabled();
        bytes32 h = keccak256(abi.encode(SIGNER_CHANGE_TYPEHASH, action, who, _nonce(auth.key, PURPOSE_SIGNER_CHANGE), auth.expiry));
        P.Signer storage sg = l.signer[who];
        if (action == SIGNER_ADD) {
            _loosenable(l);
            _asOwner(auth, PURPOSE_SIGNER_CHANGE, h);
            // Neither of the account's own wallets may become its signer: the
            // original (retired) wallet has lost every right, the current one
            // manages it (Codex #3489 r7).
            if (_isAccountWallet(who)) revert NomineeIsAccountWallet(who);
            if (who == address(0) || sg.active || l.allow[who].active) revert BadNominee(who);
            // #3246 part 2 — a signer needs the exit first (3.5), and is
            // never the recovery address (3.1).
            if (!_hasRecovery(l)) revert RecoveryRequired();
            if (_isRecovery(l, who)) revert BadNominee(who);
            if (l.signers.length >= MAX_SIGNERS) revert TooMany();
            address[] storage pending = l.pendingSigners[l.epoch];
            for (uint256 i = pending.length; i != 0; --i) {
                address p = pending[i - 1];
                if (p == who || !P.alive(l, l.signer[p].addition)) _remove(pending, p);
            }
            if (pending.length >= MAX_SIGNERS) revert TooMany();
            pending.push(who);
            sg.accepted = false;
            emit SignerAddRequested(_account(), who, _ask(l, sg.addition), auth.key);
        } else if (action == SIGNER_ACCEPT) {
            if (auth.key != who || !P.alive(l, sg.addition)) revert P.NotRequested();
            _authorize(auth, PURPOSE_SIGNER_CHANGE, h);
            sg.accepted = true;
            emit SignerAccepted(_account(), who);
        } else if (action == SIGNER_REMOVE) {
            _loosenable(l);
            _asOwner(auth, PURPOSE_SIGNER_CHANGE, h);
            if (!sg.active) revert NotSigner(who);
            emit SignerRemoveRequested(_account(), who, _ask(l, sg.removal), auth.key);
        } else if (action == SIGNER_CANCEL) {
            // The nominee may withdraw its own pending nomination; anyone else
            // must be the owner or an active signer. A signer may never cancel
            // its OWN removal (Codex #3489 r6): that would let the signer being
            // revoked veto the owner's decision.
            if (auth.key == who) {
                if (sg.active) revert CannotCancelOwnRemoval(who);
                _authorize(auth, PURPOSE_SIGNER_CHANGE, h);
            } else {
                _asOwnerOrSigner(auth, PURPOSE_SIGNER_CHANGE, h);
            }
            // An active signer has no addition that waits, and only an active
            // one has a removal: at most one of the two is alive.
            if (P.alive(l, sg.addition)) {
                _remove(l.pendingSigners[l.epoch], who);
                delete sg.addition;
                sg.accepted = false;
            } else if (P.alive(l, sg.removal)) {
                delete sg.removal;
            } else {
                revert P.NotRequested();
            }
            emit SignerChangeCancelled(_account(), who, auth.key);
        } else {
            revert P.NotRequested();
        }
    }

    /// @dev {applyChange}'s half for a new signer. What was checked when it
    ///      was asked is checked again: a replacement between the two may have
    ///      made the nominee one of the account's own wallets, and the signer
    ///      needs a recovery address in force and is never that address (3.1,
    ///      3.5).
    function _activateSigner(P.Layout storage l, address who) private {
        P.Signer storage sg = l.signer[who];
        if (!sg.accepted) revert P.NotRequested();
        if (_isAccountWallet(who)) revert NomineeIsAccountWallet(who);
        if (P.recoveryInForce(l) == address(0)) revert RecoveryRequired();
        if (_isRecovery(l, who)) revert BadNominee(who);
        if (l.signers.length >= MAX_SIGNERS) revert TooMany();
        sg.active = true;
        _remove(l.pendingSigners[l.epoch], who);
        l.signers.push(who);
        ++l.loosened; // VLT-752
        emit SignerAdded(_account(), who);
        emit ProtectionRoleChanged(_account(), ROLE_SIGNER, address(0), who);
    }

    /// @dev An unlock is the one waiting change of an account with protection
    ///      off; every other needs protection on.
    function _enabledUnlessUnlock(uint8 kind) private view returns (P.Layout storage) {
        return kind == SETTINGS_UNLOCK ? P.layout() : _enabled();
    }

    /// @dev The withdrawal delay in force (PRM-108), from the limit's
    ///      settings the platform names, held within the bounds those
    ///      settings are coded to: a wrong answer never makes an unlock
    ///      shorter than the shortest delay, and one that can't be read
    ///      counts as the longest.
    function _withdrawalDelay() private view returns (uint32) {
        (bool ok, bytes memory ret) =
            IProtectedVaultSelf(address(this)).vaultDiamond().staticcall(abi.encodeWithSignature("outflowLimits()"));
        if (!ok || ret.length < 96) return MAX_WITHDRAWAL_DELAY;
        (,, uint256 delay) = abi.decode(ret, (uint256, uint256, uint256));
        if (delay < MIN_WITHDRAWAL_DELAY) return MIN_WITHDRAWAL_DELAY;
        return delay > MAX_WITHDRAWAL_DELAY ? MAX_WITHDRAWAL_DELAY : uint32(delay);
    }

    // ─── Lock ───────────────────────────────────────────────────────────

    /// @notice Lock the vault, protection on or off (the owner or any signer;
    ///         a signed lock may be submitted by anyone, #3423; VLT-710).
    ///         Drops every pending change and the
    ///         owner's own replacement proposal; a signer-majority proposal is
    ///         the recovery itself and survives. Unlocking waits
    ///         ({requestUnlock}).
    function lock(Auth calldata auth) external onlyDelegateCall {
        P.Layout storage l = P.layout();
        _asOwnerOrSigner(auth, PURPOSE_LOCK, keccak256(abi.encode(LOCK_TYPEHASH, _nonce(auth.key, PURPOSE_LOCK), auth.expiry)));
        bool was = l.locked;
        if (!was) {
            l.locked = true;
            l.lockedAt = uint64(block.timestamp);
        }
        // A lock a signer holds keeps its signer origin against a repeat lock
        // by the owner: that origin bars the owner from redirecting a recovery.
        if (!was || !l.signer[l.lockedBy].active) l.lockedBy = auth.key;
        l.lockCount += 1;
        _dropPending(l, auth.key, CLAIM_END_LOCK);
        if (l.nominee != address(0) && l.proposedBy == _owner()) {
            emit ReplacementCancelled(_account(), l.nominee, auth.key);
            emit ProtectionRoleChanged(_account(), ROLE_RECOVERY_NOMINEE, l.nominee, address(0));
            _clearProposal(l);
        }
        emit VaultLocked(_account(), auth.key);
        // The platform's side lands in the same transaction where it can (the
        // Diamond cancels the queued payouts and the changes it holds waiting),
        // and never stops the lock (VLT-184): a failure is reported and waits
        // for anyone's `applyProtection`. Until then nothing it holds can act:
        // a queued row and a co-sign switch-off carry the lock count they
        // predate, and every other reader asks the vault's live lock.
        _applyPlatformOrWait(_account(), l.lockCount);
    }

    /// @notice The platform locks the vault (its keeper relaying a LOCK the
    ///         owner sent from a linked chat, under the owner's keeper grant,
    ///         which the Diamond checks). Only the Diamond may call it, and
    ///         only to lock: a lock only stops value leaving, and only the
    ///         owner may unlock, after the delay. Same effects as {lock}.
    function lockByPlatform(address by) external onlyDelegateCall {
        P.Layout storage l = P.layout();
        if (msg.sender != IProtectedVaultSelf(address(this)).vaultDiamond()) revert NotOwnerOrSigner(msg.sender);
        bool was = l.locked;
        if (!was) {
            l.locked = true;
            l.lockedAt = uint64(block.timestamp);
            l.lockedBy = by;
        }
        l.lockCount += 1;
        _dropPending(l, by, CLAIM_END_LOCK);
        if (l.nominee != address(0) && l.proposedBy == _owner()) {
            emit ReplacementCancelled(_account(), l.nominee, by);
            emit ProtectionRoleChanged(_account(), ROLE_RECOVERY_NOMINEE, l.nominee, address(0));
            _clearProposal(l);
        }
        emit VaultLocked(_account(), by);
    }

    // ─── Nonces ─────────────────────────────────────────────────────────

    /// @notice Burn the caller's next nonce for `purpose`, voiding any
    ///         signature it gave out with it. Direct call only. A burn the
    ///         owner's key sends itself is a direct write to the protected
    ///         record, so it ends an open recovery claim (#3756 4.4), as
    ///         {_ownerWrote} does for every other direct owner write; another
    ///         key's burn ends nothing.
    function burnNonce(uint8 purpose) external onlyDelegateCall {
        P.Layout storage l = P.layout();
        uint256 n = l.nonces[msg.sender][purpose]++;
        emit NonceBurned(_account(), msg.sender, purpose, n);
        _ownerWrote();
    }
}
