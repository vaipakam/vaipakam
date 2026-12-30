// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibProtectedAccount, IVaultProtectionRead} from "./LibProtectedAccount.sol";
import {LibEncumbrance} from "./LibEncumbrance.sol";
import {LibDepositoryLedger} from "./LibDepositoryLedger.sol";
import {LibOwnLimits} from "./LibOwnLimits.sol";

/**
 * @title LibReadyBalance
 * @notice #3344 — a protected account's Ready balance: the part of its free
 *         ERC-20 vault balance its own actions may spend on a protocol step
 *         at once. The rest of its vault is the Protected balance, which
 *         reaches a protocol step only after a top-up into Ready, and a top-up
 *         waits the account's delay. See
 *         `docs/DesignsAndPlans/ReadyBalanceDesign.md`.
 * @dev    Ready is a TAG on free balance, never a lien: what counts is
 *         `min(stored + matured pending, free)`, and it counts as zero when
 *         the account is not protected, is locked or retired, the vault's
 *         protection epoch has moved since it was set, or the idle expiry has
 *         passed. Every rule is read lazily; nothing depends on a call being
 *         made at a deadline. The write side runs in `ReadyBalanceFacet`; the
 *         spend sites reach it through {spend}, a self-call, so no facet near
 *         EIP-170 carries a copy.
 */
library LibReadyBalance {
    /// @notice The largest idle period, and the furthest ahead "ready
    ///         until" may be extended.
    uint32 internal constant MAX_IDLE = 30 days;
    /// @notice The shortest idle period when one is set.
    uint32 internal constant MIN_IDLE = 1 days;

    /// @notice Why Ready counts as zero ({status}); `Counts` when it counts.
    enum Status {
        Counts,
        NotProtected,
        Locked,
        Retired,
        Voided,
        Expired
    }

    /// @notice A spend of existing vault balance by a protected account
    ///         asked for more than its Ready balance holds.
    error ReadyBalanceShort(address account, address asset, uint256 ready, uint256 needed);
    /// @notice The idle period is neither zero nor from `min` to `max`.
    error ReadyIdleOutOfRange(uint256 idle, uint256 min, uint256 max);
    /// @notice "Ready until" must name a time after `earliest`, which is now,
    ///         and no later than `latest`.
    error ReadyUntilOutOfRange(uint256 until, uint256 earliest, uint256 latest);
    /// @notice Only `address(this)` may call the spend host.
    error ReadyHostInternalOnly();

    function _s() private view returns (LibVaipakam.Storage storage) {
        return LibVaipakam.storageSlot();
    }

    // ─── Reads ───────────────────────────────────────────────────────────

    /// @notice The protection state Ready depends on, read once.
    struct State {
        LibProtectedAccount.Core core;
        uint64 epoch;
    }

    function state(address account) internal view returns (State memory st) {
        st.core = LibProtectedAccount.core(account);
        if (st.core.vault != address(0)) st.epoch = IVaultProtectionRead(st.core.vault).protectionEpoch();
    }

    /// @notice Whether the account's Ready in `asset` can count at all, and
    ///         why not.
    function assetStatus(address account, address asset, State memory st) internal view returns (Status) {
        if (st.core.retired) return Status.Retired;
        if (!st.core.enabled) return Status.NotProtected;
        if (st.core.locked) return Status.Locked;
        Figure memory f = _figure(account, asset, st);
        if (f.counts != 0) return Status.Counts;
        if (f.voided) return Status.Voided;
        return f.lapsed | f.older != 0 ? Status.Expired : Status.Counts;
    }

    /// @notice The idle period in force and what earlier periods ended.
    /// @param  idle         The period in seconds (0 = no expiry).
    /// @param  lapsedBefore An amount last touched before this time had
    ///                      lapsed under an earlier period.
    /// @param  lapsedIdle   That earlier period.
    /// @param  appliedAt    When a change that is not stored yet came to
    ///                      count (0 = none).
    struct Terms {
        uint32 idle;
        uint64 lapsedBefore;
        uint32 lapsedIdle;
        uint64 appliedAt;
    }

    /// @notice The terms in force now: a change that has waited counts from
    ///         that moment, stored or not. One that still waited when its
    ///         epoch ended never counts.
    function terms(address account, State memory st) internal view returns (Terms memory t) {
        LibVaipakam.ReadyAccount storage a = _s().readyAccount[account];
        t = Terms(a.idle, a.lapsedBefore, a.lapsedIdle, 0);
        if (a.pendingIdleAskedAt == 0) return t;
        uint64 at = idleChangeAt(account, st);
        if (at <= _ranUntil(st, a.pendingEpoch)) {
            _replace(t, a.pendingIdle, at);
            t.appliedAt = at;
        }
    }

    /// @notice When the change of the period that waits comes to count.
    function idleChangeAt(address account, State memory st) internal view returns (uint64) {
        LibVaipakam.ReadyAccount storage a = _s().readyAccount[account];
        return LibProtectedAccount.countsFrom(account, a.pendingIdleAskedAt, a.pendingIdleWait, st.core.delay);
    }

    /// @notice When the move of `asset` that waits comes to count.
    function topUpAt(address account, address asset, State memory st) internal view returns (uint64) {
        LibVaipakam.ReadyAsset storage x = _s().readyAsset[account][asset];
        return LibProtectedAccount.countsFrom(account, x.pendingAskedAt, x.pendingWait, st.core.delay);
    }

    /// @dev Now, for a record of the current epoch; the end of its own epoch
    ///      for an older one, by the vault's record (0 where that can't be
    ///      read: nothing had waited then, and the time is not known).
    function _ranUntil(State memory st, uint64 epoch) private view returns (uint64) {
        return epoch == st.epoch ? uint64(block.timestamp) : uint64(LibOwnLimits.epochEnd(st.core.vault, epoch));
    }

    /// @dev A new period counts from `at`. What the old one had ended by then
    ///      stays ended.
    function _replace(Terms memory t, uint32 idle, uint64 at) private pure {
        if (t.idle != 0 && at > t.idle && at - t.idle > t.lapsedBefore) {
            t.lapsedBefore = at - t.idle;
            t.lapsedIdle = t.idle;
        }
        t.idle = idle;
    }

    /// @notice One asset's Ready as it stands now, not capped by free
    ///         balance, with everything that has happened to the stored
    ///         record since it was written, each with its time.
    /// @param  counts    What counts: the stored amount and a move that has
    ///                   waited, one amount.
    /// @param  older     The stored amount, where it had lapsed before the
    ///                   move came to count, and when it did.
    /// @param  ripened   The move that has waited and is not folded in yet,
    ///                   whether or not it has ended since, and when it began
    ///                   to count.
    /// @param  lapsed    What had counted and has gone back to Protected, by
    ///                   the period or with the epoch, and when.
    /// @param  dropped   A move that still waited when its epoch ended.
    /// @param  voided    The record is of an earlier epoch and held something
    ///                   when that ended, which ended with it at `endedAt`.
    /// @param  touched   When the period last started.
    /// @param  until     The time from which the amount no longer counts
    ///                   (`type(uint64).max` = no expiry, 0 = ended with its
    ///                   epoch).
    struct Figure {
        uint256 counts;
        uint256 older;
        uint64 olderAt;
        uint256 ripened;
        uint64 ripenedAt;
        uint256 lapsed;
        uint64 lapsedAt;
        uint256 dropped;
        bool voided;
        uint64 endedAt;
        uint64 touched;
        uint64 until;
    }

    /// @dev THE one reading of a stored Ready record: every read and every
    ///      write asks it. A move that comes to count starts the period again
    ///      for the older part too, if that part still counted then, so the
    ///      answer is the same with or without a step in between, unless the
    ///      period is shortened afterwards: judged by the terms in force now,
    ///      an amount can then only end sooner, never later. A
    ///      record of an earlier epoch is read as it stood when that ended,
    ///      and nothing of it counts.
    function _figure(address account, address asset, State memory st) private view returns (Figure memory f) {
        LibVaipakam.ReadyAsset storage x = _s().readyAsset[account][asset];
        f.counts = x.amount;
        f.touched = x.touched;
        uint256 pending = x.pending;
        if (f.counts | pending == 0) return f;

        bool current = x.epoch == st.epoch;
        f.endedAt = _ranUntil(st, x.epoch);
        Terms memory t = terms(account, st);
        uint64 named = x.extendedUntil;
        if (pending != 0) {
            uint64 at = topUpAt(account, asset, st);
            if (at <= f.endedAt) {
                (uint64 end, uint64 when) = _ends(t, f.touched, named);
                if (at >= end) {
                    f.older = f.counts;
                    f.olderAt = when < at ? when : at;
                    f.counts = 0;
                }
                f.ripened = pending;
                f.ripenedAt = at;
                f.counts += pending;
                if (at > f.touched) f.touched = at;
            } else if (!current) {
                f.dropped = pending;
                f.voided = true;
            }
        }
        if (f.counts == 0) return f;

        (f.until, f.lapsedAt) = _ends(t, f.touched, named);
        if (f.endedAt < f.until) {
            if (current) return f;
            f.voided = true;
            f.lapsedAt = f.endedAt;
            f.until = 0;
        }
        if (f.lapsedAt > f.endedAt) f.lapsedAt = f.endedAt;
        f.lapsed = f.counts;
        f.counts = 0;
    }

    /// @dev From when an amount last touched at `touched` no longer counts:
    ///      the end of its period, or the time the owner named if that is
    ///      later. One an earlier period ended has only the named time.
    /// @return end  That time, as every reading takes it.
    /// @return when The time of the end for the record: for an amount an
    ///              earlier period ended, by the last such period.
    function _ends(Terms memory t, uint64 touched, uint64 named) private pure returns (uint64 end, uint64 when) {
        if (touched >= t.lapsedBefore) {
            if (t.idle == 0) return (type(uint64).max, type(uint64).max);
            end = touched + t.idle;
            if (named > end) end = named;
            return (end, end);
        }
        when = touched + t.lapsedIdle;
        return (named, named > when ? named : when);
    }

    /// @notice Stored Ready plus a move that has waited, both from the
    ///         current epoch and not lapsed; zero otherwise. Not capped by
    ///         free balance.
    function storedNow(address account, address asset, State memory st) internal view returns (uint256) {
        return _figure(account, asset, st).counts;
    }

    /// @notice When `account`'s Ready in `asset` stops counting, or stopped
    ///         (0 = no expiry, nothing stored, or ended by a period since
    ///         replaced; the status says which).
    function untilOf(address account, address asset) internal view returns (uint64 u) {
        u = _figure(account, asset, state(account)).until;
        if (u == type(uint64).max) u = 0;
    }

    /// @notice The account's free ERC-20 balance of `asset` in its vault.
    function free(address account, address asset) internal view returns (uint256) {
        return LibEncumbrance.vaultFree(account, true, asset, 0);
    }

    /// @notice The account's own part of that free balance: never more than
    ///         the depository ledger records as theirs. What sizes every
    ///         spend of vault balance.
    function own(address account, address asset) internal view returns (uint256) {
        return LibDepositoryLedger.withdrawable(account, asset, 0, free(account, asset));
    }

    /// @notice What of `asset` the account may spend at once from its vault
    ///         on a protocol step: all free balance when the account is not
    ///         protected, else its effective Ready balance.
    function spendable(address account, address asset, uint256 freeBal) internal view returns (uint256) {
        State memory st = state(account);
        if (!LibProtectedAccount.governs(st.core)) return freeBal;
        return effective(account, asset, freeBal, st);
    }

    /// @notice The Ready balance that counts now, capped by `freeBal`.
    function effective(address account, address asset, uint256 freeBal, State memory st)
        internal
        view
        returns (uint256)
    {
        if (st.core.retired || !st.core.enabled || st.core.locked) return 0;
        uint256 r = storedNow(account, asset, st);
        return r < freeBal ? r : freeBal;
    }

    // ─── Writes (run in ReadyBalanceFacet) ───────────────────────────────

    /// @notice What became of a waiting change of the period that a step
    ///         found: it came to count at `appliedAt`, or ended with its epoch
    ///         at `endedAt` (both 0 = neither).
    struct IdleOutcome {
        uint32 idle;
        uint64 appliedAt;
        uint64 endedAt;
    }

    /// @notice Bring the stored record up to date with {_figure}: an amount
    ///         that lapsed or is of an earlier epoch is cleared, a change of
    ///         the period that has waited applied, and a move that has waited
    ///         folded in. Returns what it found, for the caller to record.
    function settle(address account, address asset, State memory st)
        internal
        returns (Figure memory f, IdleOutcome memory o)
    {
        f = _figure(account, asset, st);
        o = settleIdle(account, st);
        LibVaipakam.ReadyAsset storage x = _s().readyAsset[account][asset];
        x.amount = f.counts;
        x.touched = f.touched;
        if (f.ripened | f.dropped != 0) {
            x.pending = 0;
            x.pendingAskedAt = 0;
            x.pendingWait = 0;
        }
        if (x.epoch != st.epoch) {
            x.epoch = st.epoch;
            x.extendedUntil = 0;
        }
    }

    /// @notice Store the terms in force: a change that has waited is applied,
    ///         one that still waited when its epoch ended dropped.
    function settleIdle(address account, State memory st) internal returns (IdleOutcome memory o) {
        LibVaipakam.ReadyAccount storage a = _s().readyAccount[account];
        if (a.pendingIdleAskedAt == 0) return o;
        Terms memory t = terms(account, st);
        if (t.appliedAt == 0) {
            if (a.pendingEpoch == st.epoch) return o;
            o.endedAt = _ranUntil(st, a.pendingEpoch);
        }
        o.appliedAt = t.appliedAt;
        o.idle = a.pendingIdle;
        _store(a, t);
    }

    /// @notice Put a shorter (or first) period in force at once. A change that
    ///         waits ends. Runs after {settleIdle}.
    function shortenIdle(address account, uint32 idle) internal {
        LibVaipakam.ReadyAccount storage a = _s().readyAccount[account];
        Terms memory t = Terms(a.idle, a.lapsedBefore, a.lapsedIdle, 0);
        _replace(t, idle, uint64(block.timestamp));
        _store(a, t);
    }

    function _store(LibVaipakam.ReadyAccount storage a, Terms memory t) private {
        a.idle = t.idle;
        a.lapsedBefore = t.lapsedBefore;
        a.lapsedIdle = t.lapsedIdle;
        clearIdleChange(a);
    }

    /// @notice End the change of the period that waits.
    function clearIdleChange(LibVaipakam.ReadyAccount storage a) internal {
        a.pendingIdle = 0;
        a.pendingIdleAskedAt = 0;
        a.pendingIdleWait = 0;
    }

    // ─── The spend sites' entry ──────────────────────────────────────────

    /// @notice Spend `amount` of `account`'s existing vault balance of
    ///         `asset` on a protocol step: a self-call to
    ///         `ReadyBalanceFacet.spendReady`, which is a no-op for an account
    ///         not in protected mode and otherwise draws its Ready balance.
    ///         Bubbles the host's revert.
    function spendViaHost(address account, address asset, uint256 amount) internal {
        if (amount == 0) return;
        (bool ok, bytes memory ret) =
            address(this).call(abi.encodeWithSignature("spendReady(address,address,uint256)", account, asset, amount));
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 0x20), mload(ret))
            }
        }
    }

    /// @notice What `account` may spend at once in `asset` (a self-call to
    ///         `ReadyBalanceFacet.readySpendable`).
    function spendableViaHost(address account, address asset) internal view returns (uint256) {
        (bool ok, bytes memory ret) =
            address(this).staticcall(abi.encodeWithSignature("readySpendable(address,address)", account, asset));
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 0x20), mload(ret))
            }
        }
        return abi.decode(ret, (uint256));
    }
}
