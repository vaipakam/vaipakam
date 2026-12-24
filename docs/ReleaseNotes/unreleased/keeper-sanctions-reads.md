## Keeper: each reward step asks the sanctions question its contract step decides on (PR #5112)

The keeper's reward staging step leaves a claim payout to the sanctions-hold
step whenever the contract would hold that payout: the claimant is flagged, or
the platform's list cannot be read and the claimant carries a confirmed flag.
It asks with the same contract read the payout itself decides on.

The sanctions-hold step records an observation of a wallet only while the
platform's own list answers for that wallet, using the three-way read the
observation is recorded from. No other keeper step changes.
