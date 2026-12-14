## alpha05 — a party can run an overdue loan step themselves (PR #4448)

Advances #4428

Some steps on a loan are open to anyone, and the platform's automatic runner
sends them: defaulting a loan after its grace period, settling an interest
period past its grace, and finishing a fallback in kind after its dated end.
The runner can be late or stopped, and until now a party to the loan had no
way to see that or to act.

alpha05's loan page now offers such a step to the lender and the borrower
once it is overdue: due, by the protocol's own verdict, for longer than the
runner's interval plus fifteen minutes, counted on the chain's clock. The
card says the step is open to anyone and opens a review built from the
protocol's own dry run: how the step would end (a sale, the period closed
with nothing to sell, or every sale route failing), the most collateral it
sells, that the reader's wallet pays the network fee, and what the step pays
its caller, taken from the sale ahead of the lender. A default whose dry run
would leave the loan in fallback, or whose ending the node did not show, is
not sent from here, and an unread or refused dry run offers no send and says
why. The fallback card says when the in-kind finish is overdue.

When no sale route is found, the review says why: the venues declined, a
venue did not answer, or this app's deployment cannot ask them at all, which
says nothing about the market. A settlement is tied to the period reviewed:
if someone else settles it first, the review stops and asks for a fresh one,
and the outcome says if a later period was settled instead. The outcome
reports every ending a default can have once it lands (defaulted, settled by
an internal match, a failed sale recorded with the loan left open, or the
fallback state), never "nothing changed". An NFT rental's default is not sent
from here.

Part 2 (the standing-instruction and exit runs) follows. Every keeper step in
the permissionless ledger is placed by a unit test as offered, offered later,
or not offered with its reason.
