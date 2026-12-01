## Keeper — the exit-runner pass (#3752)

A borrower can leave an exit instruction on a loan. When the health factor falls below the borrower's level, the instruction sells the least collateral that repays the whole debt and closes the loan, or the least that brings the health factor back to the borrower's target and keeps the loan open. Anyone may run it. Until now nobody did, so an instruction did nothing and the loan drifted on to the liquidation the borrower set it to avoid.

The keeper now has a pass for this, `exitRunner`, which runs every minute on every chain with a Diamond, because the instruction has to act before a liquidation does. For each active loan it asks the contract's own preview whether the run is due. A loan the contract would skip right now is counted under its reason and not sent: the platform-wide pause, a price or health factor that cannot be read, a locked or replaced account, a market that is not calm, a collateral top-up that has to act first, and the rest. A pause of the loan's own lending or collateral asset is not one of those reasons. The exit opens nothing, so it runs under an asset pause the way a borrower's own repayment from collateral does.

For a due loan the pass reads the preview and the instruction's form again at one fresh block. It quotes a swap route for exactly the collateral the preview names, at the borrower's own tolerance, simulates the call and only then sends it: the close for a close instruction, the reduction for a reduce instruction. It makes one attempt per chain per run, on the due loan with the lowest health factor first, the one closest to liquidation; loans with equal health factors take turns. Each run line states how many loans carry an instruction, how many are due, every skip by name and loan, and what happened to the attempt.

The caller chooses only the swap route. The amount, the price floor and where the money goes are fixed by the loan and the borrower's settings, and the keeper receives nothing and pays only gas. The permissionless-steps ledger now shows both executors as keeper-backed instead of a recorded gap.

The pass ships disarmed behind `EXIT_RUNNER_ENABLED` as well as `KEEPER_ENABLED`, like every new pass. Arming it is the owner's call.

> Caveat: a run can still revert at inclusion if interest or the price moves between the simulation and the block. The keeper then pays the gas, and the next run quotes the loan again.
