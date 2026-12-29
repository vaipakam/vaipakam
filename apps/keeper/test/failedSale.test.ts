/**
 * #4960: the one rule for a forced sale that would fail, on one-asset loans.
 * The health-factor liquidation is driven whole; the past-grace default's own
 * cases are in graceDefault.test.ts and a basket's in basketSale.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decodeFunctionData, type Abi, type Address, type Hex, type PublicClient } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import {
  aggregatorRefusal,
  FORCED_SALE_FALLBACK_DEFERRED_TOPIC,
  INTERNAL_MATCH_EXECUTED_TOPIC,
  SWAP_ADAPTER_SUCCEEDED_TOPIC,
  SWAP_ALL_ADAPTERS_FAILED_TOPIC,
} from '@vaipakam/lib/routeBuilder';
import { maybeAutonomousLiquidate, resetKeeperDedupe } from '../src/keeper';
import { LoanSkips } from '../src/loanSkips';
import type { ServerOrchestrationResult } from '../src/serverQuotes';
import { LIQUIDATION_FORM } from '../src/basketSale';
import { withCloseOutReads, type ViewRead } from './helpers/closeOutAnswers';
import { createKeeperD1 } from './helpers/schemas';
import type { SqliteD1 } from './helpers/sqliteD1';

const world = vi.hoisted(() => ({
  writes: [] as { functionName: string; args: readonly unknown[] }[],
  quote: (_: bigint): unknown => null,
}));
vi.mock('../src/submissionQueue', async (orig) => ({
  ...(await orig<typeof import('../src/submissionQueue')>()),
  queuedWallet: (w: { account: unknown }) => ({
    account: w.account,
    writeContract: async (a: { functionName: string; args: readonly unknown[] }) => {
      world.writes.push({ functionName: a.functionName, args: a.args });
      return '0xaa';
    },
  }),
}));
vi.mock('../src/serverQuotes', async (orig) => ({
  ...(await orig<typeof import('../src/serverQuotes')>()),
  readKeeperRouteStanding: async () => undefined,
  orchestrateServerQuotes: async (_e: unknown, _c: unknown, req: { sellAmount: bigint }) => world.quote(req.sellAmount),
}));
// The position token is looked up in the deployments list, which has no such Diamond.
vi.mock('../src/positionNft', async (orig) => ({
  ...(await orig<typeof import('../src/positionNft')>()),
  positionNftForDiamond: (diamond: Address) => ({ diamond, nft: `0x${'e1'.padStart(40, '0')}` as Address }),
}));

const A = (n: number) => `0x${n.toString(16).padStart(40, '0')}` as Address;
const DIAMOND = A(0xd1);
const LOAN_ID = 21n;
const LOAN_TOPIC = `0x${LOAN_ID.toString(16).padStart(64, '0')}`;
const NOW = 5_000n;
const FULL = 1_010n;
const REAL = { adapterIdx: 4n, data: '0x04' as Hex };

const none = { ranked: [], route: null, bareRoute: null, notHeard: [] as string[] };
const quoted = (failed: string[] = []) =>
  ({ ...none, ranked: [{ kind: 'zeroex', expectedOutput: 9n, call: { adapterIdx: 1n, data: '0x01' }, adapter: A(7) }], calls: [{ adapterIdx: 1n, data: '0x01' }], failed, notHeard: failed.filter((f) => !f.endsWith(':declined')), noQuote: null, marketDeclined: false }) as unknown as ServerOrchestrationResult;
const declined = { ...none, calls: [], failed: ['zeroex:declined', 'univ3:declined'], noQuote: 'declined', marketDeclined: true, bareRoute: REAL };
const silent = { ...none, calls: [], failed: ['zeroex:unanswered', 'univ3:declined'], notHeard: ['zeroex:unanswered'], noQuote: 'unanswered', marketDeclined: false };

type End = 'sale' | 'deferred' | 'fallback' | 'match' | 'unknown';
interface Scene {
  end: End;
  quote: (amount: bigint) => unknown;
  opensAt?: bigint | 'unread';
  /** The keeper's private database; none by default, so no hold ends. */
  db?: SqliteD1;
}

async function liquidate(scene: Scene, hf = 9n * 10n ** 17n) {
  world.quote = scene.quote;
  const previewed: string[] = [];
  const client = {
    getBlockNumber: async () => 100n,
    getBlock: async () => ({ number: 100n, timestamp: NOW }),
    simulateCalls: async ({ calls }: { calls: { data: Hex }[] }) => {
      const { functionName, args } = decodeFunctionData({ abi: DIAMOND_ABI_VIEM as Abi, data: calls[0].data });
      // The internal-match look, with an empty list: no match.
      if ((args as readonly unknown[][])[2].length === 0) return { results: [{ status: 'failure' }] };
      previewed.push(functionName);
      if (scene.end === 'unknown') throw new Error('eth_simulateV1 unsupported');
      const topic = {
        sale: SWAP_ADAPTER_SUCCEEDED_TOPIC,
        deferred: FORCED_SALE_FALLBACK_DEFERRED_TOPIC,
        fallback: SWAP_ALL_ADAPTERS_FAILED_TOPIC,
        match: INTERNAL_MATCH_EXECUTED_TOPIC,
      }[scene.end];
      return { results: [{ status: 'success', logs: [{ address: DIAMOND, topics: [topic, LOAN_TOPIC], data: '0x' }] }] };
    },
    readContract: async ({ functionName, args }: { functionName: string; args?: readonly unknown[] }) => {
      switch (functionName) {
        case 'getLoanDetails':
          return {
            status: 0, assetType: 0, collateralAssetType: 0, principalAsset: A(3), collateralAsset: A(1), lenderTokenId: 5n,
            principal: 100n, collateralAmount: 5_000n, startTime: 1n, durationDays: 30n, liquidationLtvBpsAtInit: 8500,
          };
        case 'getLoanCollateral':
          return [0, [{ asset: A(1) }]];
        case 'getFallbackGate':
          if (scene.opensAt === 'unread') throw new Error('rpc down');
          return [scene.opensAt ? 1n : 0n, 0n, scene.opensAt ?? 0n];
        case 'positionRoute':
          // No sale of the lender's position.
          return 0n;
        case 'isLoanDefaultable':
          return false;
        default:
          throw new Error(`rpc: ${functionName}`);
      }
    },
    simulateContract: withCloseOutReads(async ({ functionName, args }: Parameters<ViewRead>[0]) => {
      if (functionName === 'liquidationForm') return { form: LIQUIDATION_FORM.close };
      if (functionName !== 'previewForcedSale') throw new Error(`rpc: ${functionName}`);
      // Only the full sale is due; no split.
      return args[1] === 1
        ? { debt: 900n, need: 950n, sell: 1_000n, floor: 940n, covered: true, maxSell: 1_020n }
        : { debt: 0n, need: 0n, sell: 0n, floor: 0n, covered: false, maxSell: 0n };
    }),
  } as unknown as PublicClient;
  const skips = new LoanSkips('liquidator', 84532);
  const env = { KEEPER_ENABLED: 'true', KEEPER_PRIVATE_KEY: `0x${'a'.repeat(64)}`, KEEPER_DB: scene.db?.d1 } as never;
  const chain = { id: 84532, name: 'base-sepolia', diamond: DIAMOND, providers: {} } as never;
  const sent = await maybeAutonomousLiquidate(env, chain, LOAN_ID, hf, client, Date.now() + 600_000, skips);
  return { sent, alerted: skips.size, writes: world.writes, previewed };
}

beforeEach(() => {
  world.writes = [];
  resetKeeperDedupe();
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('the health-factor liquidation of a one-asset loan', () => {
  it('sends a sale, and an internal match, whatever a silent venue said', async () => {
    for (const end of ['sale', 'match'] as const) {
      resetKeeperDedupe();
      world.writes = [];
      const r = await liquidate({ end, quote: () => quoted(['oneinch:unanswered']) });
      expect(r.previewed).toEqual(['triggerLiquidation']);
      expect(r.writes).toEqual([{ functionName: 'triggerLiquidation', args: [LOAN_ID, FULL, [{ adapterIdx: 1n, data: '0x01' }]] }]);
    }
  });

  it('holds a failing route while another venue is silent, and tells operators, before and after the wait', async () => {
    for (const [end, opensAt] of [['deferred', 0n], ['fallback', NOW - 1n], ['unknown', 0n]] as const) {
      for (const open of ['oneinch:unanswered', 'oneinch:unconfigured', 'zeroex:target-not-allowed', 'roster-incomplete', 'unrecognized-adapters:1']) {
        resetKeeperDedupe();
        const r = await liquidate({ end, opensAt, quote: () => quoted([open]) });
        expect([r.sent, r.writes.length, r.alerted], `${end} ${open}`).toEqual([false, 0, 1]);
      }
    }
  });

  it('sends the failing sale once every venue answered, first to record it and later to open the in-kind close', async () => {
    for (const [end, opensAt] of [['deferred', 0n], ['fallback', NOW - 1n]] as const) {
      resetKeeperDedupe();
      world.writes = [];
      const r = await liquidate({ end, opensAt, quote: () => quoted(['oneinch:declined']) });
      expect(r.writes.map((w) => w.functionName), end).toEqual(['triggerLiquidation']);
      expect(r.alerted).toBe(0);
    }
  });

  it('every venue declining sends one real route once; inside the wait it sends nothing and alerts nothing', async () => {
    const first = await liquidate({ end: 'deferred', quote: () => declined });
    expect(first.writes).toEqual([{ functionName: 'triggerLiquidation', args: [LOAN_ID, FULL, [REAL]] }]);
    resetKeeperDedupe();
    world.writes = [];
    const second = await liquidate({ end: 'deferred', opensAt: NOW + 60n, quote: () => declined });
    expect([second.writes.length, second.alerted]).toEqual([0, 0]);
    // A route that works again inside the wait is a sale, and is sent.
    resetKeeperDedupe();
    expect((await liquidate({ end: 'sale', opensAt: NOW + 60n, quote: () => quoted() })).sent).toBe(true);
  });

  it('sends nothing when no venue quoted and one was silent, or the record cannot be read', async () => {
    const r = await liquidate({ end: 'deferred', quote: () => silent });
    expect([r.writes.length, r.previewed.length, r.alerted]).toEqual([0, 0, 1]);
    resetKeeperDedupe();
    expect((await liquidate({ end: 'deferred', opensAt: 'unread', quote: () => declined })).writes).toEqual([]);
  });

  it('sends the same real call once the hold is over: the routes that were quoted, or one that needs no quote', async () => {
    const quotedBySome = { calls: [{ adapterIdx: 1n, data: '0x01' }], quote: quoted(['oneinch:unanswered']) };
    const answeredByNone = { calls: [REAL], quote: { ...none, calls: [], failed: ['zeroex:unanswered'], notHeard: ['zeroex:unanswered'], noQuote: 'unanswered', marketDeclined: false, bareRoute: REAL } };
    for (const { calls, quote } of [quotedBySome, answeredByNone]) {
      const db = createKeeperD1();
      resetKeeperDedupe();
      world.writes = [];
      const first = await liquidate({ end: 'deferred', quote: () => quote, db });
      expect([first.writes.length, first.alerted]).toEqual([0, 1]);
      db.db.exec('UPDATE keeper_sale_hold SET held_sec = 21600');
      resetKeeperDedupe();
      const last = await liquidate({ end: 'deferred', quote: () => quote, db });
      expect(last.writes).toEqual([{ functionName: 'triggerLiquidation', args: [LOAN_ID, FULL, calls] }]);
      expect(last.alerted).toBe(0);
    }
  });
});

describe('what an aggregator’s refusal counts as', () => {
  it('only the documented words are the market’s answer', () => {
    const words = { error: 'Bad Request', description: 'insufficient liquidity', statusCode: 400 };
    expect(aggregatorRefusal('oneinch', 400, words)).toBe('declined');
    for (const [kind, status, body] of [
      ['oneinch', 400, { description: 'cannot estimate' }],
      ['oneinch', 400, undefined],
      ['oneinch', 404, words],
      ['oneinch', 429, words],
      ['oneinch', 500, words],
      ['zeroex', 400, { name: 'INPUT_INVALID', message: 'insufficient liquidity' }],
      ['zeroex', 422, { name: 'TOKEN_NOT_SUPPORTED' }],
    ] as const) {
      expect(aggregatorRefusal(kind, status, body), `${kind} ${status}`).toBe('unanswered');
    }
    expect(aggregatorRefusal('oneinch', 401, words)).toBe('unconfigured');
    expect(aggregatorRefusal('zeroex', 403, null)).toBe('unconfigured');
  });
});
