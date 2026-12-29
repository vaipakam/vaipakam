## Thread — One rule for how a late loan is closed

When a loan has to be closed by somebody else and every venue refuses to buy its collateral, the platform first writes the failed sale down. Only after a waiting time may the loan be settled in kind, which means the lender takes collateral instead of money. Until now each program decided by itself what to do with such a loan.

The decision now lives in one shared function. It reports whether a call would be a sale, a settlement in kind, only a record of the failure, or nothing yet, and says why. A settlement in kind is allowed only when the chain's own opening time has come, the call still tries a sale first, every venue the platform lists gave an answer, a trial run of exactly that call ends that way, and nobody has bought the lender's position. Anything that can't be read counts as "wait".

The keeper's two programs for late loans both ask this function. The one for unhealthy loans still settles in kind when all of that holds, and now waits where a venue was silent. The one for loans past their grace period can do it too, behind a new switch, `GRACE_SETTLE_IN_KIND_ENABLED`, which ships off. While it is off such a loan is skipped and the log says why. The switch is no guarantee: a sale that fails on its way to the chain can still end in kind.

A sale of only a part of the collateral never opens a settlement in kind, so when no venue would buy the part, nothing is sent and the next run asks again.

Funds move exactly as before. The contracts are not changed, and they check the opening time again when a call arrives.

> Caveat: the two apps still decide by their own rule and will move to the shared function separately.
