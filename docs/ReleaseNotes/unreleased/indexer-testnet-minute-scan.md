## Indexer: all three testnets scanned every minute

The indexer's one-minute trigger now scans Arbitrum Sepolia and BNB Chain testnet as well as Base Sepolia, so a missed or early webhook on any trading testnet waits at most a minute for the next scan instead of five. The chains that get the faster scan are listed by name in one place; mainnets stay on the five-minute backstop until their cadence is decided at launch. Connected clients read each chain's scan cadence from the indexer, so their freshness windows follow the change on their own. Maintenance passes keep their five-minute cadence.
