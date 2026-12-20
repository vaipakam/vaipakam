## Secured vault — a basket's lien in the owner's vault (#4537 part B)

A basket of collateral assets is now locked by ONE lien that names each asset with its own amount, both in the platform's records and in the owner's own vault. The vault keeps one row per basket, listing each leg's asset, its amount and (on a loan) the loan-to-value limit it opened under; each leg also counts in that asset's own "set aside" figure, so the vault never lets a leg be spent while the lien holds it. A borrower's basket offer locks its legs when it is posted and frees them when it is cancelled or fills; a basket loan locks its legs when it opens, states the loan's terms to the vault once, and counts each leg in its own asset's pledged total.

The lien moves with the collateral, never behind it. A forced sale of a leg lowers that leg's lien before the leg leaves the vault. When a basket loan closes and what is left goes back in kind, the lien is released first and each leg then moves from the stored borrower's vault to the borrower position holder's vault through the vault's payout rules, one event per leg naming what was sent and what arrived.

When a borrower position changes hands while the loan is open, the basket follows it: the lien moves whole to the new holder's vault first, then each leg moves through the vault's consolidation route. A leg that arrives short (a token that takes a fee on transfer) lowers that leg's lien and the loan's leg record to what the holder's vault actually holds, so the health checks that follow run on real balances. Each leg's move is one event naming the old and new vault owner, the amount asked and the amount that arrived.

The pledged-total recount now counts basket legs, and a basket loan is read as a priced loan for that total (a basket only ever holds liquid, priced tokens).

Advances #4537 and #3379. Still to come in part B: the basket acceptance proven inside the borrower's own vault (today it is checked by the platform), the vault's own checks on a basket's partial release, and the owner-signed basket rows of the later vault-binding steps.

> Caveat: a basket leg in the platform's own token does not yet count toward the fee-tier exclusion that a single collateral in that token does.
