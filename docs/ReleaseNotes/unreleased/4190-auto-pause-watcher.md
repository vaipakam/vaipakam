## Keeper — the auto-pause watcher (PR #4501)

The keeper machine gains a third process, the auto-pause watcher, started from the keeper's own attested bundle as `--auto-pause` under its own unit, env file, lease and key. Each minute it reads four signals on every network and, when one holds long enough to show a real fault, calls the Diamond's timed `autoPause` with a short fixed-form reason naming the signal, the asset and the figures. The pause ends by itself; every pause alert says when, and that a real fault needs a standing pause by the Pauser Safe before then.

The signals are: the price guard distrusting an open pair's asset for 15 minutes over at least three reads; an asset's withdraw room below 5% of capacity for 30 minutes; live code that no longer matches the network's storage-layout anchor, without the recorded owner's execution; and a vault or treasury record that says more is spoken for than the holder's balance, seen at two reads at least five minutes apart in different blocks. The first two alert only until the per-asset pause entry (#4498) is on chain, since pausing the whole platform for one asset is more than either justifies.

A code change whose owner-only step the recorded Timelock or admin took alerts that a record update is owed and never pauses; for the vault beacon, whose executions anyone may send after the wait, that step is the proposal the execution took. The watcher keeps the last block where the code matched and scans only from there after a restart. Any ownership move on a watched contract, and any gap in the watcher's own runs, alerts at once. A network with no anchor reports that it has none and never pauses on that signal, and a change the watcher cannot place (the code already differed when it first read it) alerts only. Where a second endpoint is set, a code change counts only once both agree.

The watcher's key holds `WATCHER_ROLE` alone. On a network where it holds any other role, or not that one, the watcher reads and alerts and sends nothing. It never runs beside the keeper or fee relayer key, and they refuse its key. Its settings are bounded, printed at start-up, and every change is posted to the operator chat. It keeps its state in the keeper's private database (migration 0022, which records every send with its reason and transaction) and writes nothing to the shared database. It writes a network's rows only once the keeper has adopted the same Diamond, so a new deployment is reset by the keeper as before, and it says when it is not watching a network for that reason.

It ships disarmed and disabled: the unit is installed with every kit and never enabled, and until `AUTO_PAUSE_ENABLED` is set it reads, counts and alerts, and sends nothing. The runbook is `docs/ops/KeeperMachine.md` §4c.

Advances #4190.

> Caveat: signals 1 and 2 alert only until #4498 lands; the withdraw-room signal's queue half waits for #4230.
> Caveat: the launch check's row refusing arming without an anchor is a separate card.
