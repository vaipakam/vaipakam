// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

/**
 * @title  IBasketLienHost
 * @author Vaipakam Developer Team
 * @notice #4537 — the seam between the basket steps that change a leg
 *         (the close-out, part C; the standing top-up, part A4) and the
 *         basket's collateral lien (part B). Every entry is
 *         `address(this)`-gated self-calls on the Diamond, hosted by part B
 *         beside the single-asset lien entries (`CollateralLienFacet`).
 *         Until part B routes them, every call reverts
 *         `FunctionDoesNotExist` at the Diamond: a basket close-out fails
 *         closed and nothing moves.
 */
interface IBasketLienHost {
    /// @notice Lower the lien on leg `legIndex` of basket loan `loanId` by
    ///         `amount`, ahead of that much of the leg leaving the stored
    ///         borrower's vault for a sale. Reverts when the lien holds less.
    function decrementBasketLegLien(uint256 loanId, uint256 legIndex, uint256 amount) external;

    /// @notice Raise the lien on leg `legIndex` of basket loan `loanId` by
    ///         `amount`, which is already in the stored borrower's vault. Two
    ///         steps add to a leg this way, and neither adds an asset (the
    ///         add-to-leg row of the basket lien, VLT-164):
    ///         - #4537 A4, the standing top-up, which has just released that
    ///           much of the leg's asset from the borrowing's collateral
    ///           reserve and added it to the leg's record;
    ///         - #4537 C4, a liquidation or a default that could not sell the
    ///           amount (every route failed), which returns it to the leg it
    ///           was taken from.
    function incrementBasketLegLien(uint256 loanId, uint256 legIndex, uint256 amount) external;

    /// @notice Release what is left of the basket loan's lien and put every
    ///         leg's remaining amount (as the loan's leg record states it now)
    ///         in `to`'s vault: the borrower position holder's, after a step
    ///         that closed the loan. Moves nothing when `to` is the stored
    ///         borrower, whose vault already holds the legs.
    function returnBasketLegsInKind(uint256 loanId, address to) external;

    /// @notice Consolidate a basket loan's borrower side to `to`, the borrower
    ///         position's current holder (`LibConsolidation`, which calls it
    ///         from its collateral step on a basket, after the side's held
    ///         surplus reservation moved and before `loan.borrower` is
    ///         re-anchored): move the lien on every leg from the stored
    ///         borrower to `to`, then move each leg's amount, as the loan's
    ///         leg record states it now, from the stored borrower's vault to
    ///         `to`'s vault through the outflow policy's consolidation class.
    ///         A leg that arrives short lowers that leg and its lien to what
    ///         arrived (outcome 3 of `LibDelivery`). One event per leg moved.
    ///         Moves nothing when `to` is the stored borrower.
    function consolidateBasketLegs(uint256 loanId, address to) external;
}
