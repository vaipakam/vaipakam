## A live check that a network runs Auto-lend end to end (#4858)

A network now counts as ready for Auto-lend automation only after one full
lifecycle has run on it: the keeper matches a borrow request to a lender's
slot, a partial repayment's money goes back into the slot, the full
repayment is rolled back, and a second request is matched from that rolled
money with nothing new added by the lender.

The new committed drive, `apps/app/e2e/live/live-autolend-lifecycle.mjs`,
plays the lender and the borrower with the test wallets and watches the
keeper do its steps. It never sends a keeper step itself and never accepts
the Terms or gives a risk consent for a wallet. Before it moves anything it
checks the keeper's published steps, each wallet's Terms and risk level, the
slot's loan-to-value against the pair's collateral floor, and that the second
request can only be filled from the rolled money. It then judges the run from
the chain's own events and writes an evidence file. Without `--run` it only
plans and states the money it would move.

The Arbitrum Sepolia run of 2026-12-21 (loans 10 and 11) is the reference.
The fresh-deploy guide lists the run per network (PR #4860).
