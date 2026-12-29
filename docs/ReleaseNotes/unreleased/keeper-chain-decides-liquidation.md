## Thread — The chain decides whether a loan is brought back or closed

The contracts now decide what a liquidation does to a loan: sell a part of the collateral so the loan is healthy again and stays open, or close it. The keeper reads that decision and the amount to sell from the chain, and no longer works out a part of its own.

One consequence is easy to see in the keeper's log: each liquidation it sends names the decision, "bring-back" or "close". The route that pays off the whole loan at once is only tried when the decision is to close.

Three things the keeper used to do are retired, because the contracts changed underneath them. It no longer sends a liquidation without a selling route in the hope that the contract pairs the loan with another one, since a liquidation no longer looks for a pair. It no longer records how often such a pair was available, since the time window that record measured is gone. And it no longer has a setting for how unhealthy a loan may be before a part sale is skipped.

> Caveat: the keeper does not look for pairs of loans that could be matched with each other. Matching is switched off on every network, and a finder is separate work. The database tables of the retired record stay in place, unused.

The settings `PARTIAL_LIQ_MIN_HF_BPS` and `MATCH_AVAILABILITY_ENABLED` do nothing any more and can be removed from a machine's file at any time.
