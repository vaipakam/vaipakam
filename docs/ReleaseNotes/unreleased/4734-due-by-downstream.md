## Indexer, agent and app fixes — "Due by" requests reach the off-chain surfaces (#4734)

A borrower request may now name the date it must be repaid by in place of a term. The protocol keeps the term as of creation or the latest fill on the offer, and a fill binds the whole days left to the date at that fill. Every off-chain surface that builds, signs, stores or accepts an offer now carries the new date field.

The signed-offer wire format gains the date as its last field (52 fields). The indexer's signed-offer intake applies the book's date rules before storing an order, so an order no fill could take is refused by name: a date beside a term, a date on anything but a borrower's request, less than one whole day left, or an order with no end or ending later than one day before the date.

The indexer stores each offer's date (migration 0163, unknown until read, never assumed to be "no date") and serves it on the offer routes. The connected app and alpha05 read the date and show, price, review and sign the term a fill would bind now, never the stored figure; a signature made just before the next whole day passes and filled after it is refused and the reader signs again. alpha05 names the new standing-intent refusal for a request less than a day from its date.

Neither app posts a dated request yet; every offer either app creates carries no date. The new loan event that states a loan's term came from a date is decoded but not yet stored, since the loan's term already arrives with the opening events.

> Caveat: the typed ABI modules in alpha05 were generated from a local stand-in of the export; they are regenerated from the real export when the contract change lands.

The market summaries are now refreshed one pair at a time, every tenor of it, by the sweep and by every off-chain step on a signed order. A request due by a date moves to a shorter tenor as each day passes, so a refresh that cleared only the tenor it could name left an old row standing when a sweep ran late across several days. Signed orders stored in the shape before this release (which the book can no longer read) are removed, with the summaries that counted them; the next sweep recomputes them from the book. The due-by rule now takes the screen's clock with fractions of a second and rounds it down once, where it used to fail. After a private order is scheduled on the book or taken off it, the maker's controls come back beside the result.
