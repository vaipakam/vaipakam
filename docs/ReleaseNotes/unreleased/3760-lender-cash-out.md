## Thread — Get cash from a loan you made: one door, and an advance the loan repays

A lender who wants money back before a loan ends now has one door instead of a
list of route names. One read (`cashOptions`) answers, for a lender position
token and the wallet that would act, whether each of three choices is open:
"Sell now", "Sell at my price" (the existing listing) and "Borrow against it",
with every refusal the routes themselves would raise and the route that already
stands on the position. "Sell now" (`sellNow`) tries up to eight buyers the app
found, in the seller's order, through each route's own rules; a buyer that
refuses is skipped and reported, and the step fails only below the seller's
stated least. Its preview runs the same fills and unwinds them, so the figures
agree to the unit.

"Borrow against it" is a new advance from an Auto-lend slot whose owner has
consented to it. The slot pays the holder part of the loan's outstanding
principal at a fixed rate set as a loan from that slot would be (its minimum,
or the higher linked rate where the slot follows the market, refused while the
link cannot be read); everything the loan then pays its lender side
goes first to the advance's interest, then the advance, then the holder. The
holder may repay it from their vault at any time (a protected account from its
Ready balance only, as for any spend of its own vault balance). Interest stops on each amount
when the money arrives, and the advance's part is set aside in the same step,
so nobody needs to act afterwards. Booking never makes a borrower's step fail.
While an advance is open the position is locked: no transfer, sale, listing,
takeover, extension, roll or re-commit. Advances are top-tier pairs only and
ship behind their own switch, which is off.

The two places a lender side's money rests (held while the loan is open, and the
final claim) are now written by one library only, `LibLenderSide`, whose booking
host is the new `LenderSideFacet`; a new pre-deploy check (step 1d5) reads the
compiler's AST and refuses a write to either anywhere else. The old
`LibHeldForLender` is gone. To keep room under the contract size limit, the
listing and the full repayment now reach consolidation through
`ConsolidationFacet`, and the held-extra payout to the borrower runs on
`EncumbranceMutateFacet`, instead of each facet carrying its own copy.

Three new facets: `LenderCashOutFacet`, `LenderAdvanceFacet` and
`LenderSideFacet`. They reach a chain by fresh deploy. Design:
`docs/DesignsAndPlans/LenderCashOutDesign.md`. Advances #3760.

> A position sells whole: the part sale (#3674) was withdrawn on 2026-11-29, and "Sell now" refuses any other amount by name. The sale to an Auto-lend slot at a price arrives with #3667 Part B in the same batch. Renewal with another lender (#3763) is not built, so only the extension lock applies.

Bringing this work onto the batch put three facets over the contract size limit, so three pieces moved to a facet with room, each beside the code it belongs with and under its old name: the share-out of a fallback retry's proceeds now runs on the fallback host next to the retry itself, the two slot-route previews (the takeover and the sale to a buying slot) sit on the cash-out door next to its own preview, and the extension's lend-until read sits on the extension settings facet next to the other extension sizing read. Nothing they do changed.

When a loan with an open advance ends in kind without a fallback, the price for the split is read once, the way every close-out reads it: a distrusted price refuses the step, and a step sent with too little gas for the read is refused by name (`PriceReadOutOfGas`). Only a price that is genuinely unavailable lets the advance take the whole slice, and that answer is then final. If the loan's final claim is later written lower than was booked, the advance's added shortfall is stated by its own event, `AdvanceShortfallRaised`, and the interest that did not arrive no longer counts as paid. A holder's own repayment while the slot owner is flagged comes from free balance and leaves the reservation for the holder's claim as it was. Where money set aside for an advance waits for a flagged slot owner, the position, sale and advance reads say so (`AdvancePayeeFlagged`): that lock has no end date until the flag clears.

The position read (`positionWorth`) now says what a recorded claim is in, not only how much: `claimableNow` carries the asset, its type, the token id, the amount and the quantity. After an in-kind end the claim is in the collateral, and after a repayment or a retry that sold it is in the lending asset; the read used to give a bare number for both.
