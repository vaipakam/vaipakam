## alpha05 — adding collateral needs no price, and an order anyone posted does not hold a repayment (PR #5112)

A borrower can add more of the ERC-20 collateral a loan already has whether or not its price can be read, and while that token is paused. alpha05 offers it in each of those cases. When the health factor or the loan-to-value can't be read, before or after, the page says so and shows no figure. A loan backed by an NFT can't be added to, and the page says that by name. A loan backed by more than one token is not offered this step, or taking collateral back, and the page gives that as the reason.

In a loan's grace period anyone may post a sale order for its collateral. Repaying in full, paying part or adding collateral takes that order down, so alpha05 offers all three while one is open and the review says the order ends. An order the borrower placed still holds them until it fills, expires or is cancelled. If whose order it is can't be read, the page says that and offers nothing yet.

A loan in the fallback state returns to running only when the added collateral restores the opening limits and both figures can be read. The English user guide says the same.
