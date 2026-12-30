## Keeper: refusals are read as the contracts state them

When the keeper asks whether an Auto-lend slot can fill a request, the answer now names the exact rule that refused. The keeper reads that name. A refusal that is about the slot itself (its owner's account is locked, one of its assets is paused, its owner's risk settings do not admit the pair) ends the slot for that run, and one that is about the request only passes over that request, so other requests are still tried. While a network is closing, the fill passes stop for the run instead of asking about every pair.

Two sale passes say more plainly why a loan is left for now: nothing of its collateral is left to sell, the holder's account is locked, another sale of the same collateral is already live, or the network is recovering from an outage. None of these is reported as a fault.

The watcher for unusual withdrawals now says that no withdrawal room applies to an asset where that is so, and does not judge the zeros the contract gives in that case.
