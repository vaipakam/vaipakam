// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.29;

/**
 * @title  IBasketLienHost
 * @author Vaipakam Developer Team
 * @notice #4537 — the seam between the basket steps that change a leg
 *         (the close-out, part C; the standing top-up, part A4) and the
 *         basket's collateral lien (part B). Every entry is
 *         `address(this)`-gated self-calls on the Diamond, hosted by part B
 *         beside the single-asset lien entries (`CollateralLienFacet`),
 *         with the consolidation's basket step, `consolidateBasketLegs`.
 */
interface IBasketLienHost {
    /// @notice The token of `asset`, a leg of basket loan `loanId`, refused the
    ///         move to the borrower position holder's vault, so no leg moved.
    error BasketLegMoveRefused(uint256 loanId, address asset);

    /// @notice Lower the lien on leg `legIndex` of basket loan `loanId` by
    ///         `amount`, ahead of that much of the leg leaving the stored
    ///         borrower's vault for a sale. Reverts when the lien holds less.
    function decrementBasketLegLien(uint256 loanId, uint256 legIndex, uint256 amount) external;

    /// @notice Raise the lien on leg `legIndex` of basket loan `loanId` by
    ///         `amount`, which is already in the stored borrower's vault. A
    ///         top-up adds to a leg this way and never adds an asset (the
    ///         add-to-leg row of the basket lien, VLT-164): #4537 A4's
    ///         standing top-up has just released that much of the leg's asset
    ///         from the borrowing's collateral reserve and added it to the
    ///         leg's record.
    function incrementBasketLegLien(uint256 loanId, uint256 legIndex, uint256 amount) external;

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
    ///         Moves nothing when `to` is the stored borrower. All legs or
    ///         none: a leg whose token refuses the move reverts
    ///         {BasketLegMoveRefused}, with every leg and the lien as before.
    function consolidateBasketLegs(uint256 loanId, address to) external;

    /// @notice One leg's move inside {consolidateBasketLegs}, as its own
    ///         attempt. Diamond-only.
    /// @return arrived What the holder's vault received, measured.
    function moveBasketLeg(uint256 loanId, address asset, uint256 amount) external returns (uint256 arrived);
}
