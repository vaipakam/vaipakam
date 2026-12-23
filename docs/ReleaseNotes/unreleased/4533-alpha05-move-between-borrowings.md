## alpha05 — move value between your own borrowings (PR #TBD)

A wallet with two borrowings on one network can use spare collateral from one for
the other. Positions links to a short guided form: the loan that gives, the loan
that receives, and the amount. Nothing is filled in for the reader.

Where both loans use the same collateral token, the amount is added to the second
loan. Where they differ, it is sold through the platform's swap routes and repays
the second loan, in part or in full. The owner types how far below the platform's
price the sale may go, and the platform's own limit still holds. If the price rises
during the review, the least the sale may bring rises with it, and the screen says
the figures were read again. Both parts go in
one transaction, so either both happen or nothing moves.

The review shows both loans before and after, each with its own loan-to-value bar.
It says that the first loan moves closer to liquidation, and that a sale can be
seen by others before it lands.

A protected account cannot spend collateral it just took back until its own delay
has passed. The screen says so and names the two steps. It also names the step to
take where the first loan's collateral is the token the second loan owes.

Advances #4533. Moving an unused payment reserve comes with a later change.
