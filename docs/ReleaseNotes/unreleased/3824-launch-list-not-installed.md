## Governance — the launch list, the "not installed" declaration and the daily launch check

Advances #3824.

What each chain is meant to carry at launch is now written in one committed
file, the launch list. Each row names a feature and its value on a main
network, on a test network and, where needed, on one chain: on, off or not
installed. There is no default: a chain the row says nothing about reads
"unanswered", which a production chain may not be handed over with. The
first rows are the platform token and its cross-network transport (not
installed on main networks: it arrives with the rewards phase), the
backstop, the rate reference (not installed on main networks) and
floating-rate loans (off until that feature ships).

A chain now records which rows it does not carry in its own address file,
and the record is written from the list and the live chain together, never
from a deploy flag alone: every row the list expects not installed must
read not installed on the chain before it is written, and a half-installed
or unreadable row refuses the whole record. The deploy refuses a
`--skip-vpfi` choice that disagrees with the list in either direction,
deploys the rate reference only where the list expects one, and the launch
step, the handover plan and the handover gate all read the same record.
The record reaches the app's deployment bundle, and the platform token page
uses it to say "not installed" without waiting on a live read.

The handover gate and a new daily launch check share one comparison of a
chain with the list, so the two cannot disagree about what "matches" means.
When the gate passes, the deploy keeps a record of the principals it proved,
and the daily check replays that record into the gate's own topology check.
The check runs on every active chain, opens or updates one issue per chain
when anything differs, and treats an unknown read as never passing. Its
issue and public log name only row ids and states; what was read stays in
an operator's own run.

The deploy for main networks always installs the platform token today, so
it now refuses every main network until the deploy path that leaves it out
is built (deploy step 4).

> Caveat: the backstop row has no answers and no on-chain read yet; it reads unanswered until both exist.
> Caveat: floating-rate loans read "unknown" on every chain until the floating-rate switch ships with that feature.
> Caveat: the current test networks were deployed before the list and carry no rate reference; they read a difference on that row until the next fresh deploy.
> Caveat: the daily check needs its RPC URLs set as the `LAUNCH_CHECK_RPC_URLS` secret in the `main-only` environment.
