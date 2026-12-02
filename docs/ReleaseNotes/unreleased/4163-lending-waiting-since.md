## Auto-lend — how long a lender's money has waited

Each lender's lending balance on an asset now carries a "waiting since"
time, read with a new view on the lending balance facet. It is the
amount-weighted average of when the money in the balance arrived, rounded
up so it is never earlier than the exact average. The first money into an
empty balance waits from that moment. A fill that draws part of the balance,
or a withdrawal, leaves the time where it was, so the money still waiting
keeps its place.

Every arrival emits an event that states the amount added, the new balance
and the new time, from the one place that writes the balance. Every fill
from an Auto-lend slot (an instant borrow, a keeper intent match, a takeover)
also emits an event that names the loan, the lender, the slot and the time
the fill counts as having waited: the later of the balance's time and the
moment the slot's terms were last set. So re-setting a slot's terms counts
from the new terms, never from older money.

This is step 1 of lender turn-taking. Nothing chooses a source by this time
yet. Step 2, which serves lenders in standard classes in order of how long
their money has waited, follows the floating instant loans work and ships
behind the floating-rate switch.

Advances #4163
