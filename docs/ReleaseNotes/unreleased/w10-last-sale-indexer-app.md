## Thread — The last sale and signed steps in the indexer and the app (PR #5309)

A loan that was priced when it opened can end in a last sale of its collateral once a price source is gone for good. The indexer and the main app now follow that sale from its start to its end.

- **The loan page.** A card says why nobody can close the loan yet, from when the collateral can go on sale, and, once the sale runs, what is for sale, its price now, the price at three later times and when the sale ends. Anyone can start the sale and anyone can buy. A purchase shows the most the buyer pays, what they receive and where the money goes, and warns that what they buy can be worth less than they pay. It also gives the independent security check's result for each token bought, or says that the token was not checked and why. The price is read again before anything is signed, and a sale that changed since the review is not sent. After the purchase the card states what each side received.
- **Repaying late.** The page asks the contract whether a loan can still be repaid, in place of comparing dates. A borrower past the grace period can repay while the loan waits for a price or its last sale runs, and the page says that this can end in any block. If the answer can't be read, the page says so.
- **Notices and records.** Both sides of a loan are told when its last sale starts. The activity list and the loan's history name the start, the purchase, a handover without a buyer, and each signed step that was run or withdrawn. The statement lists the price paid for the collateral.
- **Selling a loan with kept interest.** Interest the borrower has already paid and that waits for the lender is paid into the seller's vault at the sale. The seller's quote now counts it once, apart from the interest still owed, and says how much it is.

The buyer's page doesn't say what the collateral is worth: one of its assets has no price, and the app has no figure to offer.
