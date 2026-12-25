## Thread — Deploy checks follow the current rules

The scripted user flows that check a fresh deployment now follow rules the platform gained after they were written. Their test users accept the Terms in force before they open anything. The borrower's own swap-to-repay waits until the platform says the borrower may act from the vault. A withdrawal that the withdrawal limit makes wait is checked as queued, refused before its time, and released afterwards. The opening fee is checked as it is charged today, and the keeper flow grants an action a user can still delegate and checks that a retired one is refused.

One wallet may match offers only as often as its matching allowance lets it. The range-match flow now checks both sides of that rule: an immediate second match by the same wallet is refused, and the second match goes through once the allowance has refilled. Waiting times and limits are read from the contracts, never written into a test, so a changed setting does not make the check wrong.

A rehearsal no longer shows a skipped check as passed. Each module's row in its report states how many scenarios were skipped, which ones and why, and a module that prints no result counts as failed. The rehearsal runs its longer fork scenarios on every copied network before the first flow moves the clocks forward, because those scenarios read real price feeds that go stale after a long wait.

The gas price that BNB testnet needs is now set by one shared rule. The deploy script already used it; the hand steps of a deploy plan run outside that script and did not. Every transaction such a step sends now takes its own network's price, and nothing carries over to a step on another network.

The keeper's rehearsal accepts the keeper's main on switch in the list of switches a deployment names, since a rehearsal always runs the keeper switched on. The fork scenarios read who holds a position from the position token's own contract, where that record now lives.

The local development chain's setup script keeps the compile record it built, so its later steps no longer compile everything again, and its seeding step carries enough gas for the price reads.

> Caveat: the flow where a keeper acts for a user under a delegated action is covered by contract tests only until a new scripted flow is added.
