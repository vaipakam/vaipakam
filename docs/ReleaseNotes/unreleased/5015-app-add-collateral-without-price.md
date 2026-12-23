## Thread — The main app adds collateral whether or not its price can be read (#5015)

A borrower can add more of the collateral their loan already has at any time, and the main app follows that rule: a top-up asks who holds the borrower position and whether the wallet has the amount, and asks for no price.

While the protocol has no usable price for the loan's assets, the loan page says that the health factor and the loan-to-value aren't known, and that the loan can't be liquidated for its health while that holds. The top-up's review says the same before the wallet opens, and that the collateral is added all the same. The finish message reads the top-up's own record: it says the loan is safer where both figures are stated, and that they aren't known where the record carries 0.

A loan in the failed-liquidation state comes back only when both figures can be read and meet its limits, and the warning on that review now says so.

The other languages of the user guide state the same rule as the English guide. Advances #5015.

> Caveat: a loan backed by an NFT takes no top-up, and the app offers none for it.
