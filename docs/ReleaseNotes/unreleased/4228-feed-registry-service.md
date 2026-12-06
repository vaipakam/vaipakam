## Keeper — the feed registry service (#4228)

Each chain's feed registry now has a service that keeps it in step with the chain's reviewed bindings file. Once a day, for every chain whose installed release carries a bindings file, it reads Chainlink's directory for the chain, compares the bindings with what the registry holds, and proposes the adds, changes and removals that a proposer may make. Every proposal records the hash and date of the directory file it was checked against, waits the registry's delay in public, and can be vetoed by the Pauser Safe in that time. The service executes its own proposals once the delay has passed and withdraws any of its own that the plan no longer makes.

It proposes only low- and medium-category price entries. A high, new or custom category is reported for the owner, and rate entries are never touched. A change or removal of a token with open loans is reported for the multisig instead of proposed; an add goes ahead, because a loan's liquidity is fixed when it opens. More than three removals on one chain in one run are all held for a person. A binding the directory no longer agrees with is never proposed and its registry entry is kept, and the report asks for the bindings file to be re-drafted. A change the Safe vetoed is never proposed again.

The service runs on the always-on machine beside the keeper, with its own key, env file, memory cap and units, from a named commit on main. It ships disarmed: nothing runs until the owner appoints its key as a proposer on each chain and an operator enables its timer. The steps are in `ops/feed-registry/README.md`.

Closes #4228. Advances #2880.

> Caveat: where the service runs for mainnets is the same open question as the sanctions services' host (#2443). The Polygon RPC variable, `RPC_POLYGON`, is a new name. BNB Chain has no bindings file yet, so the service never runs there.
