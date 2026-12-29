// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {
    LibVaultProtectionStorage as P,
    IPositionTokenLock,
    IVaultPositionTokens
} from "./LibVaultProtectionStorage.sol";
import {LibVaultWaiting as W} from "./LibVaultWaiting.sol";
import {VaultProtectionBase, IProtectedVaultSelf} from "./VaultProtectionBase.sol";

/**
 * @title  VaultReplacement
 * @author Vaipakam Developer Team
 * @notice The replacement of a protected account's owner wallet, and what
 *         follows it: the proposal and its approvals, the new wallet's own
 *         step that completes it, the wait of a replacement the signers
 *         carry, and the move of the replaced account's position tokens.
 * @dev    Stateless code fixed in {VaultProtection} as its {REPLACEMENT} and
 *         run inside the vault, on the vault's own record. A code contract
 *         of its own for the contract size limit.
 */
contract VaultReplacement is VaultProtectionBase {
    /// @notice #3350 — the bounds of the replacement delay (0 = unset).
    uint32 public constant REPLACE_DELAY_MIN = 7 days;
    uint32 public constant REPLACE_DELAY_MAX = 28 days;
    // ─── #3350 — the replacement delay ──────────────────────────────────

    /**
     * @notice Set how long a replacement of the owner wallet that a signer
     *         majority carries waits (the owner). `delay` is 0 (unset: the
     *         payout delay applies, as before) or between {REPLACE_DELAY_MIN}
     *         and {REPLACE_DELAY_MAX}. A raise applies at once; a lowering
     *         waits the replacement wait in force, is then applied by the
     *         owner ({VaultProtection.applyChange}) and lapses as every other
     *         change. Setting the value in force withdraws
     *         a pending lowering. The owner's own proposal and the payout
     *         delay are unchanged.
     * @dev    Refused while locked (a stolen owner key cannot slow a
     *         recovery a signer's lock has started) and while a replacement
     *         is proposed (an open recovery's wait never moves). A lowering is
     *         also refused in a cool-down, and dies with a lock, a
     *         replacement, a switch-off or a clawback.
     */
    function setReplacementDelay(uint32 delay, Auth calldata auth) external onlyDelegateCall {
        P.Layout storage l = _enabled();
        if (delay != 0 && (delay < REPLACE_DELAY_MIN || delay > REPLACE_DELAY_MAX)) revert BadReplacementDelay(delay);
        if (l.locked) revert Locked();
        if (P.proposalOpen(l)) revert ReplacementOpen();
        _asOwner(
            auth,
            PURPOSE_SETTINGS,
            keccak256(
                abi.encode(
                    SETTINGS_TYPEHASH,
                    SETTINGS_REPLACE_DELAY,
                    uint256(delay),
                    _nonce(auth.key, PURPOSE_SETTINGS),
                    auth.expiry
                )
            )
        );
        uint32 current = l.replaceDelay;
        if (delay >= current) {
            // A raise, or the value in force: a pending lowering is withdrawn.
            if (P.alive(l, l.replaceLowering)) {
                emit ReplacementDelayLoweringDropped(_account(), l.pendingReplaceDelay);
                delete l.replaceLowering;
            }
            if (delay != current) {
                l.replaceDelay = delay;
                emit ReplacementDelaySet(_account(), current, delay);
            }
            return;
        }
        _loosenable(l);
        uint64 at = W.ask(l.replaceLowering, uint32(P.replacementWait(l)), l.epoch, l.delay);
        l.pendingReplaceDelay = delay;
        emit ReplacementDelayRequested(_account(), delay, at);
    }

    /// @notice #3350 — the replacement delay in force (0 = unset), the wait a
    ///         signer-majority replacement takes now, and a pending lowering
    ///         (`pendingAt` 0 = none).
    function replacementDelayState()
        external
        view
        returns (uint32 inForce, uint64 wait, uint32 pending, uint64 pendingAt)
    {
        P.Layout storage l = P.layout();
        inForce = l.replaceDelay;
        wait = P.replacementWait(l);
        (pendingAt,) = P.dates(l, l.replaceLowering);
        if (pendingAt != 0) pending = l.pendingReplaceDelay;
    }

    // ─── Replacement of the primary ─────────────────────────────────────

    /// @notice Propose, approve or cancel a replacement of the owner wallet.
    ///         The owner's own proposal is ready after the delay. A signer's
    ///         needs at least three active signers and a majority approving;
    ///         the delay starts when the majority is reached. Any signer may
    ///         cancel; the owner may not while a lock a signer placed holds.
    function replacement(uint8 action, address nominee, Auth calldata auth) external onlyDelegateCall {
        P.Layout storage l = _enabled();
        bytes32 h = keccak256(
            abi.encode(REPLACEMENT_TYPEHASH, action, nominee, l.round, _nonce(auth.key, PURPOSE_REPLACEMENT), auth.expiry)
        );
        address owner = _owner();
        bool bySigner = auth.key != owner;
        if (bySigner) {
            if (!l.signer[auth.key].active) revert NotOwnerOrSigner(auth.key);
        } else if (l.locked && l.signer[l.lockedBy].active) {
            revert OwnerBlockedBySignerLock();
        }
        _authorize(auth, PURPOSE_REPLACEMENT, h);
        if (action == REPLACE_PROPOSE) {
            if (bySigner && l.signers.length < MIN_RECOVERY_SIGNERS) {
                revert NotEnoughSigners(l.signers.length, MIN_RECOVERY_SIGNERS);
            }
            if (_isAccountWallet(nominee)) revert NomineeIsAccountWallet(nominee);
            if (nominee == address(0) || nominee == address(this) || l.signer[nominee].active || _isRecovery(l, nominee)) {
                revert BadNominee(nominee);
            }
            emit ProtectionRoleChanged(_account(), ROLE_RECOVERY_NOMINEE, l.nominee, nominee);
            l.nominee = nominee;
            l.proposedBy = auth.key;
            l.round += 1;
            delete l.replacing;
            emit ReplacementProposed(_account(), nominee, auth.key, l.round);
            if (!bySigner) {
                emit ReplacementScheduled(_account(), nominee, _ask(l, l.replacing));
            } else {
                _approve(l, auth.key);
            }
        } else if (action == REPLACE_APPROVE) {
            if (!bySigner) revert NotSigner(auth.key);
            if (l.nominee != nominee || !P.proposalOpen(l)) revert NoProposal();
            _approve(l, auth.key);
        } else if (action == REPLACE_CANCEL) {
            // A cancel acts only on the proposal it names (Codex #3489 r2):
            // the nominee is checked here, the round is in the signed hash.
            if (l.nominee != nominee || !P.proposalOpen(l)) revert NoProposal();
            emit ReplacementCancelled(_account(), l.nominee, auth.key);
            emit ProtectionRoleChanged(_account(), ROLE_RECOVERY_NOMINEE, l.nominee, address(0));
            _clearProposal(l);
        } else {
            revert NoProposal();
        }
    }

    /**
     * @notice Complete a replacement that has waited: the new wallet, with its
     *         own key (a direct call or its signature), which shows the key
     *         works (VLT-450). It becomes the vault's owner record (the payee
     *         of the owner class and the signer of every later owner
     *         authorization); the old wallet loses both at once. Every pending
     *         change and the allowlist end, and a cool-down of one delay
     *         starts. A lock stays in place: the new wallet leaves it only by
     *         an unlock (VLT-453).
     * @dev    Refused in a pause, and once it lapsed (one further delay after
     *         its wait ended).
     */
    function completeReplacement(Auth calldata auth) external onlyDelegateCall {
        P.Layout storage l = _enabled();
        address nominee = l.nominee;
        if (nominee == address(0)) revert NoProposal();
        if (auth.key != nominee) revert BadNominee(auth.key);
        _notPaused();
        W.Waiting memory w = l.replacing;
        if (w.askedAt == 0) revert NotReady(0);
        // Read in its own epoch: a lock does not end the signers' proposal,
        // and what ends one clears it.
        W.requireReady(w, w.epoch, l.delay);
        _authorize(
            auth,
            PURPOSE_REPLACEMENT,
            keccak256(
                abi.encode(
                    REPLACEMENT_TYPEHASH,
                    REPLACE_COMPLETE,
                    nominee,
                    l.round,
                    _nonce(nominee, PURPOSE_REPLACEMENT),
                    auth.expiry
                )
            )
        );
        address previous = _owner();
        if (l.proposedBy != previous) {
            (uint256 approvals, uint256 threshold) = _tally(l);
            if (l.signers.length < MIN_RECOVERY_SIGNERS || approvals < threshold) {
                revert NotEnoughSigners(approvals, threshold);
            }
        }
        if (l.signer[nominee].active || _isRecovery(l, nominee)) revert BadNominee(nominee);
        _clearProposal(l);
        _dropPending(l, address(0), CLAIM_END_REPLACEMENT);
        while (l.allowlist.length != 0) _dropAllow(l, l.allowlist[l.allowlist.length - 1]);
        l.cooldownUntil = uint64(block.timestamp) + l.delay;
        l.retired = true; // one-way (Codex #3489 r4)
        IProtectedVaultSelf(address(this)).setOwnerFromProtection(nominee);
        emit PrimaryReplaced(_account(), previous, nominee, l.cooldownUntil);
        emit ProtectionRoleChanged(_account(), ROLE_OWNER, previous, nominee);
        emit ProtectionRoleChanged(_account(), ROLE_RECOVERY_NOMINEE, nominee, address(0));
        // Codex #3489 r10 — the platform side lands WITH the replacement, or
        // the replacement does not land: the retired wallet's positions are
        // held and its rows cancelled in this transaction, so there is no
        // window in which it can move them.
        _applyPlatform();
    }

    // ─── The position tokens' own lock ──────────────────────────────────

    /**
     * @notice Ask to unlock this account's position tokens at their own
     *         contract (the owner). It waits the delay, the owner applies it
     *         ({VaultProtection.applyChange}), and it lapses one delay later;
     *         the owner or any signer may cancel it.
     * @dev    A loosening change: refused while the vault is locked, in a
     *         cool-down and in a pause, and ended by a lock of the vault or of
     *         the tokens. A replaced account's tokens leave only by the
     *         position move, and a recovered one's never leave, so both are
     *         refused.
     */
    function requestPositionUnlock(Auth calldata auth) external onlyDelegateCall {
        P.Layout storage l = _enabled();
        if (l.retired) revert RetiredAccount();
        if (l.recovered) revert RecoveredAccount();
        _loosenable(l);
        _asOwner(auth, PURPOSE_SETTINGS, keccak256(abi.encode(SETTINGS_TYPEHASH, SETTINGS_POSITION_UNLOCK, uint256(0), _nonce(auth.key, PURPOSE_SETTINGS), auth.expiry)));
        IVaultPositionTokens self = IVaultPositionTokens(address(this));
        if (!IPositionTokenLock(self.POSITION_NFT()).isLocked(self.vaultCreationOwner())) revert NotLocked();
        l.positionLockEpoch = P.positionLockCount(address(this));
        emit ProtectionSettingRequested(_account(), SETTINGS_POSITION_UNLOCK, 0, _ask(l, l.positionUnlock), auth.key);
    }

    // ─── #3246 part 2 — a replaced account's positions ──────────────────

    /**
     * @notice Ask to move this replaced account's position tokens to the
     *         wallet that replaced it (owner decision 2026-11-18: the move
     *         waits the delay and a lock stops it). Only that wallet, the
     *         account's owner record, asks (a direct call or its signature),
     *         and only once the replacement is complete. The tokens may move
     *         from one delay later until one further delay after that, by
     *         `PositionNFT.recover`, which anyone may call; the destination is
     *         always the owner record at that moment. A new request replaces a
     *         pending one.
     * @dev    A loosening change like the others: refused while the account
     *         is locked or in its cool-down, and dropped by a lock, a further
     *         replacement or a clawback (the epoch). A recovered account's
     *         positions never leave it, so it is refused there for good.
     *         Until the move applies nothing changes: the replacing wallet
     *         manages the account and its payouts follow the account's rules.
     */
    function requestPositionMove(Auth calldata auth) external onlyDelegateCall {
        P.Layout storage l = P.layout();
        if (!l.retired) revert NotReplaced();
        if (l.recovered) revert RecoveredAccount();
        _loosenable(l);
        address to = _asOwner(
            auth,
            PURPOSE_POSITION_MOVE,
            keccak256(
                abi.encode(POSITION_MOVE_TYPEHASH, _owner(), _nonce(auth.key, PURPOSE_POSITION_MOVE), auth.expiry)
            )
        );
        emit PositionMoveRequested(_account(), to, _ask(l, l.positionMove), auth.key);
    }

    /// @notice Cancel the pending position move (the owner or any signer, on
    ///         the cancel lane), matured or not.
    function cancelPositionMove(Auth calldata auth) external onlyDelegateCall {
        P.Layout storage l = P.layout();
        uint64 at = P.positionMovePending(l);
        _asOwnerOrSigner(
            auth,
            PURPOSE_ALLOWLIST_CANCEL,
            keccak256(
                abi.encode(POSITION_MOVE_CANCEL_TYPEHASH, l.positionMove.askedAt, _nonce(auth.key, PURPOSE_ALLOWLIST_CANCEL), auth.expiry)
            )
        );
        if (at == 0) revert P.NotRequested();
        delete l.positionMove;
        emit PositionMoveCancelled(_account(), at, auth.key);
    }

    // ─── Changes that have lapsed ───────────────────────────────────────

    /**
     * @notice End for good every change of the account that has lapsed by the
     *         delay in force, each with its own event, which names no key. Run
     *         by {VaultProtection} before it writes another delay: a waiting
     *         change's dates are read by the delay in force, so a longer one
     *         moves the dates of what is alive and brings nothing back
     *         (VLT-411). Every list it reads is at most five long.
     * @dev    Hosted here for the contract size limit. {VaultProtection}
     *         lists it for no caller, so only its own step runs it; it changes
     *         nothing that still counts.
     */
    function endLapsedChanges() external onlyDelegateCall {
        P.Layout storage l = P.layout();
        address account = _account();
        for (uint8 kind = P.CHANGE_DELAY; kind <= P.CHANGE_POSITION_UNLOCK; ++kind) {
            if (kind == P.CHANGE_DESTINATION_ADD) _endLapsed(l, account, kind, l.pendingAllow[l.epoch]);
            else if (kind == P.CHANGE_SIGNER_ADD) _endLapsed(l, account, kind, l.pendingSigners[l.epoch]);
            else if (kind == P.CHANGE_SIGNER_REMOVE) _endLapsed(l, account, kind, l.signers);
            else _endIfLapsed(l, account, kind, address(0));
        }
        uint64 at = W.readyAt(l.positionMove, l.delay);
        if (_lapsed(l, l.positionMove, l.epoch)) {
            delete l.positionMove;
            emit PositionMoveDropped(account, at);
        }
        // A replacement is read in its own epoch ({P.proposalOpen}).
        if (_lapsed(l, l.replacing, l.replacing.epoch)) {
            emit ReplacementCancelled(account, l.nominee, address(0));
            emit ProtectionRoleChanged(account, ROLE_RECOVERY_NOMINEE, l.nominee, address(0));
            _clearProposal(l);
        }
    }

    function _endLapsed(P.Layout storage l, address account, uint8 kind, address[] storage list) private {
        for (uint256 i; i < list.length; ++i) {
            _endIfLapsed(l, account, kind, list[i]);
        }
    }

    /// @dev End the change `kind` of `who` if it has lapsed by the delay in
    ///      force. One of an earlier epoch has ended already.
    function _endIfLapsed(P.Layout storage l, address account, uint8 kind, address who) private {
        W.Waiting storage w = P.change(l, kind, who);
        if (!_lapsed(l, w, l.epoch)) return;
        if (kind == P.CHANGE_DESTINATION_ADD) {
            emit AllowlistAddCancelled(account, who, address(0));
        } else if (who != address(0)) {
            emit SignerChangeCancelled(account, who, address(0));
        } else if (kind == P.CHANGE_REPLACE_DELAY) {
            emit ReplacementDelayLoweringDropped(account, l.pendingReplaceDelay);
        } else if (kind == P.CHANGE_CLAIM) {
            emit RecoveryClaimSettingCancelled(account, W.readyAt(w, l.delay), address(0));
        } else {
            emit ProtectionSettingCancelled(account, kind, address(0));
        }
        delete w.askedAt;
    }

    function _lapsed(P.Layout storage l, W.Waiting storage w, uint64 epoch) private view returns (bool) {
        return W.lapsed(w, epoch, l.delay);
    }

    function _approve(P.Layout storage l, address signerKey) private {
        if (l.approved[l.round][signerKey]) revert AlreadyApproved();
        l.approved[l.round][signerKey] = true;
        (uint256 approvals, uint256 threshold) = _tally(l);
        emit ReplacementApproved(_account(), l.nominee, signerKey, approvals, threshold);
        if (l.replacing.askedAt == 0 && approvals >= threshold) {
            // #3350 — a signer-majority replacement waits the replacement
            // delay (the payout delay when unset).
            uint64 readyAt = W.ask(l.replacing, uint32(P.replacementWait(l)), l.epoch, l.delay);
            emit ReplacementScheduled(_account(), l.nominee, readyAt);
        }
    }

    /// @dev Approvals of the current round by ACTIVE signers, and the majority.
    function _tally(P.Layout storage l) internal view returns (uint256 approvals, uint256 threshold) {
        uint256 n = l.signers.length;
        for (uint256 i; i < n; ++i) {
            if (l.approved[l.round][l.signers[i]]) ++approvals;
        }
        threshold = n / 2 + 1;
    }
}
