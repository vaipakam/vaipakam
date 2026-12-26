/**
 * 2026-05-01 — diagnostics error capture endpoint.
 *
 * `POST /diag/record` — frontend fires-and-forgets one of these for
 * every `failure` journey event. Body shape (all fields optional
 * unless flagged required):
 *
 *   {
 *     "id": "uuidv4",                 // required, also used as report id
 *     "client_at": 1735761234,        // required, unix seconds, client clock
 *     "area": "offer-create",         // required, journey-log area
 *     "flow": "createLenderOffer",    // required, journey-log flow
 *     "step": "submit-tx",            // optional, journey-log step
 *     "errorType": "tx-revert",       // optional, journey-log errorType
 *     "errorName": "InsufficientFunds",
 *     "errorSelector": "0x12345678",
 *     "errorMessage": "…",            // truncated to 1000 chars at write
 *     "redactedWallet": "0x…abcd",    // accepted but ignored; derived here
 *     "wallet": "0x1234…full",        // optional, full address — see note
 *     "chainId": 84532,
 *     "loanId": "42",
 *     "offerId": "1138",
 *     "appLocale": "en",
 *     "appTheme": "dark",
 *     "viewport": "1280x720",
 *     "appVersion": "abcd1234"
 *   }
 *
 * Response: `{recorded: true, id}` on write, `{recorded: false,
 * reason: "…"}` on dedup / sample / validation skip. Always 200 (the
 * frontend doesn't retry; non-recording is not an error from the
 * caller's perspective).
 *
 * Defenses:
 *   - Behind the agent's one origin rule (`originGate.ts`, #4891): the
 *     router refuses another origin's preflight and request before this
 *     handler runs.
 *   - Per-IP rate limit via DIAG_RECORD_RATELIMIT binding, fail closed
 *     (`rateLimit.ts`, #2755).
 *   - Random sampling via DIAG_SAMPLE_RATE env var.
 *   - Server-side dedup: skip writes when the last 5 records for the
 *     same fingerprint were identical with no different fingerprint
 *     between. Belt-and-suspenders against a frontend that fails to
 *     respect its local 5-streak cap.
 *   - Every free-text field has any wallet address shortened by the shared
 *     `redactText`, THEN is capped. The ids and the error selector are kept
 *     only in their exact formats. Numeric fields are coerced and clamped.
 *
 * T-075 capture-path note — the `wallet` field. The frontend sends
 * the FULL connected wallet address (when one is connected) so the
 * Worker can derive a per-wallet deletion key:
 * `wallet_hash = HMAC(fullWallet, DIAG_WALLET_HMAC_KEY)` (see
 * `diagHash.ts`). The full address is used transiently only — it is
 * HMAC'd in memory and never written to D1. Only `wallet_hash` (the
 * keyed, non-reversible hash) and the non-unique `redacted_wallet`
 * display are persisted. The keyed hash is what later lets a
 * signed erasure request reliably identify exactly that user's rows
 * (the redacted display collides across wallets, so it cannot).
 * When `wallet` is absent (not-connected session), `wallet_hash`
 * stays NULL and the row is simply not reachable by the automated
 * erasure path — support remains the fallback for those. When a
 * connected wallet is present but `DIAG_WALLET_HMAC_KEY` is missing,
 * the Worker skips the write instead of creating a fresh
 * non-erasable row.
 */

import type { Env } from './env';
import { slotRefusalStatus, takeCallerSlot } from './rateLimit';
import { isHexAddress, walletHash } from './diagHash';
import { redactAddress, redactText } from '@vaipakam/lib/redactAddresses';
import { DIAG_RECORD_NOT_HELD } from './diagRetention';
import { readJsonBody } from '@vaipakam/lib/requestBody';

/** A diagnostics record: its text fields are truncated at write, but the
 *  body is refused before it is read when it is larger than any record the
 *  app sends needs to be (#2756). */
const MAX_RECORD_BODY_BYTES = 16 * 1024;

const FRONTEND_TIMESTAMP_MAX_DRIFT_SECONDS = 6 * 60 * 60; // 6 hours

// Field length caps. Bigger than the frontend would normally send, so
// these are belt-and-suspenders rather than primary truncation.
const CAP_AREA = 64;
const CAP_FLOW = 96;
const CAP_STEP = 96;
const CAP_ERROR_TYPE = 64;
const CAP_ERROR_NAME = 96;
const CAP_ERROR_MESSAGE = 1000;
const LOAN_OR_OFFER_ID_RE = /^[0-9]{1,32}$/; // bigint string; bounded defensively
const SELECTOR_RE = /^0x[0-9a-fA-F]{8}$/;
const CAP_LOCALE = 16;
const CAP_THEME = 16;
const CAP_VIEWPORT = 16; // '99999x99999'
const CAP_APP_VERSION = 64;

// UUIDv4 regex — frontend uses crypto.randomUUID(). Server validates
// to reject random garbage in the id field.
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

interface RecordBody {
  id?: unknown;
  client_at?: unknown;
  area?: unknown;
  flow?: unknown;
  step?: unknown;
  errorType?: unknown;
  errorName?: unknown;
  errorSelector?: unknown;
  errorMessage?: unknown;
  redactedWallet?: unknown;
  wallet?: unknown;
  chainId?: unknown;
  loanId?: unknown;
  offerId?: unknown;
  appLocale?: unknown;
  appTheme?: unknown;
  viewport?: unknown;
  appVersion?: unknown;
}

interface ValidatedRecord {
  id: string;
  clientAt: number;
  area: string;
  flow: string;
  step: string | null;
  errorType: string | null;
  errorName: string | null;
  errorSelector: string | null;
  errorMessage: string | null;
  redactedWallet: string | null;
  /** Full wallet address — transient only. Used to compute
   *  `wallet_hash`; NEVER persisted to D1. Null when the session has
   *  no connected wallet (a malformed one is refused). */
  wallet: string | null;
  chainId: number | null;
  loanId: string | null;
  offerId: string | null;
  appLocale: string | null;
  appTheme: string | null;
  viewport: string | null;
  appVersion: string | null;
}

/** Reject obvious garbage. Returns null + reason on bad input. */
function validate(body: RecordBody, nowSeconds: number):
  | { ok: true; record: ValidatedRecord }
  | { ok: false; reason: string } {
  if (typeof body.id !== 'string' || !UUID_RE.test(body.id)) {
    return { ok: false, reason: 'id must be a UUIDv4' };
  }
  const clientAt =
    typeof body.client_at === 'number' && isFinite(body.client_at)
      ? Math.floor(body.client_at)
      : NaN;
  if (!isFinite(clientAt) || clientAt <= 0) {
    return { ok: false, reason: 'client_at must be a positive unix-seconds number' };
  }
  // Clock-drift sanity: a client clock more than 6 hours off is
  // probably misconfigured (or a replay attempt). Accept but flag —
  // we don't want to lose otherwise-valid reports just because a
  // user's laptop has the wrong time.
  if (Math.abs(clientAt - nowSeconds) > FRONTEND_TIMESTAMP_MAX_DRIFT_SECONDS) {
    // Don't reject — log via the recorded_at vs client_at delta in
    // the row. Triage can spot it later.
  }
  if (typeof body.area !== 'string' || body.area.length === 0) {
    return { ok: false, reason: 'area is required' };
  }
  if (typeof body.flow !== 'string' || body.flow.length === 0) {
    return { ok: false, reason: 'flow is required' };
  }

  // A wallet that is sent but is not an address would store a row its owner
  // could never erase, so the record is refused.
  if (body.wallet !== undefined && body.wallet !== null && !isHexAddress(body.wallet)) {
    return { ok: false, reason: 'wallet must be an address' };
  }
  const wallet = isHexAddress(body.wallet) ? body.wallet : null;

  return {
    ok: true,
    record: {
      id: body.id,
      clientAt,
      area: clean(body.area, CAP_AREA),
      flow: clean(body.flow, CAP_FLOW),
      step: optStr(body.step, CAP_STEP),
      errorType: optStr(body.errorType, CAP_ERROR_TYPE),
      errorName: optStr(body.errorName, CAP_ERROR_NAME),
      errorSelector: matching(body.errorSelector, SELECTOR_RE),
      errorMessage: optStr(body.errorMessage, CAP_ERROR_MESSAGE),
      // Derived from the checked address, never taken from the sender.
      redactedWallet: wallet ? redactAddress(wallet) : null,
      // Full address kept transiently for the HMAC.
      wallet,
      chainId:
        typeof body.chainId === 'number' && isFinite(body.chainId)
          ? Math.floor(body.chainId)
          : null,
      loanId: matching(body.loanId, LOAN_OR_OFFER_ID_RE),
      offerId: matching(body.offerId, LOAN_OR_OFFER_ID_RE),
      appLocale: optStr(body.appLocale, CAP_LOCALE),
      appTheme: optStr(body.appTheme, CAP_THEME),
      viewport: optStr(body.viewport, CAP_VIEWPORT),
      appVersion: optStr(body.appVersion, CAP_APP_VERSION),
    },
  };
}

/** The one treatment of a free-text field: addresses shortened first, then
 *  the cap. Cutting first could leave a piece the redaction no longer knows. */
function clean(s: string, cap: number): string {
  const safe = redactText(s);
  return safe.length > cap ? safe.slice(0, cap) : safe;
}

function optStr(v: unknown, cap: number): string | null {
  if (typeof v !== 'string' || v.length === 0) return null;
  return clean(v, cap);
}

function matching(v: unknown, re: RegExp): string | null {
  return typeof v === 'string' && re.test(v) ? v : null;
}

/** Stable fingerprint: hash of the dimensions that define "same
 *  error". Used for dedup at write time AND surfaceable on the
 *  triage UI to group identical errors. SHA-256 hex truncated to
 *  16 chars — birthday collision probability is negligible at our
 *  expected volume. */
async function fingerprintOf(r: ValidatedRecord): Promise<string> {
  const key = [
    r.area,
    r.flow,
    r.step ?? '',
    r.errorType ?? '',
    r.errorName ?? '',
    r.errorSelector ?? '',
  ].join('|');
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
  return Array.from(new Uint8Array(buf))
    .slice(0, 8)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/** Server-side dedup check: did the last 5 records all have this
 *  fingerprint AND no different fingerprint between? If yes, skip
 *  the write — the user has already burnt their 5-streak budget. */
async function exceedsConsecutiveCap(
  db: D1Database,
  fingerprint: string,
): Promise<boolean> {
  const rows = await db
    .prepare(
      `SELECT fingerprint
         FROM diag_errors
        ORDER BY recorded_at DESC
        LIMIT 5`,
    )
    .all<{ fingerprint: string }>();
  const recent = rows.results ?? [];
  if (recent.length < 5) return false;
  return recent.every((r) => r.fingerprint === fingerprint);
}

/**
 * The record's response headers. The origin decision is not made here: the
 * router answers the preflight and refuses an origin outside the one rule in
 * `originGate.ts` before this handler runs, and passes the origin to echo.
 */
function corsHeaders(corsOrigin: string): HeadersInit {
  return {
    'access-control-allow-origin': corsOrigin,
    vary: 'origin',
  };
}


function clampSampleRate(raw: string | undefined): number {
  if (!raw) return 1.0;
  const n = Number(raw);
  if (!isFinite(n)) return 1.0;
  if (n < 0) return 0;
  if (n > 1) return 1;
  return n;
}

export async function handleDiagRecord(
  req: Request,
  env: Env,
  corsOrigin: string,
): Promise<Response> {
  const headers = corsHeaders(corsOrigin);

  if (req.method !== 'POST') {
    return new Response('method not allowed', { status: 405, headers });
  }

  // Per-IP rate limit, under the one fail-closed rule in `rateLimit.ts`
  // (#2755): a missing or failing binding refuses the write rather than
  // letting an unmetered stream into D1.
  // The status and reason come from the shared mapping, so a missing
  // binding and a failing one are named apart.
  const refusal = slotRefusalStatus(await takeCallerSlot(req, env.DIAG_RECORD_RATELIMIT));
  if (refusal) {
    return new Response(JSON.stringify({ recorded: false, reason: refusal.error }), {
      status: refusal.status,
      headers: { ...headers, 'content-type': 'application/json' },
    });
  }

  // Random sampling. Drops the request entirely (200 OK, no row)
  // when the dice land outside the configured rate.
  const sampleRate = clampSampleRate(env.DIAG_SAMPLE_RATE);
  if (sampleRate < 1 && Math.random() > sampleRate) {
    return new Response(
      JSON.stringify({ recorded: false, reason: 'sampled_out' }),
      {
        status: 200,
        headers: { ...headers, 'content-type': 'application/json' },
      },
    );
  }

  const read = await readJsonBody(req, MAX_RECORD_BODY_BYTES);
  if (!read.ok) {
    return new Response(JSON.stringify({ recorded: false, reason: read.error }), {
      status: read.status,
      headers: { ...headers, 'content-type': 'application/json' },
    });
  }
  const body = read.value as RecordBody;

  const nowSeconds = Math.floor(Date.now() / 1000);
  const validation = validate(body, nowSeconds);
  if (!validation.ok) {
    return new Response(
      JSON.stringify({ recorded: false, reason: validation.reason }),
      {
        status: 400,
        headers: { ...headers, 'content-type': 'application/json' },
      },
    );
  }
  const r = validation.record;

  const fingerprint = await fingerprintOf(r);

  // Per-wallet deletion key (T-075). Computed transiently from the
  // full address the frontend sent; the full address is discarded
  // after this line and never persisted. Stays null for a
  // not-connected session. If a connected-wallet record arrives
  // while the HMAC key is missing, fail closed and skip the write so
  // production cannot create fresh non-erasable wallet-keyed rows.
  let walletHashValue: string | null = null;
  if (r.wallet) {
    if (!env.DIAG_WALLET_HMAC_KEY) {
      return new Response(
        JSON.stringify({
          recorded: false,
          reason: 'erasure_key_not_configured',
          id: r.id,
        }),
        {
          status: 200,
          headers: { ...headers, 'content-type': 'application/json' },
        },
      );
    }
    walletHashValue = await walletHash(r.wallet, env.DIAG_WALLET_HMAC_KEY);
  }

  if (await exceedsConsecutiveCap(env.DB, fingerprint)) {
    return new Response(
      JSON.stringify({
        recorded: false,
        reason: 'streak_cap',
        id: r.id,
      }),
      {
        status: 200,
        headers: { ...headers, 'content-type': 'application/json' },
      },
    );
  }

  await env.DB
    .prepare(
      `INSERT INTO diag_errors (
         id, recorded_at, client_at, fingerprint,
         area, flow, step,
         error_type, error_name, error_selector, error_message,
         redacted_wallet, wallet_hash, chain_id, loan_id, offer_id,
         app_locale, app_theme, viewport, app_version
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      r.id,
      nowSeconds,
      r.clientAt,
      fingerprint,
      r.area,
      r.flow,
      r.step,
      r.errorType,
      r.errorName,
      r.errorSelector,
      r.errorMessage,
      r.redactedWallet,
      walletHashValue,
      r.chainId,
      r.loanId,
      r.offerId,
      r.appLocale,
      r.appTheme,
      r.viewport,
      r.appVersion,
    )
    .run();

  return new Response(
    JSON.stringify({ recorded: true, id: r.id }),
    {
      status: 200,
      headers: { ...headers, 'content-type': 'application/json' },
    },
  );
}

/** Cron-driven retention prune. Runs once per scheduled tick (the
 *  hf-watcher already cron-runs every 5 min, so this fires often
 *  enough — adds at most one DELETE per tick, no measurable cost).
 *  Reads DIAG_RETENTION_DAYS (default 90, clamped >= 1).
 *
 *  A record under legal hold is kept however old it is (#2758): the
 *  prune deletes only through `DIAG_RECORD_NOT_HELD`, the condition the
 *  erasure path uses too. */
export async function pruneOldDiagErrors(env: Env): Promise<void> {
  const rawDays = env.DIAG_RETENTION_DAYS ?? '90';
  const parsed = Number(rawDays);
  const days = isFinite(parsed) ? Math.max(1, Math.floor(parsed)) : 90;
  const cutoff = Math.floor(Date.now() / 1000) - days * 86400;
  await env.DB
    .prepare(`DELETE FROM diag_errors WHERE recorded_at < ? AND ${DIAG_RECORD_NOT_HELD}`)
    .bind(cutoff)
    .run();
}
