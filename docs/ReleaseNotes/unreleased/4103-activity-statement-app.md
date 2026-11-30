## App — The activity statement page

The app now has a statement page, reached from Activity. It lists the connected wallet's payments and receipts on the network it is reading, for a period of up to one year. There is one row for each money event, with the amount, the value at the time where the index has a price, and the loan and transaction it belongs to. The reader picks a period from a preset (last 30 days, last quarter, this year so far, last year) or two days of their own, and can narrow it to one asset or one loan. A period over one year is refused on the page with its reason, before anything is asked.

Everything the page shows is the index's own figures; the page computes none. Where a cell is empty, the page gives the index's reason: a price not kept for that event, not read yet, not trusted at that block, no price for the asset, or an amount no event states (the opening fee, a loan sale's price, a full swap-to-repay's receipt). A row whose party the index derived from who held the loan side says "Derived", and a row where two holders fall in the same second says it is a tie. The statement's own limits (how far the index has read, an event it could not read) are listed above the table. Totals cover the whole period, per asset and direction, and say when they are incomplete.

With a loan chosen, the page also shows that loan in the period: the wallet's sides, the terms, whether it was still open at the end, any seller claim, and anything held for the lender and not yet claimed. Two downloads hold the same rows: a CSV streamed by the index, and a JSON file the page joins from every page of the statement. If a very busy period stops the JSON file early, the page says so.

The page's words are in all ten languages. Closes #4103.
