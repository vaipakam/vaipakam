## The 0x and 1inch adapters call one fixed contract

The two adapters that sell collateral through 0x and 1inch now take one
address when they are deployed: the contract that venue asks us to approve,
which is also the contract its quotes tell us to call. The adapter approves
and calls that contract and nothing else, and refuses by name a quote that
points anywhere else.

Before this, each adapter kept a list of contracts it was allowed to call,
which governance had to fill and keep up to date. Our 0x quotes always name
0x's allowance holder, but the deployment steps filled the list with other
0x contracts, so every sale through 0x would have been refused and sold
through the next venue instead. There is no list any more, so there is
nothing to fill in wrongly and nothing to keep up to date when 0x releases a
new version.

The adapters no longer have an owner or any setting. If a venue ever moves
its contract, a new adapter is deployed and registered in place of the old
one, by the same governed step and wait as any other change of route. Until
then that route is skipped and sales use the others.

A new read-only check compares each registered adapter with a live quote
from its venue. The deployment guide asks for it after the adapters are
registered and again before launch.

The adapter for Uniswap V3 style venues works with both kinds of router in
use. Some networks run the newer router, whose call has no deadline of its
own, and some venues keep the older one. The deployment reads which kind the
router is and refuses one that is neither, so a venue can't be registered with
calls its router does not know. On both kinds the swap runs in the
transaction that asks for it, so it needs no deadline of its own.

The adapter for Balancer is removed. No network used it, and nothing could
quote it reliably. The flash loans a liquidator may take from Balancer are
not touched.

Funds move as before: a sale approves the exact amount for one call, the
approval is cleared afterwards, and anything unsold goes back to the seller.
