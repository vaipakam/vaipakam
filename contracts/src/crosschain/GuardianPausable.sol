// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {PausableUpgradeable} from "@openzeppelin/contracts-upgradeable/utils/PausableUpgradeable.sol";

import {GuardianRole} from "./GuardianRole.sol";

/**
 * @title GuardianPausable
 * @author Vaipakam Developer Team
 * @notice The emergency pause of Vaipakam's cross-chain contracts: the
 *         messenger, the VPFI tokens, the reward messenger, and the
 *         remittance and return contracts. It names no message provider, so
 *         it stays when the provider changes.
 *
 *         The guardian or the owner pauses, at once. Only the owner lifts a
 *         pause, after the governance Timelock's standard wait. The guardian
 *         exists because a wait is too long to stop an attack: in the April
 *         2026 cross-chain bridge exploit a pause after 46 minutes held back
 *         about $200M.
 *
 *         {unpauseIfPauseCount} is the ordinary way back: it names the pause
 *         it lifts, so one queued for an earlier incident can't reopen the
 *         contract in a later one. The bare {unpause} stays for a pause that
 *         is renewed again and again, which moves the count each time.
 */
abstract contract GuardianPausable is PausableUpgradeable, GuardianRole {
    /// @custom:storage-location erc7201:vaipakam.crosschain.pausecount
    struct PauseCountStorage {
        /// @dev How many times this contract has been paused, a pause of an
        ///      already paused contract included.
        uint64 count;
    }

    // keccak256(abi.encode(uint256(keccak256("vaipakam.crosschain.pausecount")) - 1)) & ~bytes32(uint256(0xff))
    bytes32 private constant PAUSE_COUNT_STORAGE_LOCATION =
        0xee14a57b825442b332492b2b579abfc13c7b7be3b8f3a6f05f1bcd6072c4a300;

    function _getPauseCountStorage() private pure returns (PauseCountStorage storage $) {
        assembly {
            $.slot := PAUSE_COUNT_STORAGE_LOCATION
        }
    }

    /// @notice This contract was paused; `count` is the pause an unpause must
    ///         name. Emitted for a repeated pause too.
    /// @custom:event-category informational/admin
    event PauseCounted(uint64 indexed count, address indexed by);

    /// @notice {unpauseIfPauseCount} found the count moved: the contract was
    ///         paused again in between, and this unpause must not clear that.
    error PauseCountMoved(uint64 expected, uint64 live);

    /// @dev Initializer for subclasses.
    function _guardianPausableInit() internal onlyInitializing {
        __Pausable_init();
    }

    /// @notice Pause this contract. Guardian or owner. Pausing it while it is
    ///         already paused is a new pause: it moves the count, so an
    ///         unpause queued for the earlier one can't lift it.
    function pause() external onlyGuardianOrOwner {
        uint64 count = ++_getPauseCountStorage().count;
        if (!paused()) _pause();
        emit PauseCounted(count, msg.sender);
    }

    /// @notice Lift the pause, whichever pause is in force. Owner only.
    function unpause() external onlyOwner {
        _unpause();
    }

    /// @notice Lift the pause ONLY if {pauseCount} still equals
    ///         `expectedCount`, the count read when the decision was made. A
    ///         pause raised since then makes it revert. Owner only.
    function unpauseIfPauseCount(uint64 expectedCount) external onlyOwner {
        uint64 live = _getPauseCountStorage().count;
        if (live != expectedCount) revert PauseCountMoved(expectedCount, live);
        _unpause();
    }

    /// @notice How many times this contract has been paused.
    function pauseCount() external view returns (uint64) {
        return _getPauseCountStorage().count;
    }
}
