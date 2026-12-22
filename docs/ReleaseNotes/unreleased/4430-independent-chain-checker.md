## Operations — an independent chain checker

Every screen, every keeper pass and the public figures read the indexer, so a
quiet indexer mistake would be repeated everywhere. A new hourly job compares
what the indexer serves with what the chain itself says, through its own node
from a second provider, and imports nothing from the indexer's code, so the
indexer's builder is not the one checking it.

At one pinned block per chain (the indexer's own last block, or the latest
block when the index is more than 30 minutes old, which is reported too) it
compares the open loans and offers, each open loan's status, principal and the
two position-token holders, the Auto-lend capital against the lend book, and a
random sample of activity rows against their receipts. It also counts steps
that are overdue (loans past grace, periodic payments past grace, missing
hourly price checkpoints), only on chains whose reviewed settings arm the
keeper pass that should have acted.

A difference is raised only when seen two runs running, and so is a chain that
could not be checked two runs running. A part the chain cannot answer is said
to be unchecked, never read as agreement. Problems open the same self-closing
alert issue as the indexer ingest probe and post to the ops chat; every run's
per-chain status and a one-line summary are published on the branch
`chain-checker-status`.

Before it can check a chain, the repository needs the checker's own node URLs
as the secret `CHAIN_CHECKER_RPC_URLS`. Against the current testnet Diamond,
which runs older code, the loan and Auto-lend parts report that they cannot be
read; they become comparable after the fresh deploy.

Advances #4430.

> Caveat: overdue steps are counted from the reviewed desired settings, not from the keeper machine's live flags, which the checker cannot read.
