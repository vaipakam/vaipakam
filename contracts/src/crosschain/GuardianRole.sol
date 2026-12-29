// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Ownable2StepUpgradeable} from "@openzeppelin/contracts-upgradeable/access/Ownable2StepUpgradeable.sol";

/**
 * @title GuardianRole
 * @author Vaipakam Developer Team
 * @notice The two roles every cross-chain contract has: an owner (the
 *         governance Timelock after the handover) and a guardian (the Pauser
 *         Safe).
 *
 *         The guardian can only stop: what it may stop is the contract's own
 *         ({GuardianPausable}: the whole contract; {CcipMessenger}: also one
 *         lane or one channel; {VpfiPoolRateGovernor}: one token lane). Going
 *         on again is the owner's alone, after the Timelock's wait, so a
 *         stolen guardian key can't undo a stop.
 *
 *         Ownership can't be given up. Without an owner nobody could ever
 *         lift a stop, and messages and tokens held by one would stay there.
 *
 * @dev ERC-7201 namespaced storage, so the guardian doesn't depend on the
 *      inheritance order of the contract that uses it.
 */
abstract contract GuardianRole is Ownable2StepUpgradeable {
    /// @custom:storage-location erc7201:vaipakam.crosschain.guardian
    struct GuardianStorage {
        address guardian;
    }

    // keccak256(abi.encode(uint256(keccak256("vaipakam.crosschain.guardian")) - 1)) & ~bytes32(uint256(0xff))
    bytes32 private constant GUARDIAN_STORAGE_LOCATION =
        0x2fcadf9fe92d2705f396d20ca865111ef4d0ad16b69441736aae3865fde40e00;

    function _getGuardianStorage() private pure returns (GuardianStorage storage $) {
        assembly {
            $.slot := GUARDIAN_STORAGE_LOCATION
        }
    }

    /// @notice Emitted whenever the guardian changes. Indexed, so monitoring
    ///         can alert on any change.
    /// @custom:event-category informational/admin
    event GuardianUpdated(address indexed previousGuardian, address indexed newGuardian);

    /// @notice The caller is neither the guardian nor the owner.
    error NotGuardianOrOwner(address caller);

    /// @notice The guardian can't be the zero address: that would take the
    ///         quick stop away.
    error ZeroGuardian();

    /// @notice Ownership can't be given up, only handed over in two steps.
    error RenounceDisabled();

    /// @notice The guardian. Zero until {setGuardian} is first called: a new
    ///         contract gets its guardian named, never the deployer's key by
    ///         accident. Until then only the owner can stop it.
    function guardian() public view returns (address) {
        return _getGuardianStorage().guardian;
    }

    /// @notice Replace the guardian. Owner only.
    /// @param newGuardian The new guardian. Zero is refused.
    function setGuardian(address newGuardian) external onlyOwner {
        if (newGuardian == address(0)) revert ZeroGuardian();
        GuardianStorage storage $ = _getGuardianStorage();
        address previous = $.guardian;
        $.guardian = newGuardian;
        emit GuardianUpdated(previous, newGuardian);
    }

    /// @notice Always refused; see the contract's description.
    function renounceOwnership() public view override onlyOwner {
        revert RenounceDisabled();
    }

    /// @dev The modifier's body, so each use inlines one call only.
    function _checkGuardianOrOwner() internal view {
        if (msg.sender != _getGuardianStorage().guardian && msg.sender != owner()) {
            revert NotGuardianOrOwner(msg.sender);
        }
    }

    /// @dev For the steps that stop something. Never for one that starts it
    ///      again.
    modifier onlyGuardianOrOwner() {
        _checkGuardianOrOwner();
        _;
    }
}
