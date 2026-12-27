import { getDeployment } from '@vaipakam/contracts/deployments';
import { resolveD1Binding } from '@vaipakam/lib/d1Maintenance';
import type { RateLimitBinding } from '@vaipakam/lib/rateLimit';
import { spendInternal, type TickBudget } from './subrequestBudget';
import { readSecret as readNamedSecret, readSecrets, type SecretBinding } from '@vaipakam/lib/secretsStore';

/**
 * This Worker's deployed name, used as the label on a D1 refusal so an
 * operator reading the log knows which deployment refused (#2239). Kept in
 * step with `wrangler.jsonc`'s `name` by hand — a wrong label costs a moment
 * of confusion in a log line, which is why it is not worth a build step.
 */
export const WORKER_NAME = 'vaipakam-indexer';

/**
 * Typed env for the apps/indexer Worker.
 *
 * T-078 — the per-chain RPC URLs moved from per-Worker
 * `wrangler secret put` strings to the account-level Cloudflare
 * Secrets Store (`docs/DesignsAndPlans/SecretsStoreMigration.md`).
 * A Secrets Store binding is read **asynchronously** (`await
 * binding.get()`), so there are now two env shapes:
 *
 *   - `WorkerEnv` — the RAW Cloudflare bindings the Worker handler
 *     receives. `RPC_*` are Secrets Store bindings.
 *   - `Env` — the RESOLVED env passed to every downstream function:
 *     `RPC_*` are plain strings, exactly as before T-078.
 *
 * `resolveEnv()` bridges them. It is called **once** per `fetch` /
 * `scheduled` at the Worker entry point (`index.ts`); all downstream
 * code keeps taking the plain `Env` and stays synchronous. This is
 * the "resolve at the boundary" containment pattern from
 * `SecretsStoreMigration.md` §6 — the async surface is one place.
 *
 * Bindings:
 *   - `DB`                            — D1 binding (this Worker
 *                                       writes the offers / loans /
 *                                       activity tables; keeper +
 *                                       agent read them via the
 *                                       same shared database).
 *   - `RPC_*`                         — per-chain RPC URLs (carry
 *                                       API keys) — Secrets Store
 *                                       bindings, declared in
 *                                       `wrangler.jsonc` →
 *                                       `secrets_store_secrets`.
 *   - `CANCELLED_OFFER_RETENTION_DAYS` — a plain `var` (not a
 *                                       secret); int days, default
 *                                       30 inside the prune helper.
 *
 * What's deliberately NOT here (lives on apps/{keeper,agent}):
 *   - QUOTE_*_RATELIMIT / DIAG_RECORD_RATELIMIT — agent (HTTP
 *     rate-limit buckets). #1651: a `SCAN_BLOCKAID_RATELIMIT` was
 *     listed here; no such binding is declared on any Worker.
 *   - DIAG_SAMPLE_RATE / DIAG_RETENTION_DAYS — agent
 *   - TG_BOT_TOKEN / TG_BOT_USERNAME / PUSH_CHANNEL_PK — keeper +
 *     agent (notification dispatch)
 *   - KEEPER_PRIVATE_KEY / KEEPER_ENABLED — keeper
 *   - ZEROEX_API_KEY / ONEINCH_API_KEY — keeper + agent
 *   - FRONTEND_ORIGIN — the REST routes use OPEN CORS (T-041); the
 *     indexer reads it only to gate its WebSocket push channel (#2756)
 *
 * Diamond addresses come from `@vaipakam/contracts/deployments`.
 */

/** A Cloudflare Secrets Store secret binding — read with `.get()`. */
export type { SecretBinding };

/**
 * The RAW Cloudflare bindings the Worker handler receives. `RPC_*`
 * are Secrets Store bindings — resolve via `resolveEnv()` before
 * any downstream use.
 *
 * No `RPC_ZKEVM` — Polygon zkEVM is out of scope (no secret bound);
 * `getChainConfigs` simply skips that chain.
 */
export interface WorkerEnv {
  /**
   * The D1 binding AS DELIVERED — possibly absent, and typed that way (#2239).
   *
   * A maintenance deployment omits `d1_databases` so that no code in the
   * isolate can obtain a database handle while a binding is being moved. That
   * is a real state, so the raw env tells the truth about it, and the compiler
   * then refuses `env.DB.prepare(...)` on a raw env. Every path has to go
   * through `resolveD1Binding` and gets the refusing stub instead of a
   * `Cannot read properties of undefined` — which is the whole point: the
   * chokepoint is enforced by the type checker rather than by remembering.
   *
   * `Env.DB` below is non-optional, so nothing downstream of the seam changes.
   */
  DB?: D1Database;
  RPC_BASE?: SecretBinding;
  RPC_ETH?: SecretBinding;
  RPC_ARB?: SecretBinding;
  RPC_OP?: SecretBinding;
  RPC_BNB?: SecretBinding;
  RPC_SEPOLIA?: SecretBinding;
  RPC_BASE_SEPOLIA?: SecretBinding;
  RPC_ARB_SEPOLIA?: SecretBinding;
  RPC_OP_SEPOLIA?: SecretBinding;
  RPC_BNB_TESTNET?: SecretBinding;
  RPC_POLYGON_AMOY?: SecretBinding;
  CANCELLED_OFFER_RETENTION_DAYS?: string;
  /** #3922 — days the service error record is kept (default 90, held to 7..400). A plain var. */
  SERVICE_ERROR_RETENTION_DAYS?: string;
  // #3918 — the failed-transaction pass's write token for
  // `POST /internal/failed-tx`, a plain Worker secret
  // (`wrangler secret put FAILED_TX_WRITER_TOKEN`) shared with that pass's
  // Worker and nothing else. Unset ⇒ the route refuses every write.
  FAILED_TX_WRITER_TOKEN?: string;
  // T-086 step 14 — OpenSea Listings API key for the autonomous
  // republish path (`apps/indexer/src/openseaPublish.ts`). The
  // indexer holds its own key (separate from the agent Worker's)
  // so a key rotation can happen one Worker at a time without
  // dropping coverage.
  OPENSEA_API_KEY?: SecretBinding;
  // #1131 Rate Desk phase 3 — per-IP rate-limit on `POST /signed-offers`
  // (the signed-offer book ingest), under the one fail-closed rule in
  // `@vaipakam/lib/rateLimit` (#2756): a missing binding refuses the post.
  SIGNED_OFFERS_RATELIMIT?: RateLimitBinding;
  // #3435 — per-IP rate-limit on `GET /vaults/<chainId>/<owner>/unrecognised`,
  // whose first page reads chain logs. Fails closed like every limiter here.
  VAULT_ARRIVALS_RATELIMIT?: RateLimitBinding;
  // #757 Phase A — Alchemy webhook HMAC signing key. Read DIRECTLY from this
  // raw `WorkerEnv` in the `/hooks/chain-event` route (which is dispatched
  // BEFORE the global `resolveEnv`, so an unauthenticated POST never triggers
  // the other Secrets-Store fetches). Optional: unset ⇒ the route fails closed
  // (401) and ingest stays cron-paced.
  //
  // PER-CHAIN keys. Alchemy Notify V2 mints a DISTINCT signing key per webhook
  // (there is no team/app-shared key — confirmed against the Notify API via
  // both the CLI and the MCP, and Custom Webhooks are single-network too). The
  // design's "one webhook per chain, target URL pins `?chain=<id>`" model
  // therefore needs one key per chain. The route reads the TRUSTED `?chain=`
  // URL param (operator-configured, not payload-derived) BEFORE verifying, and
  // selects `ALCHEMY_WEBHOOK_SIGNING_KEY_<chainId>`, falling back to the generic
  // key below. A wrong-chain POST just selects a key its HMAC can't match → 401,
  // so the param driving key-selection is safe. Add a binding per active chain.
  ALCHEMY_WEBHOOK_SIGNING_KEY?: SecretBinding;
  ALCHEMY_WEBHOOK_SIGNING_KEY_84532?: SecretBinding; // Base Sepolia (canonical testnet)
  ALCHEMY_WEBHOOK_SIGNING_KEY_421614?: SecretBinding; // Arb Sepolia (mirror testnet)
  ALCHEMY_WEBHOOK_SIGNING_KEY_97?: SecretBinding; // BNB Testnet (key ready; DO scans once 97 is in the bundle)
  // #757 Phase A — per-chain ingest Durable Object namespace. The webhook
  // route and the cron `scheduled()` both resolve `idFromName(String(chainId))`
  // and forward a (chainId, target-block) hint; the DO is the single serialized
  // ingest writer per chain. Optional so a deploy without the DO binding
  // degrades to the legacy inline cron scan.
  CHAIN_INGEST_DO?: DurableObjectNamespace;
  // #757 Phase A — two-step rollout gate. The DO ingest path (cron→DO AND the
  // webhook→DO forward) is active ONLY when this is "true" AND the DO is bound.
  // Default unset ⇒ the cron keeps the legacy inline scan and the webhook
  // 200-no-ops, so merging/deploying the new DO never re-routes live ingest by
  // itself. Plain `var`, read from the raw env (the route runs before
  // `resolveEnv`).
  CHAIN_INGEST_VIA_DO?: string;
  // #2756 — the WebSocket push channel's gates, read from the raw env (the
  // route runs before `resolveEnv`): the browser origins it serves (the
  // agent's list, `@vaipakam/lib/originAllowList`) and the per-IP subscribe
  // budget (`@vaipakam/lib/rateLimit`, fails closed).
  FRONTEND_ORIGIN?: string;
  WS_EXTRA_ORIGINS?: string;
  WS_SUBSCRIBE_RATELIMIT?: RateLimitBinding;
  RECEIPT_RATELIMIT?: RateLimitBinding;
  RECEIPT_REPLAY?: RateLimitBinding;
  // #3774 — per-IP budget on the public data feed (`/public/v1*`), fails
  // closed (`@vaipakam/lib/rateLimit`).
  PUBLIC_FEED_RATELIMIT?: RateLimitBinding;
  // #3751 — per-IP budget on the public rate-curve reads (`/rates/curve*`),
  // fails closed (`@vaipakam/lib/rateLimit`).
  RATE_CURVE_RATELIMIT?: RateLimitBinding;
  // #4145 — per-IP budget on the public lender market reads
  // (`/lenders/wait`, `/lenders/auto-lend-share`, and #4147's
  // `/market/lend-book`, `/market/asset-depth`, and `/loans/slot-history`), fails closed.
  LENDER_WAIT_RATELIMIT?: RateLimitBinding;
  // #4157 — per-IP budget on the wallet statement reads
  // (`/statements/{address}` and `/statements/{address}/lender-share` and `/flash-fees`),
  // fails closed.
  STATEMENT_RATELIMIT?: RateLimitBinding;
  // #4358 — per-IP budget on the wallet holder reads
  // (`/loans/by-current-holder/{address}`, `/offers/by-current-holder/{address}`),
  // fails closed.
  HOLDER_LOOKUP_RATELIMIT?: RateLimitBinding;

  /** Cloudflare version-metadata binding — makes "what's actually
   *  deployed?" a one-curl question (surfaced on the stats routes).
   *  Absent in local dev / tests. */
  CF_VERSION_METADATA?: { id: string; tag?: string; timestamp?: string };
  /** #3921 — the static builds whose `build.json` the build history reads,
   *  as `service=https://origin` pairs separated by commas. */
  BUILD_FILE_ORIGINS?: string;
}

/**
 * Is the DO ingest path active? THE single definition of the #757 gate.
 *
 * Both halves are required: the `CHAIN_INGEST_VIA_DO` rollout flag AND the
 * `CHAIN_INGEST_DO` binding. Merging or deploying the DO must never re-route
 * live ingest on its own, and flipping the flag on a deployment without the
 * binding must not either — so the cron, the webhook forward and every
 * consumer of the resolved env answer this question the same way.
 *
 * It lives HERE, beside both env shapes, rather than in the module that
 * happened to need it first. `index.ts` owned the only copy while three
 * route modules re-derived a half of it from the one field they could see
 * (#2202); a predicate that two layers must agree on belongs with the types,
 * not with either caller.
 *
 * Callers holding a raw `WorkerEnv` (the cron, the webhook route, the DO)
 * call this directly; everything downstream reads the resolved
 * `Env.doIngestEnabled`, which `resolveEnv` stamps from this.
 */
export function isDoIngestEnabled(raw: WorkerEnv): boolean {
  return raw.CHAIN_INGEST_VIA_DO === 'true' && !!raw.CHAIN_INGEST_DO;
}

/**
 * The resolved env for a route that must SKIP `resolveEnv`.
 *
 * Two routes do. `/metrics/recycling` bypasses the Secrets Store resolution
 * for latency, because it needs D1, the ingest gate and the deployment
 * artifact — none of which come from Secrets Store — and paying for the
 * secrets binding could push the response past the browser's abort.
 * `/health/ingest` (#2469) bypasses it because a health signal must still
 * answer while that fan-out — one of the things that stalls ingest — is
 * degraded; it reads D1 only.
 *
 * It exists as a named function because the bare cast that used to do this
 * job got it wrong the moment the gate became a resolved field (#2202 r1):
 * `raw as unknown as Env` type-checks happily and hands the route
 * `doIngestEnabled: undefined`, which reads as "legacy" and is a worse
 * answer than the half-gate it replaced. A double cast defeats the
 * typechecker, so the only defence is that there is one obvious way to do
 * this and it is tested.
 *
 * This is NOT a workaround for a missing binding: the raw env carries both
 * halves, so this performs the same resolution `resolveEnv` does. It simply
 * omits the part that costs latency.
 */
export function earlyRouteEnv(raw: WorkerEnv): Env {
  return {
    ...(raw as unknown as Env),
    // The same maintenance seam `resolveEnv` uses (#2239). The spread above
    // copies `DB` straight off the raw env, so without this line the early
    // routes would be the one lane that reaches an absent binding directly —
    // and they are precisely the lane that skips `resolveEnv`.
    DB: resolveD1Binding(raw.DB, WORKER_NAME),
    doIngestEnabled: isDoIngestEnabled(raw),
  };
}

/**
 * The RESOLVED env passed to all downstream code. `RPC_*` are plain
 * strings; a missing / unconfigured chain is `undefined` and its
 * chain scan is skipped this tick (see `getChainConfigs`).
 */
export interface Env {
  DB: D1Database;

  /**
   * The invocation's COUNTED sender (#2221).
   *
   * An invocation may issue 50 outbound requests; the env is the object every
   * pass already carries, so it is where the counted handles belong. `DB` is
   * metered in place (same type, wrapped); this is the HTTP half, used by any
   * code here that reaches a third party directly rather than through a chain
   * client.
   *
   * Optional and absent by default. A caller outside a counted invocation —
   * the read-API request lane, a unit test — falls back to the global `fetch`
   * and is simply not counted, which is correct: that lane has its own
   * ceiling. Reach for `env.fetchFn ?? fetch` rather than `fetch`, so a
   * request made from a cron pass is counted without the author having to
   * know a budget exists.
   */
  fetchFn?: typeof fetch;

  /**
   * The #757 rollout gate, ALREADY RESOLVED — is the DO ingest path actually
   * active? Consumers report the ingest mode's expected scan cadence from
   * this (DO path = every chain pinged each minute; legacy inline
   * round-robin = unknown → reported as null so clients fail safe to their
   * polling posture).
   *
   * This carries the ANSWER rather than the flag, and that is the fix for
   * #2202. The field used to be `CHAIN_INGEST_VIA_DO?: string` — half of a
   * two-part gate — and its own comment claimed to "pass the rollout gate
   * through". It did not: the gate is the flag AND the DO binding, the
   * binding is deliberately not on the resolved env (a route has no business
   * holding a namespace), so every consumer here could only ever test the
   * half it could see. Three of them did, and all three reported the DO
   * cadence on a deployment running the legacy path.
   *
   * A boolean nobody can half-read makes that unrepresentable, which is
   * better than three corrected call sites: the next consumer gets the whole
   * answer by default instead of the visible fragment.
   */
  doIngestEnabled: boolean;

  /** Cloudflare version-metadata binding — makes "what's actually
   *  deployed?" a one-curl question (surfaced on the stats routes).
   *  Absent in local dev / tests. */
  CF_VERSION_METADATA?: { id: string; tag?: string; timestamp?: string };
  /** #3921 — see the raw env's field. */
  BUILD_FILE_ORIGINS?: string;

  // Per-chain RPC URLs — chain-event scan + live-ownership multicalls.
  RPC_BASE?: string;
  RPC_ETH?: string;
  RPC_ARB?: string;
  RPC_OP?: string;
  RPC_ZKEVM?: string;
  RPC_BNB?: string;
  RPC_SEPOLIA?: string;
  RPC_BASE_SEPOLIA?: string;
  RPC_ARB_SEPOLIA?: string;
  RPC_OP_SEPOLIA?: string;
  RPC_BNB_TESTNET?: string;
  RPC_POLYGON_AMOY?: string;

  // 2026-05-08 — cancelled-offer retention in days. Default 30.
  // String → int coerce + clamp at >= 1 inside the prune helper.
  CANCELLED_OFFER_RETENTION_DAYS?: string;
  /** #3922 — days the service error record is kept (default 90, held to 7..400). A plain var. */
  SERVICE_ERROR_RETENTION_DAYS?: string;

  // T-086 step 14 — resolved OpenSea Listings API key.
  OPENSEA_API_KEY?: string;

  // #1131 Rate Desk phase 3 — per-IP rate-limit binding for
  // `POST /signed-offers` (signed-offer book ingest). Fails closed
  // (`@vaipakam/lib/rateLimit`, #2756): a deployment without it refuses
  // every post, so `wrangler.jsonc` declares it.
  SIGNED_OFFERS_RATELIMIT?: RateLimitBinding;
  // #3774 — per-IP budget on the public data feed. Fails closed.
  PUBLIC_FEED_RATELIMIT?: RateLimitBinding;
  // #3751 — per-IP budget on the public rate-curve reads. Fails closed.
  RATE_CURVE_RATELIMIT?: RateLimitBinding;
  // #4145 — per-IP budget on the lender waiting-time read. Fails closed.
  LENDER_WAIT_RATELIMIT?: RateLimitBinding;
  // #4157 — per-IP budget on the wallet statement reads. Fails closed.
  STATEMENT_RATELIMIT?: RateLimitBinding;
  // #4358 — per-IP budget on the wallet holder reads. Fails closed.
  HOLDER_LOOKUP_RATELIMIT?: RateLimitBinding;
  // #3435 — per-IP rate-limit for the vault arrivals route. Fails closed.
  VAULT_ARRIVALS_RATELIMIT?: RateLimitBinding;
}

/**
 * Read one named Secrets Store binding (`@vaipakam/lib/secretsStore`):
 * `undefined` when unbound or unreadable, a failure logged by name.
 *
 * COUNTED WHERE IT HAPPENS (#2221). A Secrets Store read is a binding call to
 * one of Cloudflare's own services, the same class as a D1 call, charged to
 * the internal-services meter, and this Worker makes up to a dozen of them at
 * the top of every cron tick, which a pass-scoped counter would never see. It
 * is counted at the read because that is the only point that knows a binding
 * was present. Conservative by intent: if a cached read is not billed as a
 * subrequest, the counter is high by at most the number of secrets, and a
 * ceiling guard that errs high refuses work it could have done, where one
 * that errs low freezes a chain.
 */
export function readSecret(
  name: string,
  b: SecretBinding | undefined,
  budget?: TickBudget,
): Promise<string | undefined> {
  return readNamedSecret(name, b, { onRead: budget ? () => spendInternal(budget) : undefined });
}

/**
 * Resolve the raw Worker bindings into the plain `Env` that every
 * downstream function expects. All RPC secrets are fetched in
 * parallel. Call this **once** per request / cron tick, at the
 * Worker entry point — never inside a hot path.
 */
export async function resolveEnv(
  raw: WorkerEnv,
  budget?: TickBudget,
): Promise<Env> {
  // Keyed by binding name, so a failed read is logged by name; each read
  // is counted against the tick's internal meter (see `readSecret`).
  const secrets = await readSecrets(
    {
      RPC_BASE: raw.RPC_BASE,
      RPC_ETH: raw.RPC_ETH,
      RPC_ARB: raw.RPC_ARB,
      RPC_OP: raw.RPC_OP,
      RPC_BNB: raw.RPC_BNB,
      RPC_SEPOLIA: raw.RPC_SEPOLIA,
      RPC_BASE_SEPOLIA: raw.RPC_BASE_SEPOLIA,
      RPC_ARB_SEPOLIA: raw.RPC_ARB_SEPOLIA,
      RPC_OP_SEPOLIA: raw.RPC_OP_SEPOLIA,
      RPC_BNB_TESTNET: raw.RPC_BNB_TESTNET,
      RPC_POLYGON_AMOY: raw.RPC_POLYGON_AMOY,
      OPENSEA_API_KEY: raw.OPENSEA_API_KEY,
    },
    { onRead: budget ? () => spendInternal(budget) : undefined },
  );
  return {
    // Through the maintenance seam: the real binding untouched on every
    // ordinary deploy, a refusing stub when it is absent (#2239).
    DB: resolveD1Binding(raw.DB, WORKER_NAME),
    // Resolved HERE because this is the only layer that can see both
    // halves — see the `doIngestEnabled` field doc.
    doIngestEnabled: isDoIngestEnabled(raw),
    CF_VERSION_METADATA: raw.CF_VERSION_METADATA,
    BUILD_FILE_ORIGINS: raw.BUILD_FILE_ORIGINS,
    CANCELLED_OFFER_RETENTION_DAYS: raw.CANCELLED_OFFER_RETENTION_DAYS,
    SERVICE_ERROR_RETENTION_DAYS: raw.SERVICE_ERROR_RETENTION_DAYS,
    OPENSEA_API_KEY: secrets.OPENSEA_API_KEY,
    // #1131 — pass through the signed-offer book rate-limit binding.
    SIGNED_OFFERS_RATELIMIT: raw.SIGNED_OFFERS_RATELIMIT,
    // #3774 — the public data feed's per-IP budget.
    PUBLIC_FEED_RATELIMIT: raw.PUBLIC_FEED_RATELIMIT,
    // #3751 — the rate-curve reads' per-IP budget.
    RATE_CURVE_RATELIMIT: raw.RATE_CURVE_RATELIMIT,
    // #4145 — the lender waiting-time read's per-IP budget.
    LENDER_WAIT_RATELIMIT: raw.LENDER_WAIT_RATELIMIT,
    // #4157 — the wallet statement reads' per-IP budget.
    STATEMENT_RATELIMIT: raw.STATEMENT_RATELIMIT,
    // #4358 — the wallet holder reads' per-IP budget.
    HOLDER_LOOKUP_RATELIMIT: raw.HOLDER_LOOKUP_RATELIMIT,
    VAULT_ARRIVALS_RATELIMIT: raw.VAULT_ARRIVALS_RATELIMIT,
    RPC_BASE: secrets.RPC_BASE,
    RPC_ETH: secrets.RPC_ETH,
    RPC_ARB: secrets.RPC_ARB,
    RPC_OP: secrets.RPC_OP,
    RPC_BNB: secrets.RPC_BNB,
    RPC_SEPOLIA: secrets.RPC_SEPOLIA,
    RPC_BASE_SEPOLIA: secrets.RPC_BASE_SEPOLIA,
    RPC_ARB_SEPOLIA: secrets.RPC_ARB_SEPOLIA,
    RPC_OP_SEPOLIA: secrets.RPC_OP_SEPOLIA,
    RPC_BNB_TESTNET: secrets.RPC_BNB_TESTNET,
    RPC_POLYGON_AMOY: secrets.RPC_POLYGON_AMOY,
    // RPC_ZKEVM intentionally unset — Polygon zkEVM is out of scope.
  };
}

export interface ChainConfig {
  id: number;
  name: string;
  rpc: string;
  diamond: string;
}

/**
 * Resolve chain configs from env + the consolidated deployments
 * JSON imported via `@vaipakam/contracts/deployments`. Chains with
 * no RPC configured OR no Diamond deployment recorded are filtered
 * out — the indexer's chain scan skips them this tick.
 *
 * Adding a chain = one entry here + matching RPC secret +
 * `contracts/deployments/<slug>/addresses.json` regenerated by the
 * post-deploy export script. No JSON schema change.
 *
 * Polygon Amoy is included here (loanRoutes /loans/by-* paths
 * consult the chain-id → RPC mapping for live-ownership reads).
 * Polygon mainnet stays absent — no Diamond there in Phase 1.
 */
/**
 * Every chain this build KNOWS ABOUT, independent of which RPC secrets
 * happen to resolve on a given tick.
 *
 * `getChainConfigs` filters by secret availability, which is correct for
 * "what can I scan right now" and wrong for anything that must stay
 * stable across a transient Secrets Store failure — such as the
 * round-robin cadence a stored snapshot was captured under. A count taken
 * during an outage is smaller than the rotation that will actually run
 * once secrets recover.
 */
export function getDeployedChainCount(): number {
  return CHAIN_META_IDS.filter((id) => !!getDeployment(id)).length;
}

/**
 * ONE table of the chains this build knows and the RPC binding each is
 * scanned through. Everything that asks "which chains" derives from it —
 * `getChainConfigs` (what can be scanned now, secrets resolved),
 * `getDeployedChainCount`, and `configuredScanChains` (what is configured to
 * be scanned, read without resolving a secret) — so the three cannot list
 * different chains.
 */
const CHAIN_RPC_BINDINGS = [
  // Mainnets — included once both the deployment artifact and the
  // matching RPC secret land.
  { id: 8453, name: 'Base', binding: 'RPC_BASE' },
  { id: 1, name: 'Ethereum', binding: 'RPC_ETH' },
  { id: 42161, name: 'Arbitrum', binding: 'RPC_ARB' },
  { id: 10, name: 'Optimism', binding: 'RPC_OP' },
  { id: 1101, name: 'Polygon zkEVM', binding: 'RPC_ZKEVM' },
  { id: 56, name: 'BNB Chain', binding: 'RPC_BNB' },
  // Testnets — pre-mainnet phase indexes these too.
  { id: 84532, name: 'Base Sepolia', binding: 'RPC_BASE_SEPOLIA' },
  { id: 11155111, name: 'Sepolia', binding: 'RPC_SEPOLIA' },
  { id: 421614, name: 'Arbitrum Sepolia', binding: 'RPC_ARB_SEPOLIA' },
  { id: 11155420, name: 'Optimism Sepolia', binding: 'RPC_OP_SEPOLIA' },
  { id: 80002, name: 'Polygon Amoy', binding: 'RPC_POLYGON_AMOY' },
  { id: 97, name: 'BNB Testnet', binding: 'RPC_BNB_TESTNET' },
] as const satisfies readonly { id: number; name: string; binding: keyof Env }[];

const CHAIN_META_IDS = CHAIN_RPC_BINDINGS.map((c) => c.id);

/**
 * The RPC binding a chain is scanned through, from the table above, or null
 * for a chain this build does not know. The deploy rehearsal (#3894) binds
 * each fork under this name, for the indexer and the keeper alike, and then
 * checks that each Worker's own chain list resolves exactly that chain.
 */
export function rpcBindingFor(chainId: number): { binding: (typeof CHAIN_RPC_BINDINGS)[number]['binding']; name: string } | null {
  const c = CHAIN_RPC_BINDINGS.find((x) => x.id === chainId);
  return c ? { binding: c.binding, name: c.name } : null;
}

/**
 * #2498 — the chains this deployment is CONFIGURED to scan: a deployment
 * artifact exists and the chain's RPC binding is present. Read from the raw
 * env WITHOUT resolving any secret, so a route dispatched before
 * `resolveEnv` (`/health/ingest`) can report it without touching the
 * Secrets Store. It says what is configured, not that every secret resolves:
 * a configured chain whose secret fails is exactly the stall a prober should
 * see, so it stays in this set.
 */
export function configuredScanChains(raw: object): number[] {
  const bound = raw as Record<string, unknown>;
  return CHAIN_RPC_BINDINGS.filter(
    (c) => bound[c.binding] !== undefined && bound[c.binding] !== null && bound[c.binding] !== '' && !!getDeployment(c.id),
  )
    .map((c) => c.id)
    .sort((a, b) => a - b);
}

export function getChainConfigs(env: Env): ChainConfig[] {
  const meta = CHAIN_RPC_BINDINGS.map((c) => ({ id: c.id, name: c.name, rpc: env[c.binding] }));
  const out: ChainConfig[] = [];
  for (const m of meta) {
    if (!m.rpc) continue;
    const dep = getDeployment(m.id);
    if (!dep) continue;
    out.push({
      id: m.id,
      name: m.name,
      rpc: m.rpc,
      diamond: dep.diamond,
    });
  }
  return out;
}
