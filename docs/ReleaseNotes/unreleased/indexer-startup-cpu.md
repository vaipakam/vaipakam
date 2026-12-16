## Indexer starts within Cloudflare's startup limit again

The indexer built every event's topic hash when the Worker loaded, once per facet that repeats the shared events. As the contracts grew, that work passed Cloudflare's startup CPU limit and the fresh testnet deploy's indexer publish was refused, leaving the live indexer on an older build.

The table of events is now built the first time a log is decoded, and each distinct event signature is hashed once. Measured locally, the Worker's startup went from about 1.8 seconds to about 0.1 seconds. What the indexer decodes is unchanged.
