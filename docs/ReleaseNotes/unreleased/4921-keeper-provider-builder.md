## Thread — Keeper: one place builds every chain client (stage 1 of a second read provider) (PR #4925)

The keeper reads each network through a single provider, so when that provider is down or limiting requests, every pass on the network skips its work until it recovers. A second provider needs more than a list of addresses: a pass must not mix one provider's older answers with another's newer ones, and a transaction must not be sent twice because the second provider had not seen it yet.

This is the first of three stages. The keeper's settings can now name several providers for a network, in order, and one module turns that list into a client. Every pass and every host tool that reads or sends on a network's own provider goes through it. The addresses are held inside that module, so no pass can build its own connection, and a check in the keeper's typecheck refuses one that tries.

The module also holds the rules the later stages rely on. A timeout, a failed connection, a rate limit or a server error counts against the provider; the read fails, as it does today, and the next read may go to the next provider. A revert, an empty result or "not found" is the chain's answer and never moves on. A provider whose head falls well behind what the network has already served counts as lagging. A decision can be held to one provider and one block.

Only the first provider in each list is used for now, and that is fixed in code, so behaviour is unchanged for every network. The one visible difference is a new operator alert when a provider refuses the keeper's credentials; it names the network and the provider's position, never its address.

The private submission endpoints, the nonce-check endpoints and the auto-pause second reader keep their own lists. The sending rules and the agreement check for auto-pause come in the next two stages. Advances #4921.

> Caveat: a second provider named in the settings is counted and logged, but not used until the third stage.
