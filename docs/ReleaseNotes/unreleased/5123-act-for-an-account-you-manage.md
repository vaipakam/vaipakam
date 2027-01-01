## Thread — The app lets a wallet repay and collect for an account it manages (#5123)

When an account is moved to a new wallet, its loans and offers stay in the account until they can be moved too, and for good on an account sent to its recovery address. A loan can fall due in that time. The wallet that manages the account now can act on those loans in the app.

The loan page asks the chain who manages the account that holds the position, the same question the contracts ask. A wallet that manages it can repay the loan in full or in part, add collateral, and collect what the loan pays. The page says so at the top and again before each signature: the payment leaves the connected wallet, and what the position pays goes to the account's vault, not to that wallet.

The Positions page lists the loans and open offers of every account the wallet manages, under that account's own heading, and its offers can be cancelled there. If the app can't read them, it says so and reminds the user that a loan may still fall due. The account recovery page links to this list.

A wallet whose account was moved is told which wallet manages it now, and is no longer offered steps the contracts would refuse. If the app can't read who manages an account, it offers no step.

Selling, refinancing, closing early, taking collateral back and standing instructions are not offered for a managed account yet; the page says which it offers. No contract changes.

> Caveat: this is the main app only. The same change for alpha05 is part of #5123.
