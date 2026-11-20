## Thread — What a position is worth, read in one place (#3667 Parts A and D)

Anyone can now ask the platform what a position token is worth now, and what stops it moving, in one public read. This covers a marketplace, an aggregator, an outside lending platform or a buyer about to trade elsewhere. The read gives the side and the holder, the loan's state, the principal outstanding, the collateral, and what a full repayment pays now. It gives both sides' values, the loan-to-value, the health factor and each asset's liquidity tier. It gives the due date and grace end, whether the loan is past due, and what is claimable, held for the position and owed to earlier sellers ahead of the holder. It also gives the token's state number, the earliest time it may move, and the route open on it.

Each figure comes from the read the settlement paths already use, so the read and the platform cannot disagree. A figure the platform cannot know now, such as a missing price, is reported as unknown and never as a guess. Every reason the token cannot move now is listed as the refusal the transfer check gives: the wait after value left the position, the holder's lock, an advance against it, or a flagged holder.

A lender position with an open advance now says so, both in this read and in the token's metadata, together with what the advance is owed now. That amount is paid ahead of the holder from whatever next arrives. While a recorded lender claim still waits to be split with an advance, its holder's part is reported as not yet known instead of as the whole claim. The metadata shows "Pending the advance's share" in place of a figure.

The platform now refuses its own position tokens wherever an asset enters a vault, and as the lending or collateral asset of an Auto-lend standing order, the same refusal every offer already met. A token sent to a vault directly backs nothing; its owner may still adopt it to withdraw it.

Advances #3667 (Parts A and D). The "check before you buy" page and the lapse of standing permissions on transfer follow separately.

> Caveat: the read states the platform's own figures only. It sets no price and the platform acts on no price it publishes.
