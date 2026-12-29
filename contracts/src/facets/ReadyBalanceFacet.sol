// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibProtectedAccount} from "../libraries/LibProtectedAccount.sol";
import {LibReadyBalance} from "../libraries/LibReadyBalance.sol";
import {LibDepositoryLedger} from "../libraries/LibDepositoryLedger.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {DiamondPausable, LibPausable} from "../libraries/LibPausable.sol";

/// @dev The deposit route on VaultFactoryFacet (a self-call).
interface IReadyDepositRoute {
    function vaultDepositERC20(address user, address token, uint256 amount) external;
}

/**
 * @title ReadyBalanceFacet
 * @notice #3344 — a protected account's Ready balance: the part of its free
 *         ERC-20 vault balance its own actions may spend on a protocol step
 *         at once (a vault-backed signed offer, an instant-market borrow's
 *         collateral, an auto-extension charge beyond the loan's reserve).
 *         The rest of the vault is the Protected balance. Moving Protected
 *         into Ready waits the account's delay and the account or any signer
 *         may cancel it; Ready back to Protected is instant; a deposit from
 *         the wallet straight into Ready is instant. Ready never pays a
 *         wallet: the depository withdraw does not reach it.
 * @dev    The rules live in `LibReadyBalance`; this facet holds the entries,
 *         the views and the spend host {spendReady}, which every spend site
 *         reaches through a self-call. Design:
 *         `docs/DesignsAndPlans/ReadyBalanceDesign.md`. Refreshed together
 *         with OfferMaterializeFacet, InstantFillFacet, AutoLifecycleFacet,
 *         VaultDepositoryFacet and the vault template.
 */
contract ReadyBalanceFacet is DiamondReentrancyGuard, DiamondPausable {
    /// @notice How a Ready move went. `ProtectedToReady` is reported when a
    ///         matured top-up is folded in, and carries the time it counted
    ///         from in {ReadyMoved}'s `at`.
    enum Direction {
        WalletToReady,
        ProtectedToReady,
        ReadyToProtected,
        Spent
    }

    /// @notice Ready moved for `account` in `asset`. `at` is when the move
    ///         took effect (for a folded top-up, the time it began to count).
    ///         What ended with no step (it lapsed, or a lock or another end
    ///         of the protection epoch took it) is reported as
    ///         `ReadyToProtected` by the first step that finds it, with the
    ///         time it ended. What the vault no longer held for the account is
    ///         reported with that step's own time.
    event ReadyMoved(
        address indexed account, address indexed asset, Direction direction, uint256 amount, uint64 at
    );
    /// @notice A Protected → Ready top-up was asked for; it counts from
    ///         `liveAt` unless cancelled or voided by a lock, a switch-off or
    ///         a replacement first. Replaces any pending top-up of `asset`.
    event ReadyTopUpRequested(address indexed account, address indexed asset, uint256 amount, uint64 liveAt);
    /// @notice A pending top-up ended at `at`, before it counted: `by` (the
    ///         account or a signer) cancelled it, the account replaced it,
    ///         or, with `by` zero, it ended with the protection epoch (a
    ///         lock, a switch-off, a new wallet).
    event ReadyTopUpCancelled(
        address indexed account, address indexed asset, uint256 amount, address by, uint64 at
    );
    /// @notice The idle period in force since `at` (0 = no expiry). A change
    ///         that waited is reported by the first step after it came to
    ///         count.
    event ReadyIdlePeriodSet(address indexed account, uint32 idle, uint64 at);
    /// @notice A lengthening or switch-off of the idle period was asked; it
    ///         applies at `liveAt`, or later if the delay is raised before
    ///         then ({getReadySettings} says when).
    event ReadyIdlePeriodChangeRequested(address indexed account, uint32 idle, uint64 liveAt);
    /// @notice The waiting change to `idle` ended at `at`, before it applied:
    ///         `by` (the account or a signer) cancelled it, the account
    ///         replaced it, or, with `by` zero, it ended with the protection
    ///         epoch (a lock, a switch-off, a new wallet).
    event ReadyIdlePeriodChangeCancelled(address indexed account, uint32 idle, address by, uint64 at);
    /// @notice `asset`'s Ready counts until `until` while an idle period is
    ///         set (a top-up, a spend or an owner extension set it).
    event ReadyUntilSet(address indexed account, address indexed asset, uint64 until);

    error ReadyAmountZero();
    error ReadyExceedsFree(uint256 requested, uint256 available);
    /// @notice More was to be moved back than is Ready.
    error ReadyReleaseTooLarge(uint256 requested, uint256 ready);
    /// @notice None of `asset` is Ready now, so there is nothing to keep.
    error ReadyNothingCounts(address asset);
    error ReadyNoPendingTopUp();
    /// @notice No change of the idle period waits.
    error ReadyNoPendingIdleChange();
    /// @notice Only the wallet that manages the account's vault may do this.
    error ReadyNotOwner(address manager, address caller);
    error ReadyNotOwnerOrSigner(address account, address caller);

    /// @notice One asset's Ready, as the app shows it.
    struct ReadyView {
        uint256 effective; // what counts now (capped by free balance)
        uint256 stored; // the stored amount, before the cap and the rules
        uint256 pending; // a top-up waiting (or matured, not yet folded)
        uint64 pendingAt; // when it counts
        uint64 readyUntil; // when Ready stops counting (0 = no expiry)
        uint256 free; // the account's free balance of the asset
        LibReadyBalance.Status status; // why it counts as zero, if it does
    }

    // ─── The account's own entries ───────────────────────────────────────

    /// @notice Deposit `amount` of `asset` from your wallet straight into
    ///         your Ready balance. Instant: it is new money. Credited to the
    ///         vault and to the depository ledger like any deposit.
    function depositToReady(address asset, uint256 amount) external nonReentrant whenNotPaused {
        if (amount == 0) revert ReadyAmountZero();
        LibVaipakam.assertMayOpenScreen(msg.sender);
        LibReadyBalance.State memory st = _requireOwnerOpen(msg.sender);
        IReadyDepositRoute(address(this)).vaultDepositERC20(msg.sender, asset, amount);
        LibDepositoryLedger.credit(msg.sender, asset, 0, amount);
        _fold(msg.sender, asset, st);
        LibVaipakam.ReadyAsset storage x = LibVaipakam.storageSlot().readyAsset[msg.sender][asset];
        x.amount += amount;
        emit ReadyMoved(msg.sender, asset, Direction.WalletToReady, amount, uint64(block.timestamp));
        _touch(msg.sender, asset);
    }

    /// @notice Ask to move `amount` of your Protected balance in `asset`
    ///         into Ready. It counts after your protected delay. Replaces any
    ///         pending top-up of `asset`. Bounded by your free balance less
    ///         what is already Ready.
    function requestReadyTopUp(address asset, uint256 amount) external nonReentrant whenNotPaused {
        if (amount == 0) revert ReadyAmountZero();
        LibReadyBalance.State memory st = _requireOwnerOpen(msg.sender);
        _fold(msg.sender, asset, st);
        LibVaipakam.ReadyAsset storage x = LibVaipakam.storageSlot().readyAsset[msg.sender][asset];
        uint256 freeBal = LibReadyBalance.own(msg.sender, asset);
        _trim(msg.sender, asset, freeBal);
        uint256 room = freeBal - x.amount;
        if (amount > room) revert ReadyExceedsFree(amount, room);
        if (x.pending != 0) {
            emit ReadyTopUpCancelled(msg.sender, asset, x.pending, msg.sender, uint64(block.timestamp));
        }
        x.pending = amount;
        x.pendingAskedAt = uint64(block.timestamp);
        x.pendingWait = st.core.delay;
        emit ReadyTopUpRequested(msg.sender, asset, amount, uint64(block.timestamp) + st.core.delay);
    }

    /// @notice Cancel `account`'s pending top-up of `asset`, before it
    ///         counts. The account or any of its active signers.
    function cancelReadyTopUp(address account, address asset) external nonReentrant {
        _fold(account, asset, _requireOwnerOrSigner(account));
        LibVaipakam.ReadyAsset storage x = LibVaipakam.storageSlot().readyAsset[account][asset];
        uint256 amount = x.pending;
        if (amount == 0) revert ReadyNoPendingTopUp();
        x.pending = 0;
        x.pendingAskedAt = 0;
        x.pendingWait = 0;
        emit ReadyTopUpCancelled(account, asset, amount, msg.sender, uint64(block.timestamp));
    }

    /// @notice Move `amount` of `account`'s Ready in `asset` back to its
    ///         Protected balance at once (`type(uint256).max` for all of it).
    ///         The account or any of its active signers: it only tightens.
    ///         More than is Ready is refused. Where what was named had ended
    ///         already, this records the end.
    function releaseReady(address account, address asset, uint256 amount) external nonReentrant {
        LibReadyBalance.State memory st = _requireOwnerOrSigner(account);
        if (amount == 0) revert ReadyAmountZero();
        uint256 ended = _fold(account, asset, st);
        // What the vault no longer covers is not Ready any more, so the
        // amount released comes off what the account is shown.
        ended += _trim(account, asset, LibReadyBalance.own(account, asset));
        LibVaipakam.ReadyAsset storage x = LibVaipakam.storageSlot().readyAsset[account][asset];
        uint256 ready = x.amount;
        bool all = amount == type(uint256).max;
        // What ended has gone back already, and is recorded: done.
        if (ready == 0 && ended != 0 && (all || amount <= ended)) return;
        if (all) amount = ready;
        if (amount == 0) revert ReadyAmountZero();
        if (amount > ready) revert ReadyReleaseTooLarge(amount, ready);
        x.amount = ready - amount;
        emit ReadyMoved(account, asset, Direction.ReadyToProtected, amount, uint64(block.timestamp));
    }

    /// @notice Set your idle period: 0 for no expiry, else 1–30 days. Turning
    ///         it on or shortening it applies at once, also while the platform
    ///         is paused; lengthening it or turning it off waits your
    ///         protected delay, and is refused in a pause.
    function setReadyIdlePeriod(uint32 idle) external nonReentrant {
        if (idle != 0 && (idle < LibReadyBalance.MIN_IDLE || idle > LibReadyBalance.MAX_IDLE)) {
            revert LibReadyBalance.ReadyIdleOutOfRange(idle, LibReadyBalance.MIN_IDLE, LibReadyBalance.MAX_IDLE);
        }
        LibReadyBalance.State memory st = _requireOwnerOpen(msg.sender);
        _recordIdle(msg.sender, LibReadyBalance.settleIdle(msg.sender, st));
        LibVaipakam.ReadyAccount storage a = LibVaipakam.storageSlot().readyAccount[msg.sender];
        uint64 nowTs = uint64(block.timestamp);
        if (a.pendingIdleAskedAt != 0) {
            emit ReadyIdlePeriodChangeCancelled(msg.sender, a.pendingIdle, msg.sender, nowTs);
        }
        uint32 cur = a.idle;
        if (idle != 0 && (cur == 0 || idle <= cur)) {
            LibReadyBalance.shortenIdle(msg.sender, idle);
            emit ReadyIdlePeriodSet(msg.sender, idle, nowTs);
            return;
        }
        LibPausable.requireNotPaused();
        a.pendingIdle = idle;
        a.pendingIdleAskedAt = nowTs;
        a.pendingIdleWait = st.core.delay;
        a.pendingEpoch = st.epoch;
        emit ReadyIdlePeriodChangeRequested(msg.sender, idle, nowTs + st.core.delay);
    }

    /// @notice Cancel `account`'s waiting change of the idle period, before
    ///         it applies: the period in force stays. The account or any of
    ///         its active signers, also while the platform is paused.
    function cancelReadyIdleChange(address account) external nonReentrant {
        LibReadyBalance.State memory st = _requireOwnerOrSigner(account);
        LibReadyBalance.settleIdle(account, st);
        LibVaipakam.ReadyAccount storage a = LibVaipakam.storageSlot().readyAccount[account];
        if (a.pendingIdleAskedAt == 0) revert ReadyNoPendingIdleChange();
        emit ReadyIdlePeriodChangeCancelled(account, a.pendingIdle, msg.sender, uint64(block.timestamp));
        LibReadyBalance.clearIdleChange(a);
    }

    /// @notice Keep your Ready in `asset` counting until `until`, at most 30
    ///         days from now. Only moves the deadline forward; it does not
    ///         revive Ready that has already expired.
    function extendReadyUntil(address asset, uint64 until) external nonReentrant whenNotPaused {
        if (until <= block.timestamp || until > block.timestamp + LibReadyBalance.MAX_IDLE) {
            revert LibReadyBalance.ReadyUntilOutOfRange(
                until, block.timestamp, block.timestamp + LibReadyBalance.MAX_IDLE
            );
        }
        LibReadyBalance.State memory st = _requireOwnerOpen(msg.sender);
        _fold(msg.sender, asset, st);
        LibVaipakam.ReadyAsset storage x = LibVaipakam.storageSlot().readyAsset[msg.sender][asset];
        if (x.amount == 0) revert ReadyNothingCounts(asset);
        if (until > x.extendedUntil) x.extendedUntil = until;
        emit ReadyUntilSet(msg.sender, asset, LibReadyBalance.untilOf(msg.sender, asset));
    }

    // ─── The spend host ──────────────────────────────────────────────────

    /// @notice Spend `amount` of `account`'s existing vault balance of
    ///         `asset` on a protocol step: a no-op for an account not in
    ///         protected mode; otherwise refused (`ReadyBalanceShort`) past
    ///         its effective Ready balance, which it then reduces.
    /// @dev    `address(this)` only: the spend sites reach it through
    ///         `LibReadyBalance.spendViaHost`. Runs inside the caller's guard.
    function spendReady(address account, address asset, uint256 amount) external {
        if (msg.sender != address(this)) revert LibReadyBalance.ReadyHostInternalOnly();
        if (amount == 0) return;
        LibReadyBalance.State memory st = LibReadyBalance.state(account);
        if (!LibProtectedAccount.governs(st.core)) return;
        // Capped by the free balance, not by the depository ledger: the spend
        // site has already debited that ledger for this same amount.
        uint256 ready = LibReadyBalance.effective(account, asset, LibReadyBalance.free(account, asset), st);
        if (ready < amount) revert LibReadyBalance.ReadyBalanceShort(account, asset, ready, amount);
        _fold(account, asset, st);
        LibVaipakam.storageSlot().readyAsset[account][asset].amount -= amount;
        emit ReadyMoved(account, asset, Direction.Spent, amount, uint64(block.timestamp));
        _touch(account, asset);
    }

    /// @notice Lower `account`'s Ready in `asset` to what the depository
    ///         ledger records as its own, just before more arrives, so money that arrives later never fills up a Ready
    ///         balance the vault no longer covered.
    /// @dev    `address(this)` only: `LibDepositoryLedger.credit`, the one
    ///         place the own balance rises, calls it first. An account whose
    ///         Ready counts as zero in any case (protection off, locked,
    ///         moved to a new wallet) is left alone: this never stops an
    ///         arrival. A move that still waits is not touched.
    function trimReady(address account, address asset) external {
        if (msg.sender != address(this)) revert LibReadyBalance.ReadyHostInternalOnly();
        LibReadyBalance.State memory st = LibReadyBalance.state(account);
        if (st.core.retired || !st.core.enabled || st.core.locked) return;
        _fold(account, asset, st);
        _trim(account, asset, LibDepositoryLedger.holding(account, asset, 0));
    }

    // ─── Views ───────────────────────────────────────────────────────────

    /// @notice What `account` may spend at once from its vault in `asset`
    ///         on a protocol step: all of its own free balance when not protected,
    ///         else its effective Ready balance.
    function readySpendable(address account, address asset) external view returns (uint256) {
        return LibReadyBalance.spendable(account, asset, LibReadyBalance.own(account, asset));
    }

    /// @notice `account`'s Ready in `asset`, with any pending top-up and the
    ///         reason it counts as zero if it does.
    function getReadyBalance(address account, address asset) external view returns (ReadyView memory v) {
        LibReadyBalance.State memory st = LibReadyBalance.state(account);
        LibVaipakam.ReadyAsset storage x = LibVaipakam.storageSlot().readyAsset[account][asset];
        v.free = LibReadyBalance.own(account, asset);
        v.stored = x.epoch == st.epoch ? x.amount : 0;
        if (x.pending != 0 && x.epoch == st.epoch) {
            v.pending = x.pending;
            v.pendingAt = LibReadyBalance.topUpAt(account, asset, st);
        }
        v.status = LibReadyBalance.assetStatus(account, asset, st);
        v.effective = LibReadyBalance.effective(account, asset, v.free, st);
        v.readyUntil = LibReadyBalance.untilOf(account, asset);
    }

    /// @notice `account`'s idle period in force, and any pending change.
    function getReadySettings(address account)
        external
        view
        returns (uint32 idle, uint32 pendingIdle, uint64 pendingIdleAt, bool pendingIdleSet)
    {
        LibReadyBalance.State memory st = LibReadyBalance.state(account);
        LibVaipakam.ReadyAccount storage a = LibVaipakam.storageSlot().readyAccount[account];
        LibReadyBalance.Terms memory t = LibReadyBalance.terms(account, st);
        idle = t.idle;
        if (a.pendingIdleAskedAt != 0 && a.pendingEpoch == st.epoch && t.appliedAt == 0) {
            pendingIdle = a.pendingIdle;
            pendingIdleAt = LibReadyBalance.idleChangeAt(account, st);
            pendingIdleSet = true;
        }
    }

    /// @notice The idle period's bounds, in seconds.
    function getReadyIdleBounds() external pure returns (uint32 minIdle, uint32 maxIdle) {
        return (LibReadyBalance.MIN_IDLE, LibReadyBalance.MAX_IDLE);
    }

    // ─── Internals ───────────────────────────────────────────────────────

    /// @dev Bring the record up to date and report, each with the time it
    ///      happened, everything that took effect with no step: a change of
    ///      the period, a top-up that has waited or that ended waiting, and
    ///      what stopped counting. Returns how much that is.
    function _fold(address account, address asset, LibReadyBalance.State memory st) private returns (uint256) {
        (LibReadyBalance.Figure memory f, LibReadyBalance.IdleOutcome memory o) =
            LibReadyBalance.settle(account, asset, st);
        _recordIdle(account, o);
        if (f.older != 0) emit ReadyMoved(account, asset, Direction.ReadyToProtected, f.older, f.olderAt);
        if (f.ripened != 0) emit ReadyMoved(account, asset, Direction.ProtectedToReady, f.ripened, f.ripenedAt);
        if (f.lapsed != 0) emit ReadyMoved(account, asset, Direction.ReadyToProtected, f.lapsed, f.lapsedAt);
        if (f.dropped != 0) emit ReadyTopUpCancelled(account, asset, f.dropped, address(0), f.endedAt);
        return f.older + f.lapsed;
    }

    function _recordIdle(address account, LibReadyBalance.IdleOutcome memory o) private {
        if (o.appliedAt != 0) emit ReadyIdlePeriodSet(account, o.idle, o.appliedAt);
        if (o.endedAt != 0) emit ReadyIdlePeriodChangeCancelled(account, o.idle, address(0), o.endedAt);
    }

    /// @dev Lower the stored amount to `cover`, what of the token is the
    ///      account's own, and report what fell away. Runs after {_fold}.
    function _trim(address account, address asset, uint256 cover) private returns (uint256 gone) {
        LibVaipakam.ReadyAsset storage x = LibVaipakam.storageSlot().readyAsset[account][asset];
        uint256 stored = x.amount;
        if (stored <= cover) return 0;
        gone = stored - cover;
        x.amount = cover;
        emit ReadyMoved(account, asset, Direction.ReadyToProtected, gone, uint64(block.timestamp));
    }

    /// @dev A top-up or a spend restarts the idle clock.
    function _touch(address account, address asset) private {
        LibVaipakam.storageSlot().readyAsset[account][asset].touched = uint64(block.timestamp);
        uint64 until = LibReadyBalance.untilOf(account, asset);
        if (until != 0) emit ReadyUntilSet(account, asset, until);
    }

    /// @dev The account itself, protected, its own manager, open (not
    ///      locked, not retired).
    function _requireOwnerOpen(address account) private view returns (LibReadyBalance.State memory st) {
        st = LibReadyBalance.state(account);
        if (st.core.retired) revert LibProtectedAccount.AccountRetired(account);
        if (!st.core.enabled) revert LibProtectedAccount.ProtectedModeOff(account);
        if (st.core.manager != account) revert ReadyNotOwner(st.core.manager, account);
        if (st.core.locked) revert LibProtectedAccount.ProtectedVaultLocked(account);
    }

    function _requireOwnerOrSigner(address account) private view returns (LibReadyBalance.State memory st) {
        st = LibReadyBalance.state(account);
        if (!st.core.enabled) revert LibProtectedAccount.ProtectedModeOff(account);
        if (msg.sender != account && !LibProtectedAccount.isSigner(account, msg.sender)) {
            revert ReadyNotOwnerOrSigner(account, msg.sender);
        }
    }
}
