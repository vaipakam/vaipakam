## Thread — A network key of its own for each service (PR #5165)

The indexer, the agent and the mesh watcher used to read each network through
the same stored address, so their use could not be told apart at the network
provider, and replacing the key of one meant replacing it for all three. Each
now names a stored entry of its own. The apps' read proxy already had its own.

Nothing inside the services changes: only which stored entry each setting
points to. The deploy check already looks up the entry a service's own
configuration names, so it keeps refusing a publish while an entry is missing.

The six new entries (agent and mesh watcher, on each of the three testnets)
have to exist before those two services are published, because the publish is
refused otherwise. The fresh-deploy guide and the deployment runbook list them.
A test holds the rule for every network with a deployment.

> Caveat: networks without a deployment keep one shared entry between the indexer and the agent; each gets its own when that network is deployed.
