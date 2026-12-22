## Rate auction — the borrower's bound on each loan's opening stamp (PR #4951)

A loan records the collateral's liquidation line and liquidation discount
when it opens and keeps them for its life. Every way a borrower agrees to a
loan carries a bound on those two figures, and the rate auction was the one
way that did not ask for it. Its loans were therefore built with a largest
discount of zero, which loan creation reads as "no discount accepted", so an
auction on collateral with a liquidation discount could never lend: its first
bid waited until the end time, when everything was released. No funds were at
risk, but the auction could not do its job.

The borrower now states both figures when opening an auction: the lowest
liquidation line and the largest liquidation discount they accept. They are
fixed for the auction, readable on its record, stated by the event that
gives the auction's loan limits, and carried on the borrower's side of every
loan the settle opens. The view that checks an open before it is signed
takes the same two figures.

An open, a bid and an improvement are refused while the collateral's figures
are outside the bound, with both the present figures and the bound named, so
no one's money is held for an auction that could not lend at that moment. If
the figures move outside the bound later, the settle reports the bid waiting
and opens it once they are back inside. If they never are, the bids and
the collateral stay held until the auction's end time, as for any refusal all
bids share, and are then released in full.

Advances #4132.

> Caveat: no app opens an auction yet; the screen that will must show both figures before the borrower signs.
