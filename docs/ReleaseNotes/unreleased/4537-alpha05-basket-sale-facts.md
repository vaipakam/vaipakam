## alpha05 states each collateral asset of a loan for sale (#4537)

The page of a loan-sale listing and its review now read a basket loan's collateral asset by asset: the amount of each and its value now, or that its value could not be read. Before, a basket loan would have shown one collateral with an amount of zero, because the protocol states no single collateral for it.

Buying such a loan from alpha05 is refused in the review with the reason. The buyer's signature binds one collateral amount, and a basket has none to bind.

The wallet's own list of position tokens, used when the index is unavailable, now asks for each token's summary where the protocol serves it.

alpha05's typecheck now fails when a contract function the app names has moved or gone. It follows names shared between files and choices between two functions, which the earlier check did not.

Advances #4537.
