/**
 * #4201 — the signed safety-step intake. The queue runs on Node's SQLite
 * with the real migration, the chain reads are a stub reader, and the
 * signatures are real typed-data signatures from a throwaway key.
 */
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { getAddress } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { getDeployment } from '@vaipakam/contracts/deployments';
import { safetyStepTypedData, safetyStepWire, type SafetyStep } from '@vaipakam/lib/safetyStep';
import type { SafetyStepReader } from '@vaipakam/lib/safetyStepAdmission';
import type { Env } from '../src/env';
import {
  RELAYER_REPORT_FRESH_SEC,
  handleSafetyRelayerStatus,
  handleSafetyStepPost,
  handleSafetyStepRead,
  type SafetyStepIntakeDeps,
} from '../src/safetyStepIntake';
import worker, { callerBudgetFor } from '../src/index';

const MIGRATION = readFileSync(new URL('../../indexer/migrations/0143_safety_step_queue.sql', import.meta.url), 'utf8');
const ORIGIN = 'https://app.vaipakam.com';
const CHAIN = 84532;
const DIAMOND = getAddress(getDeployment(CHAIN)!.diamond);
const NOW = 1_800_000_000;
const holder = privateKeyToAccount(`0x${'42'.repeat(32)}`);
const stranger = privateKeyToAccount(`0x${'43'.repeat(32)}`);

/** The slice of D1 the route uses, over an in-memory SQLite database. */
function sqliteD1() {
  const db = new DatabaseSync(':memory:');
  db.exec(MIGRATION);
  const prepare = (sql: string) => {
    let args: unknown[] = [];
    const stmt = {
      bind(...a: unknown[]) {
        args = a;
        return stmt;
      },
      async first<T>() {
        return (db.prepare(sql).get(...(args as never[])) ?? null) as T | null;
      },
      async all<T>() {
        return { results: db.prepare(sql).all(...(args as never[])) as T[] };
      },
      async run() {
        const r = db.prepare(sql).run(...(args as never[]));
        return { success: true, meta: { changes: Number(r.changes) } };
      },
    };
    return stmt;
  };
  return { d1: { prepare } as unknown as D1Database, db };
}

function limiter(allow = true) {
  const keys: string[] = [];
  return { keys, limit: async ({ key }: { key: string }) => (keys.push(key), { success: allow }) };
}

function setup(opts: { report?: { armed: number; at: number } | null; reader?: Partial<SafetyStepReader>; signerAllow?: boolean } = {}) {
  const { d1, db } = sqliteD1();
  const report = opts.report === undefined ? { armed: 1, at: NOW - 30 } : opts.report;
  if (report) {
    db.prepare(
      `INSERT INTO safety_relayer_status (chain_id, relayer, armed, balance_wei, spent_today_wei, spend_day, limits_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(CHAIN, '0x0000000000000000000000000000000000000001', report.armed, '5', '1', '2027-01-15', '{"perDayWei":"9"}', report.at);
  }
  const signerLimiter = limiter(opts.signerAllow ?? true);
  const env = { DB: d1, RPC_BASE_SEPOLIA: 'http://rpc.invalid', FRONTEND_ORIGIN: ORIGIN, SAFETY_STEP_SIGNER_RATELIMIT: signerLimiter } as unknown as Env;
  const reads: string[] = [];
  const deps: SafetyStepIntakeDeps = {
    nowSec: () => BigInt(NOW),
    readerFor: () => ({
      checkSignature: async (...a) =>
        (reads.push('account'), opts.reader?.checkSignature ? opts.reader.checkSignature(...a) : { ok: false, reason: 'mismatch' }),
      hasCode: async (...a) => (reads.push('code'), opts.reader?.hasCode ? opts.reader.hasCode(...a) : true),
      nonceUsed: async (...a) => (reads.push('nonce'), opts.reader?.nonceUsed ? opts.reader.nonceUsed(...a) : false),
    }),
  };
  return { env, db, deps, reads, signerLimiter };
}

async function signedStep(over: { nonce?: bigint; amount?: bigint; by?: typeof holder; chainId?: number } = {}): Promise<SafetyStep> {
  const u = {
    kind: 'addCollateral' as const,
    chainId: over.chainId ?? CHAIN,
    diamond: DIAMOND,
    message: {
      signer: holder.address,
      loanId: 12n,
      asset: getAddress('0x00000000000000000000000000000000000000aa'),
      amount: over.amount ?? 500n,
      nonce: over.nonce ?? 77n,
      deadline: BigInt(NOW + 600),
    },
  };
  return { ...u, signature: await (over.by ?? holder).signTypedData(safetyStepTypedData(u) as never) };
}

const post = (body: unknown) =>
  new Request('https://agent.example/safety-step', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) });

describe('POST /safety-step (#4201)', () => {
  it('admits a signed step and queues its wire form, with no address of origin', async () => {
    const s = setup();
    const step = await signedStep();
    const res = await handleSafetyStepPost(post(JSON.parse(safetyStepWire(step))), s.env, ORIGIN, s.deps);
    expect(res.status).toBe(202);
    const body = (await res.json()) as { status: string; digest: string };
    expect(body.status).toBe('queued');
    const rows = s.db.prepare('SELECT * FROM safety_step_queue').all() as Record<string, unknown>[];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      chain_id: CHAIN,
      kind: 'addCollateral',
      signer: holder.address.toLowerCase(),
      nonce: '77',
      digest: body.digest,
      wire: safetyStepWire(step),
      status: 'queued',
      received_at: NOW,
    });
    expect(Object.keys(rows[0]).some((k) => /origin|ip/i.test(k))).toBe(false);
    expect(s.signerLimiter.keys).toEqual([`signer:${CHAIN}:${holder.address.toLowerCase()}`]);
  });

  it('answers the same message again with where it stands, and refuses another on the same nonce', async () => {
    const s = setup();
    const step = await signedStep();
    await handleSafetyStepPost(post(JSON.parse(safetyStepWire(step))), s.env, ORIGIN, s.deps);
    const again = await handleSafetyStepPost(post(JSON.parse(safetyStepWire(step))), s.env, ORIGIN, s.deps);
    expect(again.status).toBe(200);
    const other = await signedStep({ amount: 501n });
    const clash = await handleSafetyStepPost(post(JSON.parse(safetyStepWire(other))), s.env, ORIGIN, s.deps);
    expect(clash.status).toBe(409);
    expect(((await clash.json()) as { error: string }).error).toBe('nonce-already-queued');
  });

  it('refuses a malformed body by field, before any limit or read', async () => {
    const s = setup();
    const w = JSON.parse(safetyStepWire(await signedStep()));
    const res = await handleSafetyStepPost(post({ ...w, extra: true }), s.env, ORIGIN, s.deps);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: 'bad-shape', field: 'extra' });
    expect((await handleSafetyStepPost(post('not json'), s.env, ORIGIN, s.deps)).status).toBe(400);
    expect(s.signerLimiter.keys).toEqual([]);
    expect(s.reads).toEqual([]);
  });

  it('refuses a signature that is not the signer, a used nonce, and says when it could not check', async () => {
    const bad = setup();
    const r1 = await handleSafetyStepPost(post(JSON.parse(safetyStepWire(await signedStep({ by: stranger })))), bad.env, ORIGIN, bad.deps);
    expect(r1.status).toBe(422);
    expect(((await r1.json()) as { error: string }).error).toBe('bad-signature');

    const used = setup({ reader: { nonceUsed: async () => true } });
    const r2 = await handleSafetyStepPost(post(JSON.parse(safetyStepWire(await signedStep()))), used.env, ORIGIN, used.deps);
    expect(((await r2.json()) as { error: string }).error).toBe('nonce-used');

    const down = setup({ reader: { nonceUsed: async () => { throw new Error('down'); } } });
    const r3 = await handleSafetyStepPost(post(JSON.parse(safetyStepWire(await signedStep()))), down.env, ORIGIN, down.deps);
    expect(r3.status).toBe(503);
    for (const s of [bad, used, down]) expect(s.db.prepare('SELECT count(*) AS n FROM safety_step_queue').get()).toEqual({ n: 0 });
  });

  it("spends a holder's signer slot only on a message the holder signed", async () => {
    const s = setup();
    // Messages naming the holder but signed by someone else: refused at the
    // signature check, and the holder's per-signer budget is untouched.
    for (let i = 0; i < 3; i++) {
      const r = await handleSafetyStepPost(post(JSON.parse(safetyStepWire(await signedStep({ by: stranger, nonce: BigInt(i) })))), s.env, ORIGIN, s.deps);
      expect(((await r.json()) as { error: string }).error).toBe('bad-signature');
    }
    expect(s.signerLimiter.keys).toEqual([]);
    const ok = await handleSafetyStepPost(post(JSON.parse(safetyStepWire(await signedStep()))), s.env, ORIGIN, s.deps);
    expect(ok.status).toBe(202);
    expect(s.signerLimiter.keys).toEqual([`signer:${CHAIN}:${holder.address.toLowerCase()}`]);
  });

  it('refuses to queue while the relayer is not running on the network', async () => {
    for (const report of [null, { armed: 0, at: NOW }, { armed: 1, at: NOW - RELAYER_REPORT_FRESH_SEC - 1 }]) {
      const s = setup({ report });
      const res = await handleSafetyStepPost(post(JSON.parse(safetyStepWire(await signedStep()))), s.env, ORIGIN, s.deps);
      expect(res.status).toBe(503);
      expect(((await res.json()) as { error: string }).error).toBe('sponsorship-unavailable');
      expect(s.reads).toEqual([]);
    }
  });

  it('refuses a network it serves no Diamond on, and a spent signer budget', async () => {
    const s = setup();
    const res = await handleSafetyStepPost(post(JSON.parse(safetyStepWire(await signedStep({ chainId: 1 })))), s.env, ORIGIN, s.deps);
    expect(((await res.json()) as { error: string }).error).toBe('unknown-network');
    const spent = setup({ signerAllow: false });
    const r2 = await handleSafetyStepPost(post(JSON.parse(safetyStepWire(await signedStep()))), spent.env, ORIGIN, spent.deps);
    expect(r2.status).toBe(429);
  });

  it('is metered per caller at the router and sits behind the Origin gate', async () => {
    expect(callerBudgetFor('POST', '/safety-step')).toBe('SAFETY_STEP_RATELIMIT');
    expect(callerBudgetFor('GET', '/safety-step/status')).toBeNull();
    const res = await worker.fetch(
      new Request('https://agent.example/safety-step', { method: 'POST', headers: { Origin: 'https://evil.example' }, body: '{}' }),
      { DB: sqliteD1().d1, FRONTEND_ORIGIN: ORIGIN } as never,
      { waitUntil() {}, passThroughOnException() {} } as never,
    );
    expect(res.status).toBe(403);
  });
});

describe('the safety-step reads', () => {
  it('reads one queued message by its digest', async () => {
    const s = setup();
    const res = await handleSafetyStepPost(post(JSON.parse(safetyStepWire(await signedStep()))), s.env, ORIGIN, s.deps);
    const { digest } = (await res.json()) as { digest: string };
    s.db.prepare("UPDATE safety_step_queue SET status = 'refused', reason = 'over the daily limit'").run();
    const row = await handleSafetyStepRead(s.env, digest, ORIGIN);
    expect(await row.json()).toMatchObject({ chainId: CHAIN, kind: 'addCollateral', status: 'refused', reason: 'over the daily limit' });
    expect((await handleSafetyStepRead(s.env, `0x${'00'.repeat(32)}`, ORIGIN)).status).toBe(404);
    expect((await handleSafetyStepRead(s.env, 'nope', ORIGIN)).status).toBe(400);
  });

  it('shows the relayer display copy and whether its report is recent', async () => {
    const s = setup({ report: { armed: 1, at: NOW - RELAYER_REPORT_FRESH_SEC - 5 } });
    const res = await handleSafetyRelayerStatus(s.env, ORIGIN, NOW);
    const body = (await res.json()) as { networks: Array<Record<string, unknown>> };
    expect(body.networks[0]).toMatchObject({ chainId: CHAIN, armed: true, running: false, balanceWei: '5', spentTodayWei: '1', limits: { perDayWei: '9' } });
  });
});
