# Chain checker (#4430)

An hourly job, run by `.github/workflows/chain-checker.yml`, that reads each
chain through its **own** node and compares what the indexer serves with what
the chain says. The indexer's builder does not build or own this check, and
the code imports nothing from `apps/indexer`: it reads the chain (the Diamond
and the position NFT, through the compiled ABIs in `@vaipakam/contracts`)
and the indexer's public routes, nothing else. The one shared rule it uses is
the Auto-lend range rule in `@vaipakam/lib/lendBookAnswer`, which the lend
book itself is defined by.

## What one run compares

All chain reads are made at **one pinned block** per chain: the block the
indexer reports as its last (`/health/ingest`). When that block is
more than 30 minutes behind the chain's latest one (by the blocks' own
times), was written more than 30 minutes ago, or is not reported at all, that
is itself a finding and the run uses the latest block instead. When the checker's node is behind the index's
block, or no longer serves the pinned block's state, the chain is not
checked this run (and that is said, never read as agreement).

- **Open loans**: the ids `getActiveLoansPaginated` returns against
  `/loans/active`, and for each open loan its status, principal and the two
  position-token holders (`ownerOf` on the position NFT). A loan the index
  lists as open that the chain does not is checked by its own record. An
  Active loan must be in the index's active list, whatever its own record
  says.
- **Open offers**: `getActiveOffersPaginated` against `/offers/active`.
- **Auto-lend capital**: the funded balances and slots on chain, put through
  the lend book's own range rule, against `/market/lend-book`, every range
  either side names. A pair compared in the last run is compared again even
  when the chain no longer lists it (its last funded slot left), against no
  capital, until neither side shows any. A pair the index shows that the
  chain never listed is not discovered: the indexer has no route listing its
  pairs. The count of active slots is not compared (the chain's list holds
  only balances that can fund a fill), and the run says so. A basket slot
  accepts several collateral assets and is no pair, so it is left out of the
  pairs and counted as not compared. A pair the indexer refuses to answer is
  reported as not checked by itself, and the other pairs are still compared.
- **Activity**: a random sample of recent `/activity` rows checked against
  their transaction receipts (same block, same event, same values, and the
  log emitted by the Diamond, the position token or, for a vault event, the
  vault the factory records for the account). Rows that
  differed last run are read again from the index by position and checked
  first, so a row the index has since corrected or removed clears.
- **Overdue steps**: loans past grace, periodic payments past grace and
  missing hourly price checkpoints, each counted only on a chain whose
  reviewed desired state arms the keeper pass that should have acted
  (`GRACE_DEFAULT_ENABLED`, `PERIODIC_SETTLE_ENABLED`,
  `PRICE_CHECKPOINT_ENABLED`), after an hour's slack.

A part the chain cannot answer (a view that reverts, or an answer that does
not decode with this build's ABI because the chain runs other code) is
reported as "not checked" for that part; the other parts still run, and the
status line names every part not compared rather than claiming agreement.
A difference the last run found in a part this run could not compare is
carried as it stood: not counted as a new sighting and not cleared, so an
unreadable part never closes an open alert. The same holds for a chain with no
node configured, and for an activity row past the block a run reads at.

What a failure says is always this repository's own words: the read, a
category and a numeric code (`@vaipakam/lib/nodeRpc`). A node's own error text
is read only to choose the category, and is never written anywhere.

## When it alerts

A difference seen once may be a block the index is still writing, so a
difference is a **problem only when seen twice running**. A chain that could
not be checked two runs running is also a problem. A chain the indexer reports
but the bundle has no deployment for is out of scope and never a problem.
Problems open the shared alert issue (`alert-issue.yml`, marker
`chain-checker-keys`), which posts to the ops chat when it opens or changes
and closes itself on recovery.

## Status files

Each run writes `<chainId>.json` per chain and `summary.json` (one line per
chain) to the branch `chain-checker-status`. The next run reads them for the
twice-running rule; the branch is also the public status line, since the
repository is public. `host/status-branch.sh` is the only thing that reads or
writes it. A branch that does not exist is the first run. A branch that
cannot be read, or that holds part of a status, fails the run, and so does a
status that could not be published: the run then raises the "not running"
alert, closes nothing, and leaves the branch as it was. To start the history
again on purpose, delete the branch.

## Configuration

| Name | Where | What |
| --- | --- | --- |
| `CHAIN_CHECKER_RPC_URLS` | secret in the `main-only` environment (never a repository secret, ProjectProcedures §7.7) | JSON object, chain id to the checker's own node URL, from a second provider (not the indexer's). Never printed. A chain with no entry is reported as not checked. |
| `TG_OPS_BOT_TOKEN`, `TG_OPS_CHAT_ID` | secrets in the `main-only` environment | The ops chat, shared with the other probes; read by the shared alert job, which runs in that environment. |
| `INDEXER_ORIGIN` | workflow | The indexer's public origin. |
| `CHAIN_CHECKER_DESIRED` | workflow | The desired-state files whose `keeper.armed` lists say which passes each chain arms. |

## Running it

```bash
pnpm --filter @vaipakam/chain-checker typecheck
pnpm --filter @vaipakam/chain-checker test
# a local run against one chain (the URL is yours, and is never printed):
CHAIN_CHECKER_RPC_URLS='{"84532":"<node url>"}' CHAIN_CHECKER_OUT=/tmp/cc-out \
  CHAIN_CHECKER_DESIRED=../../contracts/deployments/testnets.desired.json \
  pnpm --filter @vaipakam/chain-checker start
```

Exit code 0 is no problem, 1 is a problem (written to `GITHUB_OUTPUT` as
`problems` and `keys`), 2 is a run that failed before a verdict.
