## Repay all parts of a borrowing in one step (alpha05)

A borrower whose borrowing has two or more running parts can now repay all of them in one transaction from the position page of any part. The review reads every part at the same block and shows, for each part, what is owed now and the most it can cost by one shared moment, which never falls past the earliest grace end among the parts. It also shows the total, the collateral that comes back, what each lender receives, the wallet balance and the exact approval the step needs.

Before anything is signed, the app runs the whole batch as a dry run. When the approval does not exist yet, the dry run states the allowance it would have, so a part that would refuse is named up front. The repayment itself is one all-or-none batch: if any part refuses on chain, nothing is repaid. Any approval left unused is put back afterwards.

Only the borrowing's owner sees the step, and it pays from the wallet only. Paying from the vault, and paying on behalf of someone else, are not offered here yet.
