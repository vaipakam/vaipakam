## Indexer and lib — basket loans part E (indexer, lib)

Basket loans pledge two or three ERC-20 collateral legs, and their
single-collateral fields are empty. The indexer now keeps those legs: a new
table holds each basket loan's and basket offer's legs, read from the
Diamond's own collateral views at the pass's settled block, with a record of
when each was last read and what the read found. A holder is read again only
after an event has touched it and the settled block has reached that event,
so a read never stands in for a state it did not see.

The loan and offer routes now carry a `collateralLegs` field. It is empty
(null) for single collateral. For a basket it is either the legs as last
read, with the block they were read at, or a plain statement that the legs
have not been read yet, which is never served as "no collateral". A database
before the new migration answers the same way rather than failing.

A basket is no pair, so it never counts toward a pair's depth or best rates:
the market summary leaves basket offers out, the nearest-counterparty route
answers a basket offer with the reason `basket`, and the rate-candle route
refuses the zero collateral address instead of charting baskets as a market.

The basket switch is published in the indexer's settings snapshot, refreshed
whenever the switch changes, so a reader can say whether basket offers may be
posted now.

The shared library gains the basket valuation the design states: each leg's
opening cap is the lower of its tier cap and the lender's cap, borrowing power
counts the weakest tier's capped part only up to a governed share of the rest
(the limit does not apply when every leg is in one tier), the health factor
adds each leg's value at its liquidation line over the debt, and every figure
is unknown when any leg's price is not vouched, never with that leg counted
as zero. Its tests are the design's worked figures.

Each leg also carries its line bound, the lowest liquidation line a lender
accepted for it: a basket offer states it in its leg event, and a basket
loan's is read once from the loan's own leg view. The tier and line each leg
was stamped with at opening are kept beside the loan's legs. A basket loan
that is liquidated or defaulted is marked defaulted, with the same
notifications and side-table clearing as a single-collateral default; a
reduce keeps it open and re-reads its principal. Statements show each leg
sold, the sale's costs, the keeper's bonus, the lender's share and the
borrower's extra, and a reduce's interest is stated once.

Advances #4537. Deferred: the app screens that show a basket's collateral
and the basket accept screen come in a later part.

> Caveat: the legs between events are as fresh as the indexer's last settled read, not the live chain.
