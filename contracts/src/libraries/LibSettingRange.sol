// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";

/**
 * @title  LibSettingRange
 * @author Vaipakam Developer Team
 * @notice The one check that a governed setting is inside its coded range
 *         (#5058). A setter outside it refuses with the shared
 *         `ParameterOutOfRange`, which names the setting, the value and both
 *         ends, so a mistaken or misused change can never leave the range
 *         without new code.
 */
library LibSettingRange {
    /// @notice Refuses `value` outside `[min, max]`. Both ends are allowed.
    /// @param name  The setting's name, as the refusal states it.
    /// @param value The value being set.
    /// @param min   The lowest value the setting may take.
    /// @param max   The highest value the setting may take.
    function requireIn(bytes32 name, uint256 value, uint256 min, uint256 max) internal pure {
        if (value < min || value > max) {
            revert IVaipakamErrors.ParameterOutOfRange(name, value, min, max);
        }
    }

    /// @notice {requireIn} for a setting where zero is stored to mean "use the
    ///         default", so zero is always allowed.
    function requireInOrDefault(bytes32 name, uint256 value, uint256 min, uint256 max) internal pure {
        if (value != 0) requireIn(name, value, min, max);
    }
}
