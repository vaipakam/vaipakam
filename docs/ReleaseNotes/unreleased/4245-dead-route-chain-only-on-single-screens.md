## Indexer, agent and app fixes — a single-position screen states a dead route only from the chain (PR #4254)

The design ruling on #4245 says a screen about one position, the kind that offers "cancel to close it out", states that a route is dead only after asking the chain, and that lists use the indexer alone. The loan-sale and offset cards used the indexer's verdict as a fallback when the chain read failed. Now they say they cannot tell instead. The refinance card states the indexer's reason, that the position moved, only for a request the chain itself says no longer stands.

The ruling also says "cannot tell" is never presented as "can still be taken". The offer list and the marketplace used to show a position-bound row whose verdict the indexer could not give exactly like a live one. That row now says the app cannot tell whether it can still be taken, and that the review checks before anything is sent. The accept button stays, because the review and the protocol decide. A row from an older indexer that sends no verdict at all is treated the same way, unless its other markers show it is tied to no position, and the wording says "if it is tied to a loan position" because such a row may not be.

Part of #4245 (PR #4254).
