## A lock for every vault

The owner of a vault can lock it whether account protection is on or off. The owner's own transaction, a signed lock that anyone sends to the vault, or a keeper the owner approved for locking only does it, and it applies at once, also while the platform is paused.

A lock ends every withdrawal that waits. While the vault is locked nothing is withdrawn from it, the emergency withdrawal included, and no new position is opened from it. Money still arrives, and loans go on being repaid, claimed and settled.

With protection off, an unlock is asked by the owner and applies after the withdrawal delay in force when it was asked, 24 hours today. A shorter delay set later never brings it earlier. The owner can cancel it, and a new lock ends it. A recovery address stays where it is while the vault is locked.

A payout that waits also follows a raise of the account's delay: it waits the longer of the two, counted from when it was asked. The room of one vault, and its count of NFTs, refill in 24 hours at the longest.

The emergency withdrawal of a long pause is paid also when the limit's settings can't be read. It is then stated as uncounted. It never depends on how much gas the caller sends.
