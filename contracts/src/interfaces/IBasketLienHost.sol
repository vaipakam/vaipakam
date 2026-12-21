// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

/**
 * @title  IBasketLienHost
 * @author Vaipakam Developer Team
 * @notice #4537 — the seam between the basket close-out (part C) and the
 *         basket's collateral lien (part B). Both entries are
 *         `address(this)`-gated self-calls on the Diamond, hosted by part B
 *         beside the single-asset lien entries (`CollateralLienFacet`).
 *         The consolidation's basket step, `consolidateBasketLegs`, is on
 *         the same host but not on this seam.
 */
interface IBasketLienHost {
    /// @notice Lower the lien on leg `legIndex` of basket loan `loanId` by
    ///         `amount`, ahead of that much of the leg leaving the stored
    ///         borrower's vault for a sale. Reverts when the lien holds less.
    function decrementBasketLegLien(uint256 loanId, uint256 legIndex, uint256 amount) external;

    /// @notice Raise the lien on leg `legIndex` of basket loan `loanId` by
    ///         `amount`: part of the leg that left the lien for a sale no
    ///         route took, already back in the lien holder's vault, goes back
    ///         under it. Reverts beyond what that vault holds free.
    function incrementBasketLegLien(uint256 loanId, uint256 legIndex, uint256 amount) external;

    /// @notice Release what is left of the basket loan's lien and put every
    ///         leg's remaining amount (as the loan's leg record states it now)
    ///         in `to`'s vault: the borrower position holder's, after a step
    ///         that closed the loan. Moves nothing when `to` is the stored
    ///         borrower, whose vault already holds the legs.
    function returnBasketLegsInKind(uint256 loanId, address to) external;
}
