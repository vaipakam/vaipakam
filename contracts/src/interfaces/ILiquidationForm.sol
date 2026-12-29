// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.29;

/**
 * @title  ILiquidationForm
 * @author Vaipakam Developer Team
 * @notice What a liquidation of a loan would be now: a part sale that brings
 *         the loan back, or a close. Every liquidation route, for one
 *         collateral asset and for a basket, and every preview asks this one
 *         read before anything is sold. No caller chooses.
 */
interface ILiquidationForm {
    /// @notice The form. `None`: the loan is not to be liquidated now.
    enum Form {
        None,
        BringBack,
        Close
    }

    /// @notice Why the form is what it is.
    enum Why {
        /// @dev Not open, or health is 1 or more inside the grace period.
        NotDue,
        /// @dev A part sale brings the loan back to its target.
        PartSale,
        /// @dev Health is below the loan's closing line.
        BelowClosingLine,
        /// @dev The loan owes a very small amount.
        VerySmallDebt,
        /// @dev No part sale, at the largest loss a sale accepts, brings the
        ///      loan back to its target.
        PartSaleFallsShort,
        /// @dev A part sale could leave a very small amount.
        LeavesVerySmallDebt,
        /// @dev The grace period has ended.
        GraceEnded
    }

    /// @param form         What a liquidation does now.
    /// @param why          Why.
    /// @param healthFactor The loan's health now (1e18). Zero when the loan is
    ///                     not open.
    /// @param closingLine  The health below which this loan is closed (1e18),
    ///                     as recorded when it opened.
    /// @param target       The health a part sale brings it back to (1e18),
    ///                     as recorded when it opened.
    /// @param debt         Principal and interest owed now.
    /// @param slice        The part of `debt` a part sale pays (principal and
    ///                     interest, before its charges). Zero unless
    ///                     `BringBack`.
    struct Verdict {
        Form form;
        Why why;
        uint256 healthFactor;
        uint256 closingLine;
        uint256 target;
        uint256 debt;
        uint256 slice;
    }

    /// @notice What a liquidation of `loanId` would be now.
    /// @dev    Reverts with the price reader's own error when a price it needs
    ///         is not vouched for, so an unreadable price never becomes a
    ///         close.
    function liquidationForm(uint256 loanId) external view returns (Verdict memory);
}
