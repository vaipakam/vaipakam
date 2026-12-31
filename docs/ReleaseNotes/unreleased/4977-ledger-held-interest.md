## The interest ledger says what is already paid (PR #5309)

The public read of a loan's interest ledger now also states how much of what the lender position earned has already been paid by the borrower and waits in the money held for that position: once before the platform's fee, and once as it is held. Both are zero when nothing waits, and after the loan has closed.

A screen for selling a lender position can now show two figures apart: what the seller is paid at once when the sale completes, and what stays as the seller's claim on the loan, paid from later payments.

The sale itself and the read use one rule, so they cannot disagree. No money moves differently.

Advances #4977
