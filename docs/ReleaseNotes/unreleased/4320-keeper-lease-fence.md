## Keeper — a stalled pass sends nothing once its lease lapses, and a new holder settles the nonces first (PR #4331)

The keeper's one-runner lease used to stop a second runner from starting
ticks, but not a pass that outlived the lease from finishing. A pass stuck on
a slow network call for more than ten minutes could still sign and send after
another runner had taken over, on the same key. This is the groundwork for a
standby keeper host that signs with the same key and takes over by itself.

Now every pass is fenced by the claim its tick made. Before each signature the
pass renews the lease, and only if the lease is still its own: the same runner,
the same acquisition, not yet expired by the database's clock. If not, nothing
is signed. Before each broadcast at least five minutes of the lease must
remain, measured on the machine's monotonic clock from when that renewal was
issued; otherwise the signed send is discarded and its nonce released.

A runner that starts a new acquisition settles the key's nonces on each
network before its first send there. It reads the counts from at least two
RPCs (the network's own and the new `NONCE_CHECK_RPCS` setting), clears the
record of nonces already mined, and fills every nonce the old holder may have
reserved but not sent with a zero-value transfer to itself. Until a network is
settled the keeper signs nothing there and the operators are alerted. The
state is kept in the keeper's private database (migration 0018), so a restart
during a takeover still finds it pending.

Because such a fill can replace a transaction the old holder sent, every wait
for a receipt now refuses a receipt that belongs to a replacement. Before, a
cancelled send would have read as landed.

The second machine itself runs only after a testnet failover drill.
