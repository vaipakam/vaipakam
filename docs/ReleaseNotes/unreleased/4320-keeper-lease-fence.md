# Keeper: a stalled pass sends nothing once its lease lapses (#4320, part 1)

The keeper's one-runner lease used to stop a second runner from starting
ticks, but not a pass that outlived the lease from finishing. A pass stuck on
a slow network call for more than ten minutes could still sign and send after
another runner had taken over, on the same key.

Now every pass is fenced by the claim its tick made. Before each signature the
pass renews the lease, and only if the lease is still its own: the same runner,
the same acquisition, not yet expired by the database's clock. If not, nothing
is signed. A runner that claims a lapsed lease, even its own, starts a new
acquisition, so an older pass of that same runner is refused too.

Before each broadcast the pass also checks that at least five minutes of the
lease remain, measured on the machine's monotonic clock from the moment that
renewal was issued, not on its wall clock. A send that waited longer than that
after its signature is discarded: nothing leaves, and its nonce is released.

This is the first part of a standby keeper host. The second, a new holder
reconciling the nonce record with the chain before its first send, follows;
until then the keeper still runs on one machine.
