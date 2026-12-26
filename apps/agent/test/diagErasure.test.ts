import { describe, it, expect, beforeEach, vi } from 'vitest';
import { serializeErc6492Signature } from 'viem';
import { privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';
import {
  buildErasureMessage,
  buildErasureStatusMessage,
  buildLegalHoldMessage,
  DISCLOSURE_NOTE_MAX,
  HOLD_REASON_MAX,
  handleDiagErasure,
  handleDiagErasureStatus,
  handleDiagLegalHold,
} from '../src/diagErasure';
import { walletHash } from '../src/diagHash';
import { sha256Hex } from '../src/diagLegalDoc';
import type { Env } from '../src/env';

// ─── Fixtures ──────────────────────────────────────────────────────

const HMAC_KEY = 'unit-test-hmac-key';
const CORS = 'https://app.vaipakam.com';

// Anvil's first two well-known dev keys — fine in a test, never a
// real key.
const ACCOUNT_A: PrivateKeyAccount = privateKeyToAccount(
  '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
);
const ACCOUNT_B: PrivateKeyAccount = privateKeyToAccount(
  '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d',
);

// ─── In-memory D1 fake ─────────────────────────────────────────────
//
// SQL-aware just enough for the five statements diagErasure.ts
// issues. Keyword-matches the prepared SQL to a backing operation.

interface ErrorRow {
  id: string;
  wallet_hash: string | null;
  chain_id?: number | null;
}
interface HoldRow {
  wallet_hash: string;
  hold_reason: string;
  disclosure_allowed: number;
  disclosure_note: string | null;
  legal_doc_ref?: string | null;
  legal_doc_sha256?: string | null;
  created_at: number;
  updated_at: number;
}

interface AuditRow {
  at: number;
  action: string;
  wallet_hash: string;
  admin_wallet: string;
  detail: string | null;
  legal_doc_ref: string | null;
  legal_doc_sha256: string | null;
}

class FakeD1 {
  errors: ErrorRow[] = [];
  holds: HoldRow[] = [];
  audit: AuditRow[] = [];
  /** #4207 — each read-only link delete the erasure made: its arguments. */
  viewLinkDeletes: unknown[][] = [];
  prepare(sql: string) {
    return new FakeStmt(this, sql);
  }
  /** The signed messages already used (`signed_request_use`), by digest. */
  used = new Set<string>();
  /** Sequential, like D1's batch; the atomicity itself is proved
   *  against real SQLite in diagLegalHoldAtomic.test.ts. */
  async batch(stmts: FakeStmt[]) {
    const out = [];
    for (const st of stmts) out.push(await st.run());
    return out;
  }
}

class FakeStmt {
  private args: unknown[] = [];
  constructor(
    private db: FakeD1,
    private sql: string,
  ) {}

  bind(...a: unknown[]): this {
    this.args = a;
    return this;
  }

  async first<T>(): Promise<T | null> {
    const s = this.sql;
    if (s.includes('diag_legal_holds') && s.includes('SELECT')) {
      const wh = this.args[0] as string;
      return (this.db.holds.find((h) => h.wallet_hash === wh) ?? null) as T | null;
    }
    throw new Error('FakeD1: unhandled first(): ' + s);
  }

  async run(): Promise<{ meta: { changes: number }; results?: unknown[] }> {
    const done = (changes: number) => ({ meta: { changes } });
    const s = this.sql;
    if (s.includes('DELETE FROM signed_request_use')) return done(0);
    if (s.includes('INSERT INTO signed_request_use')) {
      const key = this.args[0] as string;
      if (this.db.used.has(key)) return { ...done(0), results: [] };
      this.db.used.add(key);
      return { ...done(1), results: [{ message_sha256: key }] };
    }
    if (s.includes('DELETE FROM diag_errors')) {
      const wh = this.args[0] as string;
      // #2758 — the delete carries the hold condition itself; model it.
      // Leaving it out would let the hold invariant below pass on a fake
      // that never looked at a hold.
      if (!s.includes('diag_legal_holds')) {
        throw new Error('FakeD1: a diag_errors delete without the legal-hold condition');
      }
      if (this.db.holds.some((h) => h.wallet_hash === wh)) return done(0);
      if (s.includes('chain_id')) {
        // #2013 r5 — the chain-scoped erase a contract-verified
        // signer is limited to.
        const chain = this.args[1] as number;
        this.db.errors = this.db.errors.filter(
          (e) => !(e.wallet_hash === wh && e.chain_id === chain),
        );
      } else {
        this.db.errors = this.db.errors.filter((e) => e.wallet_hash !== wh);
      }
      return done(0);
    }
    if (s.includes('INSERT INTO diag_legal_holds')) {
      // The timestamps are the database's clock (`unixepoch()`).
      const [wallet_hash, hold_reason, legal_doc_ref, legal_doc_sha256] =
        this.args as [string, string, string | null, string | null];
      const created_at = nowSec();
      const updated_at = created_at;
      const existing = this.db.holds.find((h) => h.wallet_hash === wallet_hash);
      if (existing) {
        existing.hold_reason = hold_reason;
        existing.legal_doc_ref = legal_doc_ref;
        existing.legal_doc_sha256 = legal_doc_sha256;
        existing.updated_at = updated_at;
      } else {
        this.db.holds.push({
          wallet_hash,
          hold_reason,
          disclosure_allowed: 0,
          disclosure_note: null,
          legal_doc_ref,
          legal_doc_sha256,
          created_at,
          updated_at,
        });
      }
      return done(1);
    }
    if (s.includes('DELETE FROM diag_legal_holds')) {
      const wh = this.args[0] as string;
      const before = this.db.holds.length;
      this.db.holds = this.db.holds.filter((h) => h.wallet_hash !== wh);
      return done(before - this.db.holds.length);
    }
    if (s.includes('UPDATE diag_legal_holds')) {
      const [disclosure_allowed, disclosure_note, wallet_hash] =
        this.args as [number, string | null, string];
      const updated_at = nowSec();
      const h = this.db.holds.find((x) => x.wallet_hash === wallet_hash);
      if (h) {
        h.disclosure_allowed = disclosure_allowed;
        h.disclosure_note = disclosure_note;
        h.updated_at = updated_at;
      }
      return done(h ? 1 : 0);
    }
    if (s.includes('INSERT INTO diag_legal_hold_audit')) {
      const at = nowSec();
      const [action, wallet_hash, admin_wallet, detail, legal_doc_ref, legal_doc_sha256] =
        this.args as [string, string, string, string | null, string | null, string | null];
      // The set-disclosure audit row is conditioned on a hold existing.
      if (s.includes('WHERE EXISTS') && !this.db.holds.some((h) => h.wallet_hash === wallet_hash)) {
        return done(0);
      }
      this.db.audit.push({
        at, action, wallet_hash, admin_wallet, detail, legal_doc_ref, legal_doc_sha256,
      });
      return done(1);
    }
    throw new Error('FakeD1: unhandled run(): ' + s);
  }

  async all<T>(): Promise<{ results: T[] }> {
    if (this.sql.includes('DELETE FROM view_links')) {
      this.db.viewLinkDeletes.push([this.sql.includes('chain_id') ? 'chain' : 'wallet', ...this.args]);
      return { results: [] };
    }
    throw new Error('FakeD1: unhandled all(): ' + this.sql);
  }
}

// ─── In-memory R2 fake ─────────────────────────────────────────────
//
// The legal-hold endpoint stores uploaded PDFs in an R2 bucket. In a
// unit test there is no Cloudflare runtime, so this stands in: a
// plain Map, the same approach as `FakeD1`. The only method the
// handler calls is `put`.

class FakeR2 {
  store = new Map<string, ArrayBuffer>();
  async put(key: string, value: ArrayBuffer): Promise<void> {
    this.store.set(key, value);
  }
}

// ─── Helpers ───────────────────────────────────────────────────────

/** #2009 — a definitive chain denial for tests whose wrong-message
 *  or wrong-key signatures must land as a 400 MISMATCH: without a
 *  configured chain answering, an unrecoverable-or-mismatched
 *  signature is honestly 503 "cannot check" (it could be a smart
 *  account), which is not what these tests assert. The env carries
 *  one configured chain and the checker denies. */
const DENY_CHAIN = async () => false;
const withChain = (env: Env): Env =>
  ({ ...env, RPC_BASE_SEPOLIA: 'http://rpc.test' }) as Env;

function makeEnv(
  db: FakeD1,
  overrides: Partial<Env> = {},
): Env {
  return {
    DB: db as unknown as D1Database,
    DIAG_WALLET_HMAC_KEY: HMAC_KEY,
    DIAG_LEGAL_DOCS: new FakeR2() as unknown as R2Bucket,
    FRONTEND_ORIGIN: CORS,
    // Every deployment carries the chain-path limiter, and a missing one
    // closes the chain path (#2755), so the default env has one that
    // admits everything; the rate-limit case overrides it.
    SIG_VERIFY_RATELIMIT: { limit: async () => ({ success: true }) },
    LEGAL_HOLD_OPERATORS: operators(ACCOUNT_A),
    ...overrides,
  } as Env;
}

/** The operator list naming `accounts`, as the owner writes it. */
const operators = (...accounts: PrivateKeyAccount[]): string => accounts.map((a) => a.address).join(', ');

/** A distinct minimal "PDF" — starts with the `%PDF-` magic so it
 *  passes `validateLegalDocument`; the marker makes each one's hash
 *  unique. */
function pdfBytes(marker: string): Uint8Array {
  return new Uint8Array([
    0x25, 0x50, 0x44, 0x46, 0x2d, // '%PDF-'
    ...new TextEncoder().encode(marker),
  ]);
}

/** Build a signed legal-hold payload. `signer` produces the
 *  signature. For a `place`, pass `legalDocSha256` (the hash of the
 *  PDF that will be uploaded alongside). */
async function signedLegalHold(
  signer: PrivateKeyAccount,
  req: {
    action: 'place' | 'lift' | 'set-disclosure';
    wallet: string;
    holdReason?: string;
    disclosureAllowed?: boolean;
    disclosureNote?: string;
    legalDocSha256?: string;
    issuedAt?: number;
  },
): Promise<Record<string, unknown>> {
  const issuedAt = req.issuedAt ?? nowSec();
  const full: Parameters<typeof buildLegalHoldMessage>[0] = {
    ...req,
    issuedAt,
    signature: '0x',
  };
  const signature = await signer.signMessage({
    message: buildLegalHoldMessage(full),
  });
  return { ...req, issuedAt, signature };
}

function nowSec(): number {
  return Math.floor(Date.now() / 1000);
}

/** A `multipart/form-data` POST: the signed `payload` JSON plus an
 *  optional `document` PDF part — the shape the protocol console
 *  sends for a `place`. */
function postMultipart(
  path: string,
  payload: unknown,
  document?: Uint8Array,
): Request {
  const form = new FormData();
  form.append('payload', JSON.stringify(payload));
  if (document) {
    form.append(
      'document',
      new Blob([document], { type: 'application/pdf' }),
      'order.pdf',
    );
  }
  return new Request('https://agent.test' + path, {
    method: 'POST',
    body: form,
  });
}

/** Build a body whose signature is genuinely produced by `account`. */
async function signedBody(
  account: PrivateKeyAccount,
  issuedAt: number = nowSec(),
  walletOverride?: string,
): Promise<{ wallet: string; issuedAt: number; signature: string }> {
  const wallet = walletOverride ?? account.address;
  const message = buildErasureMessage(wallet, issuedAt);
  const signature = await account.signMessage({ message });
  return { wallet, issuedAt, signature };
}

/** The STATUS counterpart (#2008 round 2 P1) — signs the status
 *  message, which the status endpoint verifies; the erasure message
 *  is a different frozen format so one signature can never authorise
 *  the other. */
async function signedStatusBody(
  account: PrivateKeyAccount,
  issuedAt: number = nowSec(),
): Promise<{ wallet: string; issuedAt: number; signature: string }> {
  const wallet = account.address;
  const message = buildErasureStatusMessage(wallet, issuedAt);
  const signature = await account.signMessage({ message });
  return { wallet, issuedAt, signature };
}

function post(path: string, body: unknown, headers: Record<string, string> = {}): Request {
  return new Request('https://agent.test' + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

/** Seed N error rows for an address; returns the address's hash. */
async function seedErrors(
  db: FakeD1,
  address: string,
  count: number,
  chainId: number | null = null,
): Promise<string> {
  const hash = await walletHash(address, HMAC_KEY);
  for (let i = 0; i < count; i++) {
    db.errors.push({
      id: `${address}-${chainId ?? 'x'}-${i}`,
      wallet_hash: hash,
      chain_id: chainId,
    });
  }
  return hash;
}

// ─── buildErasureMessage ───────────────────────────────────────────

describe('buildErasureMessage', () => {
  it('lower-cases the wallet so checksummed and lowercase agree', () => {
    const checksummed = '0xAbC0000000000000000000000000000000000123';
    const msg = buildErasureMessage(checksummed, 1747000000);
    expect(msg).toContain('Wallet: ' + checksummed.toLowerCase());
    expect(buildErasureMessage(checksummed.toLowerCase(), 1747000000)).toBe(msg);
  });

  it('is a stable, frozen format (drift would break every signature)', () => {
    expect(
      buildErasureMessage('0x1111000000000000000000000000000000001111', 1747000000),
    ).toBe(
      [
        'Vaipakam — Erase my error-diagnostics records',
        '',
        'I request erasure of the server-side error-capture records',
        'associated with the wallet below. Signing this message proves',
        'ownership of the wallet. It is not a transaction and costs no gas.',
        '',
        'Wallet: 0x1111000000000000000000000000000000001111',
        'Issued at (unix): 1747000000',
      ].join('\n'),
    );
  });
});

// ─── POST /diag/erasure ────────────────────────────────────────────

describe('handleDiagErasure', () => {
  let db: FakeD1;
  beforeEach(() => {
    db = new FakeD1();
  });

  it('deletes the caller’s records on a valid signed request', async () => {
    await seedErrors(db, ACCOUNT_A.address, 3);
    await seedErrors(db, ACCOUNT_B.address, 2);

    const res = await handleDiagErasure(
      post('/diag/erasure', await signedBody(ACCOUNT_A)),
      makeEnv(db),
      CORS,
    );

    expect(res.status).toBe(200);
    // scope names the SIGNATURE's authority (ECDSA = wallet-wide) —
    // it branches only on signature type, never on what was held.
    expect(await res.json()).toEqual({ status: 'processed', scope: 'wallet' });
    // A's rows gone, B's untouched.
    expect(db.errors.filter((e) => e.id.startsWith(ACCOUNT_A.address))).toHaveLength(0);
    expect(db.errors.filter((e) => e.id.startsWith(ACCOUNT_B.address))).toHaveLength(2);
    // #4207 — the wallet's read-only links go too, on every network.
    expect(db.viewLinkDeletes).toEqual([['wallet', ACCOUNT_A.address.toLowerCase()]]);
  });

  it('INVARIANT: a legal hold retains records but the response is byte-identical', async () => {
    // Baseline — no hold, capture the exact response.
    await seedErrors(db, ACCOUNT_A.address, 3);
    const noHoldRes = await handleDiagErasure(
      post('/diag/erasure', await signedBody(ACCOUNT_A)),
      makeEnv(db),
      CORS,
    );
    const noHoldBody = await noHoldRes.text();

    // Held case — fresh DB, place a hold, then erase.
    const db2 = new FakeD1();
    const hash = await seedErrors(db2, ACCOUNT_A.address, 3);
    db2.holds.push({
      wallet_hash: hash,
      hold_reason: 'court order 2026-XYZ',
      disclosure_allowed: 0,
      disclosure_note: null,
      created_at: nowSec(),
      updated_at: nowSec(),
    });
    const heldRes = await handleDiagErasure(
      post('/diag/erasure', await signedBody(ACCOUNT_A)),
      makeEnv(db2),
      CORS,
    );
    const heldBody = await heldRes.text();

    // The records were NOT deleted...
    expect(db2.errors).toHaveLength(3);
    // ...but the response is indistinguishable from the no-hold case.
    expect(heldRes.status).toBe(noHoldRes.status);
    expect(heldBody).toBe(noHoldBody);
  });

  it('rejects a stale timestamp with 400', async () => {
    const res = await handleDiagErasure(
      post('/diag/erasure', await signedBody(ACCOUNT_A, nowSec() - 3600)),
      makeEnv(db),
      CORS,
    );
    expect(res.status).toBe(400);
    const staleBody = await res.json() as { error: string; reason: string };
    expect(staleBody.error).toBe('verification_failed');
    // The app's client maps THIS exact body to its "expired" outcome
    // (#2008 round 4 P2) — rewording the reason silently downgrades
    // that mapping to the generic failure.
    expect(staleBody.reason).toBe('request timestamp is stale');
  });

  it('rate-limits the chain path with 429 — the fast path stays free (#2013)', async () => {
    // A refused SIG_VERIFY_RATELIMIT budget turns a chain-path
    // request into a 429; a valid plain-ECDSA request never touches
    // the budget and still succeeds under the same refused limiter.
    const refuse = {
      limit: async () => ({ success: false }),
    } as unknown as Env['SIG_VERIFY_RATELIMIT'];
    const envLimited = withChain(
      makeEnv(db, { SIG_VERIFY_RATELIMIT: refuse }),
    );
    const chainPath = await handleDiagErasure(
      post('/diag/erasure', {
        wallet: ACCOUNT_A.address,
        issuedAt: nowSec(),
        signature: '0x' + 'ab'.repeat(700), // 6492-shaped → chain path
      }),
      envLimited,
      CORS,
      DENY_CHAIN,
    );
    expect(chainPath.status).toBe(429);
    const fastPath = await handleDiagErasure(
      post('/diag/erasure', await signedBody(ACCOUNT_A)),
      envLimited,
      CORS,
      DENY_CHAIN,
    );
    expect(fastPath.status).toBe(200);
  });

  it('answers a chain-path limiter that cannot count with 503, never a retry-shortly 429 (#2755)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const throwing = {
      limit: async () => {
        throw new Error('limiter down');
      },
    } as unknown as Env['SIG_VERIFY_RATELIMIT'];
    for (const binding of [throwing, undefined]) {
      const res = await handleDiagErasure(
        post('/diag/erasure', {
          wallet: ACCOUNT_A.address,
          issuedAt: nowSec(),
          signature: '0x' + 'ab'.repeat(700), // 6492-shaped → chain path
        }),
        withChain(makeEnv(db, { SIG_VERIFY_RATELIMIT: binding })),
        CORS,
        DENY_CHAIN,
      );
      expect(res.status).toBe(503);
    }
  });

  it('a chain-verified authority erases ONLY the confirming chain (#2013 r5)', async () => {
    // The divergent-controller doctrine, applied to erasure: chain
    // 84532's contract approval must not destroy rows captured on
    // 421614 (another controller's records) or rows with no chain
    // attribution at all.
    const hash = await seedErrors(db, ACCOUNT_A.address, 2, 84532);
    await seedErrors(db, ACCOUNT_A.address, 2, 421614);
    await seedErrors(db, ACCOUNT_A.address, 1, null);
    const res = await handleDiagErasure(
      post('/diag/erasure', {
        wallet: ACCOUNT_A.address,
        issuedAt: nowSec(),
        signature: '0x' + 'ab'.repeat(700), // 6492-shaped → chain path
        chainId: 84532,
      }),
      withChain(makeEnv(db)),
      CORS,
      async () => true, // the chain confirms the smart account
    );
    expect(res.status).toBe(200);
    // The response names its SCOPE — branching only on signature
    // type, never on what the database held — so the client's
    // confirmation cannot claim chains this authority never covered.
    expect(await res.json()).toEqual({
      status: 'processed',
      scope: 'chain',
      // Names the CONFIRMING chain (#2013 r6): the client must not
      // describe the scope as "the network you are connected to" —
      // the wallet can switch chains before the confirmation renders.
      chainId: 84532,
    });
    // The uniform response never says what happened; the database
    // shows the scope: 84532's rows gone, everything else intact.
    const remaining = db.errors.filter((e) => e.wallet_hash === hash);
    expect(remaining).toHaveLength(3);
    expect(remaining.every((e) => e.chain_id !== 84532)).toBe(true);
    // #4207 — and only that network's read-only links.
    expect(db.viewLinkDeletes.at(-1)?.slice(0, 1)).toEqual(['chain']);
    expect(db.viewLinkDeletes.at(-1)).toContain(84532);
  });

  it('erases for an account not deployed yet (EIP-6492, #4203)', async () => {
    // A counterfactual account at A: its owner key B signs, and the
    // signature is wrapped with the factory call that would deploy A. The
    // read-only simulated call on the named chain decides, and it sees the
    // wrapped bytes as posted.
    const hash = await seedErrors(db, ACCOUNT_A.address, 2, 84532);
    const issuedAt = nowSec();
    const inner = await ACCOUNT_B.signMessage({ message: buildErasureMessage(ACCOUNT_A.address, issuedAt) });
    const signature = serializeErc6492Signature({
      address: '0x00000000000000000000000000000000000000f1',
      data: `0x${'cd'.repeat(196)}`,
      signature: inner,
    });
    const seen: string[] = [];
    const res = await handleDiagErasure(
      post('/diag/erasure', { wallet: ACCOUNT_A.address, issuedAt, signature, chainId: 84532 }),
      withChain(makeEnv(db)),
      CORS,
      async (_rpc, _chainId, _wallet, _message, sig) => {
        seen.push(sig);
        return true;
      },
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'processed', scope: 'chain', chainId: 84532 });
    expect(seen).toEqual([signature]);
    expect(db.errors.filter((e) => e.wallet_hash === hash)).toHaveLength(0);
  });

  it('rejects a signature that recovers to a different wallet with 400', async () => {
    // A signs a message naming B's wallet → recovery yields A ≠ B.
    const body = await signedBody(ACCOUNT_A, nowSec(), ACCOUNT_B.address);
    const res = await handleDiagErasure(
      post('/diag/erasure', body),
      withChain(makeEnv(db)),
      CORS,
      DENY_CHAIN,
    );
    expect(res.status).toBe(400);
  });

  it('rejects a malformed signature with 400', async () => {
    const res = await handleDiagErasure(
      post('/diag/erasure', {
        wallet: ACCOUNT_A.address,
        issuedAt: nowSec(),
        signature: '0x' + 'ab'.repeat(65),
      }),
      withChain(makeEnv(db)),
      CORS,
      DENY_CHAIN,
    );
    expect(res.status).toBe(400);
  });

  it('returns 503 when the HMAC key is not configured', async () => {
    const res = await handleDiagErasure(
      post('/diag/erasure', await signedBody(ACCOUNT_A)),
      makeEnv(db, { DIAG_WALLET_HMAC_KEY: undefined }),
      CORS,
    );
    expect(res.status).toBe(503);
  });
});

// ─── POST /diag/erasure/status ─────────────────────────────────────

describe('handleDiagErasureStatus', () => {
  let db: FakeD1;
  beforeEach(() => {
    db = new FakeD1();
  });

  it('returns the uniform payload when there is no hold', async () => {
    const res = await handleDiagErasureStatus(
      post('/diag/erasure/status', await signedStatusBody(ACCOUNT_A)),
      makeEnv(db),
      CORS,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'processed' });
  });

  it('GAG-SAFE: a hold with disclosure off is indistinguishable from no hold', async () => {
    const hash = await walletHash(ACCOUNT_A.address, HMAC_KEY);
    db.holds.push({
      wallet_hash: hash,
      hold_reason: 'gagged investigation',
      disclosure_allowed: 0,
      disclosure_note: null,
      created_at: nowSec(),
      updated_at: nowSec(),
    });
    const res = await handleDiagErasureStatus(
      post('/diag/erasure/status', await signedStatusBody(ACCOUNT_A)),
      makeEnv(db),
      CORS,
    );
    expect(await res.json()).toEqual({ status: 'processed' });
  });

  it('surfaces the retained-by-law note only when disclosure is enabled', async () => {
    const hash = await walletHash(ACCOUNT_A.address, HMAC_KEY);
    db.holds.push({
      wallet_hash: hash,
      hold_reason: 'tax retention',
      disclosure_allowed: 1,
      disclosure_note: 'Records retained per a 2026 retention order.',
      created_at: nowSec(),
      updated_at: nowSec(),
    });
    const res = await handleDiagErasureStatus(
      post('/diag/erasure/status', await signedStatusBody(ACCOUNT_A)),
      makeEnv(db),
      CORS,
    );
    expect(await res.json()).toEqual({
      status: 'retained_by_law',
      note: 'Records retained per a 2026 retention order.',
    });
  });

  it('falls back to the default note when disclosure_note is null', async () => {
    const hash = await walletHash(ACCOUNT_A.address, HMAC_KEY);
    db.holds.push({
      wallet_hash: hash,
      hold_reason: 'tax retention',
      disclosure_allowed: 1,
      disclosure_note: null,
      created_at: nowSec(),
      updated_at: nowSec(),
    });
    const res = await handleDiagErasureStatus(
      post('/diag/erasure/status', await signedStatusBody(ACCOUNT_A)),
      makeEnv(db),
      CORS,
    );
    const body = await res.json() as { status: string; note: string };
    expect(body.status).toBe('retained_by_law');
    expect(body.note.length).toBeGreaterThan(0);
  });
});

// ─── POST /diag/legal-hold ─────────────────────────────────────────
//
// ACCOUNT_A is the protocol admin (the request signer + the address
// the injected verifier authorises). ACCOUNT_B is the held user.


describe('a signed request works once', () => {
  it('erasure: the same request again is refused and deletes nothing', async () => {
    const db = new FakeD1();
    const env = makeEnv(db);
    const body = await signedBody(ACCOUNT_A);
    expect((await handleDiagErasure(post('/diag/erasure', body), env, CORS)).status).toBe(200);
    await seedErrors(db, ACCOUNT_A.address, 2);
    const again = await handleDiagErasure(post('/diag/erasure', body), env, CORS);
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ error: 'request-already-used' });
    expect(db.errors).toHaveLength(2);
  });

  it('erasure: the refusal of a repeat is the same whether or not a hold exists', async () => {
    const answers: string[] = [];
    for (const held of [false, true]) {
      const db = new FakeD1();
      if (held) {
        db.holds.push({
          wallet_hash: await walletHash(ACCOUNT_A.address, HMAC_KEY),
          hold_reason: 'order',
          disclosure_allowed: 0,
          disclosure_note: null,
          created_at: 1,
          updated_at: 1,
        });
      }
      const body = await signedBody(ACCOUNT_A);
      await handleDiagErasure(post('/diag/erasure', body), makeEnv(db), CORS);
      const again = await handleDiagErasure(post('/diag/erasure', body), makeEnv(db), CORS);
      answers.push(`${again.status} ${await again.text()}`);
    }
    expect(answers[0]).toBe(answers[1]);
  });

  it('status: the same request again is refused', async () => {
    const env = makeEnv(new FakeD1());
    const body = await signedStatusBody(ACCOUNT_A);
    expect((await handleDiagErasureStatus(post('/diag/erasure/status', body), env, CORS)).status).toBe(200);
    expect((await handleDiagErasureStatus(post('/diag/erasure/status', body), env, CORS)).status).toBe(409);
  });

  it('a request that fails verification is not recorded as used', async () => {
    const db = new FakeD1();
    const body = await signedBody(ACCOUNT_B, nowSec(), ACCOUNT_A.address);
    const res = await handleDiagErasure(post('/diag/erasure', body), withChain(makeEnv(db)), CORS, DENY_CHAIN);
    expect(res.status).toBe(400);
    expect(db.used.size).toBe(0);
  });

  it('refuses while the ledger is missing, with the answer the app reads as "cannot check now"', async () => {
    const db = new FakeD1();
    db.batch = async () => {
      throw new Error('D1_ERROR: no such table: signed_request_use');
    };
    await seedErrors(db, ACCOUNT_A.address, 2);
    const res = await handleDiagErasure(post('/diag/erasure', await signedBody(ACCOUNT_A)), makeEnv(db), CORS);
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: string }).error).toBe('verification_failed');
    expect(db.errors).toHaveLength(2);
  });
});

describe('per-operation signatures (#2008 round 2 P1)', () => {
  let db: FakeD1;
  beforeEach(() => {
    db = new FakeD1();
  });

  it('the status endpoint rejects an ERASURE-signed body', async () => {
    const res = await handleDiagErasureStatus(
      post('/diag/erasure/status', await signedBody(ACCOUNT_A)),
      withChain(makeEnv(db)),
      CORS,
      DENY_CHAIN,
    );
    expect(res.status).toBe(400);
  });

  it('the erasure endpoint rejects a STATUS-signed body — a look can never delete', async () => {
    const hash = await seedErrors(db, ACCOUNT_A.address, 3);
    const res = await handleDiagErasure(
      post('/diag/erasure', await signedStatusBody(ACCOUNT_A)),
      withChain(makeEnv(db)),
      CORS,
      DENY_CHAIN,
    );
    expect(res.status).toBe(400);
    // The records the replayed status signature tried to reach are
    // untouched.
    expect(db.errors.filter((e) => e.wallet_hash === hash)).toHaveLength(3);
  });
});

describe('handleDiagLegalHold', () => {
  let db: FakeD1;
  beforeEach(() => {
    db = new FakeD1();
  });

  /** Place a hold the normal way — multipart upload of a PDF whose
   *  hash the admin signed. Returns the Response + the PDF's hash. */
  async function placeHold(
    env: Env,
    marker: string,
    holdReason = 'court order ' + marker,
  ): Promise<{ res: Response; sha: string }> {
    const pdf = pdfBytes(marker);
    const sha = await sha256Hex(pdf);
    const res = await handleDiagLegalHold(
      postMultipart(
        '/diag/legal-hold',
        await signedLegalHold(ACCOUNT_A, {
          action: 'place',
          wallet: ACCOUNT_B.address,
          holdReason,
          legalDocSha256: sha,
        }),
        pdf,
      ),
      env,
      CORS,
    );
    return { res, sha };
  }

  it('places (with an uploaded PDF), then lifts — and audits both', async () => {
    const { res: placeRes } = await placeHold(makeEnv(db), 'order-1');
    expect(placeRes.status).toBe(200);
    const hash = await walletHash(ACCOUNT_B.address, HMAC_KEY);
    expect(db.holds.find((h) => h.wallet_hash === hash)?.disclosure_allowed).toBe(0);

    const liftRes = await handleDiagLegalHold(
      post('/diag/legal-hold', await signedLegalHold(ACCOUNT_A, {
        action: 'lift',
        wallet: ACCOUNT_B.address,
      })),
      makeEnv(db),
      CORS,
    );
    expect(liftRes.status).toBe(200);
    expect(db.holds).toHaveLength(0);

    // Both actions are on the immutable audit trail, attributed to
    // the signing admin.
    expect(db.audit.map((r) => r.action)).toEqual(['place', 'lift']);
    expect(db.audit.every((r) => r.admin_wallet === ACCOUNT_A.address.toLowerCase())).toBe(true);
    expect(db.audit.every((r) => r.wallet_hash === hash)).toBe(true);
  });

  it('uploads the PDF to R2 and auto-records ref + hash on hold, audit, response', async () => {
    const r2 = new FakeR2();
    const env = makeEnv(db, { DIAG_LEGAL_DOCS: r2 as unknown as R2Bucket });
    const { res, sha } = await placeHold(env, 'order-2', 'court order 2026-XYZ');
    expect(res.status).toBe(200);

    const expectedRef = `legal-holds/${sha}.pdf`;
    // The PDF is in R2 under its content-addressed key.
    expect(r2.store.has(expectedRef)).toBe(true);
    // ref + hash auto-recorded on the hold — hold_reason kept too.
    const hash = await walletHash(ACCOUNT_B.address, HMAC_KEY);
    const hold = db.holds.find((h) => h.wallet_hash === hash);
    expect(hold?.hold_reason).toBe('court order 2026-XYZ');
    expect(hold?.legal_doc_ref).toBe(expectedRef);
    expect(hold?.legal_doc_sha256).toBe(sha);
    // ...on the audit row...
    const auditRow = db.audit.find((r) => r.action === 'place');
    expect(auditRow?.legal_doc_ref).toBe(expectedRef);
    expect(auditRow?.legal_doc_sha256).toBe(sha);
    // ...and echoed back so the console can show the admin.
    expect(await res.json()).toMatchObject({
      ok: true,
      legalDocRef: expectedRef,
      legalDocSha256: sha,
    });
  });

  it('toggles the per-wallet disclosure flag via set-disclosure', async () => {
    await placeHold(makeEnv(db), 'order-3', 'tax retention');
    const res = await handleDiagLegalHold(
      post('/diag/legal-hold', await signedLegalHold(ACCOUNT_A, {
        action: 'set-disclosure',
        wallet: ACCOUNT_B.address,
        disclosureAllowed: true,
        disclosureNote: 'custom note',
      })),
      makeEnv(db),
      CORS,
    );
    expect(res.status).toBe(200);
    const hash = await walletHash(ACCOUNT_B.address, HMAC_KEY);
    const hold = db.holds.find((h) => h.wallet_hash === hash);
    expect(hold?.disclosure_allowed).toBe(1);
    expect(hold?.disclosure_note).toBe('custom note');
    expect(db.audit.some((r) => r.action === 'set-disclosure')).toBe(true);
  });

  it('returns 404 for set-disclosure on a wallet with no hold', async () => {
    const res = await handleDiagLegalHold(
      post('/diag/legal-hold', await signedLegalHold(ACCOUNT_A, {
        action: 'set-disclosure',
        wallet: ACCOUNT_B.address,
        disclosureAllowed: true,
      })),
      makeEnv(db),
      CORS,
    );
    expect(res.status).toBe(404);
  });

  it('requires a document to place a hold (400 when none is uploaded)', async () => {
    // A `place` sent as plain JSON — no `document` part. Otherwise
    // a well-formed, validly-signed request.
    const pdf = pdfBytes('order-6');
    const sha = await sha256Hex(pdf);
    const res = await handleDiagLegalHold(
      post('/diag/legal-hold', await signedLegalHold(ACCOUNT_A, {
        action: 'place',
        wallet: ACCOUNT_B.address,
        holdReason: 'order with no document uploaded',
        legalDocSha256: sha,
      })),
      makeEnv(db),
      CORS,
    );
    expect(res.status).toBe(400);
    expect((await res.json() as { error: string }).error).toBe('document_required');
    expect(db.holds).toHaveLength(0);
  });

  it('rejects an uploaded document whose hash != the signed hash', async () => {
    // Admin signs the hash of PDF X but uploads PDF Y.
    const pdfX = pdfBytes('the-real-order');
    const shaX = await sha256Hex(pdfX);
    const pdfY = pdfBytes('a-different-document');
    const res = await handleDiagLegalHold(
      postMultipart(
        '/diag/legal-hold',
        await signedLegalHold(ACCOUNT_A, {
          action: 'place',
          wallet: ACCOUNT_B.address,
          holdReason: 'order',
          legalDocSha256: shaX,
        }),
        pdfY,
      ),
      makeEnv(db),
      CORS,
    );
    expect(res.status).toBe(400);
    expect((await res.json() as { error: string }).error).toBe('document_hash_mismatch');
    expect(db.holds).toHaveLength(0);
  });

  it('rejects a document that is not a PDF with 400', async () => {
    const notPdf = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    const sha = await sha256Hex(notPdf);
    const res = await handleDiagLegalHold(
      postMultipart(
        '/diag/legal-hold',
        await signedLegalHold(ACCOUNT_A, {
          action: 'place',
          wallet: ACCOUNT_B.address,
          holdReason: 'order',
          legalDocSha256: sha,
        }),
        notPdf,
      ),
      makeEnv(db),
      CORS,
    );
    expect(res.status).toBe(400);
    expect((await res.json() as { error: string }).error).toBe('invalid_document');
  });

  it('returns 503 when the R2 document store is not configured', async () => {
    const pdf = pdfBytes('order-10');
    const sha = await sha256Hex(pdf);
    const res = await handleDiagLegalHold(
      postMultipart(
        '/diag/legal-hold',
        await signedLegalHold(ACCOUNT_A, {
          action: 'place',
          wallet: ACCOUNT_B.address,
          holdReason: 'order',
          legalDocSha256: sha,
        }),
        pdf,
      ),
      makeEnv(db, { DIAG_LEGAL_DOCS: undefined }),
      CORS,
    );
    expect(res.status).toBe(503);
  });

  it('rejects a malformed legalDocSha256 with 400', async () => {
    const res = await handleDiagLegalHold(
      post('/diag/legal-hold', {
        action: 'place',
        wallet: ACCOUNT_B.address,
        holdReason: 'x',
        legalDocSha256: 'not-a-hash',
        issuedAt: nowSec(),
        signature: '0x' + 'ab'.repeat(65),
      }),
      makeEnv(db),
      CORS,
    );
    expect(res.status).toBe(400);
  });

  describe('the reason and the note are one line each', () => {
    const send = async (fields: { holdReason?: string; disclosureNote?: string; disclosureAllowed?: boolean }) => {
      const pdf = pdfBytes('one line');
      const payload = await signedLegalHold(ACCOUNT_A, {
        action: 'place',
        wallet: ACCOUNT_B.address,
        legalDocSha256: await sha256Hex(pdf),
        ...fields,
      });
      const res = await handleDiagLegalHold(postMultipart('/diag/legal-hold', payload, pdf), makeEnv(db), CORS);
      return { status: res.status, text: await res.text(), payload };
    };

    it('so a signed message stands for one request only', async () => {
      const one = await send({
        holdReason: 'a',
        disclosureAllowed: true,
        disclosureNote: 'b\nDisclosure allowed: false\nDisclosure note: ',
      });
      const two = await send({
        holdReason: 'a\nDisclosure allowed: true\nDisclosure note: b',
        disclosureAllowed: false,
        disclosureNote: '',
      });
      expect(one.status).toBe(400);
      expect(one.text).toContain('disclosureNote must be one line');
      expect(two.status).toBe(400);
      expect(two.text).toContain('holdReason must be one line');
    });

    it.each(['\r', '\n', '\t', '\u0000', '\u0085', '\u2028', '\u2029', '\u202e'])('refuses %j in either', async (mark) => {
      expect((await send({ holdReason: `a${mark}b` })).status).toBe(400);
      expect((await send({ holdReason: 'a', disclosureNote: `a${mark}b` })).status).toBe(400);
    });

    it('holds both to a length, and accepts any script within it', async () => {
      expect((await send({ holdReason: 'a'.repeat(HOLD_REASON_MAX + 1) })).status).toBe(400);
      expect((await send({ holdReason: 'a', disclosureNote: 'a'.repeat(DISCLOSURE_NOTE_MAX + 1) })).status).toBe(400);
      expect((await send({ holdReason: 'நீதிமன்ற உத்தரவு', disclosureNote: 'a'.repeat(DISCLOSURE_NOTE_MAX) })).status).toBe(200);
    });
  });

  it('rejects a signer who is not on the operator list with 403', async () => {
    // B signs a well-formed lift, but only A is listed.
    const res = await handleDiagLegalHold(
      post('/diag/legal-hold', await signedLegalHold(ACCOUNT_B, {
        action: 'lift',
        wallet: ACCOUNT_B.address,
      })),
      makeEnv(db),
      CORS,
    );
    expect(res.status).toBe(403);
  });

  const lift = async (env: Env, signer = ACCOUNT_A, issuedAt = nowSec()) =>
    handleDiagLegalHold(
      post('/diag/legal-hold', await signedLegalHold(signer, { action: 'lift', wallet: ACCOUNT_B.address, issuedAt })),
      env,
      CORS,
    );

  it('refuses everyone, by name, while no operator is set', async () => {
    for (const unset of [undefined, '', '  ']) {
      const res = await lift(makeEnv(db, { LEGAL_HOLD_OPERATORS: unset }));
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: 'legal_hold_operators_not_set' });
    }
    expect(db.audit).toHaveLength(0);
  });

  it('refuses everyone, by name, when an entry of the list is not a wallet address', async () => {
    for (const bad of ['0x1234', 'raaj', '', `0x${'00'.repeat(20)}`]) {
      const res = await lift(makeEnv(db, { LEGAL_HOLD_OPERATORS: `${ACCOUNT_A.address},${bad}` }));
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: 'legal_hold_operators_misconfigured' });
    }
    expect(db.audit).toHaveLength(0);
  });

  it('accepts each listed operator in any letter case, and no other source of the right', async () => {
    const env = makeEnv(db, {
      LEGAL_HOLD_OPERATORS: ` ${ACCOUNT_A.address.toLowerCase()} ,${ACCOUNT_B.address} `,
      // A network is configured; it is never asked.
      RPC_BASE_SEPOLIA: 'http://rpc.test',
    });
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    // One clock reading for both: the signed words name no signer, so two
    // requests of the same second would be the same request, used twice.
    const now = nowSec();
    expect((await lift(env, ACCOUNT_A, now)).status).toBe(200);
    expect((await lift(env, ACCOUNT_B, now - 1)).status).toBe(200);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
    expect(db.audit.map((r) => r.admin_wallet)).toEqual([ACCOUNT_A, ACCOUNT_B].map((a) => a.address.toLowerCase()));
  });

  it('a signed request changes a hold once', async () => {
    const env = makeEnv(db);
    await placeHold(env, 'order-once');
    const body = await signedLegalHold(ACCOUNT_A, { action: 'lift', wallet: ACCOUNT_B.address });
    expect((await handleDiagLegalHold(post('/diag/legal-hold', body), env, CORS)).status).toBe(200);
    // A later hold on the same wallet is not lifted by the earlier request.
    await placeHold(env, 'order-again');
    const again = await handleDiagLegalHold(post('/diag/legal-hold', body), env, CORS);
    expect(again.status).toBe(409);
    expect(((await again.json()) as { error: string }).error).toBe('request-already-used');
    expect(db.holds).toHaveLength(1);
    expect(db.audit.map((r) => r.action)).toEqual(['place', 'lift', 'place']);
  });

  it('an upload refused for its document can be corrected with the same signature', async () => {
    const env = makeEnv(db);
    const pdf = pdfBytes('the-order');
    const body = await signedLegalHold(ACCOUNT_A, {
      action: 'place',
      wallet: ACCOUNT_B.address,
      holdReason: 'order',
      legalDocSha256: await sha256Hex(pdf),
    });
    const send = (doc?: Uint8Array) => handleDiagLegalHold(postMultipart('/diag/legal-hold', body, doc), env, CORS);
    expect((await send(pdfBytes('another'))).status).toBe(400);
    expect((await send()).status).toBe(400);
    expect((await send(pdf)).status).toBe(200);
    expect((await send(pdf)).status).toBe(409);
  });

  it('rejects a malformed signature with 400', async () => {
    const res = await handleDiagLegalHold(
      post('/diag/legal-hold', {
        action: 'lift',
        wallet: ACCOUNT_B.address,
        issuedAt: nowSec(),
        signature: '0x' + 'ab'.repeat(65),
      }),
      makeEnv(db),
      CORS,
    );
    expect(res.status).toBe(400);
  });

  it('rejects a stale request with 400', async () => {
    const res = await handleDiagLegalHold(
      post('/diag/legal-hold', await signedLegalHold(ACCOUNT_A, {
        action: 'lift',
        wallet: ACCOUNT_B.address,
        issuedAt: nowSec() - 3600,
      })),
      makeEnv(db),
      CORS,
    );
    expect(res.status).toBe(400);
  });

  it('returns 503 when the HMAC key is not configured', async () => {
    const res = await handleDiagLegalHold(
      post('/diag/legal-hold', await signedLegalHold(ACCOUNT_A, {
        action: 'lift',
        wallet: ACCOUNT_B.address,
      })),
      makeEnv(db, { DIAG_WALLET_HMAC_KEY: undefined }),
      CORS,
    );
    expect(res.status).toBe(503);
  });

  it('end-to-end: hold blocks erasure, lifting it restores erasure', async () => {
    await seedErrors(db, ACCOUNT_B.address, 4);

    // Admin places a hold (with the uploaded order) → B's erasure retains.
    await placeHold(makeEnv(db), 'order-e2e');
    await handleDiagErasure(
      post('/diag/erasure', await signedBody(ACCOUNT_B, nowSec() - 1)),
      makeEnv(db),
      CORS,
    );
    expect(db.errors).toHaveLength(4);

    // Admin lifts the hold → B's erasure now deletes.
    await handleDiagLegalHold(
      post('/diag/legal-hold', await signedLegalHold(ACCOUNT_A, {
        action: 'lift',
        wallet: ACCOUNT_B.address,
      })),
      makeEnv(db),
      CORS,
    );
    await handleDiagErasure(
      post('/diag/erasure', await signedBody(ACCOUNT_B)),
      makeEnv(db),
      CORS,
    );
    expect(db.errors).toHaveLength(0);
  });
});
