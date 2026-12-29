## Auto-pause watcher: collateral sold to a buyer is set beside the buyer's payment (keeper)

Three steps sell a loan's collateral to the person who calls them: the discounted liquidation, the last sale and the grace-period NFT sale. In each the buyer's whole payment arrives first and the collateral leaves after it, and the chain records both.

The auto-pause watcher now reads both records and sets them beside each other, per loan and transaction. It logs one line for each collateral asset: what went to buyers, and what was received for it. When collateral left with no payment before it, the operators are alerted at once with the loan, the amount, the receiver and the transaction.

The check alerts only. It never pauses the platform. It remembers the last block it read, and blocks it could not read are reported and read again, never skipped. It works on networks whose contracts record the buyer's payment, which starts with the coming contract release.
