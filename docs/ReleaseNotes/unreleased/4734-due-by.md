## Auto-lend — a borrowing request can name the date it is due by (PR #<n>)

A borrower request for a token can now name the date its loans must be repaid by, in place of a term in days. Each loan that opens from it runs for the whole days left to that date at the moment it fills, rounded down. A borrowing filled in several parts over several days is therefore due on or before one date, and lenders with longer terms that accept a shorter loan (interest by time, or "this term or shorter") can fill it. The loan clock itself does not change: each loan still has a whole-day term, a due date and the usual grace period.

There is one rule for the term at a fill, used by every route that fills a stored request: the direct accept, the match, the Auto-lend slot fill, the basket fills and every preview. A signed acceptance must name the term at the fill, so a taker never agrees to more days than the loan will run. Cadence checks and the price-move guard read the same term.

A request with a date may not also name a term, must close to fills at least one whole day before the date, and is refused once less than one whole day is left. In this first version a date is refused on lender offers, NFT requests, requests that move an existing loan to new terms, and offers that take over an existing loan. The offer still shows a term in days: the days left when it was posted.

When a loan opens from such a request, a new event states the loan, the request, the date and the term the fill gave it, so the books show why the loan runs for the days it does. No funds move differently.

Closes #4734.

> Caveat: signed lender offers and the signed basket offer are not yet able to carry a date; that change to their signed types follows in this PR's last part.
