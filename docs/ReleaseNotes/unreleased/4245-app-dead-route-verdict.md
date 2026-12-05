## Indexer, agent and app fixes — the app asks the chain whether a moved position's route is dead (PR #4251)

A position NFT can always be transferred, but a protocol route bound to it (a lender sale listing, a preclose offset, a collateral listing or a swap-to-repay order) can complete only while its token has not moved since the route opened. Until now the connected app learned whether a route was dead only from the indexer, which works it out from the transfers it scans. The Diamond now serves the rule itself (`isPositionRouteDead`, the same rule its permissionless teardowns apply), so the app asks the chain first.

The loan-sale and offset cards on a loan's page ask the chain's read for the route they have just found open, and fall back to the indexer's verdict only when that read fails. An answer neither source gives is still stated as unknown, never as "still live". The NFT verifier now states each token's own verdict beside the general rule. If the token has moved since its route opened, it says the route can no longer complete and anyone can cancel it to close it out. If the check does not answer, it says the app could not tell.

The read answers "dead" for a token with no route at all, so the app asks it only for a route it has established is open. The offer lists still read the indexer's verdict, so they need no chain read per row. The refinance card already reads the chain's own record of the request and is unchanged. The shared position-NFT library gains the call and the read, so the keeper, indexer and apps build it the same way.

This is the app part of #4245 (PR #4251). The keeper part shipped with #3336, and the indexer part follows separately.
