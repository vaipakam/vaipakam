## alpha05 — Says when a listing or an order can no longer complete (#4245)

A loan-sale listing, an offset offer or a refinance request is tied to a
loan position. When that position moves to another wallet after the offer
was posted (or its loan closes, or a newer refinance request replaces it),
the offer can never complete. It stays on the book, holding what it
locked, until it is cancelled, and from then on the protocol lets anyone
cancel it; what it holds always goes back to its holder. alpha05 now reads
the protocol's own answer for this and says it, instead of relying only on
the index's word.

On an open offer's page, and against the row in Your offers, such an offer
now says it can no longer complete. Its creator is told to cancel it to
close it out. Any other wallet is told that anyone may cancel it now and
that nothing comes to whoever cancels, and gets the cancel itself, through
the same reviewed and measured flow. Taking an offer now refuses on the
protocol's word as well; where the protocol answers that the offer is
still live, an index that thinks the position moved no longer blocks it.

A swap-to-repay order works the same way: once the borrower position moves
after the order was placed, the order can never fill. Repaying, repaying
in part, adding collateral and taking collateral back already waited for a
pending order; they now say when the order is one that can no longer fill,
and that anyone may clear it, which this app does not offer yet. Where the
chain gives no answer, an offer's page, Your offers and these screens say
that the answer could not be read, never that the offer or order is live.

alpha05 has no collateral listing or batch sale surface, so there is
nothing to mark there.
