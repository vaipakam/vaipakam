## Cash-out — read a loan's linked sale listing (#3308)

`getLoanSaleOffer(loanId)` on the sale-verdict facet returns the lender sale listing linked to a loan, or zero when none. While a listing is linked the loan's collateral cannot be taken back, so a loan page can now state that hold from the protocol's own record before any dry run.

Closes #3308
