## alpha05: search the chain for a wallet's history when the index is down

When the activity index cannot be read, the Activity page now offers to
search the chain itself. The search reads the protocol's own contracts from
the newest block back to the deployment, 2000 blocks at a time, through the
app's read service and never through the wallet. It shows how far it has got,
can be stopped and continued, and says exactly which blocks it covered or
where it stopped.

It finds the events whose details name the wallet and the position tokens
sent to the wallet, which is how a bought position is found. The page says
what it cannot find: an event on a loan the wallet held that does not name
the wallet, and any amounts. Events the app could not read are counted, not
dropped. A seller claim the search finds is remembered, so the claims list
reads that loan from the chain while the index stays down.
