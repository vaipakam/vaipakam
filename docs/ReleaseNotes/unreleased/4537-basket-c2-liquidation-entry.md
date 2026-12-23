## Basket loans: the one liquidation entry and the default (#4537 part C2) (PR #4944)

A basket loan (two or three ERC-20 collateral assets) now has its own two
close-out steps. The single-asset liquidation and default steps refuse a
basket by name, as before.

The liquidation step opens when the basket's health factor is below 1, and the
chain, never the caller, picks what happens. Below the closing line the loan
closes by selling its assets to need through the basket sale (deepest
close-out tier first, each asset under its own floor, the rest returned to the
borrower position holder's vault, one capped reward). The closing line is 0.90
of a health factor of 1 by default, settable by the admin through the timelock
between 0.80 and 0.95. Between the closing line and 1 the loan is to be
reduced rather than closed; that form comes in the next part, and until then
the step refuses in that range, so nothing sells on a form not yet built.

The default step closes a basket loan past its grace period the same way.

The health factor is read from the basket valuation step, which a separate
part fills; until it does, the read refuses and no basket liquidation runs.
Each step names its caller and the proceeds in one event, and the loan's
position tokens are marked liquidated. A basket loan now also leaves the
active-loan count cleanly when it closes.
