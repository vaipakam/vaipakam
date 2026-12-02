## Lender offers: how long they took to fill, per pair (PR #4148)

A lender posting an offer now sees what happened to lender offers on the same pair over the last 30 and 90 days: how long the filled ones took (the median and the middle half), beside how many were posted, filled, cancelled, expired or are still open, and how many different wallets posted them. The counts sit next to the times on purpose: the times describe only the offers that filled, so a pair where most offers never fill would otherwise read as fast. It is past facts only, and the panel says so; it never states an expected time, a forecast or a ranking.

The index computes the figure once an hour per network from both books, the on-chain offers and the signed offers, and keeps one row per pair and window per day. An offer made at the moment it filled (a signed offer's on-chain copy, a standing-instruction, instant-market or collection slice) never waited on the book, so it is left out; a signed original is counted from the signed book instead. An offer whose first fill was taken by the wallet that posted it is left out and counted on its own line, so one wallet cannot set the figure. Sale, offset and refinance offers and non-ERC-20 legs are not lending offers waiting for a borrower and are not counted. Times are read by nearest rank, so every time shown is one an offer actually took.

Below 10 counted offers a window says there is not enough activity and shows only the counts. A network whose index is more than 30 minutes behind, or whose figure is more than three hours old, says the index is behind and shows no figure. A pair the pass has not written says so. The read's answer has one shared shape, checked by one parser in the shared library, and the app states an answer that parser refuses as unreadable rather than showing a number.

This is part 1 of #4145. The share of Auto-lend money lent per lending asset, and the lender's own share of money lent in the statement, follow as parts 2a and 2b.

Advances #4145.

> Caveat: the signed book records a cancellation when the index sees it, not at the block's time, so a cancelled signed offer's time can be late by the index's own lag.
> Caveat: a pass that would read more rows than its caps writes nothing that run and logs it, so a very busy network shows the last figure written, and says the index is behind once that figure is three hours old, until the caps are raised.
