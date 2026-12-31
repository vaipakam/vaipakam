## Thread — The position page states a basket loan's collateral (#4537)

A loan secured by a basket of assets now shows every asset and its exact amount on its own page: in the "Locked" line, in the repayment and early-close confirmations, and in what a claim describes. The page asks one shared rule what a loan's collateral is: one asset, a basket, none, or not readable right now. When it can't be read the page says so and never says the loan has no collateral. Steps that need a single collateral asset (adding or taking back collateral, the grace-period sale and carrying collateral into a refinance) appear only on a loan that has one.

Closing out an overdue basket loan is a separate step on the contracts that this app does not send yet. The close-out card says exactly that in place of a check that never finishes. Baskets remain switched off on every network.

When a basket loan is closed out, shares of the basket are recorded for the lender before anyone claims. The page now presents them as part of the ordinary claim until that claim has run. A separate "try again" step appears only afterwards, for shares whose token refused the move. If the page can't tell whether the claim has run, it says so and offers nothing extra.

A token can charge for being moved, so less than the recorded share may arrive. The confirmation and the claim's notes now say this beforehand, and the result states how much arrived, how much the token kept back, and what is still recorded. The missing part is not recorded for a later claim. No fund movement changed: the contracts already measured the arrival, and the app now shows both figures.

In the basket top-up card, a funding step that is closed for now always has a way back to the other settings, with a retry when the account check failed. Both apps now say an asset's price could not be read when that is what happened, and say that no asset is priced only when every price check answered.
