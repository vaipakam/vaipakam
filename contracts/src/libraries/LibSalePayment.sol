// src/libraries/LibSalePayment.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

/**
 * @title  LibSalePayment
 * @notice How the price of a sold lender position was divided. One event,
 *         emitted by both sale routes where the price is split: the direct
 *         sale and the listed sale.
 */
library LibSalePayment {
    /// @notice The price `buyer` paid for `loanId`'s lender position, and
    ///         where it went. `toBuyer + toSeller == price`.
    /// @param loanId   The loan whose lender position was sold.
    /// @param seller   The position's former lender, whose vault got `toSeller`.
    /// @param buyer    The new lender, whose vault keeps `toBuyer` against the
    ///                 loan's lower rate.
    /// @param asset    The lending asset the price is in.
    /// @param price    The whole price, taken from the buyer's vault.
    /// @param toBuyer  The rate shortfall returned to the buyer's vault, 0
    ///                 when the loan's rate covers the buyer's.
    /// @param toSeller What reached the seller's vault, measured there.
    /// @custom:event-category informational/settlement
    event LenderSalePaymentDivided(
        uint256 indexed loanId,
        address indexed seller,
        address indexed buyer,
        address asset,
        uint256 price,
        uint256 toBuyer,
        uint256 toSeller
    );
}
