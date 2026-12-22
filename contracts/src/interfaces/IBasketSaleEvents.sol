// SPDX-License-Identifier: Apache-2.0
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
    ///         on to another leg in its place; nothing moved. On a liquidation
    ///         or a default the entry records it instead of reverting
    ///         (`ForcedSaleFacet.ForcedSaleFallbackDeferred`).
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

    /// @notice #4537 C4 — the price of `asset` (a leg, or the lending asset)
    ///         is not vouched for: its sources disagree. A basket's in-kind
    ///         close-out does not split at such a price; nothing moved, and the
    ///         step can run again once the sources agree.
    error BasketLegPriceDistrusted(uint256 loanId, address asset);

    /// @notice #4537 C4 — basket loan `loanId` has no lender slice left to
    ///         hand over.
    error BasketSlicesNone(uint256 loanId);

    /// @notice #4537 C4 — every lender slice left on `loanId` was refused by
    ///         its token this time; each stays recorded under the lien.
    error BasketSlicesRefused(uint256 loanId);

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

    /// @notice #4537 C4 — every sale route for leg `asset` failed on a
    ///         liquidation or a default, so the loan goes to the in-kind
    ///         close-out. The `amount` taken out for the sale went back to the
    ///         stored borrower's vault under the lien; `returned` is what
    ///         arrived there (measured), and the leg records that.
    /// @custom:event-category informational/liquidation
    event BasketLegUnsold(uint256 indexed loanId, address indexed asset, uint256 amount, uint256 returned);

    /// @notice #4537 C4 — basket loan `loanId` was closed out in kind after
    ///         leg `failedAsset` could not be sold. What the legs sold before
    ///         it raised stands (`BasketSaleSettled`). The rest of the debt is
    ///         split over what is left of every leg: `lenderDue` and
    ///         `treasuryDue` are what was still owed, in the lending asset;
    ///         `covered` is whether the priced legs alone covered `lenderDue`
    ///         (when not, every leg went to the lender's side whole). One
    ///         {BasketLegSplit} per leg follows. The split is final.
    /// @custom:event-category state-change/loan-mutation
    event BasketInKindSplit(
        uint256 indexed loanId, address indexed failedAsset, uint256 lenderDue, uint256 treasuryDue, bool covered
    );

    /// @notice #4537 C4 — one leg's part of the in-kind split, in the leg's
    ///         own units: `lenderSlice` stays under the lien for the lender's
    ///         side until its claim, `treasuryShare` left for the treasury in
    ///         the same call (or waits, liened, if the token refused it:
    ///         `TreasuryShareParked`), and `borrowerRest` was released to the
    ///         borrower position holder ({BasketLegReturned}), or held for its
    ///         later claim when that holder was flagged ({BasketRestHeld}). `priced` is
    ///         whether the leg had a price when the split was recorded.
    /// @custom:event-category informational/liquidation
    event BasketLegSplit(
        uint256 indexed loanId,
        address indexed asset,
        bool priced,
        uint256 lenderSlice,
        uint256 treasuryShare,
        uint256 borrowerRest
    );

    /// @notice #4537 C4 — leg `asset`'s treasury share (`amount`) left the
    ///         stored borrower's vault for the treasury; `accrued` is what
    ///         reached it (zero when the token refused and the share waits,
    ///         liened, for the treasury).
    /// @custom:event-category informational/liquidation
    event BasketTreasuryShareTaken(uint256 indexed loanId, address indexed asset, uint256 amount, uint256 accrued);

    /// @notice #4537 C4 — leg `asset`'s lender slice (`amount`) left the
    ///         stored borrower's vault for `to`'s vault (the lender position
    ///         holder's); `arrived` is what reached it, measured.
    /// @custom:event-category state-change/loan-mutation
    event BasketSliceHandedOver(
        uint256 indexed loanId, address indexed asset, uint256 amount, uint256 arrived, address indexed to
    );

    /// @notice #4537 C4 — leg `asset`'s token refused the hand-over of the
    ///         lender slice (`amount`); it stays recorded under the lien for a
    ///         later claim by the lender position holder.
    /// @custom:event-category informational/settlement
    event BasketSliceKept(uint256 indexed loanId, address indexed asset, uint256 amount);

    /// @notice #4537 C4 — leg `asset`'s borrower rest (`amount`) could not be
    ///         released at the in-kind close-out because the borrower
    ///         position's holder (`holder`) is flagged. It stays in the stored
    ///         borrower's vault, under the lien, for the
    ///         borrower position holder's `ClaimFacet.claimAsBorrower` once
    ///         the flag clears.
    /// @custom:event-category state-change/loan-mutation
    event BasketRestHeld(uint256 indexed loanId, address indexed asset, uint256 amount, address indexed holder);

    /// @notice #4537 C4 — a held borrower rest of leg `asset` (`amount`) was
    ///         released to `to`, the borrower position holder: free in its
    ///         vault, `arrived` measured.
    /// @custom:event-category state-change/loan-mutation
    event BasketRestReleased(
        uint256 indexed loanId, address indexed asset, uint256 amount, uint256 arrived, address indexed to
    );
}
