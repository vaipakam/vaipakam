## Indexer, agent and app — the grace-period sale of ERC-20 collateral (PR #4615)

The indexer now records every grace-period sale order the Diamond posts
(`GraceSaleOrderPosted`) and how each one ended: cancelled by the holder,
taken down by a repayment or a cure, filled, cancelled at expiry,
force-cancelled at default, or stopped with its loan. The loan route serves
the loan's live order together with the agent's record of handing it to the
order relay. A new shared table holds that record per order hash.

The agent is the one sender of a grace order to the 1inch order relay. It
rebuilds the order from the chain by its hash, so an order posted by anyone,
however it was posted, reaches the relay the same way. The keeper's
hand-off right after it posts is the fast path (`/keeper/intent/posted`); a
retry pass over every open order is the guaranteed one, and it backs off and
stops when the order ends. The record says sent, acknowledged, failed (with
the reason) or ended, and is never moved back from acknowledged. An order the
agent's node does not show live yet is not sent and stays retryable; only
the indexer's end record or the order's own end time ends it. The pass
runs in a minute of its own, apart from the agent's other passes, and
ships disarmed behind `GRACE_SALE_RELAY_ENABLED`; networks the relay does not
serve (the testnets) record "network not served" without calling it. A
public read (`/intent/grace/relay-posture`) states whether the retry pass is
armed, whether the agent holds a relay key and which networks it serves.

The loan page gains a card for the sale. Anyone viewing an active ERC-20
loan sees the open order, who posted it, the collateral offered, its price
now, its end and any named buyer, and whether buyers are shown it: "yes"
only when the relay acknowledged it, "unknown" when there is no record or
the record failed to refresh. When buyers are not shown it, the card says
what stops the sending (the network is not served, no relay key, the
automatic sending is off) or that this could not be read. An order past its
end, or one whose borrower position moved after it was posted, reads as
unfillable, not as live. An order by anyone that cannot fill for now (a
default would now sell a whole lot, or the network is in its recovery time
after a sequencer outage) reads as posted but not fillable now. So does the
holder's own order while their positions are locked, which stops every sale
of the collateral that the holder chose; it can still be cancelled. When a
check could not be read the card says so. The
borrower position's holder can cancel the open order, their own or one
posted by anyone, opt the loan out of
(or back into) the order anyone may post, and post their own order. Inside
the grace period anyone can post the order anyone may post, with the route,
the collateral and the start and end prices the network reads now. The card
states that the collateral may not sell, that the loan can then be closed out
as a default when the grace period ends, and what happens to the collateral
in that default. Cancelling one's own order is
allowed without current Terms, since that order holds back a repayment.

Advances #3334.

> Caveat: no inbox notification yet for an order someone else posts on your loan; the relay pass stays dark until an owner arms it; the app does not call the agent itself after a post (the retry pass picks the order up within minutes once armed).
