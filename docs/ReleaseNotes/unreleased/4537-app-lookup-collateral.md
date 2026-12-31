## The position lookup shows what a loan holds as collateral (PR #5309)

Anyone offered a position token can check it on the public position page. That page did not say what collateral stood behind the loan. For a loan backed by several assets, the default-payout warning was also silent, because the loan names no single collateral asset to check.

The page now lists the collateral locked for the linked loan at that moment. A loan backed by several assets shows each one with its amount and its contract address. A token whose own details can't be read shows its address and no amount, and if the collateral itself can't be read the page says so. A closed loan, an open offer and a rental show no collateral line.

For a lender position, the default-payout warning now checks every asset. If at least one has no market to be sold in now, the page says the claim may be paid in the collateral assets instead of the lent one.

Advances #4537.
