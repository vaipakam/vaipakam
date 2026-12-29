## alpha05 states each collateral asset of a loan for sale (#4537)

The page of a loan-sale listing and its review now read a basket loan's collateral asset by asset: the amount of each and its value now, or that its value could not be read. Before, a basket loan would have shown one collateral with an amount of zero, because the protocol states no single collateral for it.

The protocol does not open the sale of such a loan yet, so none is listed today. The loan's page tells its lender that both ways to sell are closed, and why, and offers neither. The purchase review is ready for when it opens. It shows each asset, the amount the loan holds of it, and the limit it opened at: the share of its value that counted toward borrowing. The buyer signs exactly those figures, as the least amount and the highest limit they accept. If the loan holds less of any asset when the purchase confirms, it stops and nothing moves. The app never signs "any limit". If a figure cannot be read, the loan cannot be bought until it can.

Before signing, the review names whatever would refuse the purchase now, such as a paused asset or an asset the buyer has not yet agreed to take.

The wallet's own list of position tokens, used when the index is unavailable, now asks for each token's summary where the protocol serves it.

alpha05's typecheck now fails when a contract function the app names has moved or gone. It follows names shared between files and choices between two functions, which the earlier check did not.

Advances #4537.
