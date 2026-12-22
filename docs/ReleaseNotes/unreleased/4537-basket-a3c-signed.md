## Auto-lend — basket loans, part A3c: a lender's signed basket offer (#4537)

A lender can now agree a basket offer off the book by signing it, and a
borrower can fill it in one transaction. The lender signs one typed order:
the loan's terms as in an ordinary signed offer, with the single collateral
fields empty, and the two or three assets the lender accepts listed one by
one with the lender's limit for each. It is its own signed type in the same
signing domain as other signed offers, so a single signed offer's signature
never fills a basket and a basket order's never fills a single loan.

When a borrower fills it, the order passes the same checks a signed offer
always passes (its deadline and expiry, the lender's cancelled numbers and
cancel floor, the fee limits, the allowed taker, the co-signature, whether it
was already filled or cancelled), the lender's signature is checked, and the
order is marked filled before anything moves. The offer is then made from
the lender's own vault, and the borrower's typed basket acceptance, which
names the order, runs the same basket accept as a posted basket offer: any
two or all three of the named assets, each moved from the borrower's wallet
into the borrower's own vault.

Only a lender's order, paid from the lender's vault, signed on its own and
without the full-fee option is admitted; anything else is refused by name.
The lender can cancel an order on-chain, also while the platform is paused.
The borrower states the lowest liquidation line it accepts for each asset
in its signed acceptance (#4475), and the opening holds it to that; the
lender's listed assets carry no such bound, and the order's single bound
fields stay at zero. As with a posted basket offer, the lock over the
basket's assets is a later part, so no basket loan can open yet.

Advances #4537.
