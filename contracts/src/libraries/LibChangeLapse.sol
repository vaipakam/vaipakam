// src/libraries/LibChangeLapse.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

/**
 * @title  LibChangeLapse
 * @author Vaipakam Developer Team
 * @notice The one rule for how long an approved change stays open. A change
 *         to the platform that waits before it applies can be applied from the
 *         moment its wait ends ("readyAt") for {LIFETIME}, the last second
 *         included. After that it has lapsed: it reads as no change at all, so
 *         it can't be applied and doesn't block asking for the same change
 *         again, which waits again in full.
 *
 *         Every contract that holds waiting changes uses this file, so the
 *         figure and the edge are the same everywhere.
 *
 * @dev    What the using contract does with it:
 *         - applying: {requireOpen} after its own "too early" check;
 *         - asking again: a pending row blocks only while {waiting};
 *         - reads: a lapsed row reads as none ({waiting} is false).
 *         `readyAt == 0` means "nothing pending" and is never lapsed and never
 *         waiting. A change that only tightens or cancels applies at once and
 *         has no use for this. A later tightening of the same setting must
 *         still end an older waiting loosening: that is the contract's own
 *         line, the lapse does not replace it.
 */
library LibChangeLapse {
    /// @notice How long a change can be applied once its wait has ended.
    uint256 internal constant LIFETIME = 14 days;

    /// @notice The change could be applied until `lapsedAt` and no longer.
    error ChangeLapsed(uint256 lapsedAt);

    /// @notice The last timestamp a change ready at `readyAt` can be applied
    ///         at; 0 when nothing is pending.
    function lapsesAt(uint256 readyAt) internal pure returns (uint256) {
        return readyAt == 0 ? 0 : readyAt + LIFETIME;
    }

    /// @notice Whether a change ready at `readyAt` can no longer be applied.
    function lapsed(uint256 readyAt) internal view returns (bool) {
        return readyAt != 0 && block.timestamp > readyAt + LIFETIME;
    }

    /// @notice Whether a change is pending and has not lapsed: it still waits,
    ///         or can be applied now.
    function waiting(uint256 readyAt) internal view returns (bool) {
        return readyAt != 0 && !lapsed(readyAt);
    }

    /// @notice Refuse a lapsed change.
    function requireOpen(uint256 readyAt) internal view {
        if (lapsed(readyAt)) revert ChangeLapsed(readyAt + LIFETIME);
    }
}
