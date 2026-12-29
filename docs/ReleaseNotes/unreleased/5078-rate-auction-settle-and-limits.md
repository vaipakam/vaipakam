## Thread — Rate auctions: name the bids to settle, and widen the borrower's limits (#5078)

After a rate auction closes, whoever settles it now names the bids whose loans should open, in any order and a few at a time. The close has already fixed the one rate, each amount and each share of the collateral, so the order changes nothing for anyone. A loan that cannot open at that moment is reported with its reason, changes nothing, holds back no other bid, and may be tried again until the auction's end time.

A bid loses its turn only for a reason of its own, such as the bidder's account being locked. A pair that asks for a higher access level than it did at the open no longer costs a bidder its turn. The settle is finished when every filled bid has had its turn, and only then, or at the end time, is the collateral that no loan took released.

While an auction is open, a move in a market reading no longer refuses new bids. The check a bidder makes before bidding now names what would keep the loan from opening at that moment, and the bidder decides. What the pair asks of a bidder is what it asked when the auction opened, or less where it asks for less today.

The borrower may widen the two limits it set at the open, the lowest liquidation line and the largest liquidation discount, for as long as a loan may still open. A limit can never be made narrower, no money moves, and one event states both limits before and after.

An auction's loans were sized at the open against the smallest loan the platform opens. That test is no longer repeated when each loan opens, so a small fall in the lending asset's price does not leave a bid of exactly that size behind.

Closes #5078.
