## alpha05 — the request and offer form becomes a step wizard (PR #4553)

The borrower's own request and the lender's one-time offer were one long
form. They are now a wizard of five steps, one decision each: the amount,
the collateral, the term, the rate, and the other choices. A review and the
signature follow as the last two stages, and nothing is signed before the
review. Basic and Advanced walk the same steps; Advanced shows more fields
inside a step, and offers a "Show on one page" switch that is off until the
reader turns it on and is remembered on that device.

Next shows the problems of the step being left and moves on only when the
step is complete. Back keeps every value, and every step can be opened from
the step list. Asking for the review on an incomplete form opens the first
step that still has a problem, so an error is never left on a step out of
sight. A change of wallet or network clears the flow and says so.

The form no longer chooses a term for the reader: the term step starts
empty and asks for one. Amount, rate and collateral were already never
filled in.

The rule is recorded as RB-WIZARD in the app's design note. The request and
offer form is the first flow built this way; the other multi-decision flows
follow in later changes.

Advances #4520
