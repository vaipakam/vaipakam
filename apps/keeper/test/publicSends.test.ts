/**
 * #4921 — the send rules over two providers: the same signed bytes move on
 * when a provider does not answer, a nonce this process signed is never
 * reused because of a switch, and "not found" from another provider proves
 * nothing about a send.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWalletClient, keccak256, parseAbi, parseTransaction, toHex, type Hex, type PublicClient } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { armHeldFence } from './helpers/epochFence';
import { FAULT_REST_MS, openAttempt, parseProviderList, readClient, resetProviderHealth, sendSessionOf, sendTransport } from '../src/providers';
import { broadcastPublic, FLOOR_TTL_MS, nextPublicNonce, noteLateBaseline, reofferPublic } from '../src/publicSends';
import { ALREADY_KNOWN, EarlierSendHandedOver, isDefinitiveRejection } from '../src/sendErrors';
import { SubrequestBudgetExhausted } from '../src/subrequestBudget';
import { keeperTxPending, sendInSubmissionSlot } from '../src/keeperSend';
import { heldUnminedNonces, queuedWallet, resetSubmissionQueues } from '../src/submissionQueue';
import { StepSender } from '../src/stepSender';
import type { KeeperContext } from '../src/keeper';
import { safetyRelayerChain } from '../host/safetyRelayerChain';

const CHAIN = 84532;
const TO = `0x${'22'.repeat(20)}` as const;
const account = privateKeyToAccount(`0x${'11'.repeat(32)}`);
const FEES = { gas: 21_000n, maxFeePerGas: 2n, maxPriorityFeePerGas: 1n } as const;
const FAR = Number.MAX_SAFE_INTEGER;
const T0 = 1_800_000_000_000;
let clock = T0;

type At = 'A' | 'B';
type Reply = { result?: unknown; error?: { code: number; message: string }; status?: number } | null;

/**
 * Two providers of one network. Each takes what it is sent into its own pool
 * and counts pending from that alone. `down` makes one unanswering; `lose`
 * takes the next broadcast and loses the answer; `say` answers first.
 */
function providers() {
  const pool = { A: new Map<number, Hex>(), B: new Map<number, Hex>() };
  const s = {
    pool,
    mined: 0,
    finalized: 0,
    down: new Set<At>(),
    lose: new Set<At>(),
    /** The nonce provider B refuses to take. */
    refuse: null as number | null,
    say: (_at: At, _method: string, _params: unknown[]): Reply => null,
    sends: [] as { at: At; nonce: number; raw: Hex }[],
    asked: [] as { at: At; method: string }[],
  };
  const pending = (at: At) => {
    let n = s.mined;
    while (pool[at].has(n)) n += 1;
    return n;
  };
  const reply = (at: At, method: string, params: unknown[]): NonNullable<Reply> => {
    const said = s.say(at, method, params);
    if (said) return said;
    if (s.down.has(at)) return { status: 503 };
    if (method === 'eth_getTransactionCount') {
      const tag = params[1];
      return { result: `0x${(tag === 'pending' ? pending(at) : tag === 'finalized' ? s.finalized : s.mined).toString(16)}` };
    }
    if (method === 'eth_sendRawTransaction') {
      const raw = params[0] as Hex;
      const nonce = parseTransaction(raw).nonce ?? 0;
      if (at === 'B' && nonce === s.refuse) return { error: { code: -32000, message: 'transaction underpriced' } };
      s.sends.push({ at, nonce, raw });
      if (pool[at].get(nonce) === raw) return { error: { code: -32000, message: 'already known' } };
      pool[at].set(nonce, raw);
      if (s.lose.delete(at)) return { status: 504 };
      return { result: keccak256(raw) };
    }
    if (method === 'eth_estimateGas') return { result: '0x5208' };
    if (method === 'eth_chainId') return { result: `0x${CHAIN.toString(16)}` };
    if (method === 'eth_getBlockByNumber') return { result: { number: '0x1', baseFeePerGas: '0x1', transactions: [], timestamp: `0x${Math.floor(clock / 1000).toString(16)}` } };
    if (method === 'eth_maxPriorityFeePerGas') return { result: '0x1' };
    return { result: null };
  };
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const raw = init?.body ?? (input instanceof Request ? await input.text() : '');
    const body = JSON.parse(String(raw)) as { id: number; method: string; params?: unknown[] };
    const at: At = url.includes('one') ? 'A' : 'B';
    // The one network check of each provider is not part of a send.
    if (body.method !== 'eth_chainId') s.asked.push({ at, method: body.method });
    const a = reply(at, body.method, body.params ?? []);
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, ...(a.error ? { error: a.error } : { result: a.result ?? null }) }), {
      status: a.status ?? 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as unknown as typeof fetch;
  return Object.assign(s, { fetchFn });
}

const list = (served = 2) => parseProviderList(CHAIN, served === 1 ? 'https://one.invalid' : 'https://one.invalid https://two.invalid')!;
const walletOver = (s: ReturnType<typeof providers>, served = 2) =>
  createWalletClient({ account, transport: sendTransport(list(served), { fetchFn: s.fetchFn, retryCount: 0 }) });
const sign = (nonce: number, value = 0n) => account.signTransaction({ type: 'eip1559', chainId: CHAIN, nonce, to: TO, value, ...FEES });
const free = async () => {};

/** One send through the queue. */
const queued = (wallet: ReturnType<typeof walletOver>, value = 0n) =>
  sendInSubmissionSlot(wallet, CHAIN, FAR, TO, toHex(value));

const STEP_ABI = parseAbi(['function step() returns (uint256)']);
/** A context over the two providers, made as the keeper makes one. */
function contextOver(s: ReturnType<typeof providers>): KeeperContext {
  const options = { fetchFn: s.fetchFn, retryCount: 0 };
  const over = (client: PublicClient): KeeperContext => {
    const wallet = createWalletClient({ account, transport: sendTransport(list(), options, client) });
    noteLateBaseline(client, CHAIN, account.address);
    return { wallet: queuedWallet(wallet, CHAIN, FAR), client, diamond: TO, chainId: CHAIN, notAfterMs: FAR, over } as KeeperContext;
  };
  return over(readClient(list(), options));
}
/** An attempt's wallet, its check made now. */
const attemptOver = (s: ReturnType<typeof providers>) => {
  const ctx = contextOver(s);
  return ctx.over!(openAttempt(ctx.client)!.client).wallet as ReturnType<typeof walletOver>;
};

beforeEach(() => {
  resetProviderHealth();
  resetSubmissionQueues();
  clock = T0;
  vi.spyOn(Date, 'now').mockImplementation(() => clock);
  armHeldFence();
});
afterEach(() => vi.restoreAllMocks());

describe('a public broadcast', () => {
  it('goes to one provider when it answers', async () => {
    const s = providers();
    const raw = await sign(0);
    expect(await broadcastPublic({ client: walletOver(s), chainId: CHAIN, address: account.address, serialized: raw, guard: free })).toBe(keccak256(raw));
    expect(s.sends.map((x) => x.at)).toEqual(['A']);
  });

  it('hands the same bytes to the next provider when one does not answer', async () => {
    const s = providers();
    s.lose.add('A');
    const raw = await sign(0);
    expect(await broadcastPublic({ client: walletOver(s), chainId: CHAIN, address: account.address, serialized: raw, guard: free })).toBe(keccak256(raw));
    expect(s.sends).toEqual([{ at: 'A', nonce: 0, raw }, { at: 'B', nonce: 0, raw }]);
  });

  it('counts "already known" from the next provider as the send it is', async () => {
    const s = providers();
    const raw = await sign(0);
    s.lose.add('A');
    s.pool.B.set(0, raw);
    expect(await broadcastPublic({ client: walletOver(s), chainId: CHAIN, address: account.address, serialized: raw, guard: free })).toBe(keccak256(raw));
  });

  it('stops at an answer that refuses the transaction', async () => {
    const s = providers();
    s.say = (_at, m) => (m === 'eth_sendRawTransaction' ? { error: { code: -32000, message: 'insufficient funds for gas' } } : null);
    await expect(broadcastPublic({ client: walletOver(s), chainId: CHAIN, address: account.address, serialized: await sign(0), guard: free })).rejects.toThrow(/insufficient funds/);
    expect(s.asked.map((x) => x.at)).toEqual(['A']);
  });

  it('keeps the possibly relayed outcome when the next provider refuses', async () => {
    const s = providers();
    const wallet = walletOver(s);
    s.lose.add('A');
    s.say = (at, m) => (at === 'B' && m === 'eth_sendRawTransaction' ? { error: { code: -32000, message: 'insufficient funds for gas' } } : null);
    expect(await queued(wallet)).toMatchObject({ kind: 'unconfirmed', tx: keccak256(s.sends[0]!.raw) });
    // The nonce stays taken: the next send does not replace the first.
    s.say = () => null;
    await queued(wallet, 1n);
    expect(s.sends.at(-1)!.nonce).toBe(1);
  });

  it('asks the guard before a second provider, and its refusal keeps the first outcome', async () => {
    const s = providers();
    s.lose.add('A');
    const guard = vi.fn(async () => {
      throw new Error('lease lapsed');
    });
    await expect(broadcastPublic({ client: walletOver(s), chainId: CHAIN, address: account.address, serialized: await sign(0), guard })).rejects.toThrow(/504/);
    expect(guard).toHaveBeenCalledTimes(1);
    expect(s.sends.map((x) => x.at)).toEqual(['A']);
  });

  it('is one request with one provider served', async () => {
    const s = providers();
    s.lose.add('A');
    await expect(broadcastPublic({ client: walletOver(s, 1), chainId: CHAIN, address: account.address, serialized: await sign(0), guard: free })).rejects.toThrow();
    expect(s.asked.map((x) => x.at)).toEqual(['A']);
  });
});

describe('a nonce after a switch', () => {
  it('stays above every send the new provider has not seen, however old', async () => {
    const s = providers();
    const wallet = walletOver(s);
    await queued(wallet, 1n);
    await queued(wallet, 2n);
    // Well past the floor's own window, provider A stops answering.
    clock += FLOOR_TTL_MS * 5;
    s.down.add('A');
    await expect(queued(wallet, 3n)).rejects.toThrow();
    // B is given both earlier sends, as the same bytes, and nothing is signed
    // behind them in that slot.
    await expect(queued(wallet, 3n)).rejects.toBeInstanceOf(EarlierSendHandedOver);
    expect(s.sends).toHaveLength(4);
    await queued(wallet, 3n);
    const [first, second] = s.sends;
    expect(s.sends.slice(2)).toEqual([
      { ...first, at: 'B' },
      { ...second, at: 'B' },
      expect.objectContaining({ at: 'B', nonce: 2 }),
    ]);
  });

  it('offers a send to a provider once', async () => {
    const s = providers();
    const wallet = walletOver(s);
    await queued(wallet, 1n);
    s.down.add('A');
    await expect(queued(wallet, 2n)).rejects.toThrow();
    await queued(wallet, 2n);
    await queued(wallet, 3n);
    expect(s.sends.filter((x) => x.at === 'B').map((x) => x.nonce)).toEqual([0, 1, 2]);
  });

  it('is not reused when the new provider refuses the earlier send', async () => {
    const s = providers();
    const wallet = walletOver(s);
    await queued(wallet, 1n);
    clock += FLOOR_TTL_MS * 5;
    s.down.add('A');
    await expect(queued(wallet, 2n)).rejects.toThrow();
    s.refuse = 0;
    await expect(queued(wallet, 2n)).rejects.toBeInstanceOf(EarlierSendHandedOver);
    await queued(wallet, 2n);
    expect(s.sends.at(-1)).toMatchObject({ at: 'B', nonce: 1 });
  });

  it('is not chosen while an earlier send cannot be offered', async () => {
    const s = providers();
    const wallet = walletOver(s);
    await queued(wallet, 1n);
    s.down.add('A');
    await expect(queued(wallet, 2n)).rejects.toThrow();
    s.say = (at, m) => (at === 'B' && m === 'eth_sendRawTransaction' ? { status: 503 } : null);
    await expect(queued(wallet, 2n)).rejects.toThrow();
    expect(s.sends.map((x) => x.at)).toEqual(['A']);
  });

  it('is given up once the provider that had the send shows none for the window', async () => {
    const s = providers();
    const wallet = walletOver(s, 1);
    await queued(wallet, 1n);
    s.pool.A.clear();
    clock += FLOOR_TTL_MS - 1;
    await queued(wallet, 2n);
    expect(s.sends.at(-1)!.nonce).toBe(1);
    s.pool.A.clear();
    clock += FLOOR_TTL_MS;
    await queued(wallet, 3n);
    expect(s.sends.at(-1)!.nonce).toBe(0);
  });

  it('waits for an earlier send no provider answered for, with one provider served', async () => {
    const s = providers();
    const wallet = walletOver(s, 1);
    s.say = (_at, m) => (m === 'eth_sendRawTransaction' ? { status: 503 } : null);
    expect(await queued(wallet, 1n)).toMatchObject({ kind: 'unconfirmed' });
    expect(s.sends).toHaveLength(0);
    s.say = () => null;
    await queued(wallet, 2n);
    // The same nonce-0 bytes go again before nonce 1 is signed.
    expect(s.sends.map((x) => [x.at, x.nonce])).toEqual([['A', 0], ['A', 1]]);
  });

  it('defers every send decided before a late handover, and the next run sees it held', async () => {
    const s = providers();
    const wallet = walletOver(s);
    await queued(wallet, 7n);
    clock += FLOOR_TTL_MS;
    s.down.add('A');
    await expect(queued(wallet, 7n)).rejects.toThrow();
    const client = { getTransactionCount: async () => 0 } as never;
    // Provider B shows nothing and the window has ended: the pass decides again.
    expect(await keeperTxPending(client, account.address, CHAIN)).toBeNull();
    const [one, two] = await Promise.allSettled([queued(wallet, 7n), queued(wallet, 8n)]);
    for (const r of [one, two]) expect(r).toMatchObject({ status: 'rejected', reason: expect.any(EarlierSendHandedOver) });
    expect(s.sends.map((x) => [x.at, x.nonce])).toEqual([['A', 0], ['B', 0]]);
    expect(await keeperTxPending(client, account.address, CHAIN)).toMatch(/keeper-tx-pending \(1/);
  });

  it('defers a send whose own check was made before a late handover, though it is queued after', async () => {
    const s = providers();
    const wallet = walletOver(s);
    await queued(wallet, 7n);
    clock += FLOOR_TTL_MS;
    s.down.add('A');
    await expect(queued(wallet, 7n)).rejects.toThrow();
    // This attempt's check runs now, and finds nothing of the keeper's own.
    const mine = attemptOver(s);
    await expect(queued(wallet, 8n)).rejects.toBeInstanceOf(EarlierSendHandedOver);
    await expect(queued(mine, 7n)).rejects.toBeInstanceOf(EarlierSendHandedOver);
    expect(s.sends.map((x) => [x.at, x.nonce])).toEqual([['A', 0], ['B', 0]]);
  });

  it('defers every step of a run that looked for its own sends before a late handover', async () => {
    const s = providers();
    const wallet = walletOver(s);
    await queued(wallet, 7n);
    clock += FLOOR_TTL_MS;
    s.down.add('A');
    await expect(queued(wallet, 7n)).rejects.toThrow();
    s.say = (_at, method) => (method === 'eth_call' ? { result: `0x${'0'.repeat(63)}1` } : null);
    const ctx = contextOver(s);
    const run = new StepSender(
      { pass: 'test', abi: STEP_ABI, maxSends: 4, receiptTimeoutMs: 1000, races: new Set(), pausedRefusal: 'EnforcedPause', describe: String, spends: 'the gas' },
      { chainId: CHAIN, context: () => ctx, sendDeadline: FAR },
    );
    expect(await run.call('one', '1', 'step', [], 0n, () => false)).toBe('idle');
    await expect(queued(wallet, 8n)).rejects.toBeInstanceOf(EarlierSendHandedOver);
    // The run looked before the handover, so its next step is not judged on what it saw.
    expect(await run.call('two', '2', 'step', [], 0n)).toBe('skipped');
    expect(run.stopped).toBe(true);
    expect(s.sends.map((x) => [x.at, x.nonce])).toEqual([['A', 0], ['B', 0]]);
  });

  it('defers a waiting send after a late handover before any read of its own can fail', async () => {
    const s = providers();
    const wallet = walletOver(s);
    await queued(wallet, 1n);
    clock += FLOOR_TTL_MS;
    s.down.add('A');
    await expect(queued(wallet, 2n)).rejects.toThrow();
    // The first of the two hands nonce 0 over; every pending count after that faults.
    s.say = (_at, method, params) => (method === 'eth_getTransactionCount' && params[1] === 'pending' && s.pool.B.has(0) ? { status: 503 } : null);
    const [one, two] = await Promise.allSettled([queued(wallet, 2n), queued(wallet, 3n)]);
    for (const r of [one, two]) expect(r).toMatchObject({ status: 'rejected', reason: expect.any(EarlierSendHandedOver) });
  });

  it('defers when a later earlier send faults after a late handover', async () => {
    const s = providers();
    const wallet = walletOver(s);
    await queued(wallet, 1n);
    await queued(wallet, 2n);
    clock += FLOOR_TTL_MS;
    s.down.add('A');
    await expect(queued(wallet, 3n)).rejects.toThrow();
    s.say = (at, m, p) => (at === 'B' && m === 'eth_sendRawTransaction' && parseTransaction(p[0] as Hex).nonce === 1 ? { status: 503 } : null);
    await expect(queued(wallet, 3n)).rejects.toBeInstanceOf(EarlierSendHandedOver);
    expect(s.sends.map((x) => [x.at, x.nonce])).toEqual([['A', 0], ['A', 1], ['B', 0]]);
  });

  it('keeps a handed-over send held when the rest of its batch faults', async () => {
    const s = providers();
    const wallet = walletOver(s);
    await queued(wallet, 1n);
    await queued(wallet, 2n);
    clock += FLOOR_TTL_MS;
    s.down.add('A');
    await expect(queued(wallet, 3n)).rejects.toThrow();
    // Provider B refuses nonce 0, then does not answer for nonce 1.
    s.refuse = 0;
    s.say = (at, m, p) => (at === 'B' && m === 'eth_sendRawTransaction' && parseTransaction(p[0] as Hex).nonce === 1 ? { status: 503 } : null);
    await expect(queued(wallet, 3n)).rejects.toBeInstanceOf(EarlierSendHandedOver);
    s.say = () => null;
    // Within the window: provider A is asked first again, and is still down.
    resetProviderHealth();
    await expect(queued(wallet, 3n)).rejects.toThrow();
    // Nonce 1's window restarted when provider B may have taken it.
    await queued(wallet, 3n);
    expect(s.sends.filter((x) => x.at === 'B').map((x) => x.nonce)).toEqual([1, 2]);
  });

  it('keeps a send held when a provider may have taken it and its answer was lost', async () => {
    const s = providers();
    const wallet = walletOver(s);
    await queued(wallet, 1n);
    s.pool.A.clear();
    clock += FLOOR_TTL_MS;
    s.down.add('A');
    await expect(queued(wallet, 2n)).rejects.toThrow();
    // Provider B takes nonce 0 and its answer is lost.
    s.lose.add('B');
    await expect(queued(wallet, 2n)).rejects.toBeInstanceOf(EarlierSendHandedOver);
    // Provider A answered for nonce 0 long ago and counts nothing now.
    s.down.clear();
    resetProviderHealth();
    await queued(walletOver(s), 2n);
    expect(s.sends.map((x) => [x.at, x.nonce])).toEqual([['A', 0], ['B', 0], ['A', 1]]);
  });

  it('offers a send again when the budget refused the request', async () => {
    const s = providers();
    await queued(walletOver(s), 1n);
    s.down.add('A');
    await expect(queued(walletOver(s), 2n)).rejects.toThrow();
    let spent = true;
    const budgeted = ((...a: Parameters<typeof fetch>) => (spent ? Promise.reject(new SubrequestBudgetExhausted(1)) : s.fetchFn(...a))) as typeof fetch;
    // Provider A rests, so this client asks provider B, which has not had it.
    const client = createWalletClient({ account, transport: sendTransport(list(), { fetchFn: budgeted, retryCount: 0 }) });
    const at = { client, chainId: CHAIN, address: account.address, pending: 0, guard: free };
    await expect(reofferPublic(at)).rejects.toThrow();
    spent = false;
    await reofferPublic(at);
    expect(s.sends.map((x) => x.at)).toEqual(['A', 'B']);
  });

  it('forgets a send whose nonce is mined', async () => {
    const s = providers();
    const wallet = walletOver(s);
    await queued(wallet, 1n);
    s.mined = 1;
    clock += FAULT_REST_MS;
    const at = { client: wallet, chainId: CHAIN, address: account.address, guard: free };
    // Each provider counts it, so it is offered to nobody.
    await reofferPublic({ ...at, pending: 1 });
    expect(s.sends).toHaveLength(1);
    // Kept until enough gather, then dropped by the mined count.
    s.mined = 40;
    for (let n = 1; n < 40; n++) {
      await broadcastPublic({ ...at, serialized: await sign(n) });
    }
    await reofferPublic({ ...at, pending: 40 });
    clock -= FAULT_REST_MS;
    expect(await nextPublicNonce({ ...at, pending: 0 })).toBe(0);
  });

  it('counts the send as held for its action until its window ends', async () => {
    const s = providers();
    await queued(walletOver(s), 1n);
    const held = () => heldUnminedNonces(CHAIN, account.address, 0, () => clock);
    expect(await held()).toBe(1);
    clock += FLOOR_TTL_MS;
    expect(await held()).toBe(0);
  });
});

describe('holds on a provider', () => {
  it('leave none in force once all are released, in any order', async () => {
    const s = providers();
    const wallet = walletOver(s);
    const session = sendSessionOf(wallet);
    const first = session.hold();
    const second = session.hold();
    first.release();
    second.release();
    s.down.add('A');
    await expect(wallet.request({ method: 'eth_estimateGas', params: [{}] } as never)).rejects.toThrow();
    // A hold still in force would refuse this as spent.
    expect(await wallet.request({ method: 'eth_estimateGas', params: [{}] } as never)).toBe('0x5208');
    expect(s.asked.at(-1)!.at).toBe('B');
  });
});

describe('the "already known" answer', () => {
  it('is whole words, so an unknown transaction type is a refusal', () => {
    const said = (message: string) => Object.assign(new Error(message), { code: -32000 });
    expect(ALREADY_KNOWN.test('already known')).toBe(true);
    expect(ALREADY_KNOWN.test('known transaction: 0xab')).toBe(true);
    expect(isDefinitiveRejection(said('known transaction: 0xab'))).toBe(false);
    expect(ALREADY_KNOWN.test('unknown transaction type')).toBe(false);
    expect(isDefinitiveRejection(said('unknown transaction type'))).toBe(true);
  });
});

describe('the fee relayer', () => {
  const calls = { calldata: () => '0x' as Hex, nonceUsed: async () => false };
  const chain = (s: ReturnType<typeof providers>, holdLease = async () => true) => {
    vi.stubGlobal('fetch', s.fetchFn);
    return safetyRelayerChain({ chainId: CHAIN, providers: list(), diamond: TO, privateKey: `0x${'11'.repeat(32)}`, calls, holdLease });
  };
  afterEach(() => vi.unstubAllGlobals());

  it('signs past a send the new provider has not seen', async () => {
    const s = providers();
    const first = chain(s);
    const one = await first.sign({} as never, 21_000n, 2n);
    await first.broadcast(one.raw);
    s.down.add('A');
    // A new run builds a new chain; the memory is the process's.
    const second = chain(s);
    await expect(second.sign({} as never, 21_000n, 2n)).rejects.toThrow();
    expect((await second.sign({} as never, 21_000n, 2n)).nonce).toBe(1);
    expect(s.sends.map((x) => [x.at, x.nonce])).toEqual([['A', 0], ['B', 0]]);
  });

  it('gives an unanswered send to the same provider again before the next one', async () => {
    const s = providers();
    vi.stubGlobal('fetch', s.fetchFn);
    const c = safetyRelayerChain({ chainId: CHAIN, providers: list(1), diamond: TO, privateKey: `0x${'11'.repeat(32)}`, calls, holdLease: async () => true });
    s.say = (_at, m) => (m === 'eth_sendRawTransaction' ? { status: 503 } : null);
    const one = await c.sign({} as never, 21_000n, 2n);
    await expect(c.broadcast(one.raw)).rejects.toThrow();
    s.say = () => null;
    const two = await c.sign({} as never, 21_000n, 2n);
    expect(two.nonce).toBe(1);
    await c.broadcast(two.raw);
    expect(s.sends.map((x) => x.raw)).toEqual([one.raw, two.raw]);
  });

  it('never reads "no receipt" beside a finalized nonce from another provider', async () => {
    const s = providers();
    const c = chain(s);
    s.finalized = 1;
    const hash = `0x${'ab'.repeat(32)}` as Hex;
    expect(await c.finalizedNonce()).toBe(1);
    expect(await c.receipt(hash)).toBe('pending');
    s.down.add('A');
    await expect(c.receipt(hash)).rejects.toThrow();
    await expect(c.receipt(hash)).rejects.toThrow(/proves nothing/);
    expect(await c.finalizedNonce()).toBe(1);
    expect(await c.receipt(hash)).toBe('pending');
  });

  it('sends nothing to a second provider without its lease', async () => {
    const s = providers();
    const c = chain(s, async () => false);
    const { raw } = await c.sign({} as never, 21_000n, 2n);
    s.lose.add('A');
    await expect(c.broadcast(raw)).rejects.toThrow();
    expect(s.sends.map((x) => x.at)).toEqual(['A']);
  });
});
