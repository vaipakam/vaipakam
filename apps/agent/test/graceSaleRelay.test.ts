/**
 * #3334 — handing grace-period sale orders to the order relay. The records
 * run on Node's SQLite with the real migration; the chain and the relay are
 * stubs. What matters: an order is sent only once the chain confirms it
 * live, never again after the relay acknowledged it or it ended, and every
 * attempt leaves a status the app can show (no row = unknown).
 */
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';
import { decodeFunctionData, encodeErrorResult, encodeFunctionResult, getAddress, type Abi, type Hex } from 'viem';
import { GraceSaleQuoteFacetABI, LoanFacetABI, SwapToRepayIntentFacetABI, VaipakamNFTFacetABI } from '@vaipakam/contracts/abis';
import type { GraceStandingBlock } from '@vaipakam/lib/graceRelay';
import {
  graceRelayBlocks,
  graceRelayPosture,
  handleGraceRelayPosture,
  handOffGraceOrder,
  RELAY_CALLS_MS,
  RELAY_READ_MS,
  postToRelay,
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

/** One order's own submission: which order a post carries can be told from it. */
const submissionOf = (orderHash: Hex): GraceSubmission => ({ ...SUBMISSION, orderHash });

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

function setup(opts: { read?: ChainRead; post?: PostOutcome; slot?: boolean; blocks?: GraceStandingBlock[] } = {}) {
  const { d1, db } = sqliteD1();
  let now = NOW;
  const posts: GraceSubmission[] = [];
  const reads: string[] = [];
  // Unset, every order reads as live and answers its own submission.
  const state = { read: opts.read, post: opts.post ?? ({ kind: 'acknowledged' } as PostOutcome), slot: opts.slot ?? true };
  const deps: RelayDeps = {
    db: d1,
    now: () => now,
    blocks: () => opts.blocks ?? [],
    read: async (_c, _l, h) => (reads.push(h), state.read ?? { kind: 'live', submission: submissionOf(h) }),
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

  it('reads and spends nothing where something standing stops the network', async () => {
    const a = setup({ blocks: ['network_not_served'] });
    expect(await relayGraceOrder(a.deps, req)).toMatchObject({ status: 'failed', lastError: 'network_not_served' });
    expect(a.reads).toHaveLength(0);
    const b = setup({ blocks: ['relay_key_missing', 'limiter_missing'] });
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

describe('one submission at a time', () => {
  it('sends an order once when two submissions meet, and the other reports the record', async () => {
    const t = setup();
    let release: () => void = () => {};
    const held = new Promise<void>((r) => (release = r));
    let slots = 0;
    t.deps.takeSlot = async () => (slots++, true);
    t.deps.post = async (_c, s) => (t.posts.push(s), await held, { kind: 'acknowledged' });
    const first = relayGraceOrder(t.deps, req);
    await new Promise((r) => setTimeout(r, 0));
    expect(await relayGraceOrder(t.deps, req)).toEqual({ status: 'sent', lastError: null, sent: false });
    // A stop by the second one leaves the first one's record alone.
    t.state.read = { kind: 'unreadable' };
    expect(await relayGraceOrder(t.deps, req)).toEqual({ status: 'sent', lastError: null, sent: false });
    release();
    expect(await first).toMatchObject({ status: 'acknowledged', sent: true });
    expect(t.posts).toHaveLength(1);
    expect(slots).toBe(1);
    expect(t.row()).toMatchObject({ status: 'acknowledged', attempts: 1 });
  });

  it('takes over an order whose submission never finished, and only its owner records how it went', async () => {
    const t = setup();
    let release: (o: PostOutcome) => void = () => {};
    t.deps.post = async (_c, s) => (t.posts.push(s), new Promise<PostOutcome>((r) => (release = r)));
    const lost = relayGraceOrder(t.deps, req);
    await new Promise((r) => setTimeout(r, 0));
    const finishLost = release;
    t.advance(60);
    const second = relayGraceOrder(t.deps, req);
    await new Promise((r) => setTimeout(r, 0));
    expect(t.posts).toHaveLength(2);
    finishLost({ kind: 'refused', status: 400 });
    expect(await lost).toMatchObject({ status: 'sent', lastError: null });
    release({ kind: 'acknowledged' });
    expect(await second).toMatchObject({ status: 'acknowledged' });
    expect(t.row()).toMatchObject({ attempts: 2, last_error: null });
  });

  it('owns the order for its whole call, however long the slot took', async () => {
    const t = setup();
    let release: (o: PostOutcome) => void = () => {};
    t.deps.takeSlot = async () => (t.advance(55), true);
    t.deps.post = async (_c, s) => (t.posts.push(s), new Promise<PostOutcome>((r) => (release = r)));
    const first = relayGraceOrder(t.deps, req);
    await new Promise((r) => setTimeout(r, 0));
    t.advance(RELAY_CALLS_MS / 1000);
    expect(await relayGraceOrder(t.deps, req)).toMatchObject({ status: 'sent', sent: false });
    expect(t.posts).toHaveLength(1);
    release({ kind: 'refused', status: 400 });
    expect(await first).toMatchObject({ status: 'failed', lastError: 'relay_refused_400', sent: true });
    expect(t.row()).toMatchObject({ attempts: 1 });
  });

  it('makes no call once another submission owns the order', async () => {
    const t = setup();
    let slots = 0;
    t.deps.takeSlot = async () => {
      if (++slots === 1) {
        t.advance(60);
        await relayGraceOrder(t.deps, req);
      }
      return true;
    };
    expect(await relayGraceOrder(t.deps, req)).toMatchObject({ status: 'acknowledged', sent: false });
    expect(t.posts).toHaveLength(1);
    expect(t.row()).toMatchObject({ attempts: 1 });
  });
});

describe('readGraceOrderAt', () => {
  const DIAMOND = '0x00000000000000000000000000000000000000d1' as const;
  const abi = [
    ...(GraceSaleQuoteFacetABI as Abi),
    ...(SwapToRepayIntentFacetABI as Abi),
    ...(LoanFacetABI as Abi),
    ...(VaipakamNFTFacetABI as Abi),
  ] as Abi;
  const ZERO = `0x${'0'.repeat(40)}` as const;
  /** The result ABI's zero value, with `over` in it. */
  const zero = (t: { type: string; components?: readonly { name?: string; type: string }[] }): unknown =>
    t.type.endsWith('[]') ? [] : t.type === 'tuple'
      ? Object.fromEntries((t.components ?? []).map((c) => [c.name, zero(c)]))
      : t.type === 'address' ? ZERO : t.type === 'bool' ? false : t.type === 'string' ? ''
        : t.type === 'bytes' ? '0x' : t.type.startsWith('bytes') ? `0x${'0'.repeat(2 * Number(t.type.slice(5)))}`
          : Number(t.type.replace(/\D/g, '')) <= 48 ? 0 : 0n;
  const result = (fn: string, over: unknown) => {
    const f = abi.find((x) => x.type === 'function' && x.name === fn) as { outputs: { type: string }[] };
    const v = typeof over === 'object' ? { ...(zero(f.outputs[0]!) as object), ...over } : over;
    return encodeFunctionResult({ abi, functionName: fn, result: v } as never);
  };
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
  /** A chain that answers the one aggregate from `over`: a value, or a revert
   *  given as return data. */
  const chain = (over: Record<string, unknown> = {}, down?: 'aggregate3' | 'getLoanDetails') => {
    const reads: unknown[] = [];
    const asked: unknown[] = [];
    const answers: Record<string, unknown> = {
      getGraceSale: { live: true, orderHash: HASH, endTime: 1n << 40n },
      getIntentCommit: commit,
      getLoanDetails: { borrowerTokenId: 11n },
      isPositionRouteDead: false,
      ...over,
    };
    const client = {
      getBlockNumber: async (o: { cacheTime?: number }) => (expect(o).toEqual({ cacheTime: 0 }), 77n),
      readContract: async (r: { functionName: string; blockNumber?: bigint; args: [{ callData: Hex }[]] }) => {
        reads.push([r.functionName, r.blockNumber]);
        if (r.functionName === down) throw new Error('header not found');
        if (r.functionName === 'getLoanDetails') return { borrowerTokenId: 11n };
        return r.args[0].map(({ callData }) => {
          const { functionName, args } = decodeFunctionData({ abi, data: callData });
          asked.push([functionName, args]);
          const a = answers[functionName];
          return a instanceof Refused
            ? { success: false, returnData: a.data }
            : { success: true, returnData: result(functionName, a) };
        });
      },
    };
    return { client: client as never, reads, asked };
  };
  class Refused {
    constructor(readonly data: Hex) {}
  }
  const refused = (errorName: string, args: unknown[]) =>
    new Refused(encodeErrorResult({ abi: SwapToRepayIntentFacetABI as Abi, errorName, args } as never));
  const read = (t: { client: never }, h: Hex = HASH) => readGraceOrderAt(t.client, DIAMOND, CHAIN, 3n, h);

  it('has the order, its contents and its position answered by one call at one block', async () => {
    const t = chain();
    // The chain's addresses come back checksummed.
    const { maker, receiver, makerAsset, takerAsset } = SUBMISSION.data;
    const data = {
      ...SUBMISSION.data,
      maker: getAddress(maker),
      receiver: getAddress(receiver),
      makerAsset: getAddress(makerAsset),
      takerAsset: getAddress(takerAsset),
    };
    expect(await read(t)).toEqual({ kind: 'live', submission: { ...SUBMISSION, data } });
    expect(t.reads).toEqual([['getLoanDetails', 77n], ['aggregate3', 77n]]);
    expect(t.asked).toEqual([
      ['getGraceSale', [3n]],
      ['getIntentCommit', [3n]],
      ['getLoanDetails', [3n]],
      ['isPositionRouteDead', [11n, 4]],
    ]);
  });

  it('is not live for another order, a commit taken down, or a position that moved', async () => {
    expect(await read(chain(), HASH2)).toEqual({ kind: 'notLive' });
    expect(await read(chain({ getIntentCommit: refused('IntentNoCommit', [3n]) }))).toEqual({ kind: 'notLive' });
    expect(await read(chain({ isPositionRouteDead: true }))).toEqual({ kind: 'notLive' });
  });

  it('is unreadable when the node or any answer fails, or the position changed under the read', async () => {
    const bare = new Refused('0x');
    for (const t of [
      chain({}, 'aggregate3'),
      chain({}, 'getLoanDetails'),
      chain({ getGraceSale: bare }),
      chain({ getIntentCommit: bare }),
      chain({ isPositionRouteDead: bare }),
      chain({ getLoanDetails: { borrowerTokenId: 12n } }),
    ]) {
      expect(await read(t)).toEqual({ kind: 'unreadable' });
    }
  });
});

describe('postToRelay', () => {
  const answer = async (res: () => Promise<Response>) => {
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(((_u: unknown, init: RequestInit) => {
      expect(init.signal).toBeInstanceOf(AbortSignal);
      return res();
    }) as never);
    try {
      return await postToRelay({ ONEINCH_API_KEY: 'k' } as never, CHAIN, SUBMISSION, new AbortController().signal);
    } finally {
      spy.mockRestore();
    }
  };
  it('tells an acceptance, a refusal and no answer apart', async () => {
    const http = (status: number) => async () => new Response(null, { status });
    expect(await answer(http(201))).toEqual({ kind: 'acknowledged' });
    expect(await answer(http(409))).toEqual({ kind: 'acknowledged' });
    expect(await answer(http(400))).toEqual({ kind: 'refused', status: 400 });
    expect(await answer(http(429))).toEqual({ kind: 'refused', status: 429 });
    expect(await answer(http(502))).toEqual({ kind: 'unreachable' });
    expect(await answer(() => Promise.reject(new Error('timed out')))).toEqual({ kind: 'unreachable' });
  });
});

describe('the hand-off deadline', () => {
  /** `AbortSignal.timeout` by its length, ended by hand. */
  const clocks = () => {
    const made = new Map<number, AbortController>();
    const spy = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const c = new AbortController();
      made.set(ms, c);
      return c.signal;
    });
    return { made, restore: () => spy.mockRestore() };
  };
  const ended = (signal: AbortSignal) =>
    new Promise<void>((resolve) => (signal.aborted ? resolve() : signal.addEventListener('abort', () => resolve())));
  const armed = { GRACE_SALE_RELAY_ENABLED: 'true' } as never;
  const req = { chainId: CHAIN, loanId: 3n, orderHash: HASH } as const;

  it('leaves the keeper time to hear the answer, and the relay time after the read', () => {
    expect(RELAY_CALLS_MS).toBeLessThanOrEqual(8_000);
    expect(RELAY_READ_MS).toBeLessThan(RELAY_CALLS_MS);
  });

  it('answers sent, with no answer from the relay, when time runs out after the handover', async () => {
    const t = setup();
    const c = clocks();
    try {
      const post = vi.fn(async (_c: number, _s: GraceSubmission, signal: AbortSignal): Promise<PostOutcome> => (await ended(signal), { kind: 'unreachable' }));
      const answer = handOffGraceOrder(armed, req, { ...t.deps, post });
      await vi.waitFor(() => expect(post).toHaveBeenCalled());
      c.made.get(RELAY_CALLS_MS)!.abort();
      expect(await answer).toEqual({ status: 'sent', lastError: 'relay_unreachable', willRetry: true });
    } finally {
      c.restore();
    }
  });

  it('says failed, not sent, when the slot took all the time and the relay was never called', async () => {
    const t = setup();
    const c = clocks();
    try {
      const takeSlot = async () => (c.made.get(RELAY_CALLS_MS)!.abort(), true);
      expect(await handOffGraceOrder(armed, req, { ...t.deps, takeSlot })).toEqual({ status: 'failed', lastError: 'time_ran_out', willRetry: true });
      expect(t.posts).toEqual([]);
      expect(t.row()).toMatchObject({ attempts: 0 });
    } finally {
      c.restore();
    }
  });

  it('ends a read at its own share or at the deadline, and sends nothing', async () => {
    for (const ms of [RELAY_READ_MS, RELAY_CALLS_MS]) {
      const t = setup();
      const c = clocks();
      try {
        const answer = handOffGraceOrder(armed, req, {
          ...t.deps,
          read: async (_c, _l, _h, signal) => (await ended(signal), { kind: 'unreadable' }),
        });
        await vi.waitFor(() => expect(c.made.size).toBe(2));
        c.made.get(ms)!.abort();
        expect(await answer).toEqual({ status: 'failed', lastError: 'chain_unreadable', willRetry: true });
        expect(t.posts).toEqual([]);
      } finally {
        c.restore();
      }
    }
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
    expect(t.posts.map((p) => p.orderHash)).toEqual([HASH, HASH2]);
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

  it('starts no order after its time is up, and leaves the rest for the next run', async () => {
    const t = setup();
    for (let i = 0; i < 3; i++) t.order(`0x${String(i).repeat(64)}`, 10 + i, { block: i });
    const read = t.deps.read;
    t.deps.read = async (...a) => (t.advance(70), read(...a));
    expect((await runGraceSaleRelay(t.deps)).submitted).toBe(2);
    expect((await runGraceSaleRelay(t.deps)).submitted).toBe(1);
    expect(t.posts.map((p) => p.orderHash)).toEqual([0, 1, 2].map((i) => `0x${String(i).repeat(64)}`));
  });

  it('stops at its per-run bound', async () => {
    const t = setup();
    for (let i = 0; i < 5; i++) t.order(`0x${String(i).repeat(64)}`, 10 + i, { block: i });
    expect((await runGraceSaleRelay(t.deps, 3)).submitted).toBe(3);
    expect((await runGraceSaleRelay(t.deps, 3)).submitted).toBe(2);
    expect(t.posts.map((p) => p.orderHash)).toEqual([0, 1, 2, 3, 4].map((i) => `0x${String(i).repeat(64)}`));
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

describe('what stops a network, and what is promised (#3334)', () => {
  const env = (over: object = {}) =>
    ({
      GRACE_SALE_RELAY_ENABLED: 'true',
      ONEINCH_API_KEY: 'secret',
      ONEINCH_UPSTREAM_RATELIMIT: { limit: async () => ({ success: true }) },
      RPC_BASE: 'https://rpc.example/key',
      ...over,
    }) as never;

  it('names every standing reason of a served network, and one for the rest', () => {
    expect(graceRelayBlocks(env(), 84532)).toEqual(['network_not_served']);
    const all = graceRelayBlocks({} as never, CHAIN);
    expect(all).toEqual(expect.arrayContaining(['rpc_missing', 'relay_key_missing', 'limiter_missing']));
    // Only what the build itself lacks may remain once this service is set up.
    expect(graceRelayBlocks(env(), CHAIN)).toEqual(all.filter((b) => b === 'deployment_missing'));
  });

  it('states the switch exactly as configured and each served network, with no secret', async () => {
    expect(graceRelayPosture(env({ GRACE_SALE_RELAY_ENABLED: 'yes' })).retryPassArmed).toBe(false);
    const p = graceRelayPosture(env());
    expect(p.retryPassArmed).toBe(true);
    expect(p.chains.map((c) => c.chainId)).toEqual([1, 8453, 42161, 10, 56, 137]);
    // One code for any part of the set-up that is missing.
    for (const over of [{ RPC_BASE: undefined }, { ONEINCH_API_KEY: undefined }, { ONEINCH_UPSTREAM_RATELIMIT: undefined }]) {
      expect(graceRelayPosture(env(over)).chains.find((c) => c.chainId === CHAIN)).toEqual({ chainId: CHAIN, block: 'not_set_up_here' });
    }
    const res = handleGraceRelayPosture(env(), 'https://app.example');
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://app.example');
    const body = await res.text();
    expect(body).not.toContain('secret');
    expect(body).not.toContain('rpc.example');
  });

  it('promises a retry on a handoff only when one will come', async () => {
    const failing = setup({ post: { kind: 'refused', status: 429 } });
    expect(await handOffGraceOrder(env(), req, failing.deps)).toEqual({ status: 'failed', lastError: 'relay_refused_429', willRetry: true });
    const off = setup({ post: { kind: 'unreachable' } });
    expect(await handOffGraceOrder(env({ GRACE_SALE_RELAY_ENABLED: undefined }), req, off.deps)).toEqual({
      status: 'sent', lastError: 'relay_unreachable', willRetry: false,
    });
    const blocked = setup({ blocks: ['limiter_missing'] });
    expect(await handOffGraceOrder(env(), req, blocked.deps)).toEqual({ status: 'failed', lastError: 'limiter_missing', willRetry: false });
    expect(await handOffGraceOrder(env(), req, setup().deps)).toEqual({ status: 'acknowledged', lastError: null, willRetry: false });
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
