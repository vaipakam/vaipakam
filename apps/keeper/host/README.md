# Keeper on an always-on machine

The keeper can run as one long-lived Node process instead of a Cloudflare
Worker. The process runs **the same tick** the Worker runs (`src/tick.ts`), so
both hosts share every pass, cadence, arming flag and safety gate. Only three
things are swapped out:

| Worker | Machine (`host/`) |
| --- | --- |
| `* * * * *` cron trigger | a minute clock that fires on each UTC minute boundary and passes that boundary as the scheduled time, as the cron does (`scheduler.ts`) |
| D1 binding `DB` | the same D1 databases, reached through the keeper's own database service or Cloudflare's D1 HTTP API (`databases.ts`, `d1Http.ts`) |
| Secrets Store bindings and Worker vars | environment variables (`hostEnv.ts`) |

The database stays the shared `vaipakam-warm` database. Moving it is not part
of this change: the indexer owns its schema and the agent writes the alert
thresholds the keeper reads, so a local database would split that state.

## Run it

From a checkout of the monorepo on the machine:

```bash
pnpm install
pnpm --filter @vaipakam/keeper start:host
```

The script runs `host/main.ts` with `tsx`, which is a dev dependency of the
keeper, so install without `--prod`.

**Run exactly one copy per keeper key.** Every pass signs with the same key.
The per-network send ordering (#2486) holds within one process only, so a
second copy, or a Worker still scheduled alongside the machine, can take the
same transaction number and replace a keeper send on the network. Before
starting the machine, confirm the Worker's `crons` is `[]`. It is `[]` on
`main` today.

## Configuration

Everything is an environment variable. The template is
[`deploy/keeper.env.example`](deploy/keeper.env.example), and a test keeps it
in step with what the keeper reads. An empty value means unset.

**Database (machine only), one of two ways.** Through the keeper's own database
service ([`apps/keeper-db`](../../keeper-db/README.md)), which holds each
program to the tables it needs:

| Variable | Value |
| --- | --- |
| `KEEPER_DB_SERVICE_URL` | the service's https address, with no path |
| `KEEPER_DB_SERVICE_TOKEN` | this program's own token at the service |

The service is used as soon as either is set. With only one of them set, or an
address that is not https, no database is opened: a mistyped setting never puts
the account token back in use. The start line says which way is used.

Or through Cloudflare's D1 HTTP API:

| Variable | Value |
| --- | --- |
| `CLOUDFLARE_ACCOUNT_ID` | the Cloudflare account that owns the database |
| `D1_DATABASE_ID` | `e5e927cf-56c3-42c7-9820-179a235cc84f` (`vaipakam-warm`, as in `wrangler.jsonc`) |
| `CLOUDFLARE_D1_API_TOKEN` | an API token with the account's **D1 Edit** permission |

Cloudflare API tokens cannot be limited to one D1 database. This token can
read and write **every D1 database in the account**, which is broader than
the Worker's binding to one database. Treat it like the signing key: one
machine, a file only the service user can read, and rotation if the machine
is ever suspected. The adapter never prints the token in an error or log
line.

**Counting the requests.** `DB_REQUEST_COUNT_ENABLED=true` makes a program
count its database requests and write a row every five minutes into the
keeper's private database (`keeper_db_requests`). `DB_REQUEST_ALERT_PER_5_MIN`,
read by the keeper alone, tells the operator chat when the programs together
made more than that many, at most once an hour. Both are unset by default.

If neither way is complete, the process still starts. It says which
settings are unset, and every tick then declines as a maintenance build
without reading or writing anything.

**Everything the Worker reads,** under the same names:

- Arming flags: `KEEPER_ENABLED`, `GRACE_DEFAULT_ENABLED`, `GRACE_SETTLE_IN_KIND_ENABLED`,
  `PERIODIC_SETTLE_ENABLED`, `HELD_RECOMMIT_ENABLED`, `BASKET_MATCH_ENABLED`, `BASKET_SERVICING_ENABLED`, `BASKET_SLOT_FILL_ENABLED`, `MATCH_BUNDLE_ENABLED`, `AUTO_EXTEND_ENABLED`, `REWARD_CLOSE_OUT_ENABLED`, `REWARD_ZEROED_DAY_ENABLED`, `REWARD_DELIVERY_CONFLICT_ENABLED`, `REWARD_RETURN_TRANSPORT_ENABLED`, `REWARD_REMAINDER_RETURN_ENABLED`, `REWARD_ENTRY_SETTLE_ENABLED`, `PROTOCOL_UPKEEP_ENABLED`, `PREPAY_SALE_SANCTIONS_SYNC_ENABLED`, `TIER_PUSH_RETRY_ENABLED`, `TIER_EXCLUSION_REFRESH_ENABLED`, `REWARD_INDEX_COMPACT_ENABLED`, `SANCTIONS_FLAG_REFRESH_ENABLED`, `PLEDGE_SHORT_ALERT_ENABLED`, `PLEDGE_COUNT_ENABLED`, `CLAIM_RUN_ENABLED`, `PREPAY_AUTO_LIST_ENABLED`, `GRACE_SALE_ENABLED`, `PROTECTED_ACCOUNT_ENABLED`, `PROTECTED_LOCK_ENABLED`, `PROTECTED_ALERTS_ENABLED`, `STANDIN_REFRESH_ENABLED`, `POSITION_UPKEEP_ENABLED`, `EXPIRED_TEARDOWN_ENABLED`, `VAULT_BEACON_UPKEEP_ENABLED`, `PRICE_CHECKPOINT_ENABLED`, `RATE_RECORD_ENABLED`, `RATE_REFERENCE_UPDATE_ENABLED`, `EXIT_RUNNER_ENABLED`, `STANDING_TOPUP_ENABLED`, `STANDING_PAYMENTS_ENABLED`, `FALLBACK_END_ENABLED`, `FALLBACK_FINISH_ENABLED`, `PARKED_RELEASE_ENABLED`, `PRICE_SILENCE_ENABLED`, `PAUSE_RECORD_ENABLED`, `PRICE_DAY_FILL_ENABLED`, `AUTOMATION_NOTICE_ENABLED`, `TERMS_ALERT_ENABLED`, `ASSET_RANKINGS_ENABLED`, `MARKET_DATA_COINGECKO_ENABLED`, `MARKET_DATA_COINPAPRIKA_ENABLED`, `MARKET_DATA_DEFILLAMA_ENABLED`, `LIQUIDITY_TIER_ENABLED`, `LIQUIDITY_TIER_ALERT_ENABLED`, `KEEPER_FEE_BALANCE_ALERT_ENABLED`, `SANCTIONS_FRESHNESS_ALERT_ENABLED`, `PRICE_CHANGE_DUE_ALERT_ENABLED`, `REWARD_STAGING_UPKEEP_ENABLED`, `REWARD_STAGING_UNWIND_ENABLED`, `REWARD_REMIT_ENABLED`, `REWARD_REMIT_ACK_ENABLED`, `REWARD_COMMIT_ENABLED`. Each needs its own owner
  decision before it is set to `true`, exactly as on the Worker.
- Secrets: `KEEPER_PRIVATE_KEY`, `RPC_BASE_SEPOLIA`, `RPC_ARB_SEPOLIA` and
  any other `RPC_*`, `ZEROEX_API_KEY`, `ONEINCH_API_KEY`, `COINGECKO_API_KEY`, `COINPAPRIKA_API_KEY`, `DEFILLAMA_API_KEY`,
  `KEEPER_AGENT_TOKEN` (the agent's keeper routes, with the plain
  `AGENT_ORIGIN`: the keeper's Telegram goes through the agent, #1722),
  `PUSH_CHANNEL_PK`. The full list is `SECRET_BINDING_KEYS` in `src/env.ts`.
- Tuning: `HF_SCALE`, `LIQ_*`, `SPLIT_*` and the other
  plain vars, as the Worker's dashboard holds them today.

A chain with no RPC set is skipped, and the line
`[keeper] chains resolved: …` printed every tick names the chains that did
resolve.

## The fee relayer mode (#4201)

`keeper-host.mjs --safety-relayer` runs the fee relayer for signed safety
steps instead of the keeper: its own minute clock, its own lease
(`safety-relayer`), its own env file (`deploy/safety-relayer.env.example`) and
its own key, `SAFETY_RELAYER_PRIVATE_KEY`. It refuses to start while
`KEEPER_PRIVATE_KEY` is set, and the keeper mode refuses to start while
`SAFETY_RELAYER_PRIVATE_KEY` is set. It sends nothing unless
`SAFETY_RELAYER_ENABLED=true`, a limits row exists for the network, and the
build carries the safety-step facet's binding (none does yet). `--check`
works as for the keeper. The runbook section is
[`docs/ops/KeeperMachine.md`](../../../docs/ops/KeeperMachine.md) §4b.

## The auto-pause watcher mode (#4190)

`keeper-host.mjs --auto-pause` runs the auto-pause watcher instead of the
keeper: its own minute clock, its own lease (`auto-pause`), its own env file
(`deploy/auto-pause.env.example`) and its own key, `AUTO_PAUSE_PRIVATE_KEY`,
which holds the Diamond's `WATCHER_ROLE` and nothing else. It refuses to
start while `KEEPER_PRIVATE_KEY` or `SAFETY_RELAYER_PRIVATE_KEY` is set, and
the keeper and relayer modes refuse `AUTO_PAUSE_PRIVATE_KEY`. It sends
nothing unless `AUTO_PAUSE_ENABLED=true`. `--check` works as for the keeper.
The runbook section is
[`docs/ops/KeeperMachine.md`](../../../docs/ops/KeeperMachine.md) §4c.

## The readiness and status modes (#4795)

`keeper-host.mjs --readiness` runs the standby readiness check once and exits
(`readinessHost.ts`), with the keeper's own env file, from
`deploy/vaipakam-keeper-readiness.timer`. It reads the lease but never claims
it and signs nothing; it records ready or not ready in the keeper's private
`keeper_machine` table and alerts when no machine holds the lease. It does
nothing unless `STANDBY_READINESS_ENABLED=true`. `--status` prints every
machine's row and each network's last scan, last accepted send and last skip.
The runbook section is
[`docs/ops/KeeperMachine.md`](../../../docs/ops/KeeperMachine.md) §4d.

## Installing it on a machine

[`deploy/`](deploy/) is the install kit for an Ubuntu machine: an
`install.sh`, the systemd units, an updater that deploys every merge to
`main`, and the env template. The machine never builds the keeper: CI
([`keeper-host-release.yml`](../../../.github/workflows/keeper-host-release.yml))
builds and attests each bundle, and the updater installs one only after
`gh attestation verify` accepts it. The procedure, including the
one-copy-per-key rule and the disarmed-then-armed checks, is the runbook
[`docs/ops/KeeperMachine.md`](../../../docs/ops/KeeperMachine.md).

Logs go to stdout and stderr, so `journalctl -u vaipakam-keeper -f` takes
the place of `wrangler tail`.

## Behaviour that differs from the Worker

- **A pass never overlaps itself; different passes may (#2497 r9).** If a
  pass is due while its previous run is still going, that pass is not
  started again, and `<pass> not launched at … its previous run is still in
  flight` is logged. Every other due pass still runs that minute, so a slow
  pass cannot hold back the liquidator. A pass keeps per-run state in memory
  (the liquidator's attempted-loan set), so it must not run twice at once.
  Different passes are safe together: every send goes through the per-key
  submission queue (`src/submissionQueue.ts`), which orders nonces across
  passes. A minute is skipped outright only while the previous tick is still
  launching its passes. On every minute that a pass is still in flight, the
  host renews the one-runner lease, whatever that minute's tick does (#2497
  r13).
- **Each tick checks the database schema first.** On Cloudflare the keeper's
  deploy refuses to publish until the shared database records every migration
  the build carries. A machine has no deploy step, because pulling new code
  and restarting is the release. So every tick first asks the database the
  same question, using the indexer's own gate and migration list, and declines
  by name while any migration is missing. Ticks resume on their own once the
  indexer's deploy has applied the migrations. Pull new keeper code only after
  the indexer that carries its migrations is deployed, or the keeper waits
  until it is.
- **Stopping is graceful.** SIGTERM or SIGINT stops the clock and waits for
  the tick in flight, so a restart does not cut a send off between signing
  and broadcast.
- **Cloudflare's per-invocation limits no longer apply.** There is no 10 ms or
  30 s CPU limit and no 50-subrequest cap. The passes still carry their own
  request budgets (`subrequestBudget.ts`), sized for the Worker. They are
  deliberately left as they are, so the keeper does the same work per tick on
  either host. Raising them is a separate decision (#2490).
- **One D1 call is one HTTPS request** to the service or the Cloudflare API, where the
  binding was an internal call. That costs latency, not correctness. A
  request whose answer is lost is reported as having no answer and is not
  retried, because only the pass knows whether repeating a write is safe.

## Check Base Sepolia loan automation

The existing minute timer runs all three actions in one process. Keep the
systemd credential file at /etc/vaipakam/keeper.env. The global keeper
switch and signer must be available. Each action accepts true or 1.

| Flag | Pass | Step |
| --- | --- | --- |
| STANDING_TOPUP_ENABLED | standingInstructions | topUp |
| STANDING_PAYMENTS_ENABLED | standingInstructions | payments |
| AUTO_EXTEND_ENABLED | autoLifecycle | extend |

The updater checks main every five minutes. To request an update and
check status without displaying environment variables, run

```sh
sudo systemctl start vaipakam-keeper-update.service
systemctl is-active vaipakam-keeper.service vaipakam-keeper-update.timer
sudo cat /opt/vaipakam-keeper/current/SOURCE_COMMIT
curl -fsS 'https://indexer.vaipakam.com/keeper/steps?chainId=84532'
```

Allow two minute ticks after installation. A running row means the keeper
recently scanned that step on the current deployment. Empty scans count.
Rows age out after 15 minutes. A missing row means coverage is unconfirmed.
A false row can indicate a disabled step, a pause or failed reads. Check
the local journal for the pass name. Keep raw logs private.

A scan does not guarantee execution. Top-ups need eligible collateral,
a breached health trigger and reserve funds. Full payment requires the
whole amount and the repayment window. Extension requires both consents,
the protocol switch, the renewal window and sufficient funding.
