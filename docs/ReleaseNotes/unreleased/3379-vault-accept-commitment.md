## Secured vault: accepting an offer is proven to the acceptor's own vault (Stage B3 part 2c)

Accepting an offer now presents the acceptor's commitment to its own vault. The acceptor already signed every term of the loan it accepts, so that wallets show the real terms. That one signature is now made in the vault's own signing domain, as a commitment of a new kind, an acceptance, and the acceptor's vault checks it. The Diamond still checks that the signed terms equal the offer's, field by field, and still keeps the acceptor's replay number, so voiding an acceptance signature works as before. The acceptor signs once, as before. A wallet that sends several calls as one may authorize the acceptance in its vault in the same transaction instead of signing.

A borrower who accepts a lender's offer names, in that commitment, the collateral it pledges. The loan has no number yet when the acceptance is checked, so the vault holds that commitment for the rest of the transaction. The loan's collateral lien then opens under it, as exactly the collateral it names, and only from the vault's free balance. Any other collateral opening while the vault holds one is refused, and so is a second acceptance while the first is still waiting. A lender who accepts a borrower's offer, and anyone who accepts a rental, sets nothing aside in this way.

This applies to every route that takes the acceptor's signed terms: the direct accept, signed offers and collection offers. Matches and Auto-lend fills, where the borrower committed when it posted and the lender committed through its lending mandate, follow in the next slice, together with the mandate, the reserves, the due-date plan and the refinance request.

This is a fresh-deploy change, carried with B3. Advances #3379.
