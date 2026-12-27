/**
 * 2026-05-17 — T-075: user-initiated erasure of server-side
 * error-capture records (GDPR Art-17 right-to-erasure for the
 * `diag_errors` D1 table).
 *
 * Three endpoints live here:
 *
 *   POST /diag/erasure         — a user erases their own records.
 *   POST /diag/erasure/status  — a user checks whether anything was
 *                                retained (uniform unless lawful
 *                                disclosure was explicitly enabled).
 *   POST /diag/legal-hold      — operators only: place / lift a
 *                                hold, toggle the per-wallet
 *                                disclosure flag. Authenticated by a
 *                                wallet signature whose signer is on
 *                                the operator list the owner sets (see
 *                                `legalHoldOperators.ts`) — no shared
 *                                secret. Every action is appended to
 *                                the `diag_legal_hold_audit` table.
 *
 * All three take one caller budget at the router
 * (`DIAG_SIGNED_RATELIMIT`), and each signed request works once.
 *
 * ── How a user is authenticated ──────────────────────────────────
 *
 * There is no account system. Ownership of a wallet is proven by an
 * EIP-191 `personal_sign` signature over a fixed, human-readable
 * message (see {@link buildErasureMessage}) that names the wallet
 * and an `issuedAt` timestamp. The Worker reconstructs the exact
 * message from the request body and verifies the wallet authorised
 * it — plain ECDSA recovery for an ordinary wallet, ERC-1271/6492
 * against a configured chain's RPC for a smart account (#2009; see
 * `walletSigVerify.ts`, including how the chain to verify on is
 * chosen for this chain-field-less message format). The timestamp
 * bounds the request to a short window, and inside it the request
 * works once: the shared ledger (`signedRequestUse.ts`) records each
 * accepted message and refuses the same one again. The signature is
 * not a transaction and costs the user no gas.
 *
 * ── Why a keyed hash is the deletion key ─────────────────────────
 *
 * `diag_errors` rows carry a *redacted* wallet (`0x…abcd`) for
 * triage display, which is NOT unique. Deleting by it would erase
 * unrelated users' rows on a nibble collision. The real key is
 * `wallet_hash = HMAC(fullWallet, DIAG_WALLET_HMAC_KEY)` (see
 * `diagHash.ts`) — recomputed here from the signed wallet, it
 * matches exactly that user's rows and no one else's.
 *
 * ── The two gag-order-safe invariants ────────────────────────────
 *
 *  1. **The erasure endpoint NEVER branches its response.** It
 *     returns the same uniform `{status:'processed'}` whether it
 *     deleted 100 rows, deleted 0, or skipped everything under a
 *     legal hold. The response cannot tip off a user that their
 *     records are under a (possibly gagged) retention order.
 *
 *  2. **Disclosure is a separate, explicitly-gated action.** The
 *     status endpoint only ever surfaces a "retained by law" note
 *     when an operator has set `disclosure_allowed = 1` for that
 *     wallet-hash. By default — and for every gagged hold — it
 *     returns the same uniform payload as a user with no hold at
 *     all. The flag only ever moves toward MORE disclosure, by a
 *     deliberate human action, so a gag is always safe.
 *
 * Malformed requests (bad JSON, bad signature, stale timestamp, a
 * request already used) DO get a distinct 4xx — that reveals nothing about retention, only
 * that the request itself was not well-formed.
 */

import { recoverMessageAddress, type Hex } from 'viem';
import {
  ERASURE_SIGNATURE_MAX_AGE_SECONDS,
  buildErasureMessage,
  buildErasureStatusMessage,
} from '@vaipakam/lib/erasureMessage';
import type { Env } from './env';
import type { SlotOutcome } from './rateLimit';
import { isHexAddress, walletHash } from './diagHash';
import { legalHoldOperators } from './legalHoldOperators';
import { claimSignedRequest, SignedRequestLedgerUnavailableError } from './signedRequestUse';
import { DIAG_RECORD_NOT_HELD } from './diagRetention';
import {
  chainVerifyGate,
  limitedRefusal,
  isValidSignatureShape,
  verifyOnChain,
  verifyWalletSignature,
  type ChainSigChecker,
} from './walletSigVerify';
import {
  MAX_LEGAL_DOC_BYTES,
  sha256Hex,
  storeLegalDocument,
  validateLegalDocument,
} from './diagLegalDoc';
import { readFormBody, readJsonBody } from '@vaipakam/lib/requestBody';
import { eraseViewLinks } from './viewLinks';

/** A signed erasure or status request: a few fields plus a wallet
 *  signature, which for a smart account (ERC-6492) can run to a few
 *  kilobytes (#2756). */
const MAX_SIGNED_REQUEST_BODY_BYTES = 16 * 1024;
/** A legal-hold placement: the signed payload plus one PDF of at most
 *  `MAX_LEGAL_DOC_BYTES`, with room for the multipart framing. The
 *  document's own limit is still checked on the parsed part. */
const MAX_LEGAL_HOLD_BODY_BYTES = MAX_LEGAL_DOC_BYTES + 64 * 1024;

// ─── Tunables ──────────────────────────────────────────────────────

/**
 * How long a signed erasure, status or legal-hold request may be
 * presented. A signature older (or further in the future) than this
 * is rejected; inside the window {@link claimOnce} accepts it once.
 * The value lives in `@vaipakam/lib` (#2008 round 3
 * P2) so the client can refuse to send a request it already knows
 * is stale instead of collecting a signature that can only fail.
 */
const SIGNATURE_MAX_AGE_SECONDS = ERASURE_SIGNATURE_MAX_AGE_SECONDS;

/** EIP-191 `personal_sign` signature: `0x` + 65 bytes = 132 chars.
 *  Used ONLY by the legal-hold path now (#2009): that flow
 *  derives the caller's identity FROM ECDSA recovery (there is no
 *  claimed wallet to run ERC-1271 against — the recovered signer is
 *  looked up on the operator list), so an operator is always an
 *  ordinary wallet with its own key. The USER endpoints accept smart-account
 *  signatures via `walletSigVerify` and its wider shape check. */
const SIGNATURE_RE = /^0x[0-9a-fA-F]{130}$/;

/**
 * The note returned by the status endpoint when a hold exists,
 * `disclosure_allowed = 1`, and the operator did not supply a
 * custom `disclosure_note`. Deliberately non-specific — it confirms
 * retention and points to support without enumerating which records
 * or why.
 */
const DEFAULT_DISCLOSURE_NOTE =
  'Some of your error-diagnostics records have been retained as ' +
  'required by law and could not be erased. Please contact support ' +
  'if you would like more information.';

// ─── Canonical signed message ──────────────────────────────────────

/**
 * The signed message builder now lives in `@vaipakam/lib` (#2002):
 * the day the frontend erasure UI was built, the note this file
 * carried since T-075 came due — the wallet prompt the connected app
 * shows and the reconstruction here MUST be byte-identical, and one
 * imported source of truth is how that stays true. Re-exported so
 * this module's public surface (and its tests) are unchanged.
 */
export { buildErasureMessage, buildErasureStatusMessage };

// ─── Request parsing + signature verification ──────────────────────

interface SignedRequest {
  wallet: string;
  issuedAt: number;
  signature: string;
  /** Optional, UNSIGNED chain hint (#2009): the frozen message
   *  formats carry no chain field (records are keyed by wallet
   *  across chains), so a smart-account caller may name the chain
   *  its account contract lives on for ERC-1271 verification.
   *  Omitted → every configured chain is tried. Selects only WHERE
   *  verification runs, never what it proves — see
   *  `walletSigVerify`'s header. */
  chainId?: number;
}

type ParseResult =
  | { ok: true; req: SignedRequest }
  | { ok: false; reason: string };

/** Shape-validate a signed erasure / status request body. */
function parseSignedRequest(body: unknown): ParseResult {
  if (!body || typeof body !== 'object') {
    return { ok: false, reason: 'body must be a JSON object' };
  }
  const b = body as Record<string, unknown>;
  if (!isHexAddress(b.wallet)) {
    return { ok: false, reason: 'wallet must be a valid address' };
  }
  if (
    typeof b.issuedAt !== 'number' ||
    !isFinite(b.issuedAt) ||
    b.issuedAt <= 0
  ) {
    return { ok: false, reason: 'issuedAt must be a positive unix-seconds number' };
  }
  if (!isValidSignatureShape(b.signature)) {
    return { ok: false, reason: 'signature must be 0x-prefixed hex' };
  }
  if (
    b.chainId !== undefined &&
    (typeof b.chainId !== 'number' ||
      !Number.isInteger(b.chainId) ||
      b.chainId <= 0)
  ) {
    return { ok: false, reason: 'chainId, when present, must be a positive integer' };
  }
  return {
    ok: true,
    req: {
      wallet: b.wallet,
      issuedAt: Math.floor(b.issuedAt),
      signature: b.signature,
      chainId: b.chainId as number | undefined,
    },
  };
}

type VerifyResult =
  | { ok: true; via: 'ecdsa' }
  | { ok: true; via: 'chain'; chainId: number }
  | { ok: false; status: number; reason: string };

/**
 * Verify a parsed signed request: the timestamp is inside the
 * replay window AND the signature recovers to the claimed wallet.
 */
async function verifySignedRequest(
  req: SignedRequest,
  nowSeconds: number,
  // The message is PER OPERATION (#2008 round 2 P1): with both
  // endpoints verifying the same bytes, every status signature was
  // also a valid erasure capability for the whole replay window —
  // replaying a status body against /diag/erasure deleted records
  // the user only asked to LOOK at. Each handler passes its own
  // builder, so a signature authorises exactly the operation whose
  // words the user saw.
  buildMessage: (wallet: string, issuedAt: number) => string,
  env: Env,
  checker: ChainSigChecker = verifyOnChain,
  // The chain path's per-IP rate gate (#2013) — handlers pass
  // `chainVerifyGate(env, request)`.
  chainPathAllowed?: () => Promise<SlotOutcome>,
): Promise<VerifyResult> {
  if (Math.abs(nowSeconds - req.issuedAt) > SIGNATURE_MAX_AGE_SECONDS) {
    return { ok: false, status: 400, reason: 'request timestamp is stale' };
  }
  const message = buildMessage(req.wallet, req.issuedAt);
  // Plain ECDSA for an ordinary wallet, ERC-1271/6492 against a
  // configured chain for a smart account (#2009) — the shared
  // verifier decides; the optional unsigned chainId hint only picks
  // WHERE the on-chain check runs.
  const verdict = await verifyWalletSignature(
    env,
    req.wallet,
    message,
    req.signature,
    req.chainId,
    checker,
    chainPathAllowed,
  );
  if (verdict.ok) return verdict;
  if (verdict.reason === 'limited') {
    return { ok: false, ...limitedRefusal(verdict.slot) };
  }
  return verdict.reason === 'unavailable'
    ? {
        ok: false,
        status: 503,
        // Honest, not gag-relevant (same class as the malformed-4xx
        // family): a smart account this Worker cannot reach a chain
        // for is unverifiable, not invalid — a mismatch verdict here
        // would send the user into a retry loop that cannot succeed.
        reason: 'signature verification temporarily unavailable',
      }
    : { ok: false, status: 400, reason: 'signature does not match wallet' };
}

/**
 * Record an authorised message as used, or answer why it cannot go on:
 * the one step between "the right wallet signed this" and doing it, for
 * all three routes. `null` means this call recorded it.
 *
 * The claim is spent even when the step after it fails, so a failed
 * request is signed again rather than sent again.
 */
async function claimOnce(
  env: Env,
  message: string,
  issuedAt: number,
  nowSeconds: number,
  corsOrigin: string,
): Promise<Response | null> {
  let claimed: boolean;
  try {
    claimed = await claimSignedRequest(env.DB, message, issuedAt + SIGNATURE_MAX_AGE_SECONDS, nowSeconds);
  } catch (err) {
    if (!(err instanceof SignedRequestLedgerUnavailableError)) throw err;
    return json(
      {
        error: 'verification_failed',
        reason: 'signed-request storage migration pending — try again shortly',
      },
      503,
      corsOrigin,
    );
  }
  return claimed
    ? null
    : json(
        {
          error: 'request-already-used',
          reason: 'this signed request was already used — sign again',
        },
        409,
        corsOrigin,
      );
}

// ─── D1 helpers ────────────────────────────────────────────────────

interface LegalHoldRow {
  disclosure_allowed: number;
  disclosure_note: string | null;
}

/** Read the legal-hold row for a wallet-hash, or null if not held. */
async function getLegalHold(
  db: D1Database,
  walletHashHex: string,
): Promise<LegalHoldRow | null> {
  return db
    .prepare(
      `SELECT disclosure_allowed, disclosure_note
         FROM diag_legal_holds
        WHERE wallet_hash = ?`,
    )
    .bind(walletHashHex)
    .first<LegalHoldRow>();
}

// ─── Endpoint: POST /diag/erasure ──────────────────────────────────

/**
 * Erase the caller's error-capture records.
 *
 * Always returns the uniform `{status:'processed'}` on a valid
 * request — see invariant 1 in the file header. Held records are
 * silently skipped; the caller cannot tell from the response.
 */
export async function handleDiagErasure(
  req: Request,
  env: Env,
  corsOrigin: string,
  sigChecker: ChainSigChecker = verifyOnChain,
): Promise<Response> {
  // The keyed hash is the deletion key — without the HMAC secret the
  // feature cannot function. This is a config error, not a retention
  // signal, so a distinct 503 is fine.
  if (!env.DIAG_WALLET_HMAC_KEY) {
    return json({ error: 'erasure_not_configured' }, 503, corsOrigin);
  }

  const read = await readJsonBody(req, MAX_SIGNED_REQUEST_BODY_BYTES);
  if (!read.ok) return json({ error: read.error }, read.status, corsOrigin);
  const body = read.value;
  const parsed = parseSignedRequest(body);
  if (!parsed.ok) {
    return json({ error: 'invalid_request', reason: parsed.reason }, 400, corsOrigin);
  }

  const nowSeconds = Math.floor(Date.now() / 1000);
  const verified = await verifySignedRequest(
    parsed.req,
    nowSeconds,
    buildErasureMessage,
    env,
    sigChecker,
    chainVerifyGate(env, req),
  );
  if (!verified.ok) {
    return json(
      { error: 'verification_failed', reason: verified.reason },
      verified.status,
      corsOrigin,
    );
  }
  const refused = await claimOnce(
    env,
    buildErasureMessage(parsed.req.wallet, parsed.req.issuedAt),
    parsed.req.issuedAt,
    nowSeconds,
    corsOrigin,
  );
  if (refused) return refused;

  const hash = await walletHash(parsed.req.wallet, env.DIAG_WALLET_HMAC_KEY);

  // Legal hold present → retain everything for this wallet-hash.
  // Hold absent → delete the rows the signer's AUTHORITY covers
  // (#2013 round 5 P1, the same divergent-controller doctrine as the
  // Telegram unlink): an ECDSA key is the wallet's universal
  // controller and erases every chain's rows; a smart account's
  // contract approval proves authority only for the chain that
  // confirmed it, so it erases that chain's rows alone — chain X's
  // controller must not destroy records belonging to chain Y's.
  // Rows captured with a NULL chain_id are likewise outside a
  // chain-scoped authority's reach (nothing ties them to the chain
  // that vouched) and wait for the universal key or support. Either
  // way the response below is identical.
  //
  // The hold is read inside each DELETE (`DIAG_RECORD_NOT_HELD`, the
  // condition the retention prune uses too, #2758), not looked up
  // first, so a hold placed between a lookup and the delete cannot be
  // missed.
  if (verified.via === 'chain') {
    await env.DB
      .prepare(
        `DELETE FROM diag_errors
          WHERE wallet_hash = ? AND chain_id = ? AND ${DIAG_RECORD_NOT_HELD}`,
      )
      .bind(hash, verified.chainId)
      .run();
  } else {
    await env.DB
      .prepare(`DELETE FROM diag_errors WHERE wallet_hash = ? AND ${DIAG_RECORD_NOT_HELD}`)
      .bind(hash)
      .run();
  }

  // #4207 — the wallet's read-only access links go with its records, in
  // the same scope. Links are never held, so this does not branch the
  // response either.
  await eraseViewLinks(env.DB, parsed.req.wallet, verified.via === 'chain' ? verified.chainId : null);

  // INVARIANT 1: uniform response, no branching on RETENTION state,
  // no row counts. `scope` — and, on the chain scope, WHICH chain —
  // is a function of the SIGNATURE VERDICT alone (#2013 r5+r6) —
  // identical for the held and unheld cases, so it reveals nothing
  // the caller did not already know — and lets the app confirm
  // honestly that a chain-verified authority's request covered one
  // NAMED chain's records rather than the wallet's: the wallet may
  // sit on a different chain by the time the confirmation renders,
  // so "the network you are connected to" is not a claim the client
  // can safely make on its own (round 6 P2).
  return json(
    verified.via === 'chain'
      ? { status: 'processed', scope: 'chain', chainId: verified.chainId }
      : { status: 'processed', scope: 'wallet' },
    200,
    corsOrigin,
  );
}

// ─── Endpoint: POST /diag/erasure/status ───────────────────────────

/**
 * Report erasure status for the caller's wallet.
 *
 * Returns the uniform `{status:'processed'}` UNLESS a legal hold
 * exists for the wallet-hash AND an operator has set
 * `disclosure_allowed = 1` — only then is the retained-by-law note
 * surfaced. A gagged hold (`disclosure_allowed = 0`) is
 * indistinguishable from no hold at all. See invariant 2.
 */
export async function handleDiagErasureStatus(
  req: Request,
  env: Env,
  corsOrigin: string,
  sigChecker: ChainSigChecker = verifyOnChain,
): Promise<Response> {
  if (!env.DIAG_WALLET_HMAC_KEY) {
    return json({ error: 'erasure_not_configured' }, 503, corsOrigin);
  }

  const read = await readJsonBody(req, MAX_SIGNED_REQUEST_BODY_BYTES);
  if (!read.ok) return json({ error: read.error }, read.status, corsOrigin);
  const body = read.value;
  const parsed = parseSignedRequest(body);
  if (!parsed.ok) {
    return json({ error: 'invalid_request', reason: parsed.reason }, 400, corsOrigin);
  }

  const nowSeconds = Math.floor(Date.now() / 1000);
  const verified = await verifySignedRequest(
    parsed.req,
    nowSeconds,
    buildErasureStatusMessage,
    env,
    sigChecker,
    chainVerifyGate(env, req),
  );
  if (!verified.ok) {
    return json(
      { error: 'verification_failed', reason: verified.reason },
      verified.status,
      corsOrigin,
    );
  }
  const refused = await claimOnce(
    env,
    buildErasureStatusMessage(parsed.req.wallet, parsed.req.issuedAt),
    parsed.req.issuedAt,
    nowSeconds,
    corsOrigin,
  );
  if (refused) return refused;

  const hash = await walletHash(parsed.req.wallet, env.DIAG_WALLET_HMAC_KEY);
  // Disclosure stays ADDRESS-scoped even for a chain-verified signer
  // (#2013 r5): holds carry no per-chain state, and an operator's
  // enabled disclosure for this wallet necessarily covers the
  // requester's chain slice of it. Narrowing the answer by chain
  // would invent a hold granularity the service does not have.
  const hold = await getLegalHold(env.DB, hash);

  if (hold && hold.disclosure_allowed === 1) {
    return json(
      {
        status: 'retained_by_law',
        note: hold.disclosure_note ?? DEFAULT_DISCLOSURE_NOTE,
      },
      200,
      corsOrigin,
    );
  }

  // No hold, OR a hold whose disclosure was not explicitly enabled
  // (the gag-safe default). Same payload either way — the caller
  // cannot distinguish the two cases.
  return json({ status: 'processed' }, 200, corsOrigin);
}

// ─── Endpoint: POST /diag/legal-hold (operators only) ─────────

interface LegalHoldRequest {
  action: 'place' | 'lift' | 'set-disclosure';
  wallet: string;
  holdReason?: string;
  disclosureAllowed?: boolean;
  disclosureNote?: string;
  /** SHA-256 (hex) of the legal document being uploaded with this
   *  action — the document's content identity. The operator signs
   *  THIS (not the storage locator): the locator is assigned by the
   *  Worker on upload, the hash is what legally pins "this exact
   *  order". Required for `place`; required whenever a document part
   *  is present; absent for a documentless `lift` / `set-disclosure`. */
  legalDocSha256?: string;
  issuedAt: number;
  signature: string;
}

/** SHA-256 hex digest: 64 lowercase/uppercase hex chars. */
const SHA256_HEX_RE = /^[0-9a-fA-F]{64}$/;

/** The longest reason and disclosure note a request may carry. */
export const HOLD_REASON_MAX = 300;
export const DISCLOSURE_NOTE_MAX = 1000;

/** What a one-line text may not hold: control characters and every kind of
 *  line break, and the marks that reorder text on a screen. */
const NOT_ONE_LINE = /[\p{Cc}\p{Zl}\p{Zp}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/u;

/**
 * One free-text field of a legal-hold request. The signed message gives each
 * field one line, so a field is one line: that is what makes a message stand
 * for exactly one request. Absent and empty read the same there, so they are
 * the same here.
 */
function oneLineField(
  value: unknown,
  name: string,
  max: number,
): { ok: true; value: string | undefined } | { ok: false; reason: string } {
  if (value === undefined || value === null || value === '') return { ok: true, value: undefined };
  if (typeof value !== 'string') return { ok: false, reason: `${name} must be text` };
  if (value.length > max) return { ok: false, reason: `${name} must be at most ${max} characters` };
  if (NOT_ONE_LINE.test(value)) {
    return { ok: false, reason: `${name} must be one line with no control characters` };
  }
  return { ok: true, value };
}

/**
 * The exact message an operator signs to authorise a legal-hold
 * action. Its words are frozen. Every field that affects the outcome — action, target
 * wallet, reason, disclosure flag + note, the uploaded document's
 * SHA-256, timestamp — is in the message, so the signature is bound
 * to this specific action and cannot be lifted onto a different one.
 *
 * Note the message carries the document's **hash**, not its storage
 * locator: the locator (`legal_doc_ref`) is assigned by the Worker
 * when it files the upload, so it cannot be pre-signed; the hash is
 * the document's content identity and is what the operator attests to.
 * Reconstructed verbatim by the Worker; must stay byte-stable.
 */
export function buildLegalHoldMessage(req: LegalHoldRequest): string {
  return [
    'Vaipakam — Protocol admin: diagnostics legal hold',
    '',
    'I authorise the legal-hold action below on the server-side',
    'error-diagnostics records. This is a protocol-admin action.',
    '',
    `Action: ${req.action}`,
    `Target wallet: ${req.wallet.toLowerCase()}`,
    `Reason: ${req.holdReason ?? ''}`,
    `Disclosure allowed: ${
      req.disclosureAllowed === undefined ? '' : String(req.disclosureAllowed)
    }`,
    `Disclosure note: ${req.disclosureNote ?? ''}`,
    `Legal document SHA-256: ${req.legalDocSha256 ?? ''}`,
    `Issued at (unix): ${req.issuedAt}`,
  ].join('\n');
}

function parseLegalHoldRequest(
  body: unknown,
): { ok: true; req: LegalHoldRequest } | { ok: false; reason: string } {
  if (!body || typeof body !== 'object') {
    return { ok: false, reason: 'body must be a JSON object' };
  }
  const b = body as Record<string, unknown>;
  if (b.action !== 'place' && b.action !== 'lift' && b.action !== 'set-disclosure') {
    return { ok: false, reason: "action must be 'place', 'lift' or 'set-disclosure'" };
  }
  if (!isHexAddress(b.wallet)) {
    return { ok: false, reason: 'wallet must be a valid address' };
  }
  const holdReason = oneLineField(b.holdReason, 'holdReason', HOLD_REASON_MAX);
  if (!holdReason.ok) return holdReason;
  const disclosureNote = oneLineField(b.disclosureNote, 'disclosureNote', DISCLOSURE_NOTE_MAX);
  if (!disclosureNote.ok) return disclosureNote;
  if (b.action === 'place' && holdReason.value === undefined) {
    return { ok: false, reason: 'holdReason is required to place a hold' };
  }
  if (
    b.action === 'set-disclosure' &&
    typeof b.disclosureAllowed !== 'boolean'
  ) {
    return { ok: false, reason: 'disclosureAllowed (boolean) is required' };
  }
  // A `place` must carry the SHA-256 of the legal document being
  // uploaded with it — no hold without a recorded legal basis. (The
  // matching `document` part is checked in the handler; here we only
  // validate the hash field.)
  if (
    b.action === 'place' &&
    (typeof b.legalDocSha256 !== 'string' || !SHA256_HEX_RE.test(b.legalDocSha256))
  ) {
    return { ok: false, reason: 'legalDocSha256 is required to place a hold' };
  }
  if (
    b.legalDocSha256 !== undefined &&
    (typeof b.legalDocSha256 !== 'string' || !SHA256_HEX_RE.test(b.legalDocSha256))
  ) {
    return { ok: false, reason: 'legalDocSha256 must be a 64-char hex string' };
  }
  if (
    typeof b.issuedAt !== 'number' ||
    !isFinite(b.issuedAt) ||
    b.issuedAt <= 0
  ) {
    return { ok: false, reason: 'issuedAt must be a positive unix-seconds number' };
  }
  if (typeof b.signature !== 'string' || !SIGNATURE_RE.test(b.signature)) {
    return { ok: false, reason: 'signature must be a 65-byte hex string' };
  }
  return {
    ok: true,
    req: {
      action: b.action,
      wallet: b.wallet,
      holdReason: holdReason.value,
      disclosureAllowed:
        typeof b.disclosureAllowed === 'boolean' ? b.disclosureAllowed : undefined,
      disclosureNote: disclosureNote.value,
      legalDocSha256:
        typeof b.legalDocSha256 === 'string' ? b.legalDocSha256 : undefined,
      issuedAt: Math.floor(b.issuedAt),
      signature: b.signature,
    },
  };
}

/** The audit trail's bound columns, in bind order. `at` is not among
 *  them: it is the database's clock at the write (see below). */
const AUDIT_COLUMNS =
  'action, wallet_hash, admin_wallet, detail, legal_doc_ref, legal_doc_sha256';

/** The audit row's values, in {@link AUDIT_COLUMNS} order. */
function auditValues(
  action: LegalHoldRequest['action'],
  walletHashHex: string,
  adminWallet: string,
  detail: string,
  legalDocRef: string | null,
  legalDocSha256: string | null,
): unknown[] {
  return [action, walletHashHex, adminWallet.toLowerCase(), detail, legalDocRef, legalDocSha256];
}

/**
 * Apply one legal-hold action: its change to `diag_legal_holds` and its
 * row in the immutable `diag_legal_hold_audit` trail, in ONE D1 batch
 * (#1488).
 *
 * A D1 batch is a single transaction, so the trail can never record an
 * action that did not apply, never miss one that did, and orders
 * concurrent actions on the same wallet the way they actually happened.
 * Run as separate statements, a `lift` landing between a
 * `set-disclosure`'s hold check and its update appended a
 * `set-disclosure` for a wallet with no hold: a record the restore's
 * replay treats as tampering, which would fail every later nightly
 * archive. The trail is the defensible record of which admin took which
 * hold action, when, and on which legal document, so it is written by
 * the same transaction as the state it describes.
 *
 * The row's `at`, and the hold's own timestamps, are the database's clock
 * at the write (`unixepoch()`), not the request's arrival: a request that
 * spent seconds uploading its document would otherwise be stamped before
 * an action that committed ahead of it, and the replay, which orders by
 * `at`, would read the two in the wrong order.
 *
 * The audit row of a `set-disclosure` is written only when a hold exists
 * inside that transaction (`WHERE EXISTS`), and the caller answers 404
 * when the update matched no row. A `place` and a `lift` always append:
 * both apply whether or not a hold existed (a `lift` of no hold is a
 * no-op the replay reads as one).
 *
 * Returns how many hold rows the state change touched.
 */
async function applyLegalHoldAction(
  db: D1Database,
  change: D1PreparedStatement,
  audit: unknown[],
  auditOnlyIfHeld: boolean,
): Promise<number> {
  const placeholders = audit.map(() => '?').join(', ');
  const auditStmt = auditOnlyIfHeld
    ? db
        .prepare(
          `INSERT INTO diag_legal_hold_audit (at, ${AUDIT_COLUMNS})
           SELECT unixepoch(), ${placeholders}
            WHERE EXISTS (SELECT 1 FROM diag_legal_holds WHERE wallet_hash = ?)`,
        )
        .bind(...audit, audit[1])
    : db
        .prepare(
          `INSERT INTO diag_legal_hold_audit (at, ${AUDIT_COLUMNS}) VALUES (unixepoch(), ${placeholders})`,
        )
        .bind(...audit);
  const [changed] = await db.batch([change, auditStmt]);
  return changed?.meta.changes ?? 0;
}

/**
 * Place / lift a legal hold and toggle the per-wallet disclosure
 * flag. Operators only.
 *
 * Auth: the request is signed (EIP-191) by the operator's wallet over
 * {@link buildLegalHoldMessage}; the Worker recovers the signer and
 * requires it to be on the owner's operator list
 * ({@link legalHoldOperators}). With no list set, or one that cannot be
 * read, every call is refused by name (503) and no hold changes.
 *
 * One signed request changes a hold once. It is claimed after the
 * document it names has been checked, so an upload refused for its
 * document can be corrected and sent again with the same signature,
 * and before anything is stored or changed.
 *
 * The operator supplies the user's full wallet address (taken from the
 * legal order); the wallet-hash is derived server-side so the
 * `diag_legal_holds` key always matches the capture / erasure paths.
 *
 * Legal document. A `place` MUST upload the authorising document
 * (the e-signed order / scanned letter). The request is then
 * `multipart/form-data` — a `payload` part (the signed JSON) plus a
 * `document` part (the PDF). The Worker hashes the PDF server-side,
 * requires that hash to equal the `legalDocSha256` the operator signed
 * (so the upload is bound to the signature — sign hash X, upload
 * file Y is rejected), and files it in the private `DIAG_LEGAL_DOCS`
 * R2 bucket; the bucket key becomes the hold's `legal_doc_ref`. A
 * documentless `lift` / `set-disclosure` may be sent as plain JSON.
 * Every successful action is appended to `diag_legal_hold_audit` —
 * an immutable trail of which admin did what, when, and on what
 * legal basis. The response echoes the recorded `legalDocRef` +
 * `legalDocSha256` so the console can show the operator what was filed.
 */
export async function handleDiagLegalHold(
  req: Request,
  env: Env,
  corsOrigin: string,
): Promise<Response> {
  if (!env.DIAG_WALLET_HMAC_KEY) {
    return json({ error: 'erasure_not_configured' }, 503, corsOrigin);
  }

  const operators = legalHoldOperators(env);
  if (!operators.ok) return json({ error: operators.error }, 503, corsOrigin);

  // The request is either pure JSON (a documentless lift /
  // set-disclosure) or multipart/form-data carrying the signed
  // `payload` JSON plus a `document` PDF part (always for `place`).
  let payloadRaw: unknown;
  let documentBytes: ArrayBuffer | null = null;
  if ((req.headers.get('content-type') ?? '').includes('multipart/form-data')) {
    const read = await readFormBody(req, MAX_LEGAL_HOLD_BODY_BYTES);
    if (!read.ok) return json({ error: read.error }, read.status, corsOrigin);
    const form = read.form;
    if (!form) return json({ error: 'invalid_form' }, 400, corsOrigin);
    const payloadField = form.get('payload');
    if (typeof payloadField !== 'string') {
      return json(
        { error: 'invalid_request', reason: 'missing payload part' },
        400,
        corsOrigin,
      );
    }
    try {
      payloadRaw = JSON.parse(payloadField);
    } catch {
      return json({ error: 'invalid_json' }, 400, corsOrigin);
    }
    const docField = form.get('document');
    if (docField && typeof docField !== 'string') {
      documentBytes = await docField.arrayBuffer();
    }
  } else {
    const read = await readJsonBody(req, MAX_SIGNED_REQUEST_BODY_BYTES);
    if (!read.ok) return json({ error: read.error }, read.status, corsOrigin);
    payloadRaw = read.value;
  }

  const parsed = parseLegalHoldRequest(payloadRaw);
  if (!parsed.ok) {
    return json({ error: 'invalid_request', reason: parsed.reason }, 400, corsOrigin);
  }

  const nowSeconds = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSeconds - parsed.req.issuedAt) > SIGNATURE_MAX_AGE_SECONDS) {
    return json(
      { error: 'verification_failed', reason: 'request timestamp is stale' },
      400,
      corsOrigin,
    );
  }

  // Recover the signing wallet from the EIP-191 signature.
  const message = buildLegalHoldMessage(parsed.req);
  let signer: string;
  try {
    signer = await recoverMessageAddress({
      message,
      signature: parsed.req.signature as Hex,
    });
  } catch {
    return json(
      { error: 'verification_failed', reason: 'signature is not recoverable' },
      400,
      corsOrigin,
    );
  }

  // Authorize: the signer must be on the operator list.
  if (!operators.wallets.has(signer.toLowerCase())) {
    return json(
      { error: 'unauthorized', reason: 'signer is not a legal-hold operator' },
      403,
      corsOrigin,
    );
  }

  const { action, wallet, holdReason, disclosureAllowed, disclosureNote } =
    parsed.req;

  // ── Legal document ──────────────────────────────────────────────
  // When a `document` part is present (always for `place`, optional
  // for the others) it is validated, hashed server-side, checked
  // against the signed hash, and filed in the private R2 bucket.
  // Everything the document can be refused for is decided before the
  // request is claimed.
  if (action === 'place' && !documentBytes) {
    return json(
      {
        error: 'document_required',
        reason: 'a legal document must be uploaded to place a hold',
      },
      400,
      corsOrigin,
    );
  }
  let docSha: string | null = null;
  if (documentBytes) {
    const valid = validateLegalDocument(documentBytes);
    if (!valid.ok) {
      return json({ error: 'invalid_document', reason: valid.reason }, 400, corsOrigin);
    }
    const computed = await sha256Hex(documentBytes);
    // Bind the upload to the signature — the operator signed this hash.
    if (computed !== (parsed.req.legalDocSha256 ?? '').toLowerCase()) {
      return json(
        {
          error: 'document_hash_mismatch',
          reason: 'uploaded document does not match the signed hash',
        },
        400,
        corsOrigin,
      );
    }
    if (!env.DIAG_LEGAL_DOCS) {
      return json({ error: 'legal_doc_storage_not_configured' }, 503, corsOrigin);
    }
    docSha = computed;
  }

  const refused = await claimOnce(env, message, parsed.req.issuedAt, nowSeconds, corsOrigin);
  if (refused) return refused;

  const docRef =
    documentBytes && docSha && env.DIAG_LEGAL_DOCS
      ? await storeLegalDocument(env.DIAG_LEGAL_DOCS, documentBytes, docSha)
      : null;

  const hash = await walletHash(wallet, env.DIAG_WALLET_HMAC_KEY);

  if (action === 'place') {
    // Upsert — re-placing a hold refreshes the reason, the cited
    // legal document, and the timestamp; it leaves any existing
    // disclosure flag untouched.
    await applyLegalHoldAction(
      env.DB,
      env.DB
        .prepare(
          `INSERT INTO diag_legal_holds
             (wallet_hash, hold_reason, disclosure_allowed, disclosure_note,
              legal_doc_ref, legal_doc_sha256, created_at, updated_at)
           VALUES (?, ?, 0, NULL, ?, ?, unixepoch(), unixepoch())
           ON CONFLICT(wallet_hash) DO UPDATE SET
             hold_reason      = excluded.hold_reason,
             legal_doc_ref    = excluded.legal_doc_ref,
             legal_doc_sha256 = excluded.legal_doc_sha256,
             updated_at       = excluded.updated_at`,
        )
        .bind(hash, holdReason ?? '', docRef, docSha),
      auditValues('place', hash, signer, holdReason ?? '', docRef, docSha),
      false,
    );
    return json(
    { ok: true, legalDocRef: docRef, legalDocSha256: docSha },
    200,
    corsOrigin,
  );
  }

  if (action === 'lift') {
    await applyLegalHoldAction(
      env.DB,
      env.DB.prepare(`DELETE FROM diag_legal_holds WHERE wallet_hash = ?`).bind(hash),
      auditValues('lift', hash, signer, '', docRef, docSha),
      false,
    );
    return json(
    { ok: true, legalDocRef: docRef, legalDocSha256: docSha },
    200,
    corsOrigin,
  );
  }

  // action === 'set-disclosure' — toggle the per-wallet disclosure
  // flag on an existing hold. Returns 404 if no hold exists, so an
  // admin can't accidentally arm disclosure for a wallet that was
  // never held. The check is the update itself, inside the same
  // transaction as the audit row, so a concurrent `lift` cannot fall
  // between them (#1488).
  const updated = await applyLegalHoldAction(
    env.DB,
    env.DB
      .prepare(
        `UPDATE diag_legal_holds
            SET disclosure_allowed = ?, disclosure_note = ?, updated_at = unixepoch()
          WHERE wallet_hash = ?`,
      )
      .bind(disclosureAllowed ? 1 : 0, disclosureNote ?? null, hash),
    auditValues(
      'set-disclosure',
      hash,
      signer,
      `disclosure_allowed=${disclosureAllowed ? 1 : 0}; note=${disclosureNote ?? ''}`,
      docRef,
      docSha,
    ),
    true,
  );
  if (updated === 0) {
    return json({ error: 'no_hold_for_wallet' }, 404, corsOrigin);
  }
  return json(
    { ok: true, legalDocRef: docRef, legalDocSha256: docSha },
    200,
    corsOrigin,
  );
}

// ─── Response helpers ──────────────────────────────────────────────

function json(data: unknown, status: number, corsOrigin: string): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json',
      'access-control-allow-origin': corsOrigin,
    },
  });
}
