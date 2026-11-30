## Local testing — the deploy plan carries the decision to leave old offers and loans behind (PR #4094)

The fresh deploy replaces the testnet Diamonds, which still hold open offers and loans. The deploy script's contracts phase refuses to replace such a Diamond unless the operator passes a flag stating that the old state is left behind. The owner decided to leave it behind for this deploy, but the generated plan never passed the flag. So a fork rehearsal of the batch head stopped at the first contracts phase, and the real deploy would have stopped at the same point.

The desired-state file now records that decision, with its reason, in a new `priorDiamonds` entry. The plan passes the flag to each chain's contracts phase only when the file records it. Leave the entry out and the plan omits the flag, so the phase refuses as before. The check refuses any other value, and an entry with no reason.

Advances #3911.
