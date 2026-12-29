// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.29;

/**
 * @title  IReadyTrim
 * @notice The one step that keeps a Ready balance from filling up again with
 *         money that arrives later. `LibDepositoryLedger.credit` asks it
 *         before an account's own balance rises; `ReadyBalanceFacet` hosts it.
 */
interface IReadyTrim {
    /// @notice Lower `account`'s Ready in `asset` to its own recorded balance
    ///         as it stands, before the arrival is added. Only the Diamond may
    ///         call. Never refuses for the account's state.
    function trimReady(address account, address asset) external;
}
