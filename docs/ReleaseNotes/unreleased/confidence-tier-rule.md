## Keeper — the published rule for an asset's confidence tier

The keeper decides an asset's confidence tier, which caps how much a new loan against it may borrow, from the platform's own sale routes. The owner approved a new rule for it on 2026-11-29, with security's additions, and the keeper now follows it. Outside market data no longer decides any tier.

Each run asks every enabled sale route what a sale of each tier's test size would net. The measured step is the highest size that clears the slippage limit on at least one route. A run in which no route answers is no evidence and changes nothing. Runs come every minute, each starting at a random point in its first 20 seconds, so their times cannot be predicted.

A step up comes one at a time. The routes and the chain's own measurement of the same sizes must both confirm the step's depth for 24 hours, or for 7 days to reach the top tier. Time across a gap of more than 15 minutes between runs with evidence does not count, and a missing run does not end the count. A run that does not confirm the step ends it. A step down happens at once, by as many steps as the routes measure, and never waits for the chain. Each time can be set longer by the operator, never shorter.

DeFiLlama and CoinGecko stay optional, each behind its own switch and key. They are asked only about an asset the routes measure at the top tier. A clear answer against the asset holds it one step below the top at once. That means DeFiLlama finding it listed as collateral on no curated venue on that network, or CoinGecko not listing it or putting both its market cap and its volume under their thresholds. So with DeFiLlama on, an asset that no curated venue lends against on that network is held one step below the top. A "not found" from CoinGecko is a clear answer against; a failed request is not, and holds nothing back. A source that has given no clear answer for 7 days counts as off, which every run says and the operator chat hears once a day. Before this change, a source that was off or failed held every asset below the top tier.

The pass keeps its evidence in the keeper's private database, where no other service can write it, instead of the shared one. It always measures and records. It sends a tier change only when its new switch, `LIQUIDITY_TIER_ENABLED`, is on, which it ships off. Every change it would make is logged with the evidence behind it either way. The settings `LIQ_CONFIDENCE_MIN_CHECKS`, `LIQ_CONFIDENCE_MIN_WINDOW_DAYS` and `LIQ_TIER3_DISABLE_DEFI_LISTING` are gone.

There is no on-chain governance lowering of a tier yet. When one exists, the keeper will read it as a second ceiling beside the chain's own measurement.

The 30 days before a new top-tier asset counts toward the exposure limit is the contract's part of the rule and comes with the second wave.
