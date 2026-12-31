## Indexer — the account statement states an offset and an unsold lot once, and as received

When a borrower closes a loan by an offset, the statement now takes the whole
payoff from its breakdown: the principal, the interest and any late fee are
one row each for both sides, in whichever order the transaction states them.

When a price source has ended, nobody buys in the last sale and the
collateral goes to the lender's side, the lender's row is what arrived in the
vault. The borrower's row stays what left. If the token refused the move, the
lender's row says that the collateral waits for the claim and gives no figure.

Rows are computed when a statement is asked for, so nothing has to be read
again from the chain.
