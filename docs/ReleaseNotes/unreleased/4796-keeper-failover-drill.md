## Keeper failover drill recorded (PR #4831)

The keeper's move from its main machine to its standby and back was drilled on the testnets. Only one machine ever sent transactions: the standby declined while the main machine held the keeper, and each hand-over waited for the old hold to lapse before the new machine sent anything. The transaction counters on every test network lined up after each hand-over, with nothing to repair.

The keeper was paused for 10 and 11 minutes during the two hand-overs, as designed. The standby machine proved too small to run the keeper for long: it missed its time limits in most rounds while it held the keeper. The operations runbook now records the drill and says that a standby needs at least 2 GB of memory.

Closes #4796
