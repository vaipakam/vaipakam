## Thread — The chain checker names a loan that no longer exists (#4430)

The hourly chain checker compares the indexer's active loans with the chain. When the indexer still listed a loan that the chain does not hold, for example after a chain reorganisation removed it, the checker reported it as a loan that is active on the chain but missing from the chain's own active list. That pointed the reader at the contracts when the stale row was in the index.

The checker now tells the two apart by the loan record's own number. A loan the chain does not hold is reported as active in the index with no such loan on the chain. An answer for a different loan than the one asked for is refused, and the loans part is then reported as not checked.

If the chain's own active list names a loan it has no record of, the checker reports that as its own difference and still compares every other loan.
