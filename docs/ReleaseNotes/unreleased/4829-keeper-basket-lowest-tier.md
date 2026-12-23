## Keeper: the basket steps pass over assets below the lowest basket tier (PR #4944)

Advances #4829.

The contract checks at every basket fill that each asset the borrower pledges meets the lowest liquidity tier allowed in a basket, but neither basket preview reports it. Without a check on the keeper's side, a borrower's basket offer pledging a thinner asset would use a preview and a simulation on every run, each refused.

Before the basket steps start, the keeper now reads the lowest basket tier and the effective liquidity tier of every asset the borrower basket offers pledge, in one read. Both steps, the basket match and the basket slot fill, take their borrower offers through that one filter, so an offer pledging an asset below the tier reaches neither. An asset whose tier could not be read counts as below, the way the contract reads it. If the setting itself cannot be read, both steps wait for the next run instead of guessing. The run's log states how many offers were passed over.

Every basket read the matcher makes may use at most a quarter of the time left in its run. A slow or stuck basket read therefore cannot take the time the ordinary matches, the Auto-lend fills and the rolls need.

The contract remains the judge: this only keeps the steps' preview and send budget for offers it could admit. Both steps are still disarmed behind their own switches, and nothing here moves funds.
