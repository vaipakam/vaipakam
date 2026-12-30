## Indexer: an open loan's figures name the block they are of

What is still owed on a loan, its collateral, its rate and its dates are now
stored with the block they were read at. A figure is replaced only by one of
the same block or a later one, in whatever order the indexer reads them.

These figures come only from blocks the network has settled. When a node no
longer keeps the state of an event's own block, the loan is read at the settled
block the indexer is working to. If that can't be read either, the indexer
stops there and tries again. A new offer is read at the settled block too.

The database gets one new column. Rows without it take the next figure read.
