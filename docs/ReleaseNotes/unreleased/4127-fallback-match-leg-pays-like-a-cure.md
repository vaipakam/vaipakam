## Contracts — a match leg on a fallback loan pays what a cure would pay

A loan waiting in the fallback state can take an internal match. A leg used
to pay the lender side on the fallback record's basis: the interest frozen at
entry, then principal, then the fallback bonus last. A part leg could pay some
of the bonus, and could leave a waiting loan with no principal and some bonus
still due. Its interest also reached the lender with no treasury share.

Now a leg on a waiting loan pays what a cure of that part would pay: the
interest on the loan's own clock up to the leg, then principal (with the
cure's late fee on the principal it clears, if any). It never pays the
fallback bonus. The bonus pays a lender for being closed out in kind, and a
match pays the lender in the lending asset. The interest goes through the one
interest booking every repayment uses, so the treasury takes its share at the
leg and a later cure charges only the interest the leg did not pay.

A leg that clears the interest and the principal ends the fallback the way a
cure does: the fallback record is retired, the collateral set aside for it
returns to the loan's ordinary pledge, the lender side is paid principal and
interest less the treasury's share, and the rest of the collateral is the
borrower position's claim in the borrower's vault. No bonus is paid. A part
leg always leaves some principal, so no waiting loan can be left with none.

After a part leg the fallback record describes the principal left, the frozen
interest the leg did not pay, and the bonus rescaled to the principal left.
The treasury's share of the record falls by the share the treasury already
took at the leg, so the treasury takes the same with or without a cure.

This replaces the separate interest record for fallback match legs from #4096
(its event, FallbackMatchInterestSettled, is gone; it never reached a chain).
The internal match stays switched off on every chain until this is deployed.

Closes #4127.
