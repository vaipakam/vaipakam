## Keeper rewards: bounded sizing and a per-call ceiling (PR #4409)

A keeper reward is now sized at a gas price that has a ceiling: the network's base fee plus a governed priority fee per gas, set for each network. On a network whose base fee is zero, that priority fee is the whole price. A governed ceiling also limits how much VPFI one reward pays. A reward above that ceiling is reduced to it.

The reward's paid event now states the gas price the reward was sized at, and whether the per-call ceiling reduced it. Both settings have defaults (2 gwei and 50 VPFI) and bounded setters that only the admin can call.

Closes #4350
