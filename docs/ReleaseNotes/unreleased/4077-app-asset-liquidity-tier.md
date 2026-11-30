## Indexer, agent and app — a pasted token's line comes from the platform's own liquidity tier (PR #4079)

When a user pastes a token address that isn't on the suggested list, the connected app now states the platform's own liquidity tier for it. The tier is read live on chain: the tier the token's pools measure, the platform's confidence cap for the token (tier 1 until its off-chain liquidity check raises it, so it is never presented as a check that ran), and the lower of the two, which is the one that applies. Tier 0 is stated as a depth reading only: whether a token counts as liquid and how a default settles are separate rules, so the line promises neither. A tier that can't be read says so and is never shown as 0.

An outside market-size rank is now only an extra line. It comes from the lists the keeper stores and the indexer serves, shows only while a source's list is fresh, and names its source. With no list, nothing is said about rank, and a missing rank is never a warning.

The browser no longer calls CoinGecko itself. That call used free access without a key, which doesn't cover a commercial app showing the result, and no switch covered it. The CoinGecko host also leaves the app's connection list.

Advances #4077 (the per-source switches and the launch check are the keeper's and governance's parts).
