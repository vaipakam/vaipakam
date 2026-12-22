## Indexer, agent and app fixes — An order nobody can take leaves the book (#4734)

A borrower request due by a date loses a day of term each day. When it also asks for interest payments on a schedule, the protocol refuses it once the days left are no longer more than the schedule's interval: a monthly request stops being takeable one second after 31 whole days are left, and nothing happens on chain to say so. Until now such a request stayed in the shared book and could show as the best bid when nobody could take it.

The indexer now stores, for every signed order and every offer posted on chain, the shortest term its interest schedule admits (migration 0165), and applies one rule wherever offers are ranked or counted: the signed book, the market summary behind best rates and counts, the open offers list that leaves out expired offers, and the nearest matching offers. The maker still sees the order in their own list, so it can be cancelled. An offer whose schedule has not been read yet is held back by nothing, as before.

Two gaps around the upgrade are closed. One malformed stored order can no longer stop the migration that dates public orders before the later step removes it. And an order that the release being replaced stores after the migrations have run is left out of every shared read, because it lacks the new figure; its signature covers the older order and could never be filled. Best rates and counts are recounted once for every pair when the new release starts, so a figure the replaced release counted under the old rules does not stand.

A check in the indexer's typecheck refuses a new read that places offers by their term without this rule, unless the read states why it does not need it.

> Caveat: an open offers list asked for without leaving out expired offers, and an app reading offers straight from the chain while the indexer is unavailable, still show such a request; taking it is refused with the protocol's own reason. The maker's own list shows it as open.
