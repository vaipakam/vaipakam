## Internal matching happens in one place, for the loans its caller names

Two or three loans that owe what the others hold can settle against each other.
That now happens only in the call that names them. A liquidation, an overdue
close-out or a claim always takes the loan's own route. The band past the
liquidation line in which only a match could close a loan is gone, and so are
the on-chain list of open loans by pair and the search over it. Matcher bots
find pairs off chain and try the match before the normal route.

A named loan may be matched when it is unhealthy, when it is in the fallback
state, or when it is past its grace period, by the same clock as the overdue
close-out. An overdue loan is matched only if it was opened with a market on
both sides, because otherwise its parties agreed to settle in the collateral
itself, and only at two trusted prices. An open limit-order repayment on it is
cancelled as overdue.

A match that leaves a loan open follows the same rule for the loan's record of
failed sales as every other step: the record ends when the loan is well again
and is not overdue.

The money flow of a match is unchanged: each borrower's vault pays the other
loan's lender side, with the late fee, the treasury's share of interest and the
matcher's fee as before, and one event for each movement.

The setter of the matcher's fee takes that fee alone, and the settings view
returns three values: whether matching is on, the fee and whether it was set.
Matching stays off on every network.
