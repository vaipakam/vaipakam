/**
 * #4201 — the fee relayer's run. Both databases run on Node's SQLite with
 * their real migrations; the chain is a fake that records sends.
 */
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { getAddress, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { safetyStepDigest, safetyStepTypedData, safetyStepWire, type SafetyStep } from '@vaipakam/lib/safetyStep';
import { disarmEpochFence } from '../src/epochFence';
import { settleIndexer } from './helpers/epochFence';
import { assertServiceAllows } from './helpers/schemas';
import { MAX_SENDS_PER_RUN, QUEUE_PAGE, STALE_SENDING_SEC, TAKE_WINDOW_SEC, readOutstanding, runSafetyRelayer, utcDay, forgetRowsTaken, type RelayerChain, type RelayerQuote } from '../src/safetyRelayer';

const SHARED =
  readFileSync(new URL('../../indexer/migrations/0143_safety_step_queue.sql', import.meta.url), 'utf8') +
  // The indexer's epoch record, which every guarded write reads (epochFence.ts).
  readFileSync(new URL('../../indexer/migrations/0063_indexer_deployment.sql', import.meta.url), 'utf8');
const PRIVATE = readFileSync(new URL('../migrations/0016_safety_relayer_ledger.sql', import.meta.url), 'utf8');
const CHAIN = 84532;
const DIAMOND = getAddress('0x00000000000000000000000000000000000000dd');
const RELAYER = getAddress('0x00000000000000000000000000000000000000fe');
const NOW = 1_800_000_000;
const holder = privateKeyToAccount(`0x${'42'.repeat(32)}`);
const stranger = privateKeyToAccount(`0x${'43'.repeat(32)}`);

function sqliteD1(name: 'shared' | 'keeper', sql: string) {
  const db = new DatabaseSync(':memory:');
  db.exec(sql);
  const prepare = (q: string) => {
    assertServiceAllows('safety-relayer', name, q);
    let args: unknown[] = [];
    const stmt = {
      bind(...a: unknown[]) {
        args = a;
        return stmt;
      },
      async first<T>() {
        return (db.prepare(q).get(...(args as never[])) ?? null) as T | null;
      },
      async all<T>() {
        return { results: db.prepare(q).all(...(args as never[])) as T[] };
      },
      async run() {
        const r = db.prepare(q).run(...(args as never[]));
        return { success: true, meta: { changes: Number(r.changes) } };
      },
    };
    return stmt;
  };
  return { d1: { prepare } as unknown as D1Database, db };
}

async function signed(nonce: bigint, opts: { by?: typeof holder; deadline?: number } = {}): Promise<SafetyStep> {
  const u = {
    kind: 'repay' as const,
    chainId: CHAIN,
    diamond: DIAMOND,
    message: {
      signer: holder.address,
      loanId: 4n,
      asset: getAddress('0x00000000000000000000000000000000000000aa'),
      principalAmount: 0n,
      maxTotal: 10n ** 20n,
      nonce,
      deadline: BigInt(opts.deadline ?? NOW + 600),
    },
  };
  return { ...u, signature: await (opts.by ?? holder).signTypedData(safetyStepTypedData(u) as never) };
}

function enqueue(db: DatabaseSync, step: SafetyStep, over: Record<string, unknown> = {}) {
  const row = {
    chain_id: step.chainId,
    diamond: step.diamond.toLowerCase(),
    kind: step.kind,
    signer: step.message.signer.toLowerCase(),
    loan_id: step.message.loanId.toString(),
    nonce: step.message.nonce.toString(),
    deadline: Number(step.message.deadline),
    digest: safetyStepDigest(step),
    wire: safetyStepWire(step),
    received_at: NOW - 10,
    status: 'queued',
    updated_at: NOW - 10,
    ...over,
  };
  const cols = Object.keys(row);
  db.prepare(`INSERT INTO safety_step_queue (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...(Object.values(row) as never[]));
}

function fakeChain(over: Partial<RelayerChain> & { quoteWith?: (s: SafetyStep) => RelayerQuote; nonces?: Set<bigint> } = {}) {
  const sent: SafetyStep[] = [];
  const receipts = new Map<Hex, 'pending' | { status: 'success' | 'reverted'; feeWei: bigint }>();
  /** The relayer account's finalized nonce; each signed send takes the next. */
  const account = { finalized: 0 };
  const chain: RelayerChain = {
    chainId: CHAIN,
    diamond: DIAMOND,
    relayer: RELAYER,
    unbound: null,
    reader: {
      checkSignature: async () => ({ ok: false, reason: 'mismatch' }),
      hasCode: async () => true,
      nonceUsed: async (_s, n) => over.nonces?.has(n) ?? false,
    },
    balance: async () => 10n ** 18n,
    quote: async (s) => over.quoteWith?.(s) ?? { ok: true, gas: 100_000n, maxFeePerGas: 10n ** 9n, otherFeeWei: 0n },
    sign: async (s) => {
      sent.push(s);
      const hash = `0x${sent.length.toString(16).padStart(64, '0')}` as Hex;
      receipts.set(hash, 'pending');
      return { hash, raw: `0x${sent.length.toString(16).padStart(8, '0')}` as Hex, nonce: sent.length - 1 };
    },
    finalizedNonce: async () => account.finalized,
    broadcast: async () => {},
    receipt: async (h) => receipts.get(h) ?? 'pending',
    ...over,
  };
  return { chain, sent, receipts, account };
}

function setup(limits: Partial<Record<string, unknown>> | null = {}) {
  const shared = sqliteD1('shared', SHARED);
  const priv = sqliteD1('keeper', PRIVATE);
  if (limits) {
    const row = {
      chain_id: CHAIN,
      diamond: DIAMOND.toLowerCase(),
      max_fee_per_send_wei: (10n ** 15n).toString(),
      max_spend_per_day_wei: (10n ** 16n).toString(),
      max_sends_per_signer: 3,
      min_balance_wei: (10n ** 16n).toString(),
      set_at: NOW,
      ...limits,
    };
    const cols = Object.keys(row);
    priv.db.prepare(`INSERT INTO safety_relayer_limits (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...(Object.values(row) as never[]));
  }
  // The indexer is settled on this Diamond, as on a running network.
  settleIndexer(shared as never, CHAIN, DIAMOND.toLowerCase());
  const logs: string[] = [];
  const lease = { held: true, checks: 0 };
  const run = (chain: RelayerChain, armed = true, now = NOW) =>
    runSafetyRelayer({
      db: shared.d1,
      keeperDb: priv.d1,
      chains: [chain],
      armed,
      holdLease: async () => {
        lease.checks += 1;
        return lease.held;
      },
      nowSec: () => now,
      log: (l) => logs.push(l),
    });
  const queue = () => shared.db.prepare('SELECT id, status, reason, tx_hash FROM safety_step_queue ORDER BY id').all() as Array<Record<string, unknown>>;
  const ledger = () => priv.db.prepare('SELECT * FROM safety_relayer_send ORDER BY id').all() as Array<Record<string, unknown>>;
  const display = () => shared.db.prepare('SELECT * FROM safety_relayer_status').get() as Record<string, unknown>;
  return { shared, priv, run, queue, ledger, display, logs, lease };
}

beforeEach(() => disarmEpochFence());

describe('the fee relayer (#4201)', () => {
  beforeEach(() => forgetRowsTaken());

  it('writes nothing to the shared tables once the indexer has moved off its Diamond, and sends nothing', async () => {
    const s = setup();
    enqueue(s.shared.db, await signed(1n));
    // The indexer settled on a fresh Diamond: its reset of this chain's rows
    // is due, so the relayer's guarded writes must not land.
    s.shared.db.prepare('UPDATE indexer_deployment SET diamond = ? WHERE chain_id = ?').run('0x' + 'ee'.repeat(20), CHAIN);
    const { chain, sent } = fakeChain();
    await s.run(chain);
    expect(sent).toEqual([]);
    expect(s.queue()[0]).toMatchObject({ status: 'queued', tx_hash: null });
    expect(s.display()).toBeUndefined();
    expect(s.logs.join('\n')).toMatch(/refused by its statement's guard/);
  });

  it('keys its limits by Diamond: limits set for another deployment send nothing here', async () => {
    const s = setup({ diamond: '0x' + 'ee'.repeat(20) });
    enqueue(s.shared.db, await signed(1n));
    const { chain, sent } = fakeChain();
    await s.run(chain);
    expect(sent).toEqual([]);
    expect(s.display()).toMatchObject({ note: expect.stringContaining('no limits are set for this network and Diamond') });
  });

  it('reports itself not armed and touches no row while disarmed', async () => {
    const s = setup();
    enqueue(s.shared.db, await signed(1n));
    const { chain, sent } = fakeChain();
    await s.run(chain, false);
    expect(sent).toEqual([]);
    expect(s.queue()[0].status).toBe('queued');
    expect(s.display()).toMatchObject({ armed: 0, relayer: RELAYER.toLowerCase(), note: expect.stringContaining('not armed') });
  });

  it('sends nothing while the facet is unbound, or with no limits set, and says why', async () => {
    const unbound = setup();
    enqueue(unbound.shared.db, await signed(1n));
    const a = fakeChain({ unbound: 'this build carries no SafetyStepFacet binding' });
    await unbound.run(a.chain);
    expect(a.sent).toEqual([]);
    expect(unbound.display()).toMatchObject({ armed: 0, note: expect.stringContaining('binding') });

    const nolimits = setup(null);
    enqueue(nolimits.shared.db, await signed(1n));
    const b = fakeChain();
    await nolimits.run(b.chain);
    expect(b.sent).toEqual([]);
    expect(nolimits.display()).toMatchObject({ armed: 0, note: expect.stringContaining('no limits') });
  });

  it('sends a checked step, reserves its fee first, and settles it from the receipt', async () => {
    const s = setup();
    enqueue(s.shared.db, await signed(1n));
    const { chain, sent, receipts } = fakeChain();
    await s.run(chain);
    expect(sent).toHaveLength(1);
    const [q] = s.queue();
    expect(q).toMatchObject({ status: 'sending' });
    const reserved = (100_000n * 10n ** 9n).toString();
    expect(s.ledger()[0]).toMatchObject({ outcome: 'sent', reserved_fee_wei: reserved, tx_hash: q.tx_hash, day: utcDay(NOW) });
    expect(s.display()).toMatchObject({ armed: 1, spent_today_wei: reserved, note: null });

    receipts.set(q.tx_hash as Hex, { status: 'success', feeWei: 7n });
    await s.run(chain, true, NOW + 60);
    expect(s.queue()[0].status).toBe('landed');
    expect(s.ledger()[0]).toMatchObject({ outcome: 'landed', fee_wei: '7' });
    expect(s.display()).toMatchObject({ spent_today_wei: '7' });
  });

  it('marks a reverted send failed, still counting what it paid', async () => {
    const s = setup();
    enqueue(s.shared.db, await signed(1n));
    const { chain, receipts } = fakeChain();
    await s.run(chain);
    receipts.set(s.queue()[0].tx_hash as Hex, { status: 'reverted', feeWei: 9n });
    await s.run(chain, true, NOW + 60);
    expect(s.queue()[0]).toMatchObject({ status: 'failed' });
    expect(s.ledger()[0]).toMatchObject({ outcome: 'reverted', fee_wei: '9' });
  });

  it('re-checks every row: a forged signature, a row that is not its message, a used nonce', async () => {
    const s = setup();
    enqueue(s.shared.db, await signed(1n, { by: stranger }));
    enqueue(s.shared.db, await signed(2n), { nonce: '99' });
    enqueue(s.shared.db, await signed(3n));
    const { chain, sent } = fakeChain({ nonces: new Set([3n]) });
    await s.run(chain);
    expect(sent).toEqual([]);
    const rows = s.queue();
    expect(rows.map((r) => r.status)).toEqual(['refused', 'refused', 'refused']);
    expect(rows[0].reason).toContain('signature');
    expect(rows[1].reason).toContain('does not match');
    expect(rows[2].reason).toContain('already used');
  });

  it('expires a row whose deadline passed, and refuses a call the simulation stops', async () => {
    const s = setup();
    enqueue(s.shared.db, await signed(1n, { deadline: NOW - 1 }));
    enqueue(s.shared.db, await signed(2n));
    const { chain, sent } = fakeChain({ quoteWith: () => ({ ok: false, reason: 'SafetyStepNotHolder' }) });
    await s.run(chain);
    expect(sent).toEqual([]);
    expect(s.queue().map((r) => r.status)).toEqual(['expired', 'refused']);
    expect(s.queue()[1].reason).toContain('SafetyStepNotHolder');
  });

  it('gives every row its turn: a full page that cannot be checked holds back neither a new step nor its own retries', async () => {
    const s = setup({ max_sends_per_signer: 100, max_spend_per_day_wei: (10n ** 18n).toString() });
    const stuck = QUEUE_PAGE + 5;
    for (let i = 1; i <= stuck; i += 1) enqueue(s.shared.db, await signed(BigInt(i)));
    enqueue(s.shared.db, await signed(1000n));
    const seen: bigint[] = [];
    let answers = false;
    const { chain, sent } = fakeChain();
    chain.reader = {
      ...chain.reader,
      nonceUsed: async (_s, n) => {
        seen.push(n);
        if (n < 1000n && !answers) throw new Error('no answer');
        return false;
      },
    };
    await s.run(chain);
    expect(seen).toHaveLength(QUEUE_PAGE);
    expect(sent, 'the step behind the full page waits one run').toEqual([]);
    seen.length = 0;
    await s.run(chain, true, NOW + 60);
    expect(sent.map((x) => x.message.nonce)).toEqual([1000n]);
    // Every row was taken once in two runs, the ones never taken before included.
    expect(seen).toEqual(expect.arrayContaining([21n, 22n, 23n, 24n, 25n]));
    // New arrivals do not starve the rows being tried again either.
    for (let i = 0; i < QUEUE_PAGE; i += 1) enqueue(s.shared.db, await signed(BigInt(500 + i)), { received_at: NOW + 100, updated_at: NOW + 100 });
    seen.length = 0;
    await s.run(chain, true, NOW + 120);
    expect(seen.filter((n) => n < 500n)).toHaveLength(QUEUE_PAGE / 2);
    answers = true;
    await s.run(chain, true, NOW + 180);
    expect(sent.length).toBe(1 + MAX_SENDS_PER_RUN);
    expect(s.queue().filter((r) => r.status === 'refused')).toEqual([]);
  });

  it('gives a row being tried again its turn even when each run has time for one row only', async () => {
    const s = setup();
    for (let i = 1; i <= 4; i += 1) enqueue(s.shared.db, await signed(BigInt(i)));
    let clock = NOW;
    const seen: bigint[] = [];
    const { chain } = fakeChain();
    chain.reader = {
      ...chain.reader,
      nonceUsed: async (_s, n) => {
        seen.push(n);
        clock += TAKE_WINDOW_SEC;
        throw new Error('no answer');
      },
    };
    for (let i = 0; i < 4; i += 1) {
      await runSafetyRelayer({ db: s.shared.d1, keeperDb: s.priv.d1, chains: [chain], armed: true, holdLease: async () => true, nowSec: () => clock, log: () => {} });
    }
    expect(seen).toEqual([1n, 1n, 2n, 1n]);
  });

  it('expires a passed row the page does not reach', async () => {
    const s = setup();
    for (let i = 1; i <= QUEUE_PAGE; i += 1) enqueue(s.shared.db, await signed(BigInt(i)));
    enqueue(s.shared.db, await signed(99n, { deadline: NOW - 1 }));
    const { chain } = fakeChain();
    chain.reader = { ...chain.reader, nonceUsed: async () => { throw new Error('no answer'); } };
    await s.run(chain);
    expect(s.queue().at(-1)).toMatchObject({ status: 'expired', reason: `the deadline ${NOW - 1} passed before it was sent` });
  });

  it('stops taking rows once its window on the network is spent, and starts the next run at the ones not taken', async () => {
    const s = setup();
    for (let i = 1; i <= 4; i += 1) enqueue(s.shared.db, await signed(BigInt(i)));
    let clock = NOW;
    const seen: bigint[] = [];
    const { chain } = fakeChain();
    chain.reader = {
      ...chain.reader,
      nonceUsed: async (_s, n) => {
        seen.push(n);
        clock += TAKE_WINDOW_SEC / 2;
        throw new Error('no answer');
      },
    };
    const once = () =>
      runSafetyRelayer({ db: s.shared.d1, keeperDb: s.priv.d1, chains: [chain], armed: true, holdLease: async () => true, nowSec: () => clock, log: () => {} });
    await once();
    expect(seen).toEqual([1n, 2n]);
    await once();
    expect(seen.slice(2)).toEqual([3n, 1n]);
  });

  it("counts the fee parts outside gas x price (an OP-stack network's L1 data and operator fees) toward its limits and its reservation (Codex #4260 r2)", async () => {
    const gasPart = 100_000n * 10n ** 9n;
    const atLimit = setup({ max_fee_per_send_wei: gasPart.toString() });
    enqueue(atLimit.shared.db, await signed(1n));
    await atLimit.run(fakeChain({ quoteWith: () => ({ ok: true, gas: 100_000n, maxFeePerGas: 10n ** 9n, otherFeeWei: 1n }) }).chain);
    expect(atLimit.queue()[0].reason).toContain('limit for one step');

    const reserved = setup();
    enqueue(reserved.shared.db, await signed(1n));
    await reserved.run(fakeChain({ quoteWith: () => ({ ok: true, gas: 100_000n, maxFeePerGas: 10n ** 9n, otherFeeWei: 7_000n }) }).chain);
    expect(reserved.ledger()[0]).toMatchObject({ reserved_fee_wei: (gasPart + 7_000n).toString() });
  });

  it('keeps the balance floor against fees still reserved by earlier runs, on any day (Codex #4260 r3)', async () => {
    const s = setup();
    const fee = 100_000n * 10n ** 9n;
    // An earlier day's send, broadcast and not yet mined: the balance read at
    // latest still holds its fee, so only the ledger knows it is spoken for.
    const held = 10n ** 18n - 10n ** 16n - fee + 1n;
    s.priv.db
      .prepare(
        `INSERT INTO safety_relayer_send (chain_id, diamond, day, queue_id, digest, signer, kind, reserved_fee_wei, outcome, tx_hash, created_at)
         VALUES (?, ?, '2000-01-01', 99, ?, ?, 0, ?, 'sent', ?, ?)`,
      )
      .run(CHAIN, DIAMOND.toLowerCase(), '0x' + 'ab'.repeat(32), RELAYER.toLowerCase(), held.toString(), '0x' + 'cd'.repeat(32), NOW);
    enqueue(s.shared.db, await signed(1n));
    const { chain, sent } = fakeChain();
    await s.run(chain);
    expect(sent).toEqual([]);
    expect(s.queue()[0].reason).toContain('balance is too low');

    // With one wei less held, the same send fits.
    const t = setup();
    t.priv.db
      .prepare(
        `INSERT INTO safety_relayer_send (chain_id, diamond, day, queue_id, digest, signer, kind, reserved_fee_wei, outcome, tx_hash, created_at)
         VALUES (?, ?, '2000-01-01', 99, ?, ?, 0, ?, 'sent', ?, ?)`,
      )
      .run(CHAIN, DIAMOND.toLowerCase(), '0x' + 'ab'.repeat(32), RELAYER.toLowerCase(), (held - 1n).toString(), '0x' + 'cd'.repeat(32), NOW);
    enqueue(t.shared.db, await signed(1n));
    const second = fakeChain();
    await t.run(second.chain);
    expect(second.sent.length).toBe(1);
  });

  it('applies its limits: per send, per day, per signer and the kept balance', async () => {
    const perSend = setup({ max_fee_per_send_wei: '1' });
    enqueue(perSend.shared.db, await signed(1n));
    await perSend.run(fakeChain().chain);
    expect(perSend.queue()[0].reason).toContain('limit for one step');

    const perDay = setup({ max_spend_per_day_wei: (150_000n * 10n ** 9n).toString() });
    enqueue(perDay.shared.db, await signed(1n));
    enqueue(perDay.shared.db, await signed(2n));
    await perDay.run(fakeChain().chain);
    expect(perDay.queue().map((r) => r.status)).toEqual(['sending', 'refused']);
    expect(perDay.queue()[1].reason).toContain('daily spending limit');

    const perSigner = setup({ max_sends_per_signer: 1 });
    enqueue(perSigner.shared.db, await signed(1n));
    enqueue(perSigner.shared.db, await signed(2n));
    await perSigner.run(fakeChain().chain);
    expect(perSigner.queue()[1].reason).toContain('sponsored steps today');

    const low = setup();
    enqueue(low.shared.db, await signed(1n));
    await low.run(fakeChain({ balance: async () => 10n ** 16n }).chain);
    expect(low.queue()[0].reason).toContain('balance is too low');
  });

  it('sends at most a few steps per run, and leaves a row queued when a read had no answer', async () => {
    const s = setup({ max_sends_per_signer: 100, max_spend_per_day_wei: (10n ** 18n).toString() });
    for (let i = 1n; i <= BigInt(MAX_SENDS_PER_RUN + 2); i++) enqueue(s.shared.db, await signed(i));
    const { chain, sent } = fakeChain();
    await s.run(chain);
    expect(sent).toHaveLength(MAX_SENDS_PER_RUN);
    expect(s.queue().filter((r) => r.status === 'queued')).toHaveLength(2);

    const down = setup();
    enqueue(down.shared.db, await signed(1n));
    const d = fakeChain({ reader: { checkSignature: async () => ({ ok: false, reason: 'mismatch' }), hasCode: async () => true, nonceUsed: async () => { throw new Error('down'); } } });
    await down.run(d.chain);
    expect(down.queue()[0].status).toBe('queued');
  });

  it('releases a stale reservation with no transaction recorded, and the run that made it can no longer send', async () => {
    const s = setup();
    const step = await signed(1n, { deadline: NOW + 6000 });
    enqueue(s.shared.db, step, { status: 'sending', updated_at: NOW });
    s.priv.db
      .prepare(
        `INSERT INTO safety_relayer_send (chain_id, diamond, day, queue_id, digest, signer, kind, reserved_fee_wei, outcome, created_at)
         VALUES (?, ?, ?, 1, ?, ?, 'repay', '100', 'reserved', ?)`,
      )
      .run(CHAIN, DIAMOND.toLowerCase(), utcDay(NOW), safetyStepDigest(step), holder.address.toLowerCase(), NOW);
    const { chain } = fakeChain();
    await s.run(chain, true, NOW + 60);
    // Young: another run may still be signing it, so it stays liable.
    expect(s.ledger()[0]).toMatchObject({ outcome: 'reserved' });
    expect(s.display()).toMatchObject({ spent_today_wei: '100' });
    await s.run(chain, true, NOW + STALE_SENDING_SEC + 1);
    expect(s.ledger()[0]).toMatchObject({ outcome: 'not-sent', fee_wei: '0' });
    expect(s.queue()[0]).toMatchObject({ status: 'refused', reason: expect.stringContaining('did not run') });
    expect(s.display()).toMatchObject({ spent_today_wei: '0' });
    // The stalled run wakes and tries to record its hash: refused, so it
    // broadcasts nothing.
    const late = await s.priv.d1
      .prepare(`UPDATE safety_relayer_send SET tx_hash = ?, tx_nonce = ?, outcome = 'sent' WHERE chain_id = ? AND diamond = ? AND digest = ? AND outcome = 'reserved'`)
      .bind('0x01', 0, CHAIN, DIAMOND.toLowerCase(), safetyStepDigest(step))
      .run();
    expect(late.meta?.changes ?? 0).toBe(0);
  });

  it('does not broadcast when its reservation was released before the hash could be recorded', async () => {
    const s = setup();
    enqueue(s.shared.db, await signed(1n));
    let broadcasts = 0;
    const { chain } = fakeChain({
      // Another runner releases the reservation while this run signs.
      sign: async () => {
        s.priv.db.prepare(`UPDATE safety_relayer_send SET outcome = 'not-sent', fee_wei = '0'`).run();
        return { hash: `0x${'01'.padStart(64, '0')}` as Hex, raw: '0x01' as Hex, nonce: 0 };
      },
      broadcast: async () => {
        broadcasts += 1;
      },
    });
    await s.run(chain);
    expect(broadcasts).toBe(0);
    expect(s.ledger()[0]).toMatchObject({ outcome: 'not-sent', tx_hash: null });
    expect(s.logs.join('\n')).toMatch(/released by another run before it was sent; nothing was broadcast/);
  });

  it('sends nothing more once the lease is held by another runner', async () => {
    const s = setup({ max_sends_per_signer: 100 });
    enqueue(s.shared.db, await signed(1n));
    enqueue(s.shared.db, await signed(2n));
    const { chain, sent } = fakeChain();
    s.lease.held = false;
    await s.run(chain);
    expect(sent).toEqual([]);
    expect(s.ledger()).toEqual([]);
    expect(s.queue().map((r) => r.status)).toEqual(['queued', 'queued']);
    expect(s.logs.join('\n')).toMatch(/lease is held by another runner/);
  });

  it('settles from its own ledger: a tx_hash written into the shared row is ignored', async () => {
    const s = setup();
    enqueue(s.shared.db, await signed(1n));
    const { chain, receipts } = fakeChain();
    await s.run(chain);
    const ours = s.queue()[0].tx_hash as Hex;
    // Anyone who can write the shared queue points the row at a cheap,
    // landed transaction of their own.
    const forged = `0x${'ab'.repeat(32)}` as Hex;
    receipts.set(forged, { status: 'success', feeWei: 1n });
    s.shared.db.prepare('UPDATE safety_step_queue SET tx_hash = ? WHERE id = 1').run(forged);
    await s.run(chain, true, NOW + 60);
    expect(s.queue()[0].status).toBe('sending');
    expect(s.ledger()[0]).toMatchObject({ outcome: 'sent', tx_hash: ours, fee_wei: null });
    receipts.set(ours, { status: 'success', feeWei: 7n });
    await s.run(chain, true, NOW + 120);
    expect(s.ledger()[0]).toMatchObject({ outcome: 'landed', fee_wei: '7' });
    expect(s.queue()[0].status).toBe('landed');
  });

  it('keeps the reservation when the broadcast goes unanswered, and settles it from the receipt', async () => {
    const s = setup();
    enqueue(s.shared.db, await signed(1n));
    const { chain, receipts } = fakeChain({ broadcast: async () => { throw new Error('socket hang up'); } });
    await s.run(chain);
    const [row] = s.ledger();
    const reserved = (100_000n * 10n ** 9n).toString();
    expect(row).toMatchObject({ outcome: 'sent', reserved_fee_wei: reserved, fee_wei: null });
    expect(s.queue()[0]).toMatchObject({ status: 'sending', tx_hash: row.tx_hash });
    expect(s.display()).toMatchObject({ spent_today_wei: reserved });
    expect(s.logs.join('\n')).toMatch(/broadcast unanswered/);
    // It did reach the network after all.
    receipts.set(row.tx_hash as Hex, { status: 'success', feeWei: 5n });
    await s.run(chain, true, NOW + 60);
    expect(s.ledger()[0]).toMatchObject({ outcome: 'landed', fee_wei: '5' });
    expect(s.queue()[0].status).toBe('landed');
  });

  it('keeps an unanswered send liable past its deadline, until a receipt or the nonce settles it', async () => {
    const s = setup();
    enqueue(s.shared.db, await signed(1n, { deadline: NOW + 600 }));
    const { chain, receipts } = fakeChain({ broadcast: async () => { throw new Error('timeout'); } });
    await s.run(chain);
    const reserved = (100_000n * 10n ** 9n).toString();
    // Long past the deadline and the stale window, no receipt, nonce not
    // finalized past it: it may still be mined (and revert, paying gas).
    await s.run(chain, true, NOW + 7200);
    expect(s.ledger()[0]).toMatchObject({ outcome: 'sent', tx_nonce: 0, fee_wei: null });
    expect(s.queue()[0].status).toBe('sending');
    expect(s.display()).toMatchObject({ spent_today_wei: reserved });
    // Mined late, and reverted: the fee it paid is settled.
    receipts.set(s.ledger()[0].tx_hash as Hex, { status: 'reverted', feeWei: 9n });
    await s.run(chain, true, NOW + 7260);
    expect(s.ledger()[0]).toMatchObject({ outcome: 'reverted', fee_wei: '9' });
    expect(s.queue()[0].status).toBe('failed');
  });

  it('releases a send as dropped once the finalized nonce has passed it with no receipt', async () => {
    const s = setup();
    enqueue(s.shared.db, await signed(1n, { deadline: NOW + 600 }));
    const { chain, account } = fakeChain({ broadcast: async () => { throw new Error('timeout'); } });
    await s.run(chain);
    account.finalized = 1; // nonce 0 is final, and it is not this hash
    await s.run(chain, true, NOW + 700);
    expect(s.ledger()[0]).toMatchObject({ outcome: 'dropped', fee_wei: '0' });
    expect(s.queue()[0]).toMatchObject({ status: 'expired' });
    expect(s.display()).toMatchObject({ spent_today_wei: '0' });
  });

  it('settles from the receipt when the finalized nonce has passed a send that was mined', async () => {
    const s = setup();
    enqueue(s.shared.db, await signed(1n));
    const { chain, receipts, account } = fakeChain();
    await s.run(chain);
    account.finalized = 1;
    receipts.set(s.ledger()[0].tx_hash as Hex, { status: 'success', feeWei: 4n });
    await s.run(chain, true, NOW + 60);
    expect(s.ledger()[0]).toMatchObject({ outcome: 'landed', fee_wei: '4' });
  });

  it("settles a retired Diamond's sends on the network, keeping their own Diamond, so they stop counting against the floor", async () => {
    const s = setup();
    const OLD = '0x' + 'ee'.repeat(20);
    const insert = (digest: string, outcome: string, txHash: string | null, txNonce: number | null) =>
      s.priv.db
        .prepare(
          `INSERT INTO safety_relayer_send (chain_id, diamond, day, queue_id, digest, signer, kind, reserved_fee_wei, tx_hash, tx_nonce, outcome, created_at)
           VALUES (?, ?, ?, 9, ?, ?, 'repay', '100', ?, ?, ?, ?)`,
        )
        .run(CHAIN, OLD, utcDay(NOW), digest, holder.address.toLowerCase(), txHash, txNonce, outcome, NOW - STALE_SENDING_SEC - 1);
    const mined = `0x${'cd'.repeat(32)}` as Hex;
    insert('0xaa', 'sent', mined, 0);
    insert('0xbb', 'sent', `0x${'ce'.repeat(32)}`, 1);
    insert('0xcc', 'reserved', null, null);
    const { chain, receipts, account } = fakeChain();
    receipts.set(mined, { status: 'reverted', feeWei: 30n });
    account.finalized = 2;
    await s.run(chain);
    const rows = s.ledger();
    expect(rows.map((r) => [r.diamond, r.outcome, r.fee_wei])).toEqual([
      [OLD, 'reverted', '30'],
      [OLD, 'dropped', '0'],
      [OLD, 'not-sent', '0'],
    ]);
    expect(await readOutstanding(s.priv.d1, CHAIN)).toBe(0n);
    expect(s.logs.join('\n')).toMatch(/retired Diamond/);
  });

  it('keeps a send liable when the finalized nonce cannot be read', async () => {
    const s = setup();
    enqueue(s.shared.db, await signed(1n));
    const { chain } = fakeChain({ finalizedNonce: async () => { throw new Error('unsupported block tag'); } });
    await s.run(chain);
    await s.run(chain, true, NOW + 7200);
    expect(s.ledger()[0].outcome).toBe('sent');
    expect(s.logs.join('\n')).toMatch(/finalized nonce could not be read/);
  });

  it('releases the reservation when the transaction could not be signed', async () => {
    const s = setup();
    enqueue(s.shared.db, await signed(1n));
    const { chain } = fakeChain({ sign: async () => { throw new Error('nonce read failed'); } });
    await s.run(chain);
    expect(s.queue()[0]).toMatchObject({ status: 'refused', tx_hash: null });
    expect(String(s.queue()[0].reason)).toContain('nothing went out');
    expect(s.ledger()[0]).toMatchObject({ outcome: 'not-sent' });
    expect(s.display()).toMatchObject({ spent_today_wei: '0' });
  });
});
