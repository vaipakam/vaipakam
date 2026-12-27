/**
 * #4921 — the one builder of the keeper's chain clients: the list, what
 * counts as a provider's fault, how a session holds and leaves a provider,
 * and how a decision is pinned.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWalletClient, type PublicClient } from 'viem';
import {
  AUTH_REST_MS,
  FAULT_REST_MS,
  HEAD_MEMORY_MS,
  ProviderFault,
  OUTAGE_QUIET_MS,
  canConfirm,
  confirmRead,
  headToleranceBlocks,
  networkHealth,
  parseProviderList,
  providerChainProblems,
  readClient,
  readSession,
  recordedHead,
  resetProviderHealth,
  sendTransport,
  staleHeadSeconds,
  testConfirmPair,
  unusableEntries,
} from '../src/providers';
import { isDefinitiveRejection } from '../src/submissionQueue';
import { SubrequestBudgetExhausted } from '../src/subrequestBudget';
import { providerSettings, problemsIn } from '../scripts/check-provider-builder.mjs';

const CHAIN = 84532;
const A = 'https://one.invalid/SECRETKEY1';
const B = 'https://two.invalid/SECRETKEY2';
const ADDR = '0x00000000000000000000000000000000000000d1';

type Answer = { result?: unknown; error?: { code: number; message: string }; status?: number; throws?: unknown };
type Call = { at: 'A' | 'B'; method: string; params: unknown[] };

/** A fetch serving both providers; `answer` decides each request. What each
 *  one says to the network check is `identity`'s, counted apart in `checks`. */
function net(answer: (c: Call) => Answer, identity: (at: Call['at']) => Answer = () => ({ result: `0x${CHAIN.toString(16)}` })) {
  const calls: Call[] = [];
  const checks: Call['at'][] = [];
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const raw = init?.body ?? (input instanceof Request ? await input.text() : '');
    const body = JSON.parse(String(raw)) as { id: number; method: string; params?: unknown[] };
    const c: Call = { at: url.includes('one') ? 'A' : 'B', method: body.method, params: body.params ?? [] };
    const check = c.method === 'eth_chainId';
    if (check) checks.push(c.at);
    else calls.push(c);
    const a = check ? identity(c.at) : answer(c);
    if (a.throws) throw a.throws;
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, ...(a.error ? { error: a.error } : { result: a.result ?? null }) }), {
      status: a.status ?? 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as unknown as typeof fetch;
  return { calls, checks, options: { fetchFn, retryCount: 0 } };
}

const two = () => parseProviderList(CHAIN, `${A} ${B}`)!;
const hex = (n: number) => `0x${n.toString(16)}`;
const T0 = 1_800_000_000_000;
let clock = T0;
const now = () => clock;

beforeEach(() => {
  resetProviderHealth();
  clock = T0;
  vi.spyOn(Date, 'now').mockImplementation(() => clock);
});
afterEach(() => vi.restoreAllMocks());

describe('the provider list', () => {
  it('reads entries split by whitespace or commas, in order, and an empty setting as none', () => {
    expect(parseProviderList(CHAIN, undefined)).toBeNull();
    expect(parseProviderList(CHAIN, ' , \n')).toBeNull();
    expect(parseProviderList(CHAIN, A)).toMatchObject({ chainId: CHAIN, served: 1 });
    expect(parseProviderList(CHAIN, `${A},\n ${B}`)).toMatchObject({ served: 2 });
  });

  it('counts a URL named twice as one provider', () => {
    expect(parseProviderList(CHAIN, `${A} ${B} ${A}`)).toMatchObject({ served: 2 });
  });

  it('never shows a URL through the list, its JSON or a client', () => {
    const list = two();
    const client = readClient(list);
    const shown = [String(list), JSON.stringify(list), JSON.stringify(Object.entries(list)), JSON.stringify(client.transport)].join('\n');
    expect(shown).not.toMatch(/SECRETKEY|invalid/);
  });
});

describe('a session', () => {
  it('stays on its provider while it answers', async () => {
    const n = net(() => ({ result: hex(5) }));
    const c = readSession(two(), n.options, now).client;
    await c.getBalance({ address: ADDR });
    await c.getBalance({ address: ADDR });
    expect(n.calls.map((x) => x.at)).toEqual(['A', 'A']);
  });

  it.each([
    ['HTTP 429', { status: 429 }],
    ['HTTP 503', { status: 503 }],
    ['a refused connection', { throws: new TypeError('fetch failed') }],
    ['JSON-RPC limit exceeded', { error: { code: -32005, message: 'limit' } }],
    ['a JSON-RPC 429', { error: { code: 429, message: 'slow down' } }],
  ] as [string, Answer][])('%s fails that read, is not repeated elsewhere, and moves the next read on', async (_n, bad) => {
    const n = net((c) => (c.at === 'A' ? bad : { result: hex(7) }));
    const c = readSession(two(), n.options, now).client;
    await expect(c.getBalance({ address: ADDR })).rejects.toThrow();
    expect(n.calls.map((x) => x.at)).toEqual(['A']);
    expect(await c.getBalance({ address: ADDR })).toBe(7n);
    expect(n.calls.map((x) => x.at)).toEqual(['A', 'B']);
  });

  it.each([
    ['a revert', { error: { code: 3, message: 'execution reverted' } }],
    ['another JSON-RPC error', { error: { code: -32000, message: 'nonce too low' } }],
    ['HTTP 400', { status: 400 }],
  ] as [string, Answer][])('%s is an answer: the session does not move', async (_n, bad) => {
    const n = net(() => bad);
    const c = readSession(two(), n.options, now).client;
    for (let i = 0; i < 2; i++) await expect(c.call({ to: ADDR, data: '0x' })).rejects.toThrow();
    expect(n.calls.map((x) => x.at)).toEqual(['A', 'A']);
  });

  it('a request the keeper\'s own budget refused is not the provider\'s fault', async () => {
    const n = net(() => ({ throws: new SubrequestBudgetExhausted('spent') }));
    const c = readSession(two(), n.options, now).client;
    for (let i = 0; i < 2; i++) await expect(c.getBalance({ address: ADDR })).rejects.toThrow();
    expect(n.calls.map((x) => x.at)).toEqual(['A', 'A']);
  });

  it('a rested provider is tried first again once its rest ends', async () => {
    let up = false;
    const n = net((c) => (c.at === 'A' && !up ? { status: 503 } : { result: hex(1) }));
    const list = two();
    await expect(readSession(list, n.options, now).client.getBalance({ address: ADDR })).rejects.toThrow();
    up = true;
    clock += FAULT_REST_MS - 1;
    await readSession(list, n.options, now).client.getBalance({ address: ADDR });
    clock += 1;
    await readSession(list, n.options, now).client.getBalance({ address: ADDR });
    expect(n.calls.map((x) => x.at)).toEqual(['A', 'B', 'A']);
  });

  it.each([401, 403])('HTTP %i rests the provider longer', async (status) => {
    const n = net((c) => (c.at === 'A' ? { status } : { result: hex(1) }));
    const list = two();
    await Promise.allSettled([1, 2].map(() => readSession(list, n.options, now).client.getBalance({ address: ADDR })));
    clock += AUTH_REST_MS - 1;
    await readSession(list, n.options, now).client.getBalance({ address: ADDR });
    expect(n.calls.at(-1)!.at).toBe('B');
    expect(networkHealth()[0]!.providers[0]!.outage).toMatchObject({ kind: 'auth' });
  });

  it('with every provider resting, tries one rather than refusing the read', async () => {
    const n = net(() => ({ status: 503 }));
    const c = readSession(two(), n.options, now).client;
    for (let i = 0; i < 3; i++) {
      await expect(c.getBalance({ address: ADDR })).rejects.toThrow();
      clock += 10;
    }
    expect(n.calls.map((x) => x.at)).toEqual(['A', 'B', 'A']);
  });
});

describe('the head', () => {
  const tol = Number(headToleranceBlocks(CHAIN));

  it('a provider far behind the recent head is left; a short lag is served', async () => {
    let head = 10_000;
    const n = net(() => ({ result: hex(head) }));
    const list = two();
    const c = readSession(list, n.options, now).client;
    expect(await c.getBlockNumber({ cacheTime: 0 })).toBe(10_000n);
    head -= tol;
    expect(await c.getBlockNumber({ cacheTime: 0 })).toBe(BigInt(head));
    expect(recordedHead(CHAIN)).toBe(10_000n);
    head -= 1;
    const err = await c.getBlockNumber({ cacheTime: 0 }).catch((e: unknown) => e);
    let f: unknown = err;
    while (f instanceof Error && !(f instanceof ProviderFault)) f = f.cause;
    expect(f).toMatchObject({ kind: 'lagging', position: 1 });
    head = 10_001;
    await c.getBlockNumber({ cacheTime: 0 });
    expect(n.calls.map((x) => x.at)).toEqual(['A', 'A', 'A', 'B']);
  });

  it('a network with one served provider reads a lagging head as it always has', async () => {
    let head = 10_000;
    const n = net(() => ({ result: hex(head) }));
    const c = readClient(parseProviderList(CHAIN, A)!, n.options);
    await c.getBlockNumber({ cacheTime: 0 });
    head = 100;
    expect(await c.getBlockNumber({ cacheTime: 0 })).toBe(100n);
  });

  it('forgets the recorded head after a while', async () => {
    const n = net(() => ({ result: hex(500) }));
    await readClient(two(), n.options).getBlockNumber({ cacheTime: 0 });
    clock += HEAD_MEMORY_MS + 1;
    expect(recordedHead(CHAIN, clock)).toBeNull();
  });
});

describe('logs', () => {
  const range = { fromBlock: 100n, toBlock: 200n };

  it('are asked of the provider that gave the head, with no further head read', async () => {
    const n = net((c) => ({ result: c.method === 'eth_getLogs' ? [] : hex(200) }));
    const c = readSession(two(), n.options, now).client;
    await c.getBlockNumber({ cacheTime: 0 });
    await c.getLogs(range);
    expect(n.calls.map((x) => `${x.at}:${x.method}`)).toEqual(['A:eth_blockNumber', 'A:eth_getLogs']);
  });

  it('are refused, never read as none, when the next provider has not reached the range', async () => {
    const n = net((c) => {
      if (c.method === 'eth_blockNumber') return { result: hex(c.at === 'A' ? 200 : 199) };
      return c.at === 'A' ? { status: 503 } : { result: [] };
    });
    const c = readSession(two(), n.options, now).client;
    await c.getBlockNumber({ cacheTime: 0 });
    await expect(c.getLogs(range)).rejects.toThrow();
    await expect(c.getLogs(range)).rejects.toThrow(/1 blocks behind the logs asked for/);
    expect(n.calls.filter((x) => x.at === 'B').map((x) => x.method)).toEqual(['eth_blockNumber']);
  });

  it('come from the next provider once it has reached the range', async () => {
    const n = net((c) => (c.method === 'eth_blockNumber' ? { result: hex(200) } : c.at === 'A' ? { status: 503 } : { result: [] }));
    const c = readSession(two(), n.options, now).client;
    await expect(c.getLogs(range)).rejects.toThrow();
    expect(await c.getLogs(range)).toEqual([]);
    expect(n.calls.at(-1)).toMatchObject({ at: 'B', method: 'eth_getLogs' });
  });

  it('cost a network with one provider no extra read', async () => {
    const n = net(() => ({ result: [] }));
    await readClient(parseProviderList(CHAIN, A)!, n.options).getLogs(range);
    expect(n.calls.map((x) => x.method)).toEqual(['eth_getLogs']);
  });
});

describe('the network check', () => {
  const block = (n: number) => ({ number: hex(n), timestamp: hex(Math.floor(clock / 1000)), transactions: [] });
  const wrong = (at: Call['at']): Answer => ({ result: hex(at === 'B' ? 1 : CHAIN) });
  const outage = (i: number) => networkHealth()[0]!.providers[i]!.outage;

  it('is made once per provider, also for reads made together', async () => {
    const n = net(() => ({ result: hex(5) }));
    const list = two();
    const c = readSession(list, n.options, now).client;
    await Promise.all([c.getBalance({ address: ADDR }), c.getBalance({ address: ADDR })]);
    await readSession(list, n.options, now).client.getBalance({ address: ADDR });
    expect(n.checks).toEqual(['A']);
  });

  it('is made again after a fault of that provider', async () => {
    let down = false;
    const { checks, options } = net(() => (down ? { status: 503 } : { result: '0x1' }));
    const one = parseProviderList(CHAIN, A)!;
    const read = () => readClient(one, options).getBalance({ address: ADDR });
    await read();
    await read();
    expect(checks).toEqual(['A']);
    down = true;
    await expect(read()).rejects.toThrow();
    down = false;
    clock += 61_000;
    await read();
    expect(checks).toEqual(['A', 'A']);
  });

  it('keeps a provider of another network from serving, and its head from counting', async () => {
    let down = true;
    const n = net(
      (c) => (c.at === 'B' ? { result: c.method === 'eth_blockNumber' ? hex(9_000_000) : block(9_000_000) } : down ? { status: 503 } : { result: c.method === 'eth_blockNumber' ? hex(100) : block(100) }),
      wrong,
    );
    const list = two();
    const head = () => readSession(list, n.options, now).client.getBlockNumber({ cacheTime: 0 });
    await expect(head()).rejects.toThrow();
    await expect(head()).rejects.toThrow(/provider 2 serves another network \(chain 1\)/);
    expect(n.calls.map((c) => c.at)).toEqual(['A']);
    expect(recordedHead(CHAIN, now())).toBeNull();
    expect(outage(1)).toMatchObject({ kind: 'network' });
    down = false;
    clock += FAULT_REST_MS;
    // The right provider is not behind anything, and takes over again.
    expect(await head()).toBe(100n);
    expect(await readSession(list, n.options, now).decision().getBlockNumber({ cacheTime: 0 })).toBe(100n);
    expect(n.calls.every((c) => c.at === 'A')).toBe(true);
  });

  it('hands no signed transaction to a provider of another network', async () => {
    const n = net(() => ({ result: '0x' }), () => ({ result: hex(1) }));
    const wallet = createWalletClient({ transport: sendTransport(two(), n.options) });
    await expect(wallet.sendRawTransaction({ serializedTransaction: '0x01' })).rejects.toThrow();
    expect(n.calls).toEqual([]);
  });

  it.each([
    ['an error', { error: { code: -32601, message: 'no such method' } }],
    ['no chain id', { result: null }],
    ['text', { result: 'SECRETKEY' }],
  ] as [string, Answer][])('answered with %s, counts as a fault that passes', async (_n, said) => {
    let bad = true;
    const n = net(() => ({ result: hex(1) }), () => (bad ? said : { result: hex(CHAIN) }));
    const list = parseProviderList(CHAIN, A)!;
    const read = () => readSession(list, n.options, now).client.getBalance({ address: ADDR });
    await expect(read()).rejects.toThrow(/provider 1 gave no chain id/);
    expect(n.calls).toEqual([]);
    expect(outage(0)).toMatchObject({ kind: 'fault', why: 'gave no chain id' });
    bad = false;
    expect(await read()).toBe(1n);
  });

  it('the keeper\'s own budget refusing it is not the provider\'s fault', async () => {
    const n = net(() => ({ result: hex(1) }), () => ({ throws: new SubrequestBudgetExhausted('spent') }));
    const list = two();
    await expect(readSession(list, n.options, now).client.getBalance({ address: ADDR })).rejects.toThrow();
    expect(networkHealth()).toEqual([]);
    expect(n.checks).toEqual(['A']);
  });

  it('an entry that is no URL is never asked, named by position, and never confirms', async () => {
    const list = parseProviderList(CHAIN, `one.invalid/SECRETKEY1 ${B}`)!;
    expect(unusableEntries(list)).toEqual([1]);
    expect(canConfirm(list)).toBe(false);
    const n = net(() => ({ result: hex(1) }));
    const read = () => readSession(list, n.options, now).client.getBalance({ address: ADDR });
    const err = await read().catch((e: Error) => e);
    expect(String(err)).toMatch(/provider 1 is not an http\(s\) URL/);
    expect(JSON.stringify(networkHealth()) + String(err)).not.toMatch(/SECRETKEY|invalid/);
    expect(await read()).toBe(1n);
    expect(n.calls.map((c) => c.at)).toEqual(['B']);
    expect(canConfirm(parseProviderList(CHAIN, `one.invalid/SECRETKEY1 ${A} ${B}`)!)).toBe(true);
  });
});

describe('a confirm read', () => {
  const block = (at: number, ageSec = 0) => ({ number: hex(at), timestamp: hex(Math.floor(clock / 1000) - ageSec), transactions: [] });
  const world = (heads = { A: 210, B: 207 }, over: (c: Call) => Answer | undefined = () => undefined) =>
    net((c) => over(c) ?? (c.method === 'eth_getBlockByNumber' ? { result: block(heads[c.at]) } : { result: hex(c.at === 'A' ? 1 : 2) }));
  const ask = (c: PublicClient, blockNumber: bigint) => c.getBalance({ address: ADDR, blockNumber });

  it('asks two providers the same question at the older of their two heads', async () => {
    const n = world();
    expect(await confirmRead(two(), n.options, ask, now)).toEqual({ kind: 'read', block: 207n, answers: [1n, 2n], positions: [1, 2] });
    expect(n.calls.filter((c) => c.method === 'eth_getBalance').map((c) => [c.at, c.params[1]])).toEqual([['A', hex(207)], ['B', hex(207)]]);
  });

  it('is never made up from another provider when one does not answer', async () => {
    const n = world(undefined, (c) => (c.at === 'A' && c.method === 'eth_getBalance' ? { status: 503 } : undefined));
    await expect(confirmRead(two(), n.options, ask, now)).rejects.toThrow();
    expect(n.calls.filter((c) => c.method === 'eth_getBalance').map((c) => c.at).sort()).toEqual(['A', 'B']);
  });

  it('refuses a provider whose head is old', async () => {
    const n = world(undefined, (c) => (c.at === 'B' && c.method === 'eth_getBlockByNumber' ? { result: block(207, staleHeadSeconds(CHAIN) + 60) } : undefined));
    await expect(confirmRead(two(), n.options, ask, now)).rejects.toThrow();
    expect(n.calls.some((c) => c.method === 'eth_getBalance')).toBe(false);
  });

  it('counts two URLs of one company as one provider, and passes over it for a different one', async () => {
    const same = parseProviderList(CHAIN, 'https://a.one.invalid https://b.one.invalid')!;
    expect(canConfirm(same)).toBe(false);
    const n = world();
    expect(await confirmRead(same, n.options, ask, now)).toEqual({ kind: 'one-provider' });
    expect(n.calls).toEqual([]);
    const three = parseProviderList(CHAIN, 'https://a.one.invalid https://b.one.invalid https://two.invalid')!;
    expect(canConfirm(three)).toBe(true);
    expect(await confirmRead(three, n.options, ask, now)).toMatchObject({ positions: [1, 3] });
  });

  it('is tested with a contract known to be there, and what keeps a side from it is that provider\'s fault', async () => {
    const code = (b: Answer) => world(undefined, (c) => (c.method === 'eth_getCode' ? (c.at === 'A' ? { result: '0x60' } : b) : undefined));
    await testConfirmPair(two(), code({ result: '0x60' }).options, ADDR, now);
    expect(networkHealth()[0]!.providers.map((p) => p.outage)).toEqual([null, null]);
    for (const bad of [{ result: '0x' }, { error: { code: -32000, message: 'header not found' } }, { status: 503 }] as Answer[]) {
      resetProviderHealth();
      await expect(testConfirmPair(two(), code(bad).options, ADDR, now)).rejects.toThrow();
      expect(networkHealth()[0]!.providers.map((p) => p.outage?.kind ?? null)).toEqual([null, 'fault']);
    }
  });
});

describe('the health kept for the operator', () => {
  it('names the provider that answered last, and ends an outage only after a quiet while', async () => {
    let down = true;
    const n = net((c) => (c.at === 'A' && down ? { status: 503 } : { result: hex(1) }));
    const list = two();
    const ask = () => readSession(list, n.options, now).client.getBalance({ address: ADDR }).catch(() => {});
    await ask();
    await ask();
    expect(networkHealth()).toMatchObject([{ chainId: CHAIN, serving: 2, of: 2, providers: [{ outage: { kind: 'fault', sinceMs: T0, lastMs: T0 } }, { outage: null }] }]);
    clock += FAULT_REST_MS + 1;
    await ask();
    expect(networkHealth()[0]!.providers[0]!.outage).toMatchObject({ sinceMs: T0, lastMs: clock });
    down = false;
    clock += FAULT_REST_MS + 1;
    await ask();
    expect(networkHealth()[0]).toMatchObject({ serving: 1, providers: [{ outage: { sinceMs: T0 } }, {}] });
    clock += OUTAGE_QUIET_MS;
    await ask();
    expect(networkHealth()[0]!.providers[0]!.outage).toBeNull();
    expect(JSON.stringify(networkHealth())).not.toMatch(/SECRETKEY|invalid/);
  });

  it('takes no word from a request the keeper\'s own budget refused', async () => {
    let said: Answer = { status: 401 };
    let spent = false;
    const n = net(() => (spent ? { throws: new SubrequestBudgetExhausted('spent') } : said));
    const list = parseProviderList(CHAIN, A)!;
    const ask = () => readSession(list, n.options, now).client.getBalance({ address: ADDR }).catch(() => {});
    said = { result: hex(1) };
    await ask();
    said = { status: 401 };
    await ask();
    clock += AUTH_REST_MS + OUTAGE_QUIET_MS;
    spent = true;
    await ask();
    expect(networkHealth()[0]!.providers[0]).toMatchObject({ outage: { kind: 'auth' }, answeredMs: T0 });
    spent = false;
    said = { result: hex(1) };
    await ask();
    expect(networkHealth()[0]!.providers[0]!.outage).toBeNull();
  });
});

describe('a decision', () => {
  const block = (n: number, ageSec = 0) => ({ number: hex(n), timestamp: hex(Math.floor(clock / 1000) - ageSec) });

  it('reads everything at one block, even as the chain moves', async () => {
    let head = 100;
    const n = net((c) => (c.method === 'eth_getBlockByNumber' ? { result: block(head++) } : c.method === 'eth_getLogs' ? { result: [] } : { result: hex(1) }));
    const d = readSession(two(), n.options, now).decision();
    await d.getBalance({ address: ADDR });
    await d.call({ to: ADDR, data: '0x' });
    await d.getLogs({ fromBlock: 1n });
    expect(await d.getBlockNumber({ cacheTime: 0 })).toBe(100n);
    await d.getBalance({ address: ADDR, blockNumber: 40n });
    await d.getTransactionCount({ address: ADDR, blockTag: 'pending' });
    const at = (m: string) => n.calls.filter((c) => c.method === m);
    expect(at('eth_getBlockByNumber')).toHaveLength(1);
    expect(at('eth_getBalance').map((c) => c.params[1])).toEqual([hex(100), hex(40)]);
    expect(at('eth_call')[0].params[1]).toBe(hex(100));
    expect(at('eth_getLogs')[0].params[0]).toMatchObject({ toBlock: hex(100) });
    expect(at('eth_getTransactionCount')[0].params[1]).toBe('pending');
  });

  it('pins a multi-call simulation and leaves a gas estimate to the block it names', async () => {
    const n = net((c) => (c.method === 'eth_getBlockByNumber' ? { result: block(100) } : { result: c.method === 'eth_simulateV1' ? [] : hex(1) }));
    const d = readSession(two(), n.options, now).decision();
    const ask = (method: string, params: unknown[]) => d.request({ method, params } as never);
    await ask('eth_simulateV1', [{ blockStateCalls: [] }]);
    await ask('eth_estimateGas', [{ to: ADDR }]);
    const at = (m: string) => n.calls.find((c) => c.method === m)!.params;
    expect(at('eth_simulateV1')[1]).toBe(hex(100));
    // An estimate is made for the send, at the latest block, never at a pin.
    expect(at('eth_estimateGas')[1]).not.toBe(hex(100));
  });

  it('is spent by a fault: no later read of it reaches any provider, and a new decision uses the next one', async () => {
    const n = net((c) => (c.method === 'eth_getBlockByNumber' ? { result: block(100) } : c.at === 'A' ? { status: 503 } : { result: hex(9) }));
    const s = readSession(two(), n.options, now);
    const d = s.decision();
    await expect(d.getBalance({ address: ADDR })).rejects.toThrow();
    const sent = n.calls.length;
    await expect(d.getBalance({ address: ADDR })).rejects.toThrow('faulted earlier in this decision');
    expect(n.calls).toHaveLength(sent);
    expect(await s.decision().getBalance({ address: ADDR })).toBe(9n);
    expect(n.calls.slice(sent).every((c) => c.at === 'B')).toBe(true);
  });

  it('refuses a stale or lagging head, on a single provider too', async () => {
    const list = parseProviderList(CHAIN, A)!;
    const stale = net(() => ({ result: block(100, staleHeadSeconds(CHAIN) + 1) }));
    await expect(readSession(list, stale.options, now).decision().getBalance({ address: ADDR })).rejects.toThrow('serves a head block');
    resetProviderHealth();
    let head = 10_000;
    const lag = net((c) => (c.method === 'eth_getBlockByNumber' ? { result: block(head) } : { result: hex(1) }));
    await readSession(list, lag.options, now).decision().getBalance({ address: ADDR });
    head = 100;
    await expect(readSession(list, lag.options, now).decision().getBalance({ address: ADDR })).rejects.toThrow('behind the network');
  });
});

describe('sends and readiness', () => {
  it('asks no provider to fill a transaction in, and says the block of its own estimate', async () => {
    const n = net(() => ({ result: hex(21_000) }));
    const w = createWalletClient({ transport: sendTransport(two(), n.options) });
    await expect(w.request({ method: 'eth_fillTransaction', params: [{}] } as never)).rejects.toMatchObject({ code: -32601 });
    await w.request({ method: 'eth_estimateGas', params: [{ to: ADDR }] } as never);
    expect(n.calls.map((c) => [c.method, c.params[1]])).toEqual([['eth_estimateGas', 'latest']]);
  });

  it('a send\'s refusal reaches the caller as the provider gave it, and is not sent again', async () => {
    const n = net(() => ({ error: { code: -32000, message: 'already known' } }));
    const w = createWalletClient({ transport: sendTransport(two(), n.options) });
    await expect(w.sendRawTransaction({ serializedTransaction: '0x02' })).rejects.toThrow('already known');
    expect(n.calls).toHaveLength(1);
  });

  // The builder's default retries, and the one retry some callers ask for.
  for (const retryCount of [undefined, 1]) {
    const label = retryCount ?? 'the default';
    const wallet = (n: ReturnType<typeof net>) =>
      createWalletClient({ transport: sendTransport(two(), { fetchFn: n.options.fetchFn, retryCount }) });
    const outcome = (n: ReturnType<typeof net>) =>
      wallet(n).sendRawTransaction({ serializedTransaction: '0x02' }).then(() => null, (e: unknown) => e);

    it(`a send answered HTTP 503 goes out once and stays possibly relayed (retryCount ${label})`, async () => {
      const n = net(() => ({ status: 503 }));
      expect(isDefinitiveRejection(await outcome(n))).toBe(false);
      expect(n.calls).toHaveLength(1);
    });

    it(`a send whose answer is lost is not repeated into a refusal (retryCount ${label})`, async () => {
      let first = true;
      const n = net(() => {
        if (!first) return { error: { code: -32000, message: 'insufficient funds for gas' } };
        first = false;
        return { throws: new TypeError('fetch failed') };
      });
      expect(isDefinitiveRejection(await outcome(n))).toBe(false);
      expect(n.calls).toHaveLength(1);
    });
  }

  it('checks each served provider\'s chain id, in order', async () => {
    const n = net(() => ({}), (at) => ({ result: at === 'A' ? hex(CHAIN) : hex(1) }));
    expect(await providerChainProblems(two(), CHAIN, n.options.fetchFn)).toEqual([null, 'names chain 1']);
  });
});

describe('check-provider-builder', () => {
  const settings = new Set(['RPC_BASE_SEPOLIA']);
  it('refuses a transport or a provider setting outside the builder', () => {
    expect(problemsIn('src/x.ts', "import { http } from 'viem'; const t = http('u');", settings)).toHaveLength(1);
    expect(problemsIn('src/x.ts', "import { http as h } from 'viem'; const t = h('u');", settings)).toHaveLength(1);
    expect(problemsIn('src/x.ts', "import * as v from 'viem'; const t = v.fallback([]);", settings)).toHaveLength(1);
    expect(problemsIn('src/x.ts', 'const u = env.RPC_BASE_SEPOLIA;', settings)).toHaveLength(1);
    expect(problemsIn('src/x.ts', "const u = env['RPC_BASE_SEPOLIA'];", settings)).toHaveLength(1);
  });
  it('allows the builder, a separate list up to its count, and names that are not viem\'s', () => {
    expect(problemsIn('src/providers.ts', "import { http } from 'viem'; http('u');", settings)).toEqual([]);
    expect(problemsIn('src/submissionQueue.ts', "import { http } from 'viem'; http('u');", settings)).toEqual([]);
    expect(problemsIn('src/submissionQueue.ts', "import { http } from 'viem'; http('u'); http('v');", settings)).toHaveLength(2);
    expect(problemsIn('src/x.ts', "import http from 'node:http'; http.get('u');", settings)).toEqual([]);
  });
  it('takes the settings from env.ts', () => {
    expect([...providerSettings('const a = env.RPC_BASE; const b = env.OTHER;')]).toEqual(['RPC_BASE']);
  });
});
