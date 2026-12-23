## Indexer, agent and app — the app signs and posts the borrower's bound on the opening stamp (PR #4944)

A loan on liquid collateral records its liquidation line and liquidation
discount when it opens and keeps them for its whole life. Since #4475 a
borrower's accept carries a bound on those two figures, but the app signed
"no bound" for now.

The accept review now shows a borrower accepting a lender's offer, on the
direct accept and on a signed-offer fill, the liquidation line and the
discount the loan would record if it opened now, read from the Diamond's
`getOpeningStamp`, with a plain note that both stay fixed for the loan's life
and that the loan does not open if either moves the other way first. The
signature binds exactly those figures as the bound: this line or higher, this
discount or lower. A closed discounted route is shown as no discount and
signed as a zero ceiling.

Before the wallet is asked to sign, the signer reads the figures again and
refuses when they have moved against the borrower since the review, when the
review did not show figures the signature would bind, or when the read
fails, so the review is shown again rather than signing a bound the loan
cannot meet or one the borrower never saw. New figures withdraw a consent
given against the old ones.

A borrower posting an offer from the app now carries the same bound: the
guided borrow form, the desk order ticket (on chain and as a signed order)
and a refinance request, on its own page and in a batch, show the figures the
new loan would record and post them as the bound, re-read just before the
post with the same refusals. A refinance request states the figures in its
notes. A lender's offer binds nothing, because the borrower who accepts it
signs their own bound. NFT collateral, collateral that reads as not liquid,
and rentals record neither figure, so they carry "no bound" (0 and 10000) as
before.

Advances #4475.
