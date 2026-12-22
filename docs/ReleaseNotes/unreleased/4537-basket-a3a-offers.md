## Auto-lend — basket loans, part A3a: posting and cancelling a basket offer (#4537)

An offer can now name a basket of two or three collateral assets instead
of one, through a new entry that takes the basket beside the ordinary
offer terms. A lender's basket offer names the assets it accepts, each
with the lender's own limit above zero, and locks the principal as any
lender offer does. A borrower's basket offer names each asset with its
amount, is filled whole, and states the most it will borrow. The single
collateral fields stay empty on a basket offer, and every basket asset
must be a plain token with a trusted price that can be sold readily,
other than the asset being lent. The entry refuses everything while the
basket switch is off.

A borrower's basket offer cannot be posted yet: the step that places one
lien over every asset in the basket comes in a later part, and until then
the entry refuses by name rather than leave an asset unprotected. The
value rule that sets each asset's opening limit and the basket's health
at opening is likewise a later part, and its placeholder refuses.

Cancelling a basket offer returns what it holds the same way as for any
offer. Basket offers are listed in the offer and loan pair lists under no
collateral asset, so every basket offer of one lending asset is listed
together, and the offer's creation event names no collateral asset or
amount. A new event, emitted with the offer's creation, states its
basket: the assets, the amounts and the lender's limits.

Advances #4537.
