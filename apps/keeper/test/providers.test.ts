/**
 * #4921 — the one builder of the keeper's chain clients: the list, what
 * counts as a provider's fault, how a session holds and leaves a provider,
 * and how a decision is pinned.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWalletClient } from 'viem';
import {
  AUTH_REST_MS,
  FAULT_REST_MS,
  HEAD_MEMORY_MS,
  ProviderFault,
  SERVED_PROVIDER_LIMIT,
  headToleranceBlocks,
  parseProviderList,
  providerChainProblems,
  readClient,
  readSession,
  recordedHead,
  resetProviderHealth,
  sendTransport,
  setProviderAlertSink,
  staleHeadSeconds,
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

/** A fetch serving both providers; `answer` decides each request. */
function net(answer: (c: Call) => Answer) {
  const calls: Call[] = [];
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const raw = init?.body ?? (input instanceof Request ? await input.text() : '');
    const body = JSON.parse(String(raw)) as { id: number; method: string; params?: unknown[] };
    const c: Call = { at: url.includes('one') ? 'A' : 'B', method: body.method, params: body.params ?? [] };
    calls.push(c);
    const a = answer(c);
    if (a.throws) throw a.throws;
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, ...(a.error ? { error: a.error } : { result: a.result ?? null }) }), {
      status: a.status ?? 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as unknown as typeof fetch;
  return { calls, options: { fetchFn, retryCount: 0 } };
}

const two = () => parseProviderList(CHAIN, `${A} ${B}`, 2)!;
const hex = (n: number) => `0x${n.toString(16)}`;
const T0 = 1_800_000_000_000;
let clock = T0;
const now = () => clock;
let alerts: string[] = [];

beforeEach(() => {
  resetProviderHealth();
  clock = T0;
  vi.spyOn(Date, 'now').mockImplementation(() => clock);
  alerts = [];
  setProviderAlertSink((_c, _p, line) => void alerts.push(line));
});
afterEach(() => vi.restoreAllMocks());

describe('the provider list', () => {
  it('reads entries split by whitespace or commas, in order, and an empty setting as none', () => {
    expect(parseProviderList(CHAIN, undefined)).toBeNull();
    expect(parseProviderList(CHAIN, ' , \n')).toBeNull();
    expect(parseProviderList(CHAIN, A)).toMatchObject({ chainId: CHAIN, configured: 1, served: 1 });
    expect(parseProviderList(CHAIN, `${A},\n ${B}`, 2)).toMatchObject({ configured: 2, served: 2 });
  });

  it('serves only the first provider at this stage: a second one is counted and never asked', async () => {
    expect(SERVED_PROVIDER_LIMIT).toBe(1);
    const list = parseProviderList(CHAIN, `${A} ${B}`)!;
    expect(list).toMatchObject({ configured: 2, served: 1 });
    const n = net(() => ({ status: 503 }));
    const c = readClient(list, n.options);
    for (let i = 0; i < 3; i++) await expect(c.getBlockNumber({ cacheTime: 0 })).rejects.toThrow();
    expect(new Set(n.calls.map((x) => x.at))).toEqual(new Set(['A']));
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

  it.each([401, 403])('HTTP %i rests the provider longer and alerts once, by position only', async (status) => {
    const n = net((c) => (c.at === 'A' ? { status } : { result: hex(1) }));
    const list = two();
    await Promise.allSettled([1, 2].map(() => readSession(list, n.options, now).client.getBalance({ address: ADDR })));
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toContain('provider 1 refused');
    expect(alerts[0]).not.toMatch(/SECRETKEY|invalid/);
    clock += AUTH_REST_MS - 1;
    await readSession(list, n.options, now).client.getBalance({ address: ADDR });
    expect(n.calls.at(-1)!.at).toBe('B');
  });

  it('reports refused credentials again while refusals go on, however often they come', async () => {
    const list = parseProviderList(CHAIN, A)!;
    const n = net(() => ({ status: 401 }));
    for (let minute = 0; minute <= 30; minute += 1) {
      await readSession(list, n.options, now).client.getBalance({ address: ADDR }).catch(() => {});
      clock += 60_000;
    }
    expect(alerts).toHaveLength(3);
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
    const n = net((c) => ({ result: c.at === 'A' ? hex(CHAIN) : hex(1) }));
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
