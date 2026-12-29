// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

/**
 * @title  LibVaultWaiting
 * @author Vaipakam Developer Team
 * @notice The one rule for a change of a protected account that waits before
 *         it takes effect: how long it waits, and when it lapses (VLT-402,
 *         VLT-411). Every setting that waits keeps a {Waiting} and asks here,
 *         so no two of them can answer differently.
 * @dev    A change waits the longer of the wait it was asked under and the
 *         account's delay now in force, both counted from when it was asked:
 *         a raise lengthens it, a lowering never shortens it. It may then be
 *         applied for one further delay, by the delay then in force, and
 *         lapses after that. All of it is read from the clock alone.
 *
 *         A longer delay moves the dates of what is alive, and of nothing
 *         else: whoever raises a delay first drops each change that has
 *         lapsed by the delay it replaces ({lapsed}).
 *
 *         A change also carries the epoch it was asked in. A lock, a
 *         replacement, a switch-off and a clawback each start a new epoch,
 *         and a change of an earlier one reads as {State.None} (VLT-412,
 *         VLT-414).
 */
library LibVaultWaiting {
    /// @notice One change that waits. `askedAt` 0 = none.
    struct Waiting {
        uint64 askedAt;
        uint32 wait;
        uint64 epoch;
    }

    enum State {
        None,
        Waiting,
        Ready,
        Lapsed
    }

    /// @notice No change of this kind waits, or it lapsed at `lapsedAt`
    ///         (0 = none was asked, or it was cancelled or ended).
    error NothingWaiting(uint64 lapsedAt);
    /// @notice The change may be applied from `readyAt` on.
    error StillWaiting(uint64 readyAt);

    /// @notice Record a change asked now, with its own wait `wait`.
    /// @return readyAt_ When it may be applied, by the delay in force now.
    function ask(Waiting storage w, uint32 wait, uint64 epoch, uint32 delay) internal returns (uint64 readyAt_) {
        w.askedAt = uint64(block.timestamp);
        w.wait = wait;
        w.epoch = epoch;
        readyAt_ = readyAt(w, delay);
    }

    /// @notice When `w` has waited, by the account's `delay` now in force.
    function readyAt(Waiting memory w, uint32 delay) internal pure returns (uint64) {
        return w.askedAt + (w.wait > delay ? w.wait : delay);
    }

    /// @notice The last moment `w` may be applied: one further delay after it
    ///         has waited. An account with protection off has no delay of its
    ///         own (0); its one change, an unlock, has its own wait again.
    function lapsesAt(Waiting memory w, uint32 delay) internal pure returns (uint64) {
        return readyAt(w, delay) + (delay == 0 ? w.wait : delay);
    }

    /// @notice Where `w` stands now, for an account in `epoch` whose delay is
    ///         `delay`.
    function state(Waiting memory w, uint64 epoch, uint32 delay) internal view returns (State) {
        if (w.askedAt == 0 || w.epoch != epoch) return State.None;
        if (block.timestamp < readyAt(w, delay)) return State.Waiting;
        return block.timestamp <= lapsesAt(w, delay) ? State.Ready : State.Lapsed;
    }

    /// @notice True while `w` can still be cancelled: it waits, or has waited
    ///         and has not lapsed.
    function alive(Waiting memory w, uint64 epoch, uint32 delay) internal view returns (bool) {
        State st = state(w, epoch, delay);
        return st == State.Waiting || st == State.Ready;
    }

    /// @notice True once `w` has lapsed by `delay`. Asked before the delay
    ///         changes, with the one it replaces, so that no longer delay
    ///         brings a lapsed change back.
    function lapsed(Waiting memory w, uint64 epoch, uint32 delay) internal view returns (bool) {
        return state(w, epoch, delay) == State.Lapsed;
    }

    /// @notice Refuses unless `w` may be applied now.
    function requireReady(Waiting memory w, uint64 epoch, uint32 delay) internal view {
        State st = state(w, epoch, delay);
        if (st == State.Ready) return;
        if (st == State.Waiting) revert StillWaiting(readyAt(w, delay));
        revert NothingWaiting(st == State.Lapsed ? lapsesAt(w, delay) : 0);
    }
}
