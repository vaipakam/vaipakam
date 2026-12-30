## Indexer: the figures of a loan that is still open

The indexer now has one list of the steps that change the size of an open
loan: a part repayment, a part repayment from collateral, a partial
liquidation, a periodic interest sale, a partial withdrawal of collateral, and
collateral that moves between vaults. After each of them it reads the loan's
own record at that block and stores the principal, the collateral, the start
and the term from there. No step works its figures out from an event, so
a rental keeps its daily rent when some of its days are paid.
Where the node keeps no state for that block, the loan's newest record is taken.

Rows stored before this are read again once. That starts an hour after the
new version first runs, takes a few loans at a time, and then never runs again.

In the statement of a wallet, a part repayment belongs to the wallet that paid
it, for the principal and for the interest. In an internal match, the
borrower's debt goes down by what the match paid the lender; the matcher's
share is not part of it.

The lending volume in the public figures counts what each loan opened with.
What is still owed today plays no part in it. A loan whose opening figure
the chain has not confirmed is counted in a field of its own and is in no sum.
The figures over time follow the same rule, use the rate the loan opened with,
and leave out the bookkeeping entry of a lender's sale.
