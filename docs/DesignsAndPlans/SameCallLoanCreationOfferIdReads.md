# Same-call loan creation: every read of a loan's offer id (#3851 stage 0)

Security's condition 12(5) on the same-call design
(`SameCallLoanCreationDesign.md`) asks for the list, made in stage 0, of every
place that reads a loan's offer id, the offer-to-loan map or an offer reached
from a loan, and what each does once a loan carries offer id zero. The list
was taken from `main` at `ea28f37228f` by searching the contracts for
`loan.offerId` (and its aliases), `offerIdToLoanId`, `es.offerIds` (the position
token's offer field) and `s.offers[...]` indexed by an id taken from a loan or
a token. It covers the contracts and names the indexer files that read the
field. The indexer files themselves are for the indexer thread to check.

## Which loans carry offer id zero

A loan records the offer that loan creation accepted. That is
`acceptOfferInternal`'s offer, and in a match it is the borrower's offer
(`LibOfferMatchExecute` accepts the borrower offer under the match
override). So after stage 2:

- **Instant borrow from a slot:** both sides are built in the call, so the
  loan's offer id is zero.
- **The keeper's slot match against a borrower offer on the book:** the
  borrower's offer is stored and stays. The loan keeps that offer's id, and
  the map entry for it is still written. Only the lender side (today's lender
  slice) disappears: `matchLenderAuthOfferId` and the lender offer's token,
  book entry and events.

This is narrower than design section 5's "the loan record's offer id is
zero for a same-call loan". It is recorded here as a finding for the design
owner. Keeping the borrower offer's id is what lets a refinance request, an
NFT parallel-sale listing or any other stored-offer link still find its loan.

**Never write 0 into the map.** `LoanFacet.initiateLoan` writes
`offerIdToLoanId[offerId] = loanId` (LoanFacet.sol:367). Stage 2 must skip that
write when the offer id is zero. Offer ids start at 1 (`++s.nextOfferId`), so
the 0 entry has no meaning and must stay empty.

## The reads

| Where | What it reads | With offer id zero | Action |
| --- | --- | --- | --- |
| `LoanFacet.initiateLoan` and `_finalizeLoanCreation` (LoanFacet.sol:243, 625–942) | `s.offers[offerId]` throughout creation: terms, the price guard, the sale-vehicle links, the offer token, the rental prepay | The creation path itself | Stage 1 moves these onto the carried value; no storage read of offer 0 remains |
| `LoanFacet.sol:367` | writes `offerIdToLoanId[offerId]` | Would write the 0 entry | Stage 2 skips it for zero (above) |
| `RefinanceFacet._refinanceLoanLogic` (RefinanceFacet.sol:413) | `offerIdToLoanId[borrowerOfferId]` | Only reached for a stored refinance request, which is the borrower offer and keeps its id | None. A test in stage 2 covers a slot-matched refinance request |
| `EarlyWithdrawalSettleFacet` (line 166) | `offerIdToLoanId[saleOfferId]` | A loan-sale offer is a stored listing, never a slice | None |
| `PrepayListingFacet` (lines 501, 851) and `OfferParallelSaleFacet` (lines 324, 361, 478) | `offerIdToLoanId[offerId]` for an NFT borrower offer with a parallel-sale listing | Collateral listings are on stored borrower offers; the instant market lends ERC-20 against blue-chip ERC-20 only | None. Stage 2 keeps the map write for stored borrower offers |
| `LibPrepayCleanup.sol:95`, `LibConsolidation.sol:265`, `NFTPrepayListingFacet.sol:476, 708` | `offerPrepayListingOrderHash[uint96(loan.offerId)]` | Reads the 0 row, which no writer can fill: the only writer (`OfferParallelSaleFacet.sol:767`) is keyed by a live stored offer | Safe. The stage 2 tests assert the 0 row stays empty after a same-call fill |
| `LibLoan.sol:78, 298` (lender and borrower position migration) | passes `loan.offerId` to `mintNFT` for the incoming holder's token | The new token records offer 0 | Metadata only; see the summary row below |
| `VaipakamNFTFacet.mintNFT` (line 371) | stores the token's offer id | 0 for a same-call loan's tokens | Metadata only |
| `MetricsFacet.getNFTPositionSummary` (lines 1772–1779) | `s.offers[token's offerId].createdAt` | `createdAt` reads 0 for a same-call loan's token, so the position card and `tokenURI` would show no creation time | **Fix in stage 2:** take the time from the loan's start when the offer id is zero, and test it |
| `LibMetricsTypes.sol:239` (loan summary views) | returns `loan.offerId` | Returns 0 | Apps must treat 0 as "opened in one call, see the source fields". App note for stage 2 |
| `StandingOfferCheckFacet.sol:148–149` | `offers[c.offerId]` for a check the caller set | Already treats 0 as "not checked" | None |
| `InstantMarketFacet.sol:565`, `InstantFillFacet.sol:123, 264` | the request's lender-offer source id | A source naming a stored lender offer keeps it; a slot source has none | None |
| `OfferAcceptFeeFacet.sol:307–363` | the fill's offer id in the integrator, matcher and referral events | 0 for an instant borrow | Event readers read the loan id; the field is informational. The stage 2 tests pin it |

Claims (`ClaimFacet`, `ClaimViewFacet`), the position-token transfer checks
(`checkPositionTransfer`) and the protected-account screens on an open loan
read nothing through the offer id; they key on the loan and its tokens.
The self-trade checks and the protected-account screens at creation are part
of the creation path (first row) and move onto the value in stage 1.

## Indexer and apps (for their threads)

These files read `offerId` from loan events or join loans to offers. Each
must handle a loan whose offer id is zero:

- `apps/indexer/src/chainIndexer.ts` (the `LoanInitiated` handler)
- `apps/indexer/src/activityValue.ts`, `loanRoutes.ts`, `offerRoutes.ts`
- `apps/indexer/src/statement/lenderShare.ts`, `lenderShareRoute.ts`
- `apps/indexer/src/lenderWaitRoutes.ts` (the #4145 offer-token and
  principal-at-match rows)

Collection fills and signed offers are stage 3 and are listed again then.
