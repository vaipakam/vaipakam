## Thread — Adding to and withdrawing from a named asset of a basket (PR #5309)

A borrower with a basket loan can now add more of any asset already in the
basket, from the wallet or from the vault, and withdraw some of one asset
while the loan is open. Each step names the asset. No other asset moves, and
an asset that is not in the basket is refused by name.

Adding puts the tokens in the vault that holds the basket and raises that
asset's own lock by what arrived. It is allowed at any time the loan is open,
also while that asset is paused, because it only makes the loan safer.

A withdrawal is judged on the whole loan at what would be left: the health
factor and the borrowing power, with the limit on the weakest asset counted.
A read states the most that can be withdrawn of each asset now. The tokens go
to the vault of whoever holds the borrower position.

Each step reports one event naming the loan, the asset, the amount and what
the basket then holds of it. A pause of any asset in a basket now stops the
same steps a pause of a single collateral stops.

Advances #4537.
