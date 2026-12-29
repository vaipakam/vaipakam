## A record of failed sales ends when the loan is well again

When every listed route of a liquidation or an overdue close-out fails, the
sale is undone and recorded. A second failure at least ten minutes later may
close the loan by handing over the collateral itself.

That record now ends when a step brings the loan back: more collateral, which
includes the top-up that takes a loan out of the hand-over state, or a partial
liquidation. It ends only when the health factor then reads 1 or more and the
loan is not past its grace period. A later fall starts a new record. An event
states each end with the health factor that was read.

The ten minutes, and the time after which an old record no longer counts,
leave out paused time and the time of a network outage with its recovery
window, because no sale can run then. The view that reports the opening time
gives the time counted this way.

No funds move in any of this.
