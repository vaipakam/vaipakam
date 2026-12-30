// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

/**
 * @title  LibOutflowBounds
 * @author Vaipakam Developer Team
 * @notice The coded floor and ceiling of the withdrawal limit's settings that
 *         an owner may also set for their own vault (VLT-059, VLT-094). The
 *         settings record (`OutflowLimitConfig`), the vault's own code and the
 *         platform's line read them here, so all three hold one range.
 */
library LibOutflowBounds {
    /// @notice The withdrawal threshold, in the unit of account (1e18).
    uint256 internal constant MIN_THRESHOLD = 100e18;
    uint256 internal constant MAX_THRESHOLD = 50_000e18;
    /// @notice The withdrawal delay, in seconds.
    uint64 internal constant MIN_DELAY = 12 hours;
    uint64 internal constant MAX_DELAY = 72 hours;
    /// @notice A vault's room for one asset, in the unit of account (1e18).
    uint128 internal constant MIN_VAULT_CAP = 50_000e18;
    uint128 internal constant MAX_VAULT_CAP = 10_000_000e18;
}
