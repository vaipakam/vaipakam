## Basket loans: the index, statements and activity read the sale events (#4537 part E) (PR #4944)

The indexer now handles the basket form of the periodic interest sale. When a basket-backed loan's interest is paid by selling some of its collateral, the loan's last settled period moves forward the same way it does for a single-collateral loan, and the loan stays open.

A borrower's statement now states the debt a basket sale paid as what reached the lender plus the treasury's share of the interest, matching the sale's own event. The periodic checkpoint itself adds no row: the sale's figures come from the leg sale and sale settlement events, and the interest from the one interest booking, all in the same transaction.

The activity feeds name the position holder of a basket sale as a party, and treat the vault a leg was sold from as a contract, not a person. The connected app and alpha05 have words for the basket events they did not name before (the periodic sale, the basket recorded at opening, its risk levels, and a lender's basket Auto-lend slot being set or cancelled).

No funds move differently; this change only reads and states what the contracts already emit.
