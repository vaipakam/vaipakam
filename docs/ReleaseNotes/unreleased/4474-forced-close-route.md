## Indexer, agent and app fixes — forced close-out card follows the default's route rule (#4474)

The lender's forced close-out card predicted its outcome from a live liquidity probe of the collateral, so a loan that was liquid when it opened could show "in kind" or "refused" while the contract would in fact sell. After #4474 the default decides from what the loan recorded at opening and from the price status of both assets, and the card now asks the same facts.

For a loan liquid at opening the card reads the price status of the collateral and the lending asset and both tokens' decimals. A price that is unavailable (or a token whose decimals cannot be used) means the default moves the whole collateral into the fallback without a sale, and the card says so with its own receipt and offers the button without a route. A price the sources disagree on is asked again as a close-out's, from the price guard the platform reads, because a close-out may use the primary price once an announced silence of the cross-check source has run its wait. Only when that is refused too does the card say the default cannot run now; an answer it could not get keeps the card at "still checking". Otherwise the card shows a sale, or the in-kind transfer when the loan's value has collapsed past the threshold. A loan illiquid at opening keeps the consent rule. A fact the card could not read keeps it at "still checking".

The new copy is in every locale. alpha05 needed no change: its in-kind notice already reads the liquidity the loan recorded at opening.

Advances #4474.
