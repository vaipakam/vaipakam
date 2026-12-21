# Keeper: the basket match step passes over legs below the lowest basket tier

Advances #4829.

The basket setting for the lowest liquidity tier a basket leg may have is checked by the contract at every fill, but the basket match preview does not report it. Without a check on the keeper's side, a borrower's basket offer that pledges such an asset would use one preview and one simulation on every run, each refused.

Before each basket walk, the keeper now reads the lowest basket tier and the effective liquidity tier of every asset the basket offers name, in one read. A pair whose borrower pledges an asset below that tier is passed over without a preview. An asset whose tier could not be read is treated as below, the way the contract reads it. If the setting itself cannot be read, the basket step waits for the next run instead of guessing. The run's summary line states how many leg assets were below the tier.

The contract remains the judge: this only keeps the step's preview and send budget for pairs it could admit. The step is still disarmed behind its own switch. The keeper has no basket Auto-lend slot step yet, so there is nothing to change there.
