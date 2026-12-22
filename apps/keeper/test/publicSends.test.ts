/**
 * #4921 — the send rules over two providers: the same signed bytes move on
 * when a provider does not answer, a nonce this process signed is never
 * reused because of a switch, and "not found" from another provider proves
 * nothing about a send.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWalletClient, keccak256, parseTransaction, toHex, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { armHeldFence } from './helpers/epochFence';
import { FAULT_REST_MS, parseProviderList, resetProviderHealth, sendTransport } from '../src/providers';
import { broadcastPublic, FLOOR_TTL_MS, nextPublicNonce, reofferPublic, resetPublicSends } from '../src/publicSends';
import { sendInSubmissionSlot } from '../src/keeperSend';
import { heldUnminedNonces, resetSubmissionQueues } from '../src/submissionQueue';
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
    s.asked.push({ at, method: body.method });
    const a = reply(at, body.method, body.params ?? []);
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, ...(a.error ? { error: a.error } : { result: a.result ?? null }) }), {
      status: a.status ?? 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as unknown as typeof fetch;
  return Object.assign(s, { fetchFn });
}

const list = (served = 2) => parseProviderList(CHAIN, 'https://one.invalid https://two.invalid', served)!;
const walletOver = (s: ReturnType<typeof providers>, served = 2) =>
  createWalletClient({ account, transport: sendTransport(list(served), { fetchFn: s.fetchFn, retryCount: 0 }) });
const sign = (nonce: number, value = 0n) => account.signTransaction({ type: 'eip1559', chainId: CHAIN, nonce, to: TO, value, ...FEES });
const free = async () => {};

/** One send through the queue. */
const queued = (wallet: ReturnType<typeof walletOver>, value = 0n) =>
  sendInSubmissionSlot(wallet, CHAIN, FAR, TO, toHex(value));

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
    await queued(wallet, 3n);
    // B is given both earlier sends first, as the same bytes, then nonce 2.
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

  it('forgets a send whose nonce is mined', async () => {
    const s = providers();
    const wallet = walletOver(s);
    await queued(wallet, 1n);
    s.mined = 1;
    clock += FAULT_REST_MS;
    const at = { client: wallet, chainId: CHAIN, address: account.address, guard: free };
    // Each provider counts it, so it is offered to nobody.
    expect(await reofferPublic({ ...at, pending: 1 })).toEqual([]);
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
