// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.29;

/// @notice The one answer {PauseRecord} reads from the platform.
interface IPauseSource {
    /// @notice The manual pause in force: when the escape route opens under it,
    ///         and its number. Both zero when none is, or before the launch.
    ///         Neither changes for the whole of one manual pause, and no two
    ///         pauses share a number.
    function escapePause() external view returns (uint256 opensAt, uint64 number);
}

/// @notice The record of the platform's manual pauses that keeps its own time
///         ({PauseRecord}).
interface IPauseRecord {
    /// @notice Compare the platform's answer with the record, and note a
    ///         pause that began or ended. Open to anyone.
    function note() external;

    /// @notice The platform whose pauses are recorded.
    function PLATFORM() external view returns (address);

    /// @notice What is recorded: the pause seen (when its escape opens and its
    ///         number, zero for none), when it was first seen, and the length
    ///         of all the pauses that ended.
    function recorded() external view returns (uint64 opensAt, uint64 number, uint64 since, uint64 total);

    /// @notice How long the pause in force has been on record: zero unless one
    ///         is recorded and the platform still answers with that same one.
    function pausedFor() external view returns (uint256);

    /// @notice The paused time on record up to now: every pause that ended, and
    ///         the one on record up to now, whatever the platform answers. It
    ///         never goes back, and is what a {note} now would record.
    function pausedTotal() external view returns (uint256);
}
