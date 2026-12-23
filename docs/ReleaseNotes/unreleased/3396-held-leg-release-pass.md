## Thread — The keeper releases parked lender payments on open loans (#3396)

When a payment on an open loan owes the lender side an amount the token
refuses to deliver, the payment still completes. The amount stays in the
payer's own vault, set aside for the lender side, as a parked record for that
loan and payer. Anyone may later release it to the lender, and until someone
does, the lender side's final claim waits.

The keeper now does that step with a new pass, `heldLegRelease`. It finds
parked records from the platform's own `HeldLegParked` events, read up to the
finalized block, and keeps them in its own work queue. Each hour it reads
the queued records on chain and tries each open one first without sending. It
sends only when that trial succeeds, so a record the token still refuses costs
nothing and is tried again later. Records a run had no send left for come
first in the next run.

A record leaves the queue only once both the latest and the finalized block
show it gone. A record someone else released first is reported as such, not as
a failure, and a paused platform stops the run.

The pass runs in the hourly position upkeep slot, at most eight releases per
network per run. It pays only the gas, chooses no destination, and reports
what arrived from the release's own event. It ships switched off behind
`HELD_LEG_RELEASE_ENABLED`.

Advances #3396.
