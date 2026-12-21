## Basket swap-to-repay in the indexer, statements and activity (#4537 C3b)

A basket loan's holder can now repay it by selling its collateral legs, in full or in part. The full form closes the loan without the ordinary repaid event, so the indexer now marks the loan repaid from the new basket repayment event and clears its side tables; the partial form leaves the loan open, and the indexer reads its new principal and start time from the chain at that block, the same way it does for a basket reduce.

The notification inbox tells both parties when the full form closes the loan, and tells the lender about a partial one. The statement states the whole division of the sale: the principal repaid, the interest paid (late fee included) with the treasury's share as its fee, and any extra held in the borrower's vault. The holder who ran it is a party of the activity row, and both apps label it.
