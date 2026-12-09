## Cash-out — read the party a frozen payout was recorded for (#3340)

`getFrozenClaimant(loanId, lenderSide)` on the claim-reads facet returns the party a loan side's frozen payout was recorded for, or zero when none. That side's claim is released only once the recorded party reads clean, whoever holds the position by then, so an app can now say ahead of a claim that a position a clean wallet bought is frozen for an earlier holder, and name that holder.

Closes #3340
