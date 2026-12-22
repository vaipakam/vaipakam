## Keeper — the collection run for an allowed side (PR #4760)

A holder can now allow anyone to run their side's collection once the loan is repaid (#4736). The keeper backs that step as step 9 of its protocol upkeep pass. It reads the indexer's record of each allowance, and for a repaid loan whose allowance is still in force and whose claim nobody has taken yet, it calls the run. The payout is the holder's ordinary claim, paid into the holder's own vault. The keeper names no recipient, moves no value of its own and is paid nothing.

Every decision is the chain's own. Before it runs a side, the keeper reads the allowance (the holder it names and whether it is still in force), the loan's status, whether the side's claim was already taken, and the chain's switch for these runs. A run counts as done only when its receipt carries that side's own run event. If the holder claims, or the allowance lapses, between the read and the send, the keeper treats it as a race and not a fault.

The step stops reading an allowance once nothing can ever be run for it: the allowance was used, withdrawn or lapsed because the position moved, the claim was taken, or the loan ended in a state other than repaid. A default, a liquidation or a settlement stays the holder's own claim. An allowance on a loan that is still open keeps waiting. The record of where to read from next only moves past an allowance on what the chain's finalized block shows.

The step sends at most three runs a chain each hour, from a starting point that moves each run. It ships disarmed: it needs `CLAIM_RUN_ENABLED` as well as `PROTOCOL_UPKEEP_ENABLED`, and it does nothing on a chain whose switch for these runs is off. The run's log line says so when that is the reason.

Closes #4738.
