## Thread — The indexer records which vault holds what for a rate auction (#4987)

A rate auction keeps the borrower's collateral and each bidder's money in their own vaults, under a hold. The indexer now keeps one row for each hold: the auction, the bid (or none, for the collateral), whose vault it is in and which asset it is.

The keeper's vault checks need this list to know which assets to look at in which vault. The row says only where to look. It never states an amount, and it stays after the hold is released, so whoever uses it reads what is held now from the chain.

The rows come from the one event the contracts send whenever a hold opens or grows, so a later top-up of the same hold changes nothing. The table is rebuilt from the chain with the indexer's other tables after a chain reorganisation, a new deployment or a restore, and the backup does not carry it.

The database change only adds a table. No network has rate auctions yet, so there is no history to fill in. Reading the table from the keeper is a later change.

Closes #4987.
