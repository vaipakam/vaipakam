// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.29;

/**
 * @title  IBasketInKindHost
 * @author Vaipakam Developer Team
 * @notice #4537 C4 — the Diamond-internal entries of a basket loan's in-kind
 *         close-out, hosted by `BasketInKindFacet`. Every entry is
 *         `address(this)`-gated; the callers (the basket sale, the lender's
 *         claim) hold the Diamond guard. Declared apart so the leg sale and
 *         the claim reach them without compiling the host.
 */
interface IBasketInKindHost {
    /// @notice Put back the leg a liquidation or default could not sell:
    ///         `received` of it is on the Diamond (of `amount` taken out of
    ///         the stored borrower's vault for the sale). It goes back to that
    ///         vault under the leg's lien, and the leg records what arrived.
    function returnUnsoldLeg(uint256 loanId, uint256 legIndex, uint256 amount, uint256 received) external;

    /// @notice What is left of basket loan `loanId`'s legs once a closing
    ///         sale is booked (`lenderPaid` to the lender's side, `feePaid` to
    ///         the treasury). With no `failedAsset` the debt was covered and
    ///         every leg's rest returns in kind to the borrower position
    ///         holder. Otherwise leg `failedAsset` could not be sold, and the
    ///         rest of the debt is split in kind leg by leg: each leg's
    ///         treasury share leaves now, the borrower's rest is released to
    ///         the borrower position holder, and only the lender's slices stay
    ///         under the lien.
    /// @return holder The borrower position holder the rest went to.
    function settleBasketRest(uint256 loanId, uint256 lenderPaid, uint256 feePaid, address failedAsset)
        external
        returns (address holder);

    /// @notice Return every leg's remainder of basket loan `loanId` to the
    ///         borrower position holder after a closing sale that sold every
    ///         leg it needed, by the in-kind split's release rule: a flagged
    ///         holder's rest is held for the borrower claim (#4844). Closes
    ///         the borrower row. Diamond-only.
    /// @return holder The borrower position holder.
    function returnRestInKind(uint256 loanId) external returns (address holder);

    /// @notice Hand every lender slice still under the lien of basket loan
    ///         `loanId` over to the lender position holder's vault; a slice
    ///         whose token refuses stays recorded. No-op on a loan with none.
    /// @return moved How many slices moved now.
    /// @return left  How many slices are still recorded.
    function handOverLenderSlices(uint256 loanId) external returns (uint256 moved, uint256 left);

    /// @notice Release every borrower rest of basket loan `loanId` held at its
    ///         in-kind close-out (a flagged holder then) to the borrower
    ///         position holder's vault, which the borrower claim has just
    ///         screened and checked, before that claim retires the position
    ///         token. Each release event names that holder, read from the
    ///         token, never the account that ran the claim.
    /// @return released How many legs' rests were released.
    function releaseHeldRest(uint256 loanId) external returns (uint256 released);

    /// @notice The order a closing sale walks basket loan `loanId`'s legs,
    ///         at the leg amounts `amounts` (stored leg order): priced legs
    ///         first, by deepest close-out tier, ties to the larger oracle
    ///         value in the lending asset, then to the lower index; a leg that
    ///         has lost its price (a missing feed, a zero price, unreadable
    ///         decimals) last, never sold (BasketCollateralDesign 3.3). The
    ///         price is classified by the in-kind split's own rule
    ///         (`LibBasketInKind.legRate`): a price the guard does not vouch
    ///         for refuses by name.
    /// @return ord      The leg indexes in sale order.
    /// @return tiers    Each leg's close-out tier, by leg index.
    /// @return unpriced Bit `i` set when leg `i` has no price.
    function basketSaleOrder(uint256 loanId, uint256[] calldata amounts)
        external
        view
        returns (uint8[] memory ord, uint8[] memory tiers, uint8 unpriced);
}
