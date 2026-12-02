## Lender panel: the share of Auto-lend money lent, per lending asset (PR #4149)

The lender panel now also states, for the lending asset, how much of the money in Auto-lend slots was lent over the last 30 days, across all pairs. It is per lending asset and never per pair, because one lending balance serves every pair with a slot: a per-pair figure would count the same money several times. Money in offers on the book is not in it; the time-to-fill figure above covers that.

The indexer reads the market ledger once a day per lending asset, at a block the chain calls settled, and stores lent from slots and available with the block, its time and whether it was settled. One network is read per hourly run, the first still lacking that day's reading, and the reads are asked of the run's allowance before they are sent. The assets are those the ledger has reported a lending balance or a slot for.

Each day's share is lent from slots over lent plus available. The figure is the mean of those daily shares, rounded down. A day with no reading is left out, never filled in, and a reading that held no Auto-lend money has no share and is counted on its own line. Below 20 days with a share it says there is not enough activity. When the latest reading is older than yesterday it states no figure, because the missed days are not known to be quiet. The answer carries every reading, and the shared parser recomputes the share from them and refuses an answer whose stated share differs.

Advances #4145 (part 2a).

> Caveat: the readings are live contract state, so a restore of the index clears them and the history starts again; the figure reads "not enough activity" for 20 days after a restore.
