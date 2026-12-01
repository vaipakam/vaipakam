## Contracts — interest a fallback match pays is charged once (PR #4096)

A loan waiting in the fallback state can take a part internal match. That
leg pays the lender side the interest frozen when the loan entered the
fallback, then principal. The leg is paid on the fallback record's basis,
outside the ordinary interest booking, so the loan's own interest clock
still counted that interest as unpaid. A borrower who then cured the loan,
by repaying it in full or by adding collateral and repaying later, was
charged that interest a second time, and the lender side could collect both.

Now the leg records the interest it paid as settled on the loan's clock,
once. When the leg also cleared principal, the clock closes the period at
the interest the old principal earned and starts a new one on the principal
left. The interest the loan earned while it waited in the fallback, which
the frozen figure does not cover, stays owed: the new period starts far
enough back to carry it, rounded up by less than one second of interest,
so the lender side is never short.

A new event, FallbackMatchInterestSettled, states for each such leg the
interest it settled, the waiting-period interest carried, any part that
could not be carried, and the new period's start. A part can be lost only
when the principal left is too small to carry it.

Advances #4096.

> Caveat: the leg's interest reaches the lender side without the treasury's cut, on the fallback record's basis. If the loan is then cured, the treasury's fallback share is dropped with the record, so the treasury takes no cut on that interest.
