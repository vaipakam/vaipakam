// src/libraries/LibWithdrawalDelay.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibProtectedAccount} from "./LibProtectedAccount.sol";

/**
 * @title  LibWithdrawalDelay
 * @notice #4211 — the ONE reading of the withdrawal delay in force for an
 *         account: the account's own delay where protected mode is on and a
 *         delay is set and in force (a looser change still waiting is not in
 *         force: the vault keeps it pending), else the every-account
 *         withdrawal delay governance set, within {MIN_DELAY} to
 *         {MAX_DELAY}, or {DEFAULT_DELAY} while none is set.
 * @dev    The step a borrower side's holder chooses that pays from a vault
 *         waits this delay from the start of the holding
 *         (`LibHolderStepGuard`). The outflow limiter's settings record
 *         (#4230) will own the every-account figure: when it lands, {of}
 *         reads that record in place of {governed}, and nothing else moves.
 *         Never a constant at a call site.
 */
library LibWithdrawalDelay {
    /// @notice The every-account delay while governance has set none.
    uint256 internal constant DEFAULT_DELAY = 24 hours;
    /// @notice The least every-account delay governance may set.
    uint256 internal constant MIN_DELAY = 12 hours;
    /// @notice The most every-account delay governance may set.
    uint256 internal constant MAX_DELAY = 72 hours;

    /// @notice The withdrawal delay in force for `account` now.
    function inForce(address account) internal view returns (uint256) {
        LibProtectedAccount.Core memory c = LibProtectedAccount.core(account);
        if (c.enabled && c.delay != 0) return c.delay;
        return governed();
    }

    /// @notice The every-account withdrawal delay: the governed value, or
    ///         {DEFAULT_DELAY} while none is set.
    function governed() internal view returns (uint256) {
        uint256 d = LibVaipakam.storageSlot().withdrawalDelaySec;
        return d == 0 ? DEFAULT_DELAY : d;
    }
}
