## Thread — Basket loans in the index's records (#4537)

A basket loan takes two or three collateral assets. Every record the index keeps or serves about a loan now covers basket loans by their own events, so a figure or a notice reads the same way whatever the loan's collateral.

Statements record what arrived on each move of a basket's assets, and name the fees the platform took from a basket sale. Collateral a token kept back during a move is its own line. A lender's share, the list of what a wallet can claim and the money a lender has lent out count baskets and basket slots.

The inbox names every asset of a basket, with its amount, the share of its value it counts at, the lender's own cap and the borrower's lowest accepted liquidation line, on a loan opening and on an offer. Setting a basket lending slot writes the same kind of row as any other slot, with its lowest rate, longest term and accepted assets. When the event that names the assets is not at hand, the row says the assets are not stated.

The repayment record places a basket loan by how it closed: repaid from a sale, liquidated or defaulted. It also counts interest periods that a basket sale paid or collected. Its rules are now version 2, described in the derivation document. The liquidator figures count a basket's periodic interest sale on the same route as any other loan's.

Reads about one lending pair answer for one collateral asset. The zero address stands for all baskets together, so a pair read asked for it is refused by name, and the market summary leaves baskets out. Totals over a whole lending asset keep them.

The market depth and lending book are held back only for records in the public book. An order that is still reserved for someone does not hold them back. The source check that guards those reads now looks at each query inside a statement.

> Caveat: an edit to an offer does not restate a basket's assets, so the inbox row for an edit says they are not stated.
