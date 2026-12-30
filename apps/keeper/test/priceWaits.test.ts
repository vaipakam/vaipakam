/**
 * Loans past grace that wait for a price (#5020): which of a queue wait, by
 * the attempt's own rule, that none of them takes a run's attempt, and that
 * each asset without a reading is reported once and forgotten when it reads.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ContractFunctionExecutionError,
  ContractFunctionRevertedError,
  decodeFunctionData,
  encodeErrorResult,
  encodeFunctionResult,
  multicall3Abi,
  type Abi,
  type Address,
  type Hex,
  type PublicClient,
} from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { hfStanding } from '../src/closeOut';
import { getChainConfigs, type Env } from '../src/env';
import { listOpsAlertKeys } from '../src/db';
import { pickReady, runGraceDefault } from '../src/graceDefault';
import { routeName } from '../src/graceSale';
import { openPriceAlerts, PRICE_WAIT_ABI, PRICE_WAIT_REPEAT_SEC, readPriceWaits, reportPriceWaits } from '../src/priceWaits';
import { rotate } from '../src/rotate';
import { MULTICALL3_ADDRESS } from '../src/multicall3';
import { answerAsks, asksIn, encodeAnswers, withCloseOutReads, type ViewRead } from './helpers/closeOutAnswers';
import { armHeldFence } from './helpers/epochFence';
import { createKeeperD1 } from './helpers/schemas';

const A = (n: number) => `0x${n.toString(16).padStart(40, '0')}` as Address;
const CHAIN = 84532;
const NO_CUTOFF = Number.POSITIVE_INFINITY;
const HEALTHY = 2n * 10n ** 18n;
const ABI = DIAMOND_ABI_VIEM as Abi;

const dataOf = (errorName: string, args: readonly unknown[] = []): Hex => encodeErrorResult({ abi: ABI, errorName, args } as never);

/** A refusal as viem hands it over, decoded with the ABI the read uses. */
function refusal(errorName: string, args: readonly unknown[] = []): Error {
  const functionName = 'requireCloseOutPrices';
  const cause = new ContractFunctionRevertedError({ abi: PRICE_WAIT_ABI, data: dataOf(errorName, args), functionName });
  return new ContractFunctionExecutionError(cause, { abi: PRICE_WAIT_ABI, functionName, args: [1n] });
}

const REC = { recordedAt: 0n, confirmedAt: 0n, countedFor: 0n, waitFor: 0, saleFor: 0, source: A(0), ended: false, halvings: 0 };
const startOf = (data: Hex) => ({ refusal: data, asset: A(0), rec: REC, owed: 0n, slowFrom: 0n, halvings: 0 });
const waitsFor = (id: bigint) => dataOf('LastResortNotOpen', [id]);

describe('pickReady', () => {
  it('passes over every waiting loan', () => {
    expect(pickReady([1n, 2n, 3n, 4n], new Map([[1n, 'x'], [2n, 'x']]), 1)).toEqual({ picked: [3n], deferred: [4n] });
    expect(pickReady([1n], new Map([[1n, 'x']]), 1)).toEqual({ picked: [], deferred: [] });
  });
  it('attempts every loan that can close within as many visits as there are candidates', () => {
    const ids = [1n, 2n, 3n, 4n, 5n, 6n];
    const waiting = new Map([1n, 2n, 4n].map((id) => [id, 'x'] as const));
    const seen = new Set<bigint>();
    for (let round = 0; round < ids.length; round += 1) for (const id of pickReady(rotate(ids, round), waiting, 1).picked) seen.add(id);
    expect([...seen].sort()).toEqual([3n, 5n, 6n]);
  });
});

it('names the default route an order was posted under', () => {
  expect([0, 1, 2, 3, 7].map(routeName)).toEqual(['sale', 'in-kind', 'refused', 'last-resort', 'unknown(7)']);
});

describe('reading and reporting', () => {
  let env: Env;
  let posts: string[];
  /** Per loan: its health read's refusal, what its last sale answers, and the
   *  refusal of its price read. A loan not named is healthy. */
  let loans: Map<bigint, { hf: Error; start: Hex | null; price?: Error }>;
  let status: Map<Address, number>;
  let decimalsRead: boolean;
  let requests: string[];

  const health: ViewRead = ({ args }) => {
    const l = loans.get(args[0] as bigint);
    if (l) throw l.hf;
    return HEALTHY;
  };
  const answer = (c: { functionName: string; args?: readonly unknown[] }) => {
    const ok = (result: unknown) => ({ status: 'success', result });
    const no = (error: Error) => ({ status: 'failure', error });
    const l = loans.get(c.args?.[0] as bigint);
    if (c.functionName === 'lastSaleStart') return l?.start == null ? no(new Error('reverted')) : ok(startOf(l.start));
    if (c.functionName === 'requireCloseOutPrices') return l?.price ? no(l.price) : ok(undefined);
    if (c.functionName === 'getAssetPriceStatus') return ok([status.get(c.args![0] as Address) ?? 0, 0n, 8]);
    return decimalsRead ? ok(18) : no(new Error('reverted'));
  };
  const client = {
    simulateContract: async (req: never) => {
      requests.push('health');
      return withCloseOutReads(health)(req);
    },
    readContract: async (req: { functionName: string; args: readonly unknown[] }) => {
      const r = answer(req) as { status: string; result?: unknown; error?: Error };
      if (r.status === 'failure') throw r.error;
      return r.result;
    },
    multicall: async ({ contracts }: { contracts: { functionName: string; args?: readonly unknown[] }[] }) => {
      requests.push('waits');
      return contracts.map(answer);
    },
  } as unknown as PublicClient;

  /** A loan whose asset has no reading, waiting for its last sale's start. */
  const noReading = (id: bigint, error: 'CloseOutPriceMissing' | 'TokenDecimalsUnreadable', asset: Address) =>
    loans.set(id, { hf: refusal(error, [asset]), start: waitsFor(id), price: refusal(error, [asset]) });

  beforeEach(() => {
    armHeldFence();
    env = { KEEPER_DB: createKeeperD1().d1, TG_OPS_BOT_TOKEN: 't', TG_OPS_CHAT_ID: 'c' } as unknown as Env;
    posts = [];
    loans = new Map();
    status = new Map();
    decimalsRead = false;
    requests = [];
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      posts.push((JSON.parse(init.body) as { text: string }).text);
      return new Response('{"ok":true}', { status: 200 });
    });
    for (const m of ['warn', 'error', 'log'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const read = async (ids: readonly bigint[], cutoff = NO_CUTOFF) => readPriceWaits(client, A(0xd1), CHAIN, ids, await openPriceAlerts(env, CHAIN), cutoff);
  const run = async (ids: readonly bigint[]) => {
    const waits = await read(ids);
    await reportPriceWaits(env, CHAIN, 'Base Sepolia', waits, NO_CUTOFF);
    return waits;
  };
  const openKeys = () => listOpsAlertKeys(env.KEEPER_DB, 'closeout-price:', CHAIN);

  it('sets aside exactly the loans the attempt itself would find waiting', async () => {
    noReading(1n, 'CloseOutPriceMissing', A(1));
    // A price not trusted now: waits, with no asset to report.
    loans.set(2n, { hf: refusal('StalePriceData'), start: waitsFor(2n), price: refusal('StalePriceData') });
    // Its last sale runs; the asset is still without a price.
    loans.set(3n, { hf: refusal('CloseOutPriceMissing', [A(3)]), start: dataOf('LastSaleRunning', [3n, 1_900_000_000n]), price: refusal('CloseOutPriceMissing', [A(3)]) });
    // Its last sale is over, so the default closes it with no price.
    loans.set(4n, { hf: refusal('CloseOutPriceMissing', [A(4)]), start: dataOf('LastSaleOver', [4n]), price: refusal('CloseOutPriceMissing', [A(4)]) });
    // What it waits for was not read.
    loans.set(5n, { hf: refusal('CloseOutPriceMissing', [A(5)]), start: null });
    const ids = [1n, 2n, 3n, 4n, 5n, 6n];
    const waits = await read(ids);
    expect(requests).toEqual(['health', 'waits']);
    for (const id of ids) {
      // eslint-disable-next-line no-await-in-loop
      const standing = await hfStanding(client, A(0xd1), id);
      expect(waits.waiting.get(id), `loan ${id}`).toBe(typeof standing === 'object' && 'waits' in standing ? standing.waits : undefined);
    }
    expect([...waits.waiting.keys()]).toEqual([1n, 2n, 3n]);
    expect([...waits.missing]).toEqual([
      [1n, { what: 'source', asset: A(1) }],
      [3n, { what: 'source', asset: A(3) }],
    ]);
  });

  it('asks one request when every loan has a health factor, and none for an empty queue', async () => {
    await read([7n, 8n]);
    expect(requests).toEqual(['health']);
    await read([]);
    expect(requests).toEqual(['health']);
  });

  it('reports one line per asset with its loans, once', async () => {
    noReading(3n, 'CloseOutPriceMissing', A(1));
    noReading(9n, 'CloseOutPriceMissing', A(1));
    noReading(5n, 'TokenDecimalsUnreadable', A(2));
    status.set(A(1), 1);
    await run([3n, 4n, 5n, 9n]);
    expect(posts).toHaveLength(1);
    expect(posts[0]).toContain(`${A(1)} — the price guard names no source for it; loans waiting: 3, 9`);
    expect(posts[0]).toContain(`${A(2)} — the token does not answer decimals(); loans waiting: 5`);
    await run([3n, 5n, 9n]);
    expect(posts).toHaveLength(1);
  });

  it('forgets an asset once it reads again, so a recurrence is reported at once', async () => {
    noReading(3n, 'CloseOutPriceMissing', A(1));
    noReading(5n, 'TokenDecimalsUnreadable', A(2));
    status.set(A(1), 1);
    await run([3n, 5n]);
    // The price has a source again but is not trusted, and no loan is asked
    // about: neither says the asset reads.
    status.set(A(1), 2);
    await run([]);
    expect(await openKeys()).toHaveLength(2);
    status.set(A(1), 0);
    decimalsRead = true;
    await run([]);
    expect(await openKeys()).toEqual([]);
    decimalsRead = false;
    await run([5n]);
    expect(posts).toHaveLength(2);
  });

  it('repeats an asset that stays without a reading after a day', async () => {
    noReading(3n, 'CloseOutPriceMissing', A(1));
    status.set(A(1), 1);
    vi.useFakeTimers({ toFake: ['Date'] });
    await run([3n]);
    vi.setSystemTime(Date.now() + PRICE_WAIT_REPEAT_SEC * 1000);
    await run([3n]);
    expect(posts).toHaveLength(2);
  });

  it('leaves loans in the queue and alerts open when nothing could be read', async () => {
    noReading(3n, 'CloseOutPriceMissing', A(1));
    await run([3n]);
    status.set(A(1), 0);
    const waits = await read([3n], 0);
    expect([waits.waiting.size, waits.cleared]).toEqual([0, []]);
    expect(await openKeys()).toHaveLength(1);
  });

  it('a default run gives its one attempt to the loan that can close, and reports the asset', async () => {
    // Loan 1 is first in this visit's turn and waits; loan 2 is healthy.
    noReading(1n, 'CloseOutPriceMissing', A(1));
    const encode = (functionName: string, result: unknown) => encodeFunctionResult({ abi: ABI, functionName, result } as never);
    /** The Diamond's answer to one encoded call; null = refused. */
    const call = async (data: Hex): Promise<{ success: boolean; returnData: Hex }> => {
      const { functionName, args } = decodeFunctionData({ abi: ABI, data });
      const ok = (result: unknown) => ({ success: true, returnData: encode(functionName, result) });
      if (functionName === 'getActiveLoansCount') return ok(2n);
      if (functionName === 'getActiveLoansPaginated') return ok([1n, 2n]);
      if (functionName === 'isLoanDefaultable') return ok(true);
      if (functionName === 'lastSaleStart') return ok(startOf(waitsFor(1n)));
      if (functionName === 'requireCloseOutPrices') return { success: false, returnData: dataOf('CloseOutPriceMissing', [A(1)]) };
      if (functionName === 'previewAsCloseOut') return { success: true, returnData: encodeAnswers(await answerAsks(asksIn(data), health)) };
      return { success: false, returnData: '0x' };
    };
    vi.stubGlobal('fetch', async (url: string, init: { body: string }) => {
      if (String(url).includes('telegram')) {
        posts.push((JSON.parse(init.body) as { text: string }).text);
        return new Response('{"ok":true}');
      }
      const one = async (r: { id: number; method: string; params: [{ to: Address; data: Hex }] }) => {
        const ok = (result: unknown) => ({ jsonrpc: '2.0', id: r.id, result });
        if (r.method === 'eth_chainId') return ok('0x14a34');
        if (r.method === 'eth_getBlockByNumber') return ok({ number: '0x2710', hash: `0x${'11'.repeat(32)}`, timestamp: '0x3e8', transactions: [] });
        if (r.method === 'eth_getLogs') return ok([]);
        if (r.method === 'eth_call') {
          const { to, data } = r.params[0];
          if (to.toLowerCase() === MULTICALL3_ADDRESS.toLowerCase()) {
            const { args } = decodeFunctionData({ abi: multicall3Abi, data });
            const calls = args[0] as readonly { callData: Hex }[];
            return ok(encodeFunctionResult({ abi: multicall3Abi, functionName: 'aggregate3', result: await Promise.all(calls.map((c) => call(c.callData))) }));
          }
          const res = await call(data);
          if (res.success) return ok(res.returnData);
        }
        return { jsonrpc: '2.0', id: r.id, error: { code: -32000, message: 'not served' } };
      };
      const body = JSON.parse(init.body);
      return new Response(JSON.stringify(Array.isArray(body) ? await Promise.all(body.map(one)) : await one(body)), { headers: { 'content-type': 'application/json' } });
    });
    const lines: string[] = [];
    vi.mocked(console.log).mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(' ')));
    const full = {
      ...env,
      KEEPER_ENABLED: 'true',
      GRACE_DEFAULT_ENABLED: 'true',
      KEEPER_PRIVATE_KEY: `0x${'a'.repeat(64)}`,
      RPC_BASE_SEPOLIA: 'https://mock.invalid/base',
    } as unknown as Env;
    expect(getChainConfigs(full).filter((c) => c.diamond).map((c) => c.id)).toEqual([CHAIN]);
    await runGraceDefault(full, { scheduledTimeMs: 0, deadlineMs: Date.now() + 60_000 } as never);
    const said = lines.join('\n');
    expect(said).toContain('waiting-for-price 1(an asset of it has no price a close-out may use)');
    expect(said).toMatch(/loan=2 /);
    expect(said).not.toMatch(/loan=1 /);
    expect(said).toMatch(/defaultable=2 waiting=1 picked=1 /);
    expect(posts).toHaveLength(1);
    expect(posts[0]).toContain('loans waiting: 1');
  });
});
