## Keeper standby moved to a larger machine, drilled again (PR #4845)

Advances #4796.

The first failover drill showed that the 1 GB standby could take over but could not keep up while it held the keeper's lease. The standby role has moved to a machine with 5.9 GB of memory, set up with its own runner name, its status and readiness reports on, and its keeper stopped until needed. The old standby's keeper settings were destroyed.

A second testnet drill ran clean: the new standby declined while the primary held the lease, took over within the lease's 10-minute expiry when the primary stopped, ran five ticks with no missed deadlines, and handed back. The runbook records both drills. The mainnet machines still need their own drill before mainnet arming.
