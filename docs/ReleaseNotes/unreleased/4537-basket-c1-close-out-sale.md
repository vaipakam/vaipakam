## Cash-out — basket loans, part C1: the close-out sale of a basket (#4537)

A basket loan's collateral can now be sold to close it, through one new
internal sale step that the basket liquidation and the basket default
(part C2) will call. The chain, never the caller, sets the order: the
asset with the deepest market at close-out goes first, ties to the larger
value. Each asset is sold under its own sale floor, read for that asset
against the lending asset, and only for what the step still needs: the
debt, the handling fee and the largest reward, the same need a
single-asset sale covers. Selling stops as soon as that is covered, so a
later asset is touched only for what is left.

What is left of every asset after the close goes back, in kind, to the
borrower position holder's vault, released from the loan's lien, and one
event states each asset sold and each asset returned. The caller's
reward is reckoned once, on everything the sale raised against the
oracle value of everything it sold, and capped once at the lowest of the
protocol's cap and each basket asset's own cap, so it is never summed per
asset. The proceeds are divided and booked by the same rule a
single-asset close-out uses, now one shared library that both sales
call, so the two cannot drift.

When every sale route for an asset fails, the sale never moves on to
another asset in its place. In this part the whole step is refused and
nothing moves; part C4 turns that branch into the basket's in-kind
close-out. Steps that leave the loan open (the periodic interest sale,
partial swap-to-repay, the exit instruction's reduce) are refused by name
here and come in part C3.

A preview returns the plan the sale enforces: the debt, the need, the
reward cap, whether the assets cover the need, and per asset in sale
order its tier, floor, the least amount sold and the largest quote
accepted. The basket's lien draw and in-kind return are a seam that part
B hosts; until it does, every basket sale fails closed.

Advances #4537.
