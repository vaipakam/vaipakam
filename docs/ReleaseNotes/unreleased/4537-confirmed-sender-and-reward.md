## Thread — A wallet confirmed on the sanctions list stays refused when the list can't be read (PR #<n>)

Anyone may liquidate an unhealthy loan or settle an overdue interest period, and is paid a reward for it. A wallet on the sanctions list was already refused. When the list itself could not be read, though, these steps let everyone through, including a wallet already confirmed as listed. They now remember that confirmation, as the default and the exit runs do.

This covers every liquidation (whole, partial, split, discounted, internal match and basket), the periodic settlement of a single-collateral loan and of a basket, and listing an NFT at its floor price during a loan's grace period.

The same rule now decides who is paid. A keeper, a matcher, an integrator or its payout account, or an inviter confirmed as listed is paid nothing while the list can't be read. The step still completes and the loan still opens: the unpaid share stays where it already goes for a listed wallet.

The lending balance withdrawal uses the same screen as every other withdrawal.

Nobody else is affected. A wallet never confirmed as listed can still run every one of these steps while the list is down, so an outage never leaves a loan stuck. A listed lender or borrower never holds back somebody else's call. With no list set, an old confirmation refuses nobody.

A pre-deploy check now tells the two rules apart, so a step anyone may send, or a reward, can't be built on the rule that forgets.

Advances #4537.
