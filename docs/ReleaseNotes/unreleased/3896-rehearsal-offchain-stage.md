## Local testing — the deploy rehearsal runs the off-chain stack and the flows on each fork (PR #<n>)

The deploy rehearsal now runs the off-chain stage after its readback. It
builds the indexer's local database from zero by the indexer's own deploy
path, then on each fork runs the real indexer pass and one tick of every
keeper pass, armed as the desired file's keeper list says, and builds every
Worker with its publish dry run. The runners were built in #3894; this wires
them into the driver, so a rehearsal that passes has shown the indexer adopting
each new Diamond and no keeper pass failing against the deployed contracts.

The report gains a section for the stage: per chain, how many keeper passes
ran, were not armed, were not rehearsed (named with the services off the fork
they tried) or failed, and what the stage changed on the fork (bot keys made
for the run and funded, their role grants, blocks mined). Every fork runs even
after one fails, so the report covers them all. A plan with no desired file or
no bundle step cannot run the stage, and its verdict is never green.

Then a smoke stage runs every staged positive-flow module on each fork. The
deployer and the admin now sign the flows through the signer seam, so in a
rehearsal they sign as their real addresses, impersonated on the fork, and no
key is read; the four test actors get keys made for the run, which no log
shows. The report lists each module's result per chain and what the stage
changed: the balances it set, the flows' own mock prices and tokens the
Diamond now points at, and how far the clock moved. A run narrowed to some
modules is for looking into them and never gives a green verdict.

The staged positive flows can now run on a rehearsal fork. The flows' chain
check accepts a node carrying the local-node marker, so no chain id has to be
allowed by hand, and the flow runner treats such a node's waits as clock
steps, through the rehearsal's own clock command when one is given, so every
fork keeps one time.

Advances #3896. Still to come under that card: the cross-chain smoke (one
reward day across chains and the platform token sent to a mirror and back)
and the CI companion on bare local nodes. alpha05's subset is #3895.

> Caveat: the off-chain stage needs the workspace installed; the forks themselves need each chain's RPC, so this was checked with the driver's stub tests, not against real forks.
