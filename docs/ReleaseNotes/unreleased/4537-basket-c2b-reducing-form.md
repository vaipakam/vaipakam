## Basket loans: the reducing form of the liquidation (#4537 part C2b) (PR #4944)

When a basket loan's health factor is between the closing line (0.90 by
default) and 1, and its grace period has not ended, the liquidation step now
reduces the loan rather than closing it. Past the grace period, or below the
closing line, it closes the loan as before. With the default close factor of
100% the slice is the whole debt, so the reduce is the close: the step closes
directly, with one set of quotes, and never leaves an open loan that owes
nothing. A reduce happens only where governance has set a lower close factor;
the app never promises one.

The chain sizes the reduce; the caller gives no amount. It sells collateral to
cover a slice of the debt: the debt now times the close factor in force, the
same setting the single-asset partial liquidation reads, plus the handling fee
and the largest reward on that slice (and the late fee on it past the due
date). The assets sell in the basket sale's order, each under its own floor.
The slice is then booked once, as a single-asset partial liquidation books
its slice: interest first, then the late fee, then principal, with the
treasury's share and the lender side's part held for the lender position. The
loan stays open on the smaller debt and collateral. As on the single-asset
partial, the step sells no further asset once the health is back to the target
(1.20 by default).

The step reads the basket's health after every asset it sells, through the
basket valuation's one read, at the asset amounts left and the debt the
proceeds so far would leave. It goes on to close the loan in the same step
when an asset's sale would lower the health, when the health after the reduce
is still below 1, or when the slice cannot be booked as a partial. The close counts what the reduce already raised, and the reward is
paid once over the whole step, at most 3% of the smaller of the proceeds and
the debt.

Below a 100% close factor the caller sends two sets of quotes: one for the
reduce and one for the close.
A new preview reports the reduce plan, whether the step will go on to close,
the asset amounts at that point and the close plan the second set must match.
A quote outside the plan's range stops the whole step by name with nothing
sold. An escalation without close quotes also stops by name. A reduce that
leaves the loan open is stated by one event naming the health before and
after, the proceeds and the principal retired, and the sale's own event
states how the proceeds divided.

The reducing form took the basket sale's contract over the size limit for one
contract, so the booking of a reduce and the two sale previews (the close-out
plan and the reduce plan) moved to a new part of the platform contract, the
basket reduce part. The previews read the same plan the sale enforces. The
two parts are deployed together.
