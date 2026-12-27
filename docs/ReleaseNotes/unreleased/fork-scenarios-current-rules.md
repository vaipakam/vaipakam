## Thread — The fork scenario checks state the current rules (PR #5226)

The fork scenario driver walks eleven flows (lifecycle and fees, forced close,
early exit, gates, collateral and refinance, offset and handover, lender exit,
periodic interest, rental, swap-to-repay) against a local copy of a deployed
testnet. The contracts had moved on since it was written, so on the present
testnet deployment it stopped early or reported failures that were only its
own old expectations. It now states today's rules, and each is checked, not
skipped.

The checks that changed: a payout lands in the holder's own vault, and a claim
moves no token but frees exactly that side's share; a finished or replaced
position token is kept, retired and reading "Loan Closed", never burned; a
sale's unpaid interest stays the seller's, as a recorded claim; an exit by
offset is refused once the position has moved since the route was opened; a
handover needs an offer posted for that loan and signed; and the waiting times
after a position step are waited out and also probed.

The amounts of collateral and principal were made to fit the exposure limits
of the deployment. Where the deployment's threshold for a finer payment
schedule would need more than those limits allow, the driver lowers it on the
local copy only.

This is a tool change. No contract, app or service behaves differently.
