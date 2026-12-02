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
The treasury's fallback share and its part of the collateral scale with what
is left, and nothing else. The share of the interest the treasury took at the
leg is a different fee with a different payer: it comes out of the lender's
interest, while the fallback share is the borrower's, paid from the collateral
at a close-out in kind. So the two are never netted, and the borrower's part of
the collateral gains nothing from the leg's interest share.

A match also closes a loan it leaves with a crumb of collateral that a later
match could never size: one whose value buys back no whole unit of the asset
(a token with few decimals or a high price). Such a loan used to stay open
with collateral no match could use.

This replaces the separate interest record for fallback match legs from #4096
(its event, FallbackMatchInterestSettled, is gone; it never reached a chain).
The internal match stays switched off on every chain until this is deployed.

Closes #4127.
