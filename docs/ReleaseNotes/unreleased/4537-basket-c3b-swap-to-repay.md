## Cash-out — basket loans: swap-to-repay in full or in part

The holder of a basket loan's borrower position (a loan backed by two or
three collateral assets) can now repay it by selling its collateral, as a
single-asset borrower can. The full step sells the legs, in the order the
chain sets (deepest tier first), only for the whole debt now (the principal,
the interest and any late fee), each leg under the same price limit the
single-asset swap-to-repay uses, and closes the loan. What is left of every
leg goes back in kind, released from the loan, to the holder's own vault.
The partial step sells the legs for an amount the holder states and books it
by the single-asset partial rule: the interest due first, then principal,
with the same lower and upper bounds. The loan stays open.

Both steps have the same gates as their single-asset twins: only the
borrower position's holder, within grace, not while an intent or (for the
partial step) a refinance request is live, not from a held account or the
lender side. The sale leaves the vault as the holder's own sale, so the wait
for a newly received position and the account lock apply as on the
single-asset route. If the legs cannot raise the amount within the price
limit, the step is refused before anything moves.

On the partial step the basket must never end less healthy: after each leg
sale the basket's health is read with the debt the proceeds would leave, and
once more from the loan after the booking. A sale that would lower it (a loan
close to its liquidation line) is refused by name and nothing moves. A
preview gives the amount needed, each leg's quote range, the health before
and after, and any refusal.

The money moves through one settlement for every swap-to-repay. The
single-asset full route's settlement (the treasury share of the interest,
the lender side's part held for the lender position, any extra held for the
borrower position, both position tokens marked repaid, the loan closed and
its reward entry closed) now lives beside the partial booking and is called
by both the single-asset and the basket full steps; the partial booking is
shared the same way. Nothing in a swap-to-repay pays a wallet. Each leg sold
states the loan, the asset, the vault, the amount, the measured proceeds and
its floor; each leg returned states the amount and the holder; and one
settled event states the proceeds, the principal retired, the interest paid,
what was held for the lender side, the treasury's share and what was held
for the borrower position, which together are every unit of the proceeds.

The indexer and app handlers for the new event follow in parts E and F.

Advances #4537.
