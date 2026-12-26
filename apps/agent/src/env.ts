import { networkName } from './networkNames';
import { getDeployment } from '@vaipakam/contracts/deployments';
import { resolveD1Binding } from '@vaipakam/lib/d1Maintenance';
import type { RateLimitBinding } from './rateLimit';
import { readSecrets, type SecretBinding } from '@vaipakam/lib/secretsStore';
import type { TelegramState } from './telegramState/object';

/**
 * This Worker's deployed name, used as the label on a D1 refusal so an
 * operator reading the log knows which deployment refused (#2239). Kept in
 * step with `wrangler.jsonc`'s `name` by hand — a wrong label costs a moment
 * of confusion in a log line, which is why it is not worth a build step.
 */
export const WORKER_NAME = 'vaipakam-agent';

/**
 * Typed env bindings for the apps/agent Worker.
 *
 * Stage 3 PR4 of the Worker split (see
 * `docs/DesignsAndPlans/Stage3WorkerSplitPlan.md`). Agent inherits
 * the broadest env shape of the three Workers because it owns the
 * most concerns — proactive notifications + operator services +
 * public Frames + Telegram bot + diagnostics record.
 * (#1651: "cross-chain monitoring" was listed here for the
 * buy-watchdog #687-A removed; nothing in this Worker monitors
 * cross-chain state now.) What it does NOT own:
 *
 *   - HF watcher loop / autonomous liquidation         → apps/keeper
 *   - chain-event scan / D1 indexer / public read-API  → apps/indexer
 *
 * T-078 — the secrets (per-chain RPC URLs, the Telegram bot token,
 * the Push channel signer, the aggregator API keys and the T-075
 * wallet-HMAC key) moved from per-Worker
 * `wrangler secret put` strings to the account-level Cloudflare
 * Secrets Store (`docs/DesignsAndPlans/SecretsStoreMigration.md`).
 * A Secrets Store binding is read **asynchronously**
 * (`await binding.get()`), so there are two env shapes:
 *
 *   - `WorkerEnv` — the RAW Cloudflare bindings the Worker handler
 *     receives. The secret fields are Secrets Store bindings; the
 *     D1 / R2 / rate-limit / plain-config fields are passed through.
 *   - `Env` — the RESOLVED env passed to every downstream function:
 *     every secret field is a plain string, exactly as before T-078.
 *
 * `resolveEnv()` bridges them — called **once** at the Worker entry
 * point (`index.ts`), at the top of BOTH `scheduled` and `fetch`;
 * all downstream code keeps taking the plain `Env` and stays
 * synchronous. This is the "resolve at the boundary" containment
 * pattern from `SecretsStoreMigration.md` §6.
 *
 * Bindings:
 *
 *   - `DB`                 — D1 binding (handshake codes,
 *                            thresholds, diagnostics records,
 *                            cross-Worker reads of indexer's loan
 *                            tables for periodic-pre-notify scans).
 *                            Native binding — not a secret.
 *   - `RPC_*`              — per-chain RPC URLs, the broadest set of
 *                            the three Workers. Secrets Store bindings
 *                            (T-078). Consumers: every caller of
 *                            `getChainConfigs` below, and
 *                            `intentFusionPost.rpcForChain`. Read those
 *                            for missing-RPC behaviour — it DIFFERS per
 *                            consumer, so no summary is given here.
 *
 *                            #1651: the breadth was attributed to a
 *                            buy-watchdog reconciling every chain with
 *                            a VPFIBuyAdapter. #687-A removed both;
 *                            neither exists in this Worker. What is
 *                            verified: `RPC_POLYGON` / `RPC_POLYGON_AMOY`
 *                            are unreachable today — no Polygon record
 *                            in `deployments.json`, and every consumer
 *                            gates on `getDeployment` first — so they
 *                            are provisioned ahead of need. Keeping or
 *                            dropping them is a Polygon-deployment
 *                            question, not a cleanup one.
 *   - `TG_BOT_TOKEN`       — Telegram bot token. Powers the
 *                            `/tg/webhook` handshake AND the outbound
 *                            notifications dispatched by
 *                            `periodicPreNotify`.
 *                            Secrets Store binding (T-078).
 *   - `TG_BOT_USERNAME`    — public Telegram bot handle. A plain
 *                            `var` — not a secret.
 *   - `PUSH_CHANNEL_PK`    — Push channel signer. Outbound
 *                            notifications from the crons. Secrets
 *                            Store binding (T-078).
 *   - `PUSH_CHANNEL_ADDRESS` — the Push channel posted as (#1456).
 *                            A plain `var`, not a secret. Unset, the
 *                            channel is the signer's own address (the
 *                            historical behaviour); set to another
 *                            address, the signer posts as that
 *                            channel's delegate, so rotating the key
 *                            no longer moves the channel.
 *   - `ONEINCH_API_KEY`    — server-side 1inch API key for the
 *                            `/quote/1inch` and `/intent/fusion/post`
 *                            proxies. Secrets Store binding (T-078).
 *                            (The agent holds no 0x key since #2755
 *                            removed `/quote/0x`; the keeper has its
 *                            own.)
 *   - `DIAG_WALLET_HMAC_KEY` — T-075 secret keying the per-wallet
 *                            deletion hash. Secrets Store binding
 *                            (T-078). The `/diag/legal-hold`
 *                            endpoint has no secret of its own — it
 *                            accepts the operators the owner lists
 *                            (see `legalHoldOperators.ts`).
 *   - `LEGAL_HOLD_OPERATORS` — the wallets that may place, lift or
 *                            change a legal hold, separated by commas.
 *                            A plain `var`, set in the dashboard.
 *   - (no ON-CHAIN TRANSACTION signer here any more —
 *      `KEEPER_PRIVATE_KEY` moved to apps/keeper alongside
 *      `runDailyOracleSnapshot` in the Stage 3
 *      architectural-rebalance commit. Read that narrowly: this
 *      Worker is NOT key-free. `PUSH_CHANNEL_PK`, inventoried ~20
 *      lines above, is a real Ethereum private key (`packages/push`
 *      builds an ethers `Wallet` from it). The staging plan §2
 *      contract is about WHERE the on-chain transaction key sits,
 *      not about a privilege boundary.
 *
 *      A compromised agent can't move funds DIRECTLY, and that is
 *      the whole of the guarantee. It CAN delete diagnostics and
 *      support records, write `loans`, notify real users, publish
 *      listings via `/opensea/listing`, and — via the
 *      DATABASE-scoped shared D1 binding — corrupt state the
 *      signing keeper acts on (#1722). The older "produces stale
 *      notifications" summary of that blast radius is WITHDRAWN;
 *      a threat review starting from this file should not inherit
 *      it.)
 *   - `*_RATELIMIT`        — Cloudflare built-in rate-limit
 *                            bindings: a caller budget per limited
 *                            route and a credential budget per API
 *                            key, all read through the one fail-closed
 *                            rule in `rateLimit.ts` (#2755). Native
 *                            bindings — not secrets.
 *   - `DIAG_SAMPLE_RATE`,
 *     `DIAG_RETENTION_DAYS` — diagnostics record sampling +
 *                            retention. Plain `var`s.
 *   - `DIAG_LEGAL_DOCS`    — T-075 private R2 bucket storing the
 *                            legal documents uploaded with a hold.
 *                            Native binding — not a secret.
 *   - `FRONTEND_ORIGIN`    — CSV of allowed CORS origins for the
 *                            frontend-facing endpoints. Plain `var`.
 *
 * Diamond addresses come from `@vaipakam/contracts/deployments` —
 * the same artifact apps/{indexer,keeper} read.
 */

/** A Cloudflare Secrets Store secret binding — read with `.get()`. */
export type { SecretBinding };


/**
 * The non-secret bindings + plain config — identical shape in both
 * `WorkerEnv` and `Env` (R2 / rate-limit bindings and plain `var`s need no
 * resolution). Kept in one place so the docs aren't duplicated across the two
 * env interfaces.
 *
 * `DB` is the one binding that is NOT identical in the two, and it is declared
 * separately on each for a reason — see `WorkerEnv.DB` (#2239).
 */
interface BaseEnv {
  /** #3921 — the version-metadata binding: this version's id and its deploy
   *  stamp tag, noted into the build history. Absent in local dev / tests. */
  CF_VERSION_METADATA?: { id: string; tag?: string };
  // #1722 — the agent's Telegram state (links, handshake codes, pending
  // removals, LOCK requests): a SQLite Durable Object bound to this Worker
  // only. No Cloudflare API reaches its storage from outside the Worker.
  TG_STATE: DurableObjectNamespace<TelegramState>;
  // Telegram (public bot handle — used to build the `t.me` deep
  // link; the bot TOKEN is the separate Secrets Store binding).
  TG_BOT_USERNAME?: string;
  /** Whether Push alerts are offered. Only `"true"` offers them; the value is
   *  set in `wrangler.jsonc`, so a change is a reviewed commit. Read by the
   *  shared rail in `packages/push`, before any other Push setting. */
  PUSH_ALERTS_OFFERED?: string;
  /** #1456 — the Push channel posted as; unset = the signer's own address.
   *  Read by the shared rail in `packages/push`. */
  PUSH_CHANNEL_ADDRESS?: string;
  /** The passkey sign-up switch, read by the app at run time through
   *  `GET /passkey/signup` (`passkeySignup.ts`). A dashboard var, never in
   *  `wrangler.jsonc`'s `vars` (`keep_vars` keeps it across deploys, and a
   *  value there would overwrite the dashboard's on every deploy). Unset or
   *  `"true"`: new passkey accounts may be created. `"false"`: the app stops
   *  offering new ones. Anything else: closed, reported as misconfigured.
   *  Existing passkey accounts are never affected by it. */
  PASSKEY_SIGNUP_ENABLED?: string;
  /** #3434 — the owner vault-outflow alert pass (`vaultOutflowAlerts.ts`).
   *  A dashboard var like the one above, never in `vars`; ships unset, so
   *  the pass is dark until an owner arms it with `"true"`. Anything else
   *  leaves it off. `GET /thresholds/fields` reports whether it is sending. */
  VAULT_OUTFLOW_ALERTS_ENABLED?: string;
  /** #3434 — the EIP-7702 delegation watch (`delegationWatch.ts`). Ships
   *  unset; armed only by `"true"`. */
  DELEGATION_WATCH_ENABLED?: string;
  /** #3422 — the vault code change alerts (`vaultCodeAlerts.ts`). Ships
   *  unset; armed only by `"true"`. */
  VAULT_CODE_ALERTS_ENABLED?: string;
  /** #3771 / #3769 — a wallet's limits on its goals and its watched loans
   *  (`goalLimitsOf`, `watchLimitsOf`); an unusable value reads as the
   *  shared default. */
  GOALS_MAX_PER_WALLET?: string;
  GOALS_MAX_CHANGES_PER_DAY?: string;
  WATCH_MAX_LOANS_PER_WALLET?: string;
  WATCH_MAX_CHANGES_PER_DAY?: string;
  /** #3334 — the grace-period sale relay pass (`graceSaleRelay.ts`): hands
   *  every open grace order to 1inch's order book until acknowledged or
   *  ended. Ships unset; armed only by `"true"`. The keeper's fast path
   *  (`POST /keeper/intent/posted`) does not read it. */
  GRACE_SALE_RELAY_ENABLED?: string;

  // Cloudflare built-in rate-limit bindings, configured in
  // wrangler.jsonc. Optional in the type because a deployment can lack
  // one; `rateLimit.ts` refuses the route when it does (#2755).
  // Per-IP caller budget for `POST /quote/1inch`.
  QUOTE_1INCH_RATELIMIT?: RateLimitBinding;
  // #2755 — credential budgets, one per operator-held API key, keyed by
  // a constant and charged one slot per upstream call: every route that
  // calls 1inch, and every route that calls OpenSea, draws from its
  // key's one budget. See `rateLimit.ts` for what they bound and what
  // they do not (per Cloudflare location, eventually consistent).
  ONEINCH_UPSTREAM_RATELIMIT?: RateLimitBinding;
  OPENSEA_UPSTREAM_RATELIMIT?: RateLimitBinding;
  DIAG_RECORD_RATELIMIT?: RateLimitBinding;
  /** The signed diagnostics requests (erasure, its status, legal
   *  holds), per caller, taken before any signature work. */
  DIAG_SIGNED_RATELIMIT?: RateLimitBinding;
  // #2754 — per-IP gate on the signed alert writes (`PUT /thresholds`,
  // link, unlink, test alert), taken before any signature work.
  /** #4207 — the owner's signed read-only link requests (create, list,
   *  withdraw), per caller. */
  VIEW_LINK_WRITE_RATELIMIT?: RateLimitBinding;
  /** #4207 — opening a read-only link, per caller; bounds guessing. */
  VIEW_LINK_OPEN_RATELIMIT?: RateLimitBinding;
  ALERT_WRITE_RATELIMIT?: RateLimitBinding;
  // T-086 step 14 — per-IP gate on `POST /opensea/listing`. The
  // expected call rate is one POST per borrower-driven
  // postPrepayListing / updatePrepayListing tx, so a tight budget
  // is plenty; the binding exists mainly as an abuse safety net.
  OPENSEA_LISTING_RATELIMIT?: RateLimitBinding;
  // T-090 v1.1 GA (#430) — per-IP gate on `POST /intent/fusion/post`.
  // One POST per borrower commit-tx in normal flow; the binding
  // bounds abuse that would otherwise spend the Vaipakam-side
  // 1inch Fusion API quota.
  INTENT_FUSION_POST_RATELIMIT?: RateLimitBinding;
  // T-086 Round-5 Block A (#313) — per-IP rate-limit on the new
  // GET /opensea/collection/{slug} proxy. Without this, anyone
  // can spoof an allowed Origin and iterate slugs/chains to drain
  // the OPENSEA_API_KEY quota. Same Cloudflare built-in binding
  // pattern + key-by-IP as the listing rate-limit.
  OPENSEA_COLLECTION_RATELIMIT?: RateLimitBinding;
  // T-086 Round-5 Block C (#309 Mode B) — rate-limit for the
  // GET /opensea/offers/{chainId}/{contract}/{tokenId} proxy. The
  // dapp polls every ~30s while the loan card is open, so the
  // limit needs headroom (60 req/min/IP starting value).
  OPENSEA_OFFERS_RATELIMIT?: RateLimitBinding;
  // T-086 Round-5 Block C v1.1 (#334) — max pagination depth on
  // the offers proxy. Default 3 pages (≈300 offers per leg at
  // `limit=100`); operators on hyper-active collections can raise
  // via the agent's wrangler.jsonc `vars` block. Worst-case
  // upstream cost per inbound request is `1 + 2 × OPENSEA_OFFERS_MAX_PAGES`
  // round-trips (one NFT-detail slug lookup + collection leg +
  // item leg paginated). String type matches the wrangler-vars
  // JSON convention; coerced to int + clamped to `[1, 24]` at
  // read time so a misconfigured value can't blow the OpenSea
  // API quota — `parseMaxPages` in the proxy is the canonical
  // clamp.
  OPENSEA_OFFERS_MAX_PAGES?: string;
  // T-086 Round-6 / Block D (#345) — per-IP rate-limit on the new
  // GET /opensea/signed-offer/{chainId}/{contract}/{tokenId}/{orderHash}
  // endpoint. One RTT to OpenSea per inbound (no pagination), so
  // the per-IP gate directly bounds aggregate upstream load — no
  // separate upstream-aggregate binding needed. 60 req/min/IP
  // matches the per-IP shape of the other agent proxies and is
  // generous for the real Match-click cadence (1 fetch per Match,
  // typically 1-2 Matches per loan).
  OPENSEA_SIGNED_OFFER_RATELIMIT?: RateLimitBinding;

  // #1040 phase 1 — per-IP gate on `POST /support/ticket`. Human
  // support requests arrive at human cadence; the binding is an
  // abuse safety net for the shared D1 + ops-Telegram notify.
  SUPPORT_TICKET_RATELIMIT?: RateLimitBinding;
  /** #2013 — meters the signature-verification CHAIN PATH (ERC-1271/
   *  6492 checks spend RPC subrequests on unauthenticated bodies;
   *  the ECDSA fast path stays free). Per client IP, consumed via
   *  `chainVerifyGate` in walletSigVerify.ts. */
  SIG_VERIFY_RATELIMIT?: RateLimitBinding;
  /** #4201 — per address of origin on `POST /safety-step`, taken at the
   *  router before the body is read. */
  SAFETY_STEP_RATELIMIT?: RateLimitBinding;
  /** #4201 — per signer on `POST /safety-step`, keyed
   *  `signer:<network>:<address>`, so one holder's messages cannot crowd out
   *  another's whoever sends them. */
  SAFETY_STEP_SIGNER_RATELIMIT?: RateLimitBinding;

  // #1040 phase 1 — ops-INTERNAL Telegram bot for the new-ticket
  // notify (two-bot policy: the operator reads this alert, so it
  // must ride TG_OPS_BOT_TOKEN, never the user-facing TG_BOT_TOKEN).
  // Plain classic secrets set post-deploy via `wrangler secret put`
  // — deliberately NOT secrets_store_secrets entries, so a
  // not-yet-created store secret can't break the agent deploy. While
  // unset the notify skips with a log line and the ticket still
  // lands in D1.
  TG_OPS_BOT_TOKEN?: string;
  TG_OPS_CHAT_ID?: string;

  // Diagnostics sampling (0.0–1.0; default 1.0 = write every accepted POST).
  // Coerced from string to float at read time. Out-of-range values
  // clamp to [0, 1].
  DIAG_SAMPLE_RATE?: string;

  // Diagnostics retention (days; default 90). Coerced from string
  // to int; values < 1 are clamped up to 1.
  DIAG_RETENTION_DAYS?: string;

  // T-075 — private R2 bucket holding the legal documents uploaded
  // when an operator places a hold (the e-signed order /
  // scanned letter). Content-addressed by SHA-256. Optional: when
  // the binding is absent the legal-hold endpoint returns 503 for
  // any action that carries a document.
  DIAG_LEGAL_DOCS?: R2Bucket;

  // The wallets that may place, lift or change a legal hold, separated
  // by commas: read only through `legalHoldOperators.ts`. A dashboard
  // var, not in wrangler.jsonc. Unset, nobody may.
  LEGAL_HOLD_OPERATORS?: string;

  // CSV of allowed CORS origins for the frontend-facing endpoints
  // (`/thresholds`, `/link/telegram`, `/diag/record`). Set in
  // wrangler.jsonc:vars.
  FRONTEND_ORIGIN: string;

  /** #4891 — CSV of another team's app origins, allowed only the
   *  `alert-preferences` route class (`originGate.ts`). Honoured only while
   *  every chain this build serves is a test network: a build carrying any
   *  other chain ignores it. Never set on a mainnet agent. */
  PARTNER_ORIGINS?: string;

  // T-086 Round-5 Block A (#313) — recipient-validating-token
  // allow-list (JSON-encoded). See the `Env` interface comment
  // below for the shape; set in wrangler.jsonc:vars per chain
  // post-deploy.
  RECIPIENT_VALIDATING_TOKENS?: string;
}

/**
 * The RAW Cloudflare bindings the Worker handler receives. The
 * secret fields are Secrets Store bindings (declared in
 * `wrangler.jsonc` → `secrets_store_secrets`) — resolve via
 * `resolveEnv()` before any downstream use.
 *
 * No `RPC_ZKEVM` — Polygon zkEVM is out of scope (no secret bound);
 * `getChainConfigs` simply skips that chain.
 */
export interface WorkerEnv extends BaseEnv {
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

  // Per-chain RPC URLs. See the module header — #1651 replaced a
  // buy-watchdog justification that #687-A had made void.
  RPC_BASE?: SecretBinding;
  RPC_ETH?: SecretBinding;
  RPC_ARB?: SecretBinding;
  RPC_OP?: SecretBinding;
  RPC_BNB?: SecretBinding;
  RPC_POLYGON?: SecretBinding;
  RPC_SEPOLIA?: SecretBinding;
  RPC_BASE_SEPOLIA?: SecretBinding;
  RPC_ARB_SEPOLIA?: SecretBinding;
  RPC_OP_SEPOLIA?: SecretBinding;
  RPC_POLYGON_AMOY?: SecretBinding;
  RPC_BNB_TESTNET?: SecretBinding;

  // Telegram bot token (handshake + outbound notifications).
  TG_BOT_TOKEN?: SecretBinding;
  // Push Protocol channel signer.
  PUSH_CHANNEL_PK?: SecretBinding;
  // 1inch API key for `/quote/1inch` and `/intent/fusion/post`.
  ONEINCH_API_KEY?: SecretBinding;
  // T-086 step 14 — OpenSea Listings API key for the
  // `POST /opensea/listing` proxy. Used server-side only; the dapp
  // never sees this key.
  OPENSEA_API_KEY?: SecretBinding;
  // T-075 — server secret keying the per-wallet deletion hash.
  DIAG_WALLET_HMAC_KEY?: SecretBinding;
  // #1722 — the bearer the keeper presents on the agent's keeper-only
  // routes (`keeperRoutes.ts`). Unset: those routes refuse every call.
  KEEPER_AGENT_TOKEN?: SecretBinding;
}

/**
 * The RESOLVED env passed to all downstream code. Every secret
 * field is a plain string; a missing / unconfigured chain or secret
 * is `undefined` and the dependent code path skips it.
 */
export interface Env extends BaseEnv {
  /**
   * The RESOLVED D1 handle — always present, because the seam substitutes a
   * refusing stub when the binding is absent (#2239). Downstream code reads
   * `env.DB` exactly as it always has; on a maintenance build the operations
   * throw a named refusal rather than returning data from a database that is
   * being moved away.
   */
  DB: D1Database;

  // Per-chain RPC URLs. Missing-RPC behaviour differs per consumer
  // (`getChainConfigs` drops the chain; `intentFusionPost` skips only
  // its preflight) — read the call sites rather than trusting a
  // summary here. #1651.
  RPC_BASE?: string;
  RPC_ETH?: string;
  RPC_ARB?: string;
  RPC_OP?: string;
  RPC_ZKEVM?: string;
  RPC_BNB?: string;
  RPC_POLYGON?: string;
  RPC_SEPOLIA?: string;
  RPC_BASE_SEPOLIA?: string;
  RPC_ARB_SEPOLIA?: string;
  RPC_OP_SEPOLIA?: string;
  RPC_POLYGON_AMOY?: string;
  RPC_BNB_TESTNET?: string;

  // Telegram (handshake + outbound notifications).
  TG_BOT_TOKEN?: string;
  // Push Protocol channel signer.
  PUSH_CHANNEL_PK?: string;
  // 1inch API key for `/quote/1inch` and `/intent/fusion/post`.
  ONEINCH_API_KEY?: string;
  // T-086 step 14 — resolved OpenSea Listings API key.
  OPENSEA_API_KEY?: string;
  // #1722 — resolved keeper bearer for the keeper-only routes.
  KEEPER_AGENT_TOKEN?: string;

  // T-086 Round-5 Block A (#313) — per-chain allow-list of tokens
  // whose `transfer` can revert based on recipient (USDC OFAC
  // blocklist, ERC777/ERC1363 hook-enabled tokens, etc.). JSON-
  // encoded; keys are `${chainId}:${tokenAddressLower}`. Each entry
  // carries the `balanceSlot` identifier (resolved at config-time
  // per the §14.4 errata recipe) + a `hookEnabled` flag. Unset =
  // pre-flight returns "not_applicable" for every recipient.
  RECIPIENT_VALIDATING_TOKENS?: string;

  // T-075 — server secret for the per-wallet deletion key.
  // `wallet_hash = HMAC-SHA256(fullWallet, DIAG_WALLET_HMAC_KEY)`.
  // When unset: connected-wallet capture skips the write rather than
  // creating a fresh non-erasable row; not-connected rows may still
  // store NULL `wallet_hash`; and the erasure / status endpoints
  // return 503.
  DIAG_WALLET_HMAC_KEY?: string;

  // (No signing-key field — Stage 3 architectural-rebalance moved
  // `KEEPER_PRIVATE_KEY` + `runDailyOracleSnapshot` to apps/keeper
  // so the only Worker that holds the signer is the keeper.)
}

/**
 * Resolve the raw Worker bindings into the plain `Env` that every
 * downstream function expects. All secrets are fetched in parallel.
 * Call this **once** at the Worker entry point — at the top of both
 * `scheduled` and `fetch` — never inside a hot path.
 */
export async function resolveEnv(raw: WorkerEnv): Promise<Env> {
  // Keyed by binding name, so a failed read is logged by name
  // (`@vaipakam/lib/secretsStore`).
  const secrets = await readSecrets({
    RPC_BASE: raw.RPC_BASE,
    RPC_ETH: raw.RPC_ETH,
    RPC_ARB: raw.RPC_ARB,
    RPC_OP: raw.RPC_OP,
    RPC_BNB: raw.RPC_BNB,
    RPC_POLYGON: raw.RPC_POLYGON,
    RPC_SEPOLIA: raw.RPC_SEPOLIA,
    RPC_BASE_SEPOLIA: raw.RPC_BASE_SEPOLIA,
    RPC_ARB_SEPOLIA: raw.RPC_ARB_SEPOLIA,
    RPC_OP_SEPOLIA: raw.RPC_OP_SEPOLIA,
    RPC_POLYGON_AMOY: raw.RPC_POLYGON_AMOY,
    RPC_BNB_TESTNET: raw.RPC_BNB_TESTNET,
    TG_BOT_TOKEN: raw.TG_BOT_TOKEN,
    PUSH_CHANNEL_PK: raw.PUSH_CHANNEL_PK,
    ONEINCH_API_KEY: raw.ONEINCH_API_KEY,
    OPENSEA_API_KEY: raw.OPENSEA_API_KEY,
    DIAG_WALLET_HMAC_KEY: raw.DIAG_WALLET_HMAC_KEY,
    KEEPER_AGENT_TOKEN: raw.KEEPER_AGENT_TOKEN,
  });
  return {
    // Non-secret bindings / config — passed straight through, ALL of them,
    // by spreading the raw env (#2754 r1). This used to be a hand-kept list
    // of field copies, and a binding left off it reached the Worker as
    // `undefined` with nothing to say so: `OPENSEA_OFFERS_MAX_PAGES` (#334)
    // and then `ALERT_WRITE_RATELIMIT`, whose gate read the missing binding
    // as "no limiter" and let every request through. Spreading makes a new
    // binding arrive by default; the secret fields below are then overridden
    // with their resolved strings, and one forgotten there keeps its raw
    // binding type, which `Env` refuses at compile time.
    ...raw,
    // `DB` is the exception: it goes through the maintenance seam, which
    // returns the real binding untouched on every ordinary deploy and a
    // refusing stub when the binding is absent (#2239).
    DB: resolveD1Binding(raw.DB, WORKER_NAME),
    // Resolved secrets.
    ...secrets,
    // RPC_ZKEVM intentionally unset — Polygon zkEVM is out of scope.
  };
}

export interface ChainConfig {
  id: number;
  name: string;
  rpc: string;
  diamond: string;
}

/** A chain the Worker can TALK to — an RPC binding and nothing more.
 *  Deliberately not gated on a protocol deployment (#2013 round 6
 *  P2): signature verification against a smart account's contract
 *  needs only an RPC (the universal validator is deployless), and a
 *  Safe on a chain Vaipakam has not deployed to is still a real
 *  signer whose requests must be checkable. */
export interface RpcChain {
  id: number;
  name: string;
  rpc: string;
}

/** Every network this Worker can be given an RPC for, with the one it
 *  has, if any. */
function knownChains(env: Env): { id: number; name: string; rpc: string | undefined }[] {
  return [
    // Mainnets — included once both the deployment artifact and the
    // matching RPC secret land.
    { id: 8453, name: networkName(8453), rpc: env.RPC_BASE },
    { id: 1, name: networkName(1), rpc: env.RPC_ETH },
    { id: 42161, name: networkName(42161), rpc: env.RPC_ARB },
    { id: 10, name: networkName(10), rpc: env.RPC_OP },
    { id: 1101, name: networkName(1101), rpc: env.RPC_ZKEVM },
    { id: 56, name: networkName(56), rpc: env.RPC_BNB },
    { id: 137, name: networkName(137), rpc: env.RPC_POLYGON },
    // Testnets.
    { id: 84532, name: networkName(84532), rpc: env.RPC_BASE_SEPOLIA },
    { id: 11155111, name: networkName(11155111), rpc: env.RPC_SEPOLIA },
    { id: 421614, name: networkName(421614), rpc: env.RPC_ARB_SEPOLIA },
    { id: 11155420, name: networkName(11155420), rpc: env.RPC_OP_SEPOLIA },
    { id: 80002, name: networkName(80002), rpc: env.RPC_POLYGON_AMOY },
    { id: 97, name: networkName(97), rpc: env.RPC_BNB_TESTNET },
  ];
}

/** Every chain with an RPC binding set, deployment or not. */
export function getRpcChains(env: Env): RpcChain[] {
  const out: RpcChain[] = [];
  for (const m of knownChains(env)) {
    if (!m.rpc) continue;
    out.push({ id: m.id, name: m.name, rpc: m.rpc });
  }
  return out;
}

/**
 * Resolve chain configs from env + the consolidated deployments
 * JSON. Same shape as apps/{keeper,indexer} versions.
 *
 * #1651 — this said the meta table covers "every chain with a Diamond
 * OR a VPFIBuyAdapter". There is no adapter since #687-A, and the set
 * was never derived from one: a row survives only if BOTH its RPC
 * secret is set AND `getDeployment` returns a record, so the result is
 * Diamond-driven and self-limiting. Listing a chain here that has
 * neither is inert, which is why `RPC_ZKEVM` can sit in the table while
 * being deliberately never set. (Since #2013 round 6 the RPC half
 * lives in `getRpcChains` above — this keeps the deployment gate for
 * the callers that read the Diamond.)
 */
export function getChainConfigs(env: Env): ChainConfig[] {
  const out: ChainConfig[] = [];
  for (const c of getRpcChains(env)) {
    const dep = getDeployment(c.id);
    if (!dep) continue;
    out.push({ ...c, diamond: dep.diamond });
  }
  return out;
}

/** Every network with a Vaipakam deployment, including one this Worker
 *  has no RPC for (`rpc` undefined). For a reader that answers for all
 *  of them and must name the ones it could not read. */
export function getDeployedNetworks(env: Env): (Omit<ChainConfig, 'rpc'> & { rpc: string | undefined })[] {
  return knownChains(env).flatMap((c) => {
    const dep = getDeployment(c.id);
    return dep ? [{ ...c, diamond: dep.diamond }] : [];
  });
}

/** #3434 — whether a dashboard arming var is set to exactly `"true"`. Unset,
 *  empty or any other value is off: a pass that sends messages ships dark. */
export function isArmed(value: string | undefined): boolean {
  return value === 'true';
}
