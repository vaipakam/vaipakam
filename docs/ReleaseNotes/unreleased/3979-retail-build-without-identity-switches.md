## Thread — The retail build carries no identity or country-pair switches

The build no longer contains the dormant identity-tier check or the
country-pair trading rule. Both were switched off everywhere, but their
setters, their admin role and the checks behind them were still in the code.
All of it is removed: the setters and views, the admin role, the storage
fields, a wallet's self-reported country, the checks on accepting an offer,
on a sale or takeover of a loan, on an obligation handover, on a default and
on a liquidation, the offer list filtered by country, and the value reads that
existed only to size such a check.

Sanctions screening is unchanged. Every step that screened a wallet still
does, in the same place and with the same answer. No movement of funds
changes.

One side effect is an improvement. A time-based default that sells nothing (a
rental, or a loan that ends in kind) used to value the loan only for the
identity check, so an unreadable price stopped it. It no longer does. A
default that sells collateral, and the opening of a priced loan, still refuse
an unreadable price by their own rules.

The launch check gains one requirement: it refuses a platform that still
routes any function of the removed surface, and names the first one it finds.

The accept preview's refusal list loses three members that nothing can return
any more (the two identity and country refusals and an older retired one), so
the codes after them move down once. Apps and services read the new numbers
from the shared definitions of this release.

This is a fresh-deploy change.

Closes #3979. Closes #5024.
