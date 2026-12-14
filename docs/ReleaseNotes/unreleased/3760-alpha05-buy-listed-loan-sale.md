## alpha05 — buy a listed loan from its offer page (PR #4440)

A lender who lists a running loan for sale creates an offer that another
lender takes. alpha05 used to send a buyer elsewhere for that kind of offer.
It now lets the buyer take it on the offer's own page, through the same
reviewed accept flow every other offer uses.

Before anything is signed, the page states the loan for sale from the chain's
own reads: the borrower, the principal outstanding, what the borrower owes now,
the collateral held, the health factor and loan-to-value, the due date and
grace end, interest owed to earlier holders that is paid to them first, the
seller's own unpaid interest (which becomes their claim at the sale and keeps
growing until the fill), funds
held for the lender that move with the position, and an open advance with what
it is owed. Where a figure cannot be read, it says so.

The review adds the sale's own lines: the buyer pays the principal and no
initiation fee, the listing's rate against the loan's, and the most the seller
can be asked to top up for a higher rate, from the listing's recorded floor (or
that no limit is recorded). It states every term the signature binds: the
loan's own term, how interest is charged, the schedule, partial repayment and
the listing and parallel-sale terms. The signature binds the running loan's
principal, term and collateral as reviewed, which is what the protocol checks
for a sale. The position bought is named by its loan, because the sale mints
the buyer a new position token. The route is re-checked before signing, and a loan
that changed or stopped running in between holds the review. The receipt
states what the transaction measured: the position now held and what was paid.

The review also states the interest the loan pays from now to its due date
and the treasury's share of it at the rate fixed when the loan opened, and
its "what happens if" section tests a price fall against the loan's own
liquidation ratio.

The page states the facts and does not recommend buying.
