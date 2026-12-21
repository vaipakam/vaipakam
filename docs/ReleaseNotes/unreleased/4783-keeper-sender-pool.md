## Keeper sender pool: one decider, several sending wallets (#4783, PR #4784)

Closes #4783.

The keeper sent every transaction from one wallet, one nonce after another. A
single send stuck at a low fee held every later keeper send on that network
behind it, and on a falling market those are the liquidations.

The keeper can now send its health-factor liquidations from a small pool of
extra wallets. One keeper still decides what to do, under the one-runner
lease; the pool only adds senders. Each loan is always sent from the same
wallet, chosen from its loan id, so two wallets never act on one loan. Every
other keeper step keeps the main keeper key. Each pool wallet has its own
send queue, is checked at a lease takeover like the main key, and gets its
own low-gas alert. The pool wallets are funded with gas only. Like the main
keeper key today, a pool wallet receives the liquidation incentive the
contract pays to whoever sends a liquidation, for the loans it sends; each
liquidation event names that wallet as the liquidator. Nothing moves those
incentives on automatically yet.

It ships switched off. It needs both the `SENDER_POOL_ENABLED` switch and the
`KEEPER_SENDER_KEYS` keys on the keeper machine. A pool that is switched on but
cannot be used sends everything from the main key, as before, and raises one
operator alert. The number of liquidations sent per network per run is now a
setting, `LIQ_MAX_SUBMITS_PER_TICK`, still 12 by default and at most 100. Each
wallet still sends at most 12 a run, so a higher figure is reached only across
the pool. On a network where the flash-loan discount route is switched on,
liquidations stay on the main key, the only one that route accepts.
