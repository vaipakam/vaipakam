# @vaipakam/indexer

**Vaipakam chain → D1 indexer + public read-API. Cloudflare Worker. No ON-CHAIN transaction key — but NOT keyless and NOT read-only** (writes D1; publishes borrower-authorised, on-chain-bound Seaport listings to OpenSea).

[![Workspaces typecheck](https://github.com/vaipakam/vaipakam/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/vaipakam/vaipakam/actions/workflows/ci.yml)

## What is this

The **read-API Worker** of the Vaipakam off-chain stack. Stage 3 PR3 of the Worker split (see [Stage3WorkerSplitPlan.md](../../docs/DesignsAndPlans/Stage3WorkerSplitPlan.md)). Two responsibilities:

- **Cron-driven event scan** — pulls Offer / Loan / VPFI / NFT lifecycle events from every chain into D1, round-robin per chain. Includes a cancelled-offer retention prune.
- **HTTP-fronted read-API** (open CORS, T-041):
  - `/offers/{stats,active,recent,by-creator/:addr,:offerId}`
  - `/loans/{active,recent,stats,timeseries,by-lender/:addr,by-borrower/:addr,:loanId}`
  - `/activity`
  - `/claimables/:addr`
  - `/config/:chainId` — the governance-knob display snapshot

The connected app (`apps/app`) reads from this Worker via `VITE_INDEXER_ORIGIN`.

The marketing site (`apps/www`) reads exactly one route: `/config/:chainId`, for the fee and tier figures quoted in its documentation (#1612). `apps/www` remains **on-chain-read-free** — it carries no wallet, no viem and no ABI, and this snapshot is precisely how it states current figures without any of that. Treat that route as having a marketing-site consumer when changing its shape, its CORS policy, or its availability: `apps/www` bounds the request at 4 s and falls back to bundled defaults, so an outage degrades rather than breaks it, but a silent change to the bundle's field ORDER would publish wrong numbers under a "live" badge.

**Non-goals:** no on-chain transaction key, and no *on-chain* writes. (Not "no signing keys": the three `ALCHEMY_WEBHOOK_SIGNING_KEY_*` entries are **HMAC** secrets. HMAC is symmetric, so holding one permits **forging** a valid webhook signature, not merely verifying — they are signing material.) If a request needs to write state on-chain, route it through the connected app + a wallet signature, not through this Worker.

This is narrower than "reads only", which this file used to claim and which is false: the Worker writes the shared D1 database (including via three POST endpoints) and publishes borrower-authorised Seaport orders to OpenSea with the project's API key (empty `0x` signature — the vault's ERC-1271 check validates an order hash the borrower bound on-chain, so the Worker cannot manufacture a listing). Note also that holding no signing key is **not** an isolation boundary — the D1 binding is database-scoped, so this Worker can write tables the signing Worker reads (see #1722).

**Indexer event-coverage guardrail.** `EVENT_ABI` is derived from the compiled `DIAMOND_ABI_VIEM` (never hand-typed). The `apps/indexer/scripts/check-event-coverage.mjs` script (wired into `pnpm typecheck` and exposed as `check-event-coverage`) fails CI if any contract event tagged `@custom:event-category state-change/{loan,offer}-mutation` lacks a handler in `chainIndexer.ts` AND isn't in the deliberately-not-handled allowlist. The May-2026 "every loan stuck active" bug (indexer missing preclose / offset / refinance terminal events) can't recur silently.

## How to run

```bash
pnpm --filter @vaipakam/indexer dev       # local wrangler dev against testnet
pnpm --filter @vaipakam/indexer run deploy    # applies D1 migrations, then wrangler deploy; uses `wrangler login` on the operator's machine
```

## How to test

```bash
pnpm --filter @vaipakam/indexer typecheck
pnpm --filter @vaipakam/indexer exec tsc -p . --noEmit
pnpm --filter @vaipakam/indexer check-event-coverage
```

## Architecture

- Stage 3 Worker split: [`docs/DesignsAndPlans/Stage3WorkerSplitPlan.md`](../../docs/DesignsAndPlans/Stage3WorkerSplitPlan.md).
- Event-routing audit: [`scripts/check-event-coverage.mjs`](scripts/check-event-coverage.mjs).
- Public read-API contract: T-041 (see release notes).

### Public write routes and the push channel are bounded (#2756)

The read API stays open (T-041). What a caller can make this Worker DO is bounded, under the same shared rules the agent uses:

- **Bodies are read capped** through `@vaipakam/lib/requestBody`: 24 KiB for `POST /signed-offers` (the order, its signature and, for an order held for a wallet or a list, the maker's publication consent), 12 KiB for `POST /signed-offers/withdrawal`, the webhook's existing cap for `/hooks/chain-event`, 4 KiB for the internal trigger the ingest DO reads. Over the cap is 413 `body-too-large` (400 for the internal trigger), malformed JSON is 400 `invalid-json`.
- **`SIGNED_OFFERS_RATELIMIT` fails closed** under `@vaipakam/lib/rateLimit`: a missing or failing binding refuses 503 (`rate-limit-binding-missing` / `rate-limit-unavailable`) instead of letting the post through, and a spent budget is 429.
- **`GET /ws/chain/:chainId`** admits only an `Origin` listed in `FRONTEND_ORIGIN` (403 otherwise; a WebSocket upgrade is not subject to CORS, so this is the only thing stopping another site's page from holding sockets through its visitors), then takes a per-IP slot from `WS_SUBSCRIBE_RATELIMIT` (30 a minute). The chain's ingest DO then holds at most `MAX_SUBSCRIBERS_PER_CHAIN` (1,000) sockets, and `MAX_SUBSCRIBERS_PER_IP` (8) per client IP, counted from hibernation tags so hibernated sockets count too. A refused subscribe is an ordinary HTTP answer and the app keeps polling. A script can forge `Origin`; the per-IP budget and the DO caps are what bound it.
- `FRONTEND_ORIGIN` must list the same hosts as the agent's; `test/wsSubscribe.test.ts` fails if the two `wrangler.jsonc` values differ. A local `wrangler dev` session needs its own origin in `.dev.vars` to subscribe.

### The public data feed (#3774)

`GET /public/v1` is a versioned, documented subset of the read API for callers outside the platform: [`docs/PublicDataFeed.md`](../../docs/PublicDataFeed.md). [`src/publicFeed.ts`](src/publicFeed.ts) holds the fixed route list and each route's parameters; any other parameter is refused with a 400 naming it. `test/publicFeed.test.ts` pins the routes, and `test/publicFeedContract.test.ts` pins each route's parameters, its field names (`test/fixtures/publicFeedFields.json`: additions pass, removals and renames fail) and the tables it reads, each classed replay-derived by `scripts/check-table-classification.mjs` (never born off chain or hybrid). Each route is answered by the app's own handler and wrapped with the version, the block the indexer had reached (read before the data), the figures' source and exclusions, and a notice. One wallet's own-page reads are not in it; the one route taking an address is the repayment record, which answers for one address at a time. It takes a per-IP slot from `PUBLIC_FEED_RATELIMIT` (120 a minute, one budget across the feed, counted per Cloudflare location, fails closed) before any read; a 429 states the limit and period with Retry-After. Adding a route is additive; reshaping or removing one is a v2.

### The loan-status check (#2337)

The platform lets a loan's status move only along the diagram in [`ProjectDetailsREADME.md` §6](../../docs/FunctionalSpecs/ProjectDetailsREADME.md), and the contracts announce every move with `LoanStatusChanged(loanId, from, to)`. [`src/loanLifecycleGuard.ts`](src/loanLifecycleGuard.ts) reads those announcements (and each `LoanInitiated`) during the scan and records any that disagree with the diagram: a move the diagram does not allow, a move that does not start from the status last announced, or an initiation of a loan already being tracked. A recorded violation means a contract defect or an indexer that has drifted from the contracts.

- It keeps its own two tables (migration 0080) and never corrects the `loans` projection, because healing is what would hide the drift it reports.
- A loan first seen part-way through its life (initiated before this indexer's records begin) has its first announcement checked against the diagram only; every later one is checked fully. `GET /health/ingest` reports, per chain, how many loans are tracked, how many from initiation, every violation counted and the oldest 50 by name.
- `.github/workflows/ingest-health.yml` pages on any violation not listed in its `LIFECYCLE_ACKNOWLEDGED` (`chainId:txHash:logIndex`, added in a reviewed commit once investigated). This replaced the reference subgraph's drift counter, which nothing paged on.

### The public rate curve (#3751)

`GET /rates/curve?chainId=&asset=0x…` returns one lending asset's curve at
7, 30, 90, 180 and 365 days, and `GET /rates/curve/history?chainId=&asset=0x…&days=30&range=30d|90d|365d`
one point's daily rows. Both carry two halves, never blended:
`reference` (the outside-source term average, `not-published` until the
rate reference's `termAverage` view is deployed) and `ownLoans` (the
platform's repaid loans under TermAverageAndLinkGuardsDesign.md §8, with
every setting in `ownLoans.rule`, and the #3879 counting rule of
`src/figureRules.ts`: each point's `leftOut` counts the one-address and
unknown-party loans it leaves out). The figures are written once an hour by
the cron's rate-curve pass into `rate_curve_daily` (0132), so a read costs
one D1 query; the reads sit behind `RATE_CURVE_RATELIMIT` (per IP, fails
closed). The rule lives in `src/rateCurve.ts`, the pass and reads in
`src/rateCurveRoutes.ts`.

## Configuration

Worker secrets:

| Secret | Purpose |
|---|---|
| `RPC_*` (eleven) | Per-chain RPC URLs — **carry provider API keys**, so they are leakable, billable credentials, not just endpoints. Eleven BOUND, which is not the same as eleven reached: `getChainConfigs` needs BOTH an RPC value and a `getDeployment` hit, and `deployments.json` holds only 97 / 84532 / 421614 — so at most **three** are reachable today; the rest are provisioned ahead of their deployments. Nor is it the full bound set — the agent additionally binds `RPC_POLYGON` (twelve); the keeper binds neither Polygon entry (ten). Count from `wrangler.jsonc`'s `secrets_store_secrets` block: the `Env` interface also declares `RPC_ZKEVM`, which no Worker binds. |
| `OPENSEA_API_KEY` | Authenticated **outbound publication** of borrower-authorised, on-chain-bound Seaport listings. A write credential upstream, not a read key. |
| `ALCHEMY_WEBHOOK_SIGNING_KEY_84532` | HMAC secret for inbound Base-Sepolia chain-event webhooks. **Symmetric — holding it permits forging a delivery, not just verifying one.** |
| `ALCHEMY_WEBHOOK_SIGNING_KEY_421614` | Same, Arbitrum Sepolia. |
| `ALCHEMY_WEBHOOK_SIGNING_KEY_97` | Same, BNB testnet — **live**, not ahead-of-rollout. Chain 97 is in `.active-chains` and the deployments bundle, and `CHAIN_INGEST_VIA_DO` is on, so this key gates a real ingest path and needs the same monitoring and rotation as the other two. |

**Fifteen bindings in total.** This table used to list only `RPC_*` and
close with "No signing keys ever — read-only by design", which
undercounted the credential surface by four and asserted a read-only
property the Worker does not have.

No **on-chain signing** key — that part is true, and it is the only part
that was. It is not an isolation boundary: the D1 binding is
database-scoped, so this Worker can write tables the signing Worker
reads (#1722).

### D1 — owns the canonical schema for `vaipakam-warm` (staging)

The `DB` binding in `wrangler.jsonc` points at the **`vaipakam-warm`** D1 database (id `e5e927cf-56c3-42c7-9820-179a235cc84f`), the **staging** database the Cloudflare staging deploy uses — see [`docs/DesignsAndPlans/CloudflareStagingDeployPlan.md`](../../docs/DesignsAndPlans/CloudflareStagingDeployPlan.md) §3 for the staging-vs-primary split. This Worker is the **schema owner**: `apps/indexer/migrations/` is the single source of truth for every table the live db holds, even ones only the sibling Workers write to (`apps/keeper` and `apps/agent` both bind to the same database id; neither has its own `migrations/` directory).

Apply migrations from inside this directory:

```bash
wrangler d1 migrations apply vaipakam-warm --local    # local dev
wrangler d1 migrations apply vaipakam-warm --remote   # the staging d1
```

Any schema change — even for a table only keeper or agent writes — lands as a new `apps/indexer/migrations/NNNN_<slug>.sql` file. See [`CLAUDE.md` § "Cloudflare D1 schema discipline"](../../CLAUDE.md) for the convention.

### Migrations before code — the deploy order and the schema gate (#2214)

**One applier.** This Worker owns the schema, and its `pnpm run deploy` (`scripts/deploy-shared-d1.mjs apply`) is the only deploy that APPLIES migrations: it applies them non-interactively (running `deploy` is the consent), then **verifies in the database** that every migration in `packages/lib/src/sharedD1Migrations.json` is recorded, and only then publishes. A declined, partial or failed apply stops it — judged by the database, not by an exit status; if its own apply fails because a concurrent indexer deploy got there first, the verification finds them in place and it carries on. **The keeper and agent bind the same database**, and their `deploy` scripts run the same wrapper in `verify` mode: one read-only look at the record, a warning naming any migration still pending, and then they publish anyway (#3115). They never wait: Workers Builds runs one build at a time on this account, so a keeper or agent build that waited held the only slot while the indexer build that would apply the migrations sat queued behind it, and the wait timed out on every schema-changing merge. Their scheduled work is held by the schema gate below until the indexer's deploy lands the migrations. (An earlier revision had all three apply; three builds from one merge raced on the same migration and the losers aborted mid-release.) The wrapper **takes no arguments and refuses any**: pnpm appends `run` arguments to the end of a script, and deciding which spellings mean "do not publish" (`--dry-run`, `--dry-run=true`, `--version`, …) is open-ended. Dry runs use `pnpm run deploy:dry`, which never touches the database.

**Every migration must be compatible with the code already deployed.** Migrations land while the old Workers are still serving, and a publish can fail after its apply, so a migration must be additive (expand/contract). A dropped or renamed column, or a tightened constraint, needs a coordinated two-step release — ordering alone does not make it safe. `scripts/check-migration-additivity.mjs` (part of `typecheck`, #2412) refuses a `DROP TABLE`, `DROP COLUMN`, `RENAME` or a `NOT NULL` column without a default in this directory or in `apps/keeper/migrations/`, unless the file is listed in its `CONTRACT_STEPS` as the second step of such a release, with its issue and why the deployed code no longer needs what it removes.

(The deploy used to publish first and migrate second, which left new code running against the old schema for the length of the gap — unboundedly, if the migration step failed. #1149 was that window: every scan failed `no such column` and the cursor held until someone read the logs.)

**This Worker also auto-deploys on every merge to `main` through Cloudflare Workers Builds, and that route's deploy command is dashboard configuration this repository cannot see or pin.** If it runs plain `wrangler deploy`, it publishes without migrating. For that route — and any other that skips the package script — the Worker carries a **schema gate** (`src/schemaGate.ts`):

- `packages/lib/src/sharedD1Migrations.json` (#2410 — in the shared package because the keeper and agent read the same list) lists EVERY file in `migrations/` (JSON, so nothing in it — a comment, say — can be counted by a checker that the Worker does not see); `scripts/check-schema-gate.mjs` (part of `typecheck`) fails CI unless the list equals the directory exactly. The whole set rather than the newest file, because a migration filling a numbering gap sorts below the newest (#2409 r1).
- Until all of them are recorded in `d1_migrations`, every cron tick and every chain pass (DO alarm or legacy inline) **declines** with a log line naming the missing migrations and the command that applies them. No scan, no prune, no sweep, no cursor movement.
- On the first tick after the migration is applied, ingest resumes by itself — no redeploy, no cursor repair. The app's existing freshness surface shows the pause as stale data in the meantime.
- **The gate covers scheduled work only — not HTTP.** Every HTTP handler, the reads and the POST writes alike (`POST /signed-offers` and the `/hooks/chain-event` webhook), runs whatever schema the database has. A handler that reads or writes a new column must tolerate the previous schema itself (or ship after its migration).

- **The keeper and agent carry the same gate** (`@vaipakam/lib/d1SchemaGate`, #2410): the agent's cron tick and the keeper machine's tick decline by name on the same list, so a Workers Builds command that bypasses their package script cannot run their scheduled work on an older schema either. The keeper Worker's own `scheduled` handler declines every invocation, since the keeper runs only on the machine.

**Recommended Workers Builds setting (operator, Cloudflare dashboard → each Worker → Settings → Builds):** deploy command `pnpm run deploy` for all three. The indexer's build token needs **D1 Edit** (it applies); the agent's needs D1 read (it verifies); the keeper's needs **D1 Edit**, because its deploy also applies the keeper's PRIVATE schema (`vaipakam-keeper-db`), while staying read-only toward the shared one. That makes the auto-deploys migrate-then-verify too, and the gate becomes a backstop rather than the mechanism. Until it is set, a merge that adds a migration pauses scheduled ingest until someone runs the apply.

**Current state, as last verified (2026-10-14, #2469):** the INDEXER's Workers Builds deploy command was changed in the dashboard to `pnpm run deploy`, and its build token carries D1 Edit. The first merge after that change (#2478) applied `0058_init_terms_unbacked.sql` at 04:49:53 UTC and published at 04:49:59, with no manual step. The keeper's and agent's build commands were NOT checked. This is dashboard configuration the repository cannot pin, so it can be changed back without a trace here: the schema gate stays, and `.github/workflows/ingest-health.yml` alerts if ingest stalls for any reason, a gated tick included.

## Related

- `apps/app` — primary consumer (frontend reads loan / offer data from here).
- `apps/agent` — proactive-notifications Worker; reads from this indexer for stats.
- `apps/keeper` — signing Worker; doesn't read from this surface (uses RPC direct).
- `packages/contracts` — ABI / deployment source.

### Testnet indexing latency

The existing one-minute Cloudflare trigger scans Base Sepolia, Arbitrum Sepolia and BNB Chain testnet through their serialized ingest Durable Objects (`MINUTE_SCAN_CHAINS` in `src/cronRouting.ts`). Every fifth minute the same tick also runs any other configured chain and maintenance. That is up to 1,152 extra scheduled scans per chain per day. Monitor Durable Object requests, D1 writes and RPC usage. To move a chain back to the five-minute backstop, remove it from `MINUTE_SCAN_CHAINS`. No extra cron slot or second cursor writer is needed. Mainnets stay on five minutes until their cadence is decided.

Compare each chain's cursor at `/health/ingest` with the RPC safe block. Scan age measures cursor updates, not the delay from transaction inclusion. Safe blocks can lag the tip even with healthy scans. Webhooks and catch-up alarms can trigger additional scans.
