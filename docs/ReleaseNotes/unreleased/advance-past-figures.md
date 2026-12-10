## Cash-out — a second advance keeps the first one's figures readable

A lender position can take an advance, repay it, and later take another on the
same loan. The record of an advance is one per loan, and opening the second used
to start that record again, so the first advance's principal, interest paid and
stated shortfall were left only in its events.

Opening a new advance now first adds the closed one's figures to a per-loan
summary of earlier advances (how many, principal advanced, interest paid,
shortfall), readable at any time through the new `getPastAdvances` read beside
`getAdvance`. The latest advance stays in its own record as before, and nothing
about payment order or amounts changes.

A shortfall is stated only when a loan ends, and a new advance opens only on an
active loan, so the summed shortfall is zero today; it is carried so no figure
of a closed advance is ever dropped.

Follow-up from the W4 security review (fund transparency: readable state, never
a log replay).
