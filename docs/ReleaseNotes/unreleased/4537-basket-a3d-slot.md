## Auto-lend — basket loans, part A3d-1: a lender's basket Auto-lend slot (#4537)

A lender can now set an Auto-lend slot that lends against a basket instead
of one collateral asset. The slot names two or three accepted assets, each
with the lender's own limit (above zero and at most 100%), and the slot's
usual terms: the most it may have lent at once, the rate floor and its
market link, the longest term, the smallest fill, the solver-only switch,
the lend-until time and the pro-rata choice. There is no loan-to-value
ceiling to set: the limits per asset replace it. A later fill may use any
two or all three of the named assets.

A basket slot is checked like a single-asset slot (the deadline, the opening
screen, the account rules, the Terms, the consent, the bounds, the lending
asset priced and the smallest fill worth at least the floor, the rate band),
and its assets like a basket offer's (the basket switch on, two or three
different assets that are not the lending asset, each unpaused, liquid and
priced now). It shares the lender's one lending balance with their other
slots and counts in the same limits: the number of active slots and of
closing days per lending asset, the balance's smallest fill, the keeper's
list of funded balances and the market ledger. On the ledger its row is the
lender's basket slots for that asset, never a pair with an empty asset, and
the asset's totals include it. Cancelling stays open while the switch is off
or the platform is paused.

Every step built for one collateral asset now refuses a basket slot by name
instead of reading it as an empty slot: setting, cancelling and the priority
choice of a single-asset slot, the slot fill and its preview, the instant
market and its consents, advances, buying and swap-in slots, the relend
setting, the calm-price switch, the integrator naming, and the roll and
re-commit of a slot's loan. The keeper's list of loans to roll leaves basket
loans out. A lender's basket offer now also refuses a limit above 100% when
it is posted, not only when it is filled.

Nothing fills a basket slot yet: the fill comes with the basket match in a
later part.

Advances #4537.
