// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.29;

/**
 * @title  IForcedPullHost
 * @author Vaipakam Developer Team
 * @notice The Diamond-internal entries that bring collateral out of the stored
 *         borrower's vault for a forced close's sale, hosted by
 *         `ConsolidationFacet` beside the forced close's other gathering step,
 *         and reached through {LibForcedPull}. Both are `address(this)`-gated.
 */
interface IForcedPullHost {
    /// @notice Pull `amount` of `asset`, a collateral asset of loan `loanId`,
    ///         to the Diamond in one attempt. `ok` is false when the token
    ///         refused, with nothing moved: the vault still holds the whole
    ///         amount. Any other failure surfaces.
    /// @return ok       Whether the collateral left the vault.
    /// @return received What reached the Diamond, measured.
    function pullForSaleOrRefused(uint256 loanId, address asset, uint256 amount, uint8 reason)
        external
        returns (bool ok, uint256 received);

    /// @notice The pull itself, run as that attempt.
    /// @return received What reached the Diamond, measured.
    function pullForSale(uint256 loanId, address asset, uint256 amount, uint8 reason)
        external
        returns (uint256 received);
}
