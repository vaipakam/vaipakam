## alpha05 — grace ends an outage can move (PR #4512)

Since #3410 the loan clock moves a loan's grace end past an L2 sequencer outage and its recovery hour, and alpha05 already reads every loan's due date and grace end from that clock. This change closes the places that still stated a grace period without saying so, or worked one out from the clock's dates.

The review of a loan bought by sale stated the loan's grace period as the grace end less the due date. After an outage move that difference is longer than the loan's grace period, so the review now reads the period for the loan's own term from the configuration, the same figure the clock adds to the due date.

The late-repayment lines of "What happens if" now say that a pause or a network outage can move the end of the grace period later, as the grace row on every review already did.

The grace for a missed interest period is moved by a pause but not by an outage on chain, so its review line now names only the pause instead of borrowing the loan's wording.

Advances #3525. The connected app, the shared loan clock helpers, the keeper and the indexer parts of the issue belong to their own areas.

> Caveat: by design ruling, a missed period's grace end also moves past a network outage's recovery time. The contract change that does this is built separately; until it reaches a network, that end moves only for a pause there.
