/**
 * #3334 — handing grace-period sale orders to the order relay. The records
 * run on Node's SQLite with the real migration; the chain and the relay are
 * stubs. What matters: an order is sent only once the chain confirms it
 * live, never again after the relay acknowledged it or it ended, and every
 * attempt leaves a status the app can show (no row = unknown).
 */
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { Hex } from 'viem';
import {
  readGraceOrderAt,
  relayGraceOrder,
  runGraceSaleRelay,
  type ChainRead,
  type GraceSubmission,
  type PostOutcome,
  type RelayDeps,
} from '../src/graceSaleRelay';

const MIGRATION = readFileSync(new URL('../../indexer/migrations/0155_grace_sale_orders.sql', import.meta.url), 'utf8');
const CHAIN = 8453;
const NOW = 1_800_000_000;
const HASH = `0x${'ab'.repeat(32)}` as Hex;
const HASH2 = `0x${'cd'.repeat(32)}` as Hex;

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

const SUBMISSION: GraceSubmission = {
  orderHash: HASH,
  signature: '0x',
  data: {
    maker: '0x00000000000000000000000000000000000000a1',
    receiver: '0x00000000000000000000000000000000000000d1',
    makerAsset: '0x00000000000000000000000000000000000000c1',
    takerAsset: '0x00000000000000000000000000000000000000c2',
    makingAmount: '50',
    takingAmount: '900',
    salt: '7',
    makerTraits: '9',
    extension: '0x1234',
  },
};

function setup(opts: { read?: ChainRead; post?: PostOutcome; slot?: boolean; served?: boolean; key?: boolean } = {}) {
  const { d1, db } = sqliteD1();
  let now = NOW;
  const posts: GraceSubmission[] = [];
  const reads: string[] = [];
  const state = { read: opts.read ?? ({ kind: 'live', submission: SUBMISSION } as ChainRead), post: opts.post ?? ({ kind: 'acknowledged' } as PostOutcome), slot: opts.slot ?? true };
  const deps: RelayDeps = {
    db: d1,
    now: () => now,
    served: () => opts.served ?? true,
    keyPresent: opts.key ?? true,
    read: async (_c, _l, h) => (reads.push(h), state.read),
    takeSlot: async () => state.slot,
    post: async (_c, s) => (posts.push(s), state.post),
  };
  const row = (h: string = HASH) =>
    db.prepare('SELECT status, attempts, last_error, acknowledged_at, ended_at FROM grace_sale_relay WHERE chain_id = ? AND order_hash = ?').get(CHAIN, h) as
      | Record<string, unknown>
      | undefined;
  const order = (h: string, loanId: number, extra: { ended?: boolean; endTime?: number; block?: number } = {}) =>
    db
      .prepare(
        `INSERT INTO grace_sale_orders (chain_id, order_hash, loan_id, poster, lot, start_price, min_price,
           start_time, end_time, named_taker, by_anyone, route, sizing, posted_tx_hash, posted_block,
           posted_log_index, ended_at, end_reason)
         VALUES (?, ?, ?, '0xp', '50', '900', '0', ?, ?, NULL, 1, 0, 1, '0xtx', ?, 0, ?, ?)`,
      )
      .run(CHAIN, h, loanId, NOW - 100, extra.endTime ?? NOW + 3600, extra.block ?? 1, extra.ended ? NOW - 1 : null, extra.ended ? 'holder_cancelled' : null);
  return { deps, db, posts, reads, row, order, state, advance: (s: number) => (now += s) };
}

const req = { chainId: CHAIN, loanId: 3n, orderHash: HASH };

describe('relayGraceOrder', () => {
  it('sends a live order once and records the acknowledgement', async () => {
    const t = setup();
    expect(await relayGraceOrder(t.deps, req)).toMatchObject({ status: 'acknowledged', sent: true });
    expect(t.posts).toEqual([SUBMISSION]);
    expect(t.row()).toMatchObject({ status: 'acknowledged', attempts: 1, acknowledged_at: NOW });
    // Idempotent: the same order is never sent again.
    expect(await relayGraceOrder(t.deps, req)).toMatchObject({ status: 'acknowledged', sent: false });
    expect(t.posts).toHaveLength(1);
    expect(t.reads).toHaveLength(1);
  });

  it('sends nothing for an order the chain does not show live, and keeps it retryable', async () => {
    // The node may be behind the posting block: absence is never an end.
    const t = setup({ read: { kind: 'notLive' } });
    expect(await relayGraceOrder(t.deps, req)).toMatchObject({ status: 'failed', lastError: 'order_not_live', sent: false });
    expect(t.posts).toHaveLength(0);
    expect(t.row()).toMatchObject({ status: 'failed', attempts: 0, ended_at: null });
  });

  it('spends nothing on a network the relay does not serve, or without a key', async () => {
    const a = setup({ served: false });
    expect(await relayGraceOrder(a.deps, req)).toMatchObject({ status: 'failed', lastError: 'network_not_served' });
    expect(a.reads).toHaveLength(0);
    const b = setup({ key: false });
    expect(await relayGraceOrder(b.deps, req)).toMatchObject({ status: 'failed', lastError: 'relay_key_missing' });
    expect(b.posts).toHaveLength(0);
  });

  it('records a refusal as failed and no answer as still sent', async () => {
    const t = setup({ post: { kind: 'refused', status: 400 } });
    expect(await relayGraceOrder(t.deps, req)).toMatchObject({ status: 'failed', lastError: 'relay_refused_400' });
    t.state.post = { kind: 'unreachable' };
    expect(await relayGraceOrder(t.deps, req)).toMatchObject({ status: 'sent', lastError: 'relay_unreachable' });
    expect(t.row()).toMatchObject({ attempts: 2 });
  });

  it('counts no attempt and sends nothing when the 1inch budget refuses the call', async () => {
    const t = setup({ slot: false });
    expect(await relayGraceOrder(t.deps, req)).toMatchObject({ status: 'failed', lastError: 'relay_budget', sent: false });
    expect(t.posts).toHaveLength(0);
    expect(t.row()).toMatchObject({ status: 'failed', attempts: 0 });
  });
});

describe('readGraceOrderAt', () => {
  const DIAMOND = '0x00000000000000000000000000000000000000d1' as const;
  const commit = {
    maker: SUBMISSION.data.maker,
    receiver: DIAMOND,
    makerAsset: SUBMISSION.data.makerAsset,
    takerAsset: SUBMISSION.data.takerAsset,
    makerAmount: 50n,
    takerAmount: 900n,
    salt: 7n,
    makerTraits: 9n,
    extension: '0x1234',
  };
  const chain = (over: Record<string, unknown> = {}) => {
    const blocks: unknown[] = [];
    const client = {
      getBlockNumber: async (o: { cacheTime?: number }) => {
        expect(o).toEqual({ cacheTime: 0 });
        return 77n;
      },
      readContract: async ({ functionName, blockNumber }: { functionName: string; blockNumber?: bigint }) => {
        blocks.push([functionName, blockNumber]);
        const a = { getGraceSale: { live: true, orderHash: HASH, endTime: 1n << 40n }, getIntentCommit: commit, ...over }[functionName];
        if (a instanceof Error) throw a;
        return a;
      },
    };
    return { client: client as never, blocks };
  };

  it('reads the order hash and its contents at one block', async () => {
    const t = chain();
    expect(await readGraceOrderAt(t.client, DIAMOND, CHAIN, 3n, HASH)).toEqual({ kind: 'live', submission: SUBMISSION });
    expect(t.blocks).toEqual([['getGraceSale', 77n], ['getIntentCommit', 77n]]);
  });

  it('hands over nothing for another order hash, or when the node lacks that block', async () => {
    expect(await readGraceOrderAt(chain().client, DIAMOND, CHAIN, 3n, HASH2)).toEqual({ kind: 'notLive' });
    const behind = chain({ getIntentCommit: new Error('header not found') });
    expect(await readGraceOrderAt(behind.client, DIAMOND, CHAIN, 3n, HASH)).toEqual({ kind: 'unreadable' });
  });
});

describe('runGraceSaleRelay', () => {
  it('submits every open order not yet acknowledged, oldest first, whoever posted it', async () => {
    const t = setup();
    t.order(HASH2, 4, { block: 2 });
    t.order(HASH, 3, { block: 1 });
    const r = await runGraceSaleRelay(t.deps);
    expect(r.submitted).toBe(2);
    expect(t.reads).toEqual([HASH, HASH2]);
    // Acknowledged orders are not walked again.
    await runGraceSaleRelay(t.deps);
    expect(t.reads).toHaveLength(2);
  });

  it('retries a failed order only after its wait', async () => {
    const t = setup({ post: { kind: 'refused', status: 500 } });
    t.order(HASH, 3);
    await runGraceSaleRelay(t.deps);
    await runGraceSaleRelay(t.deps);
    expect(t.posts).toHaveLength(1);
    t.advance(5 * 60);
    t.state.post = { kind: 'acknowledged' };
    await runGraceSaleRelay(t.deps);
    expect(t.posts).toHaveLength(2);
    expect(t.row()).toMatchObject({ status: 'acknowledged', attempts: 2 });
  });

  it('waits 5, 10, 20 and 40 minutes after each call, then an hour', async () => {
    const t = setup({ post: { kind: 'unreachable' } });
    t.order(HASH, 3, { endTime: NOW + 10 * 86400 });
    await runGraceSaleRelay(t.deps);
    for (const [i, minutes] of [5, 10, 20, 40, 60, 60, 60].entries()) {
      t.advance(minutes * 60 - 1);
      await runGraceSaleRelay(t.deps);
      expect(t.posts).toHaveLength(i + 1);
      t.advance(1);
      await runGraceSaleRelay(t.deps);
      expect(t.posts).toHaveLength(i + 2);
    }
  });

  it('a budget refusal does not lengthen the wait', async () => {
    const t = setup({ slot: false });
    t.order(HASH, 3, { endTime: NOW + 86400 });
    for (let i = 0; i < 4; i++) {
      await runGraceSaleRelay(t.deps);
      t.advance(5 * 60);
    }
    expect(t.reads).toHaveLength(4);
    expect(t.row()).toMatchObject({ attempts: 0, last_error: 'relay_budget' });
  });

  it('marks a recorded order ended once the indexer ends it, and skips ended or expired orders', async () => {
    const t = setup({ post: { kind: 'unreachable' } });
    t.order(HASH, 3);
    await runGraceSaleRelay(t.deps);
    t.db.prepare(`UPDATE grace_sale_orders SET ended_at = ?, end_reason = 'filled'`).run(NOW);
    t.order(HASH2, 4, { endTime: NOW - 1 });
    t.advance(3600);
    const r = await runGraceSaleRelay(t.deps);
    expect(r).toEqual({ submitted: 0, ended: 1 });
    expect(t.row()).toMatchObject({ status: 'ended' });
    expect(t.row(HASH2)).toBeUndefined();
  });

  it('stops at its per-run bound', async () => {
    const t = setup();
    for (let i = 0; i < 5; i++) t.order(`0x${String(i).repeat(64)}`, 10 + i, { block: i });
    expect((await runGraceSaleRelay(t.deps, 3)).submitted).toBe(3);
    expect((await runGraceSaleRelay(t.deps, 3)).submitted).toBe(2);
  });

  it('rotates orders that keep failing behind the rest, so they cannot starve newer ones (Codex r4)', async () => {
    const t = setup({ read: { kind: 'unreadable' } });
    for (let i = 0; i < 3; i++) t.order(`0x${String(i).repeat(64)}`, 10 + i, { block: i });
    await runGraceSaleRelay(t.deps, 2); // the two oldest fail
    t.advance(300);
    t.reads.length = 0;
    await runGraceSaleRelay(t.deps, 2);
    // The never-tried newest order comes first, then the least recently tried.
    expect(t.reads[0]).toBe(`0x${'2'.repeat(64)}`);
  });
});

describe('graceRelayPosture (#3334)', () => {
  it('states the arming switch and the key exactly as configured', async () => {
    const { graceRelayPosture, handleGraceRelayPosture } = await import('../src/graceSaleRelay');
    expect(graceRelayPosture({})).toEqual({ retryPassArmed: false, relayKey: false, servedChainIds: [1, 8453, 42161, 10, 56, 137] });
    expect(graceRelayPosture({ GRACE_SALE_RELAY_ENABLED: 'yes', ONEINCH_API_KEY: 'k' }).retryPassArmed).toBe(false);
    expect(graceRelayPosture({ GRACE_SALE_RELAY_ENABLED: 'true', ONEINCH_API_KEY: 'k' })).toMatchObject({ retryPassArmed: true, relayKey: true });
    const res = handleGraceRelayPosture({ ONEINCH_API_KEY: 'secret' }, 'https://app.example');
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://app.example');
    expect(await res.text()).not.toContain('secret');
  });
});

describe('revertErrorName (#3334 Codex r2)', () => {
  it('names only a decoded custom error; a plain failure is not an end', async () => {
    const { revertErrorName } = await import('../src/graceSaleRelay');
    const { ContractFunctionExecutionError, ContractFunctionRevertedError, encodeErrorResult } = await import('viem');
    const abi = [{ type: 'error', name: 'IntentNoCommit', inputs: [{ name: 'loanId', type: 'uint256' }] }] as const;
    const data = encodeErrorResult({ abi, errorName: 'IntentNoCommit', args: [7n] });
    const inner = new ContractFunctionRevertedError({ abi, data, functionName: 'getIntentCommit' });
    const wrapped = new ContractFunctionExecutionError(inner, { abi, functionName: 'getIntentCommit', contractAddress: '0x0000000000000000000000000000000000000001' });
    expect(revertErrorName(wrapped)).toBe('IntentNoCommit');
    expect(revertErrorName(new Error('execution reverted'))).toBeNull();
    const other = new ContractFunctionRevertedError({ abi, functionName: 'getGraceSale', message: 'PriceReadOutOfGas' });
    expect(revertErrorName(other)).toBeNull();
  });
});

describe('graceRelayPassAt (#3334 Codex r5)', () => {
  it('owns one minute in five, apart from the main tick and the owner alert passes', async () => {
    const { graceRelayPassAt, ownerAlertPassAt } = await import('../src/tickCadence');
    const at = (m: number) => Date.UTC(2026, 11, 15, 10, m);
    expect([0, 1, 2, 3, 4, 5, 6].map((m) => graceRelayPassAt(at(m)))).toEqual([false, true, false, false, false, false, true]);
    expect(ownerAlertPassAt(at(1))).toBeNull();
    expect(graceRelayPassAt(undefined)).toBe(false);
  });
});
