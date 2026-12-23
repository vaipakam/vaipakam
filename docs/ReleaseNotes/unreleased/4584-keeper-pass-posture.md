## Keeper: whether each pass is on, readable outside the keeper (#4584) (PR #4944)

The app could only say "not known" when asked whether a keeper runner, such as the standing instructions or the exit runner, is on. The keeper keeps that fact in its own run record, and nothing outside the keeper may read that database.

Each time a keeper pass decides whether its switch is on, the keeper now also writes that decision into a new table in the shared database, one row per pass per network. Where two passes share one schedule slot, as the position upkeep and the fallback end do, each has its own row from its own switch. The row holds the pass name, on or off, how often the pass runs, when it was written and which keeper build wrote it. It never holds a setting's value, a figure or a wallet. A run that made no switch decision writes nothing, so its row grows old instead of claiming a state nobody decided. The indexer will serve these rows for the app and read a row older than the larger of 15 minutes and three intervals as unknown; that route is a separate change.

Each write carries the same epoch guard as the keeper's other writes to shared tables. A report from a process still serving a Diamond the indexer has left is refused, not written. A failed write is logged and never affects the pass.

The matcher's held-payment re-commit step now reads its own switch as a step of the matcher pass, as other passes' steps already did. Before, an unset step switch recorded the whole matcher run as switched off, so the new row would have read off while the matcher was running. A check now refuses any pass that judges its own switch more than once.

Advances #4584 and #4582.
