## Keeper — one switch and one key per outside market-data source (#4077)

The keeper reads three outside market-data sources. CoinGecko and CoinPaprika feed the daily asset rankings, and CoinGecko and DeFiLlama feed the check that lets an asset reach the top confidence tier. All three were read through their free public access, which does not cover a commercial platform using them. Each source now has its own switch and its own key setting, shared by every pass that reads it, because a plan is bought from one source at a time. The switches are `MARKET_DATA_COINGECKO_ENABLED`, `MARKET_DATA_COINPAPRIKA_ENABLED` and `MARKET_DATA_DEFILLAMA_ENABLED`. The keys are `COINGECKO_API_KEY`, `COINPAPRIKA_API_KEY` and `DEFILLAMA_API_KEY`, set only in the keeper machine's env file. Every switch ships unset.

One rule decides how a source is read:
- A switch that is not on means no pass reads the source.
- With its key set, the source is read through its paid API.
- Without a key, a keeper with no mainnet RPC reads the public API as before, so testnets keep today's behaviour.
- Without a key, a keeper that serves a mainnet refuses the source by name. It says so once at start-up and again on every run. A mainnet uses a source only under a plan that allows it, and the key is the one sign of that plan the keeper can see.

The key never appears in a log line, an error or a stored row. CoinGecko and CoinPaprika take it in a request header. DeFiLlama's paid API takes it in the URL, so the keeper never prints that URL and removes the key from any failure text.

A source that is off or refused reads as a failed fetch already did:
- The rankings write nothing for it, so its stored rows age out and the app stops showing them.
- The confidence tier treats its check as failed, so no asset is raised to the top tier, and an asset already there drops back one tier on its next run.
- That pass now says once per run which source it could not read and why.

The confidence tier rule itself is unchanged. The asset rankings pass keeps its own arming flag, `ASSET_RANKINGS_ENABLED`, in front of the source switches.

Advances #4077. The badge's move to the platform's own liquidity tier and the app's handling of rankings as an optional extra line belong to the app's part of the card.

> Caveat: the paid hosts and key headers are the sources' published ones and should be checked against the plan actually bought before a mainnet source is switched on.
