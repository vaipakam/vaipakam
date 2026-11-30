## Thread — Internal match pays the lender first (PR #4096)

An internal match now settles each loan in the same order as every other
close-out: the matched loan's unpaid interest is cleared first, then any
late fee, then principal. The interest is booked through the same
interest booking a repayment uses, so the treasury takes its ordinary
share of it and nothing more. A partial match restarts the loan's
interest clock, which replaces the interim scaling of settled interest
from #3810.

The matcher's fee is no longer taken out of the lender's proceeds. It is
paid on top, out of the collateral that pays each side, so the lender
ranks first and receives the whole of what the match clears. Each leg of
a match is sized against the whole value of the paying collateral, and
the fee takes only what that collateral has left after the leg. Where
the collateral covers the debt but not the debt plus the fee, or the loan
is under water, the fee shrinks, to nothing if need be, before the lender
loses anything, and the match's event states the fee actually taken.

A loan whose collateral the match uses up, without clearing everything it
owed, now closes in that match instead of being left open with nothing
behind it. This holds for an active loan and for a loan already waiting
on a failed forced sale. The lender's claim is everything the matches
paid plus any collateral left, and the record of what matching cleared
states the principal left unpaid. For a loan waiting on a failed sale,
the treasury's share of that episode is forfeited, any top-up the
borrower added goes back to the borrower's claim, and a new event,
FallbackShortfallAtInternalMatch, states the lender's due left unpaid
and the principal left unpaid as two separate figures.

Inside a leg that pays a loan waiting on a failed sale, the order is
interest, then principal, then the lender's fallback bonus last. A
lender paid every unit of principal and interest but not the bonus
therefore shows no principal left unpaid, and a partial match followed
by a cure has paid no bonus.

When a partial match leaves a loan waiting on a failed sale open, the
shares of the collateral left are recomputed from what is still owed.
The lender's share follows the due still unpaid, and the treasury's
share falls with the lower of the collateral left and the debt left.
The borrower's share takes the rest.

The record of what matching cleared gains two figures, the matcher's fee
and the principal left unpaid, and the app's claim note now states them
instead of describing the fee as part of the lender's proceeds.

Closes #3819
