## Governance — reward custody is activated by the fresh deploy

A fresh Diamond on a reward chain (Base as the canonical chain, or a mirror) now
has its reward custody activated by the configure step, right after the reward
role is set and while the Diamond is still in the pause it is born with. Until
now a fresh deploy left the activation to the separate ceremony, so a chain
could reach launch with reward reads and debits running on the Diamond's own
balance, and funding the reward pool refused until someone remembered it.

The new step reads every reward figure first and acts only when all of them are
zero, which is what a fresh deploy looks like. A chain with any reward money or
record on it is refused and sent to the ceremony, which takes an explicit answer
for each figure. A deployment with no reward role is left alone, and a re-run on
a chain already active does nothing. It moves no funds, adds no pause of its
own, and writes the same durable activation record the ceremony keeps.

The launch readiness list gains a fourteenth check, "reward custody is active".
It is not met on a canonical or mirror Diamond whose custody was never
activated, so neither the launch script nor the Timelock's launch gate will
unpause one. A Diamond with no reward role, or a detached one, is reported as
outside the check.

Closes #3971
