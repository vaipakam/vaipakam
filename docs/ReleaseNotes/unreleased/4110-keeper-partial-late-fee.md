## Keeper: partial liquidation between the due date and the grace end

Since #4096 the contract lets a partial health-factor liquidation run until the loan's grace period ends, and a slice taken after the due date pays the late fee on the principal it retires. The keeper still tried a partial only while a loan was in term, so a loan past its due date but before its grace end went straight to a full liquidation, selling more of the borrower's collateral than the debt needed.

The keeper now tries a partial for the whole window the contract allows. Before sizing it reads the contract's own loan clock: the effective due date and grace end (a pause moves both later), the latest sequencer outage (no late fee runs for time a borrower could not act in), and the late-fee schedule. Past the due date it sizes the slice for the late-fee rate the slice will pay: the same sale proceeds retire less principal, so the slice is a little larger for the same health factor. In term nothing changes: the rate is zero and the sizing is the one used before.

The rate is taken two minutes ahead of the read, at the moment the partial is likely to land. The rate only rises with time, so a slice sized for the later moment still restores the health factor if it lands earlier, and a loan whose grace end falls inside those two minutes is treated as past it and goes to the full route. When any of these reads fails, the loan is skipped for that tick rather than sized against a date or a rate the chain may not hold it to.

The date and rate arithmetic is the contract's, written once in the shared loan clock module and pinned by tests to the contract's figures: nothing on or before the start, 1% on the first late day, 0.5% more each further whole day, capped at 5%, with the start moved by the part of a sequencer outage that falls after the due date.

> Caveat: the in-term sizing figure is the keeper's existing conservative one; the late fee is added to it, not re-derived from the live incentive and handling fee.

Closes #4110
