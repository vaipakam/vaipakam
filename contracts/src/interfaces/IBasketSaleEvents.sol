// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

/**
 * @title IBasketSaleEvents
 * @notice #4537 part C — the events and refusals of a basket leg sale, shared
 *         by every host that sells basket legs (`BasketSaleFacet` for the
 *         close-outs, `BasketOpenSaleFacet` for the steps that leave the loan
 *         open) through the one leg sale, `LibBasketLegSale`. Declared once so
 *         each host's ABI carries the same topics and selectors.
 */
interface IBasketSaleEvents {
    /// @notice Leg `asset` was quoted outside the plan's range (`least` to
    ///         `most`; both zero when the plan sells none of it). Nothing
    ///         moved; quote again.
    error BasketLegQuoteOutOfRange(uint256 loanId, address asset, uint256 quoted, uint256 least, uint256 most);

    /// @notice Every sale route for leg `asset` failed. The walk never moves
    ///         on to another leg in its place; nothing moved.
    error BasketLegSaleFailed(uint256 loanId, address asset);

    /// @notice One leg of a basket was sold: `amountSold` of `asset` left
    ///         `vault` (the stored borrower's vault, which a sale first brings
    ///         to the borrower position's current holder) and raised
    ///         `proceeds` of the lending asset, measured on the Diamond,
    ///         under the leg's own floor `floorBps`.
    /// @param kind The step (`ForcedSaleFacet.ForcedSaleKind`, or one of the
    ///             basket open-step kinds from `BasketOpenSaleFacet`).
    /// @custom:event-category informational/liquidation
    event BasketLegSold(
        uint256 indexed loanId,
        address indexed asset,
        address indexed vault,
        uint256 amountSold,
        uint256 proceeds,
        uint256 floorBps,
        uint8 kind
    );

    /// @notice What was left of one leg after a step that closed the loan
    ///         went, in kind and released from the lien, to `to`'s vault (the
    ///         borrower position holder's).
    /// @custom:event-category informational/liquidation
    event BasketLegReturned(uint256 indexed loanId, address indexed asset, uint256 amount, address indexed to);

    /// @notice A basket sale's division: what the leg sales raised in all,
    ///         what the lender side received, the handling fee, the
    ///         treasury's cut on the interest recovered, the caller's one
    ///         reward and the borrower's extra held for `holder`, the
    ///         borrower position's holder. Together they state every unit
    ///         of `proceeds`.
    /// @custom:event-category informational/settlement
    event BasketSaleSettled(
        uint256 indexed loanId,
        uint8 kind,
        uint256 debt,
        uint256 need,
        uint256 proceeds,
        uint256 lenderPaid,
        uint256 handlingFee,
        uint256 treasuryInterest,
        uint256 keeperBonus,
        uint256 borrowerExtra,
        address indexed keeper,
        address indexed holder
    );
}
