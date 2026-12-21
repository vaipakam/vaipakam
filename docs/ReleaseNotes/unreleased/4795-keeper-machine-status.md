## Keeper machines report their own state, and the standby checks it could take over (#4795, PR #4800)

Closes #4795. Advances #4429.

The keeper runs on one machine at a time, with a stopped standby beside it.
Until now the only way to know which build each one ran, whether its updater
worked, or whether the standby could take over was to log in and read the
journals.

Each machine now keeps a private status row in the keeper's own database:
whether it holds the one-runner lease or was turned away (naming the holder),
the build it runs, the address it signs with, and when its updater last ran
and how that ended. The machine holding the lease raises an operator alert
when the standby says it is not ready or stops reporting, or when an updater
fails or stops running. Each alert clears once the problem is gone. A sent
alert means Telegram accepted it; whether anyone read it is checked by hand.

The standby gets a readiness check on its own five-minute timer. It reads the
lease without ever taking it, checks that its key signs as the same address
as the holder's, that each network's RPC answers for the right chain and that it has an RPC
for every network the keeper ran on in the last hour, that at least two RPCs
answer for each network's nonce takeover, that the indexer has settled on the
Diamond it names, that
its updater is running, and that its arming switches match the keeper's. It
records ready or not ready with every reason. When no machine holds the lease,
it alerts the operator that the keeper is running nowhere; it never starts the
keeper itself. A status command prints every machine's row and, per network,
the last scan of that network, the last send the RPC accepted and the last
skip with its reason.

Both switches, `OPS_STATUS_ENABLED` and `STANDBY_READINESS_ENABLED`, ship
off, and the readiness timer is installed but never enabled. Nothing here is
public, sends a transaction or moves funds. The new private table must be in
place before this code reaches a running keeper, since the keeper declines
every tick while one of its migrations is missing.
