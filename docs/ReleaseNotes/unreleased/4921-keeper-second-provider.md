## Thread — Keeper: a second read provider takes over by itself (stage 3 of a second read provider)

The keeper can now use every provider named for a network, not only the first. While the first one answers, nothing changes. When it stops answering, limits the keeper or falls behind the chain, the next one serves until the first is well again, with no restart and nobody at the machine.

A provider that is a few blocks behind can never make the keeper miss events. The newest block and the events up to it come from the same provider, and one that has not reached a block is not asked for that block's events.

The operator chat is told when a provider refuses the keeper's credentials, and when a provider has kept failing for five minutes while another one covers for it. It is told at once when a provider serves another network or its address cannot be used; such a provider is never used. It is told once more when a provider answers again. A message names the network and the provider's place in the list, never its address. Each machine's status also shows which provider answered last. All of this works while the keeper's databases are down.

The automatic pause watcher now confirms a changed contract with two different providers at the same block, taken from the network's own list, and decides nothing if one of them does not answer. Two addresses at the same company count as one. Its separate second-endpoint setting is retired. The watcher also tests that pair every few minutes and tells the operator chat when one stops answering. A watcher that still has the old setting refuses to start and says what to do, so nobody is left believing it is in use.

A standby that takes over still checks the keeper's account with two different companies before it sends anything. Each provider now answers that check for itself, so one that is covering for another is never counted twice.

No network has a second provider set yet, so the keeper reads from the same provider as before until the owner adds one. Advances #4921.
