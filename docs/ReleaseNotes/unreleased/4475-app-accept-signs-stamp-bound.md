## Indexer, agent and app — the app signs the borrower's bound on the opening stamp (PR #<n>)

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

A lender accepting a borrower's offer binds nothing here, because the
borrower's own offer carries their bound. NFT collateral, collateral the
review shows as not liquid, and rentals record neither figure, so they sign
"no bound" (0 and 10000) as before.

Advances #4475.

> Caveat: a borrower offer posted from the app, signed or on chain, still carries "no bound"; filling that bound from the preview is separate follow-up work.
