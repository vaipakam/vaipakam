// src/libraries/LibWithdrawalDelay.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibOutflowSettings} from "./LibOutflowSettings.sol";
import {LibProtectedAccount} from "./LibProtectedAccount.sol";

/**
 * @title  LibWithdrawalDelay
 * @notice #4211 — the ONE reading of the withdrawal delay in force for an
 *         account: the account's own delay where protected mode is on and a
 *         delay is set and in force (a looser change still waiting is not in
 *         force: the vault keeps it pending), else the every-account
 *         withdrawal delay, which the withdrawal limit's settings contract
 *         holds and changes only after its own waiting time.
 * @dev    The step a borrower side's holder chooses that pays from a vault
 *         waits this delay from the start of the holding
 *         (`LibHolderStepGuard`). A withdrawal over the limit waits the same
 *         figure, read in the same place. Its one host is
 *         `OutflowLimitFacet.withdrawalDelayOf`. Never a constant at a call site.
 */
library LibWithdrawalDelay {
    /// @notice The every-account delay while no settings contract is named.
    uint256 internal constant DEFAULT_DELAY = 24 hours;
    /// @notice The least every-account delay, whatever the settings say.
    uint256 internal constant MIN_DELAY = 12 hours;
    /// @notice The most every-account delay, whatever the settings say, and the
    ///         delay while the settings named do not answer.
    uint256 internal constant MAX_DELAY = 72 hours;

    /// @notice The withdrawal delay in force for `account` now.
    function inForce(address account) internal view returns (uint256) {
        LibProtectedAccount.Core memory c = LibProtectedAccount.core(account);
        if (c.enabled && c.delay != 0) return c.delay;
        return governed();
    }

    /// @notice The every-account withdrawal delay: the settings contract's,
    ///         kept within {MIN_DELAY} to {MAX_DELAY}.
    function governed() internal view returns (uint256) {
        (LibOutflowSettings.Answer answer, uint256[9] memory w) = LibOutflowSettings.tryWords();
        if (answer == LibOutflowSettings.Answer.Unset) return DEFAULT_DELAY;
        if (answer == LibOutflowSettings.Answer.Unreadable) return MAX_DELAY;
        uint256 d = w[1];
        if (d < MIN_DELAY) return MIN_DELAY;
        return d > MAX_DELAY ? MAX_DELAY : d;
    }
}
