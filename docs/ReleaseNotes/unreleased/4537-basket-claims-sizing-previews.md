## Basket loans: claims one asset at a time, sized sales and matching previews (#4537)

After a basket loan closes in kind, the borrower's claim now moves each held
asset on its own. If one token refuses the transfer, that asset stays recorded
and locked for a later claim; the other assets, and any cash owed, are paid by
the same claim and only once. The loan is settled when nothing is left for
either side.

A partial liquidation of a basket sells what its health target needs, within
the ceiling every partial liquidation follows, and becomes a full close when
the remainder would be too small to keep open. An exit instruction that reduces
a basket finds a workable size with coarse token units too, and the smallest
partial repayment is one figure for every route.

The previews of a basket match, a slot fill and a partial repayment give the
same answer as the step they describe. A basket loan's lending asset must be
one with a live market.

VPFI that waits in a vault for someone else's basket claim does not count
toward the vault owner's fee tier.
