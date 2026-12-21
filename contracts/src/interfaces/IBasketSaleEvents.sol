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

    /// @notice The legs cannot raise `need` of the lending asset on a step
    ///         the borrower-position holder chose, each at the holder's price
    ///         bound: `raised` is what the plan's floors (before the sale) or
    ///         the sales (after them) came to. Nothing moved.
    error BasketHolderSaleShort(uint256 loanId, uint256 need, uint256 raised);

    /// @notice An exit reduce on a basket cannot bring the health factor from
    ///         `healthFactor` to the holder's target `targetHf` (1e18) without
    ///         selling every leg, or without retiring the whole principal; a
    ///         reduce never turns into a close. Nothing moved.
    error BasketExitTargetUnreachable(uint256 loanId, uint256 healthFactor, uint256 targetHf);

    /// @notice One leg of a basket was sold: `amountSold` of `asset` left
    ///         `vault` (the stored borrower's vault, which a sale first brings
    ///         to the borrower position's current holder) and raised
    ///         `proceeds` of the lending asset, measured on the Diamond,
    ///         under the leg's own floor `floorBps`.
    /// @param kind The step: `ForcedSaleFacet.ForcedSaleKind` (0 to 3), or a
    ///             holder's step from `BasketOpenSaleFacet` (4 swap-to-repay
    ///             full, 5 swap-to-repay partial, 6 the exit instruction's
    ///             close, 7 its reduce).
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

    /// @notice A step the borrower-position holder chose repaid a basket loan
    ///         from the sale of its legs (`kind` 4: the whole debt, the loan
    ///         closed and the unsold legs returned in kind; 5: part of it,
    ///         the loan open). Every unit of `proceeds` is stated:
    ///         `lenderPaid` (the principal retired plus the lender side's part
    ///         of the interest, held for the lender position) plus
    ///         `treasuryShare` (the treasury's part of the interest) plus
    ///         `borrowerSurplus` (held for the borrower position on the loan's
    ///         surplus row). Nothing is paid to a wallet.
    /// @param loanId          The loan.
    /// @param kind            The step (4 or 5 the holder's swap-to-repay,
    ///                        6 or 7 the exit instruction's close or reduce).
    /// @param proceeds        What the leg sales raised, measured.
    /// @param principalPaid   The principal retired.
    /// @param interestPaid    The interest and late fee paid.
    /// @param lenderPaid      Held for the lender position.
    /// @param treasuryShare   To the treasury.
    /// @param borrowerSurplus Held for the borrower position.
    /// @param holder          The borrower position's holder it ran for (the
    ///                        caller on a swap-to-repay; on an exit run, the
    ///                        instruction's holder, whoever called).
    /// @custom:event-category state-change/loan-mutation
    event BasketRepaySettled(
        uint256 indexed loanId,
        uint8 kind,
        uint256 proceeds,
        uint256 principalPaid,
        uint256 interestPaid,
        uint256 lenderPaid,
        uint256 treasuryShare,
        uint256 borrowerSurplus,
        address indexed holder
    );
}
