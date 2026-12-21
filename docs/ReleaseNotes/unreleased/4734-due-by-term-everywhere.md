## A due-by request's term is read the same way everywhere (#4734, #4810)

A borrower request that names the date it must be repaid by has no fixed term: a fill binds the whole days left to that date. The apps and the indexer now read that term through one rule shared from the common library, so what a reader sees, what they sign and where the request is listed always agree.

In alpha05 the take-offer review states the term as of the chain's clock, every figure on the receipt (interest, fee, grace period) is computed on it, and the signature carries the same term. If a whole day passes between the review and the signature, the page stops before the wallet opens and asks for a fresh review. In the app, the basket take signs the term at the fill too, and its review reads the rate, its warning and the fee on that term.

In the indexer, a dated request is listed and counted under its term now, both in the signed-offer book and in the market summary, and it moves down one tenor as each whole day passes, with no write needed. A stored on-chain request whose date the indexer has read is grouped the same way.

Two #4810 fixes ride along. Posting an order and withdrawing it can no longer race: the check that the order was not withdrawn and the write are one statement, so a withdrawal is always final. And the lender wait figures count an order that was posted after its open time from when it was posted.

In the app, the take-offer review now keeps the term it showed and signs that same term: if a whole day of a dated request passes while the review is open, the receipt updates, the consent is withdrawn, and a signature started on the older receipt is refused before the wallet opens. The check that the offer creator's fee choice can still be paid is quoted on the term at the fill, for a single offer and for a basket. Withdrawing a dated order now refreshes every tenor of its market, so the tenor it was counted under no longer keeps it after the withdrawal.
