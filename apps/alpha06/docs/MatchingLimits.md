# Matching limits in a token market

## One order can serve several counterparties

For a standard public ERC-20 order, ask the lender for a minimum APR and the
borrower for a maximum APR. Show the full signed range while editing and at
review. Keep a single pool of orders. An APR grouping or a date filter only
changes discovery. Neither creates separate liquidity.

| Input | Contract behavior | Alpha06 |
| --- | --- | --- |
| Gross APR | Ordered bounds from 0 to 10,000 basis points. Equal endpoints give an exact rate. | A positive input through 100% opens the other end to 100% for lenders or zero for borrowers. |
| Principal | Positive minimum through maximum. All-or-nothing requires equality. Remaining amounts and fill policy constrain the match. | For partial fills, suggest the larger of the protocol minimum and a quarter of the amount rounded up. Allow an explicit minimum. |
| Collateral | The lender sets one positive requirement for the full amount. Matching prorates it. Borrowers can commit a range, subject to the posted budget and risk checks. | For partial requests, scale the lower pledge to the minimum fill and round up. Keep the full pledge as the ceiling. |
| Time | A shorter pro-rata request can match a longer lender term. Shorter full-term loans require lender consent. | Preserve the one-time UTC cutoff until #5293 is deployed and verified. Auto-lend has separate duration and end limits. |

For two compatible orders, take the higher floor and lower ceiling after
applying any linked bounds. Disjoint intervals cannot match. The midpoint
rounds down in basis points. A lender at 5% and a borrower at 8.01% therefore
match at 6.50%. Direct acceptance of an ordinary unlinked order uses its stated
rate. A matched loan has a fixed rate. Compatible APRs alone do not guarantee
funding. Interest model, repayment options, cadence and eligibility also matter.

## Keep lender consent visible

For a loan worth 100, 50% LTV requires collateral worth 200. At 80% it takes
only 125. These are illustrative values. Maximizing LTV can admit more orders
while reducing protection against price changes. Keep both the lender's limit
and the protocol's live opening cap visible. With prices available, keep the
loan fixed and let the existing slider calculate collateral. Preserve manual
entry and recheck before signing. Auto-lend enforces a lender ceiling at fill.
An ordinary offer commits token quantities, so its implied LTV can change.

For future discovery, show which constraint blocks a candidate based on a
fresh protocol preview, including the actual fill size and risk floor. Keep
changes to limits explicit. Never raise exposure in response to a failed match.

## Sources

- contracts/src/libraries/LibOfferShape.sol, assertAmount, assertRate and assertCollateral
- contracts/src/facets/RateLinkFacet.sol, matchRate
- contracts/src/libraries/LibOfferMatch.sol, _previewMatchCore, _durationsAgree, _lifecycleTermsAgree and _buildIntentSlice
- apps/alpha06/src/orderBook.ts, Trade.tsx, DraftRisk.tsx and Auto.tsx

## Selecting a lender limit

Use three shortcuts at 50%, 75% and 90% of the quoted opening cap, rounded down
to a basis point. Display the actual LTV for each shortcut. Collapse duplicates
and omit zero. These are evenly presented editing choices with no default
selection for one-time offers. Keep the loan fixed. Convert its quoted debt
value up, apply both the chosen ratio and opening health floor, then round
collateral up to token units. The quote is local to this form. Manual edits and
price refreshes end recalculation. No subsequent fill retargets the signed
collateral amount. Auto-lend stores a maximum LTV per loan instead.

Use the same indexed, time-based comparison as funding by term. Count the
first incompatible condition only. An overlap can still fail on collateral,
prices, lifecycle terms or eligibility. Never infer the borrower's entire
collateral budget from the indexed minimum pledge.
