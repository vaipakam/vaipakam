/**
 * One active-loan list for a round: the passes that start together share one
 * read of the head, the count and the pages, and only the passes named here
 * may use it.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decodeFunctionData, encodeFunctionResult, type Abi, type Hex } from 'viem';
import { MetricsFacetABI } from '@vaipakam/contracts/abis';
import { ROUND_MS, SCAN_WINDOW, emptyLoanWindow, readActiveWindow, resetLoanRounds, sharedActiveWindow, windowFor } from '../src/activeLoanWindow';
import * as graceSale from '../src/graceSale';
import * as prepayAutoList from '../src/prepayAutoList';
import { PastRunDeadline } from '../src/batchRead';
import { IDENTITY_MS, parseProviderList, readClient, resetProviderHealth } from '../src/providers';

const CHAIN = 84532;
const DIAMOND = '0x00000000000000000000000000000000000000d1';
const OTHER = '0x00000000000000000000000000000000000000d2';
const ABI = MetricsFacetABI as Abi;
const NO_CUTOFF = Number.POSITIVE_INFINITY;
const T0 = 1_800_000_000_000;
let clock = T0;

/** A network of `total` loans whose head is one block higher each time it is asked. */
function network(total: number) {
  const asked: string[] = [];
  const state = { head: 100, fail: 0, hang: false, hold: null as Promise<void> | null };
  const fetchFn = (async (_url: string, init: RequestInit) => {
    const { id, method, params } = JSON.parse(String(init.body)) as { id: number; method: string; params: [{ data: Hex }, Hex] };
    const reply = (result: unknown) => Response.json({ jsonrpc: '2.0', id, result });
    if (method === 'eth_chainId') {
      asked.push('chainId');
      return reply(`0x${CHAIN.toString(16)}`);
    }
    if (method === 'eth_getBlockByNumber' || method === 'eth_blockNumber') {
      asked.push('head');
      state.head += 1;
      await state.hold;
      const number = `0x${state.head.toString(16)}`;
      return reply(method === 'eth_blockNumber' ? number : { number, timestamp: `0x${(1_000 + state.head).toString(16)}`, transactions: [] });
    }
    const { functionName, args } = decodeFunctionData({ abi: ABI, data: params[0].data });
    asked.push(`${functionName}@${Number(params[1])}`);
    if (state.hang) return new Promise<Response>(() => {});
    if (state.fail > 0) {
      state.fail -= 1;
      return Response.json({ jsonrpc: '2.0', id, error: { code: 3, message: 'execution reverted' } });
    }
    const [from, limit] = (args ?? []) as [bigint, bigint];
    const result = functionName === 'getActiveLoansCount' ? BigInt(total) : Array.from({ length: Number(limit) }, (_, i) => from + BigInt(i) + 1n);
    return reply(encodeFunctionResult({ abi: ABI, functionName, result } as never));
  }) as unknown as typeof fetch;
  const client = () => readClient(parseProviderList(CHAIN, 'https://one.invalid/k')!, { fetchFn, retryCount: 0 });
  return { asked, state, client };
}

beforeEach(() => {
  resetProviderHealth();
  resetLoanRounds();
  clock = T0;
  vi.spyOn(Date, 'now').mockImplementation(() => clock);
});
afterEach(() => vi.restoreAllMocks());

describe('the shared active-loan list', () => {
  it('is read once for passes that start together, at one block, with that block’s time', async () => {
    const n = network(3);
    const scans = await Promise.all([0, 1, 2].map((visit) => sharedActiveWindow(n.client(), DIAMOND, visit, NO_CUTOFF)));
    for (const s of scans) expect(s).toMatchObject({ ids: [1n, 2n, 3n], blockNumber: 101n, blockTime: 1101n });
    expect(n.asked).toEqual(['chainId', 'head', 'getActiveLoansCount@101', 'getActiveLoansPaginated@101']);
  });

  it('reads each window of a long list once, all at the round’s block', async () => {
    const n = network(SCAN_WINDOW + 10);
    const [a, b, c] = await Promise.all([0, 1, 1].map((visit) => sharedActiveWindow(n.client(), DIAMOND, visit, NO_CUTOFF)));
    expect(a.ids).toHaveLength(SCAN_WINDOW);
    expect(b.ids).toHaveLength(10);
    expect(c.ids).toEqual(b.ids);
    expect(n.asked.filter((q) => q === 'head')).toHaveLength(1);
    // Two pages for the first window, one for the second.
    expect(n.asked.filter((q) => q.startsWith('getActiveLoansPaginated'))).toHaveLength(3);
  });

  it('a wider window goes round a long list in fewer visits, and shares its pages with the narrow ones', async () => {
    const n = network(SCAN_WINDOW * 6);
    const wide = windowFor(300);
    expect(wide).toBe(SCAN_WINDOW * 5);
    const [a, b, narrow] = await Promise.all([
      sharedActiveWindow(n.client(), DIAMOND, 0, NO_CUTOFF, wide),
      sharedActiveWindow(n.client(), DIAMOND, 1, NO_CUTOFF, wide),
      sharedActiveWindow(n.client(), DIAMOND, 1, NO_CUTOFF),
    ]);
    expect(a.window).toMatchObject({ index: 0, count: 2 });
    expect([...a.ids, ...b.ids]).toEqual(Array.from({ length: SCAN_WINDOW * 6 }, (_, i) => BigInt(i) + 1n));
    expect(narrow.ids).toEqual(a.ids.slice(SCAN_WINDOW, SCAN_WINDOW * 2));
    // Twelve pages in all; the narrow window asked for none of its own.
    expect(n.asked.filter((q) => q.startsWith('getActiveLoansPaginated'))).toHaveLength(12);
  });

  it('the grace-period passes get round the list as fast as a window a minute', () => {
    for (const p of [graceSale, prepayAutoList]) expect(p.LOANS_PER_RUN / p.PASS_CADENCE_SEC).toBe(SCAN_WINDOW / 60);
  });

  it('gives each pass its own copy of the ids', async () => {
    const n = network(2);
    const first = await sharedActiveWindow(n.client(), DIAMOND, 0, NO_CUTOFF);
    first.ids.length = 0;
    expect((await sharedActiveWindow(n.client(), DIAMOND, 0, NO_CUTOFF)).ids).toEqual([1n, 2n]);
  });

  it('is read again once the round is over, and never shared between Diamonds', async () => {
    const n = network(1);
    await sharedActiveWindow(n.client(), DIAMOND, 0, NO_CUTOFF);
    clock += ROUND_MS - 1;
    expect((await sharedActiveWindow(n.client(), DIAMOND, 0, NO_CUTOFF)).blockNumber).toBe(101n);
    clock += 1;
    expect((await sharedActiveWindow(n.client(), DIAMOND, 0, NO_CUTOFF)).blockNumber).toBe(102n);
    expect((await sharedActiveWindow(n.client(), OTHER, 0, NO_CUTOFF)).blockNumber).toBe(103n);
  });

  it('a failed read fails the pass that made it; one that shared it asks again', async () => {
    const n = network(1);
    n.state.fail = 1;
    const [opener, sharer] = await Promise.allSettled([0, 0].map((v) => sharedActiveWindow(n.client(), DIAMOND, v, NO_CUTOFF)));
    expect(opener.status).toBe('rejected');
    expect(sharer).toMatchObject({ status: 'fulfilled', value: { ids: [1n], blockNumber: 102n } });
  });

  it('a pass waits for a shared read only to its own cutoff', async () => {
    vi.restoreAllMocks();
    const n = network(1);
    n.state.hang = true;
    void sharedActiveWindow(n.client(), DIAMOND, 0, NO_CUTOFF);
    await expect(sharedActiveWindow(n.client(), DIAMOND, 0, Date.now() + 30)).rejects.toBeInstanceOf(PastRunDeadline);
  });

  it('a pass past its cutoff asks for nothing more; one with time left goes on from what was read', async () => {
    vi.restoreAllMocks();
    const n = network(windowFor(300));
    let answer = () => {};
    n.state.hold = new Promise((done) => (answer = done));
    await expect(sharedActiveWindow(n.client(), DIAMOND, 0, Date.now() + 30, windowFor(300))).rejects.toBeInstanceOf(PastRunDeadline);
    answer();
    await new Promise((done) => setTimeout(done, 20));
    expect(n.asked).toEqual(['chainId', 'head']);
    const next = await sharedActiveWindow(n.client(), DIAMOND, 0, NO_CUTOFF);
    expect(next.ids).toHaveLength(SCAN_WINDOW);
    expect(n.asked.slice(2)).toEqual(['getActiveLoansCount@101', 'getActiveLoansPaginated@101', 'getActiveLoansPaginated@101']);
  });

  it('answers an empty network from the count alone, and says nothing of one with loans', async () => {
    const none = network(0);
    expect(await emptyLoanWindow(none.client(), DIAMOND, 7, NO_CUTOFF)).toEqual({ index: 0, count: 1, total: 0, round: 7 });
    expect(none.asked.some((q) => q.startsWith('getActiveLoansPaginated'))).toBe(false);
    resetLoanRounds();
    expect(await emptyLoanWindow(network(1).client(), DIAMOND, 7, NO_CUTOFF)).toBeNull();
  });
});

describe('the fresh active-loan list', () => {
  it('is read at its own head, whatever the round holds', async () => {
    const n = network(1);
    await sharedActiveWindow(n.client(), DIAMOND, 0, NO_CUTOFF);
    expect((await readActiveWindow(n.client(), DIAMOND, 0, NO_CUTOFF)).blockNumber).toBe(102n);
    expect((await readActiveWindow(n.client(), DIAMOND, 0, NO_CUTOFF)).blockNumber).toBe(103n);
  });

  // A pass that protects a borrower before a liquidation must not start from
  // another pass's read. A new user of the shared list is added here, with a
  // look at what its sends judge again.
  it('only these passes use the shared list; the exit runner reads its own and the liquidator neither', () => {
    const src = fileURLToPath(new URL('../src/', import.meta.url));
    const using = (name: string) =>
      (readdirSync(src, { recursive: true }) as string[])
        .filter((f) => f.endsWith('.ts') && f !== 'activeLoanWindow.ts' && readFileSync(src + f, 'utf8').includes(`${name}(`))
        .sort();
    const shared = ['expiredTeardown.ts', 'fallbackEnd.ts', 'graceDefault.ts', 'graceSale.ts', 'periodicSettle.ts', 'positionUpkeep.ts', 'prepayAutoList.ts', 'prepaySaleSanctions.ts'];
    expect(using('sharedActiveWindow')).toEqual(shared);
    expect(using('emptyLoanWindow')).toEqual(['graceSale.ts', 'prepayAutoList.ts']);
    expect(using('readActiveWindow')).toEqual(['exitRunner.ts']);
  });
});

it('answers the network question from the check itself, and asks the provider again after IDENTITY_MS', async () => {
  const n = network(1);
  const client = n.client();
  expect(await client.getChainId()).toBe(CHAIN);
  expect(await client.getChainId()).toBe(CHAIN);
  expect(n.asked).toEqual(['chainId']);
  clock += IDENTITY_MS;
  expect(await client.getChainId()).toBe(CHAIN);
  expect(n.asked).toEqual(['chainId', 'chainId']);
});
