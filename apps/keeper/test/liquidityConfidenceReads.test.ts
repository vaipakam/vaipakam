/**
 * liquidityConfidence's per-tick read budget (#1896), on the on-chain
 * confidence tier (#4083).
 *
 * The per-selector attribution in the bench harness put this pass at 428
 * requests per tick with 1% of them on a transaction path. Two structural
 * causes, both fixed here and both pinned below:
 *
 *   1. One `getLoanDetails` per active loan, sequentially, to answer a question
 *      about DISTINCT collateral assets.
 *   2. `getAssetPrice` and `decimals()` re-read for the same token once per
 *      (asset x PAA quote token) pair — 2·A·Q round-trips per chain per tick
 *      for values that cannot change within a tick, one of which (`decimals`)
 *      cannot change at all.
 *
 * WHY THESE ASSERTIONS AND NOT A CALL COUNT. A total-request bound would pass
 * against an implementation that cached the wrong thing — in particular one
 * that cached a FAILED `decimals()` read, which is the tempting simplification
 * and the dangerous one: `tokenDecimals` falls back to 18 on failure, and a
 * cached 18 for a 6-decimal token silently skews every slippage figure derived
 * from it for the rest of the tick. So the assertions are per-token identities
 * ("read exactly once") plus an explicit test that a failing read is retried.
 *
 * The bench fixture cannot cover any of this: it has no ERC-20 ABI, so every
 * `decimals()` read there returns `0x` and fails, and `tokenDecimals` swallows
 * that without logging. The pass has been profiled with 78 silent failures per
 * run and an `err/run` of 0.0.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  decodeFunctionData,
  encodeFunctionResult,
  erc20Abi,
  toFunctionSelector,
  type Abi,
  type AbiFunction,
} from 'viem';
import {
  AdminFacetABI,
  ConfigFacetABI,
  ConfidenceTierFacetABI,
  LoanFacetABI,
  MetricsFacetABI,
  OracleFacetABI,
} from '@vaipakam/contracts/abis';
import { getDeployment } from '@vaipakam/contracts/deployments';
import { MULTICALL3_ADDRESS } from '../src/multicall3';
import { createSharedD1 } from './helpers/schemas';
import { armHeldFence } from './helpers/epochFence';

const AGGREGATE3 = {
  type: 'function',
  name: 'aggregate3',
  stateMutability: 'payable',
  inputs: [
    {
      name: 'calls',
      type: 'tuple[]',
      components: [
        { name: 'target', type: 'address' },
        { name: 'allowFailure', type: 'bool' },
        { name: 'callData', type: 'bytes' },
      ],
    },
  ],
  outputs: [
    {
      name: 'returnData',
      type: 'tuple[]',
      components: [
        { name: 'success', type: 'bool' },
        { name: 'returnData', type: 'bytes' },
      ],
    },
  ],
} as const;

function fn(abi: unknown, name: string): AbiFunction {
  const item = (abi as readonly AbiFunction[]).find(
    (i) => i.type === 'function' && i.name === name,
  );
  if (!item) throw new Error(`${name} not found on ABI`);
  return item;
}

const F = {
  bundle: fn(ConfigFacetABI, 'getDepthTierConfigBundle'),
  paa: fn(ConfigFacetABI, 'getPaaAssets'),
  confidence: fn(ConfidenceTierFacetABI, 'getConfidenceTier'),
  loanCount: fn(MetricsFacetABI, 'getActiveLoansCount'),
  loanPage: fn(MetricsFacetABI, 'getActiveLoansPaginated'),
  details: fn(LoanFacetABI, 'getLoanDetails'),
  price: fn(OracleFacetABI, 'getAssetPrice'),
  decimals: fn(erc20Abi, 'decimals'),
  adapters: fn(AdminFacetABI, 'getSwapAdapters'),
  adapterDisabled: fn(AdminFacetABI, 'isSwapAdapterDisabled'),
  adapterName: {
    type: 'function',
    name: 'adapterName',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ name: '', type: 'string' }],
  } as AbiFunction,
} as const;

/** One enabled adapter this keeper cannot name: a roster that is read and
 *  non-empty, so the pass measures — but quotes nothing. */
const VENUE = '0x00000000000000000000000000000000000000c1';

/** Base Sepolia's declared testnet mock adapter, and what it reads. */
const MOCK = (
  getDeployment(84532)!.testnetMocks!.mockSwapAdapter as string
).toLowerCase();
const MOCK_SEL = {
  shouldRevert: toFunctionSelector('shouldRevert()').toLowerCase(),
  restrictedTo: toFunctionSelector('restrictedTo()').toLowerCase(),
  outputMultiplierBps: toFunctionSelector('outputMultiplierBps()').toLowerCase(),
  tokenUsdPrice8: toFunctionSelector('tokenUsdPrice8(address)').toLowerCase(),
  balanceOf: toFunctionSelector('balanceOf(address)').toLowerCase(),
};
const word = (v: bigint) => `0x${v.toString(16).padStart(64, '0')}`;

const SEL = Object.fromEntries(
  Object.entries(F).map(([k, f]) => [k, toFunctionSelector(f).toLowerCase()]),
) as Record<keyof typeof F, string>;

const AGG_SEL = toFunctionSelector(AGGREGATE3).toLowerCase();

/** Two distinct collateral assets, and three PAA quote tokens. */
const ASSETS = [
  '0x00000000000000000000000000000000000000a1',
  '0x00000000000000000000000000000000000000a2',
] as const;
const QUOTES = [
  '0x00000000000000000000000000000000000000b1',
  '0x00000000000000000000000000000000000000b2',
  '0x00000000000000000000000000000000000000b3',
] as const;

function enc(f: AbiFunction, result: unknown): string {
  return encodeFunctionResult({
    abi: [f] as Abi,
    functionName: f.name,
    result: result as never,
  });
}

/**
 * A `getLoanDetails` tuple built from the compiled ABI: every field zeroed
 * except the three this pass reads. Derived rather than hand-written, because
 * the struct carries 20+ fields and a literal would drift.
 */
function loanDetails(collateral: string): string {
  const out = F.details.outputs;
  const one = (p: { name?: string; type: string; components?: readonly unknown[] }): unknown => {
    const n = p.name ?? '';
    if (n === 'collateralAsset') return collateral;
    if (n === 'collateralAssetType' || n === 'status') return 0;
    const t = p.type;
    if (t.endsWith('[]')) return [];
    if (t === 'tuple') {
      return ((p.components ?? []) as { name?: string; type: string }[]).map(one);
    }
    if (t === 'address') return '0x0000000000000000000000000000000000000000';
    if (t === 'bool') return false;
    if (t === 'string') return '';
    if (t === 'bytes') return '0x';
    if (/^bytes\d+$/.test(t)) return `0x${'00'.repeat(Number(t.slice(5)))}`;
    return 0n;
  };
  const vals = out.map((o) => one(o as never));
  return enc(F.details, out.length === 1 ? vals[0] : vals);
}

type Tally = {
  /** getAssetPrice calls, by the asset argument (lowercased). */
  price: string[];
  /** decimals() calls, by the token they were sent to (lowercased). */
  decimals: string[];
  /** getSwapAdapters calls — the roster, once per chain tick. */
  adapters: number;
  /** standalone (un-batched) getLoanDetails calls. */
  serialDetails: number;
  /** aggregate3 calls, and the selectors they carried. */
  batches: { to: string; inner: string[] }[];
};

/**
 * @param failDecimalsFor token whose `decimals()` always reverts, to check that
 *        a FAILED read is not cached.
 * @param roster the Diamond's adapter list (default: one unnamed venue).
 */
function install(
  failDecimalsFor?: string,
  roster: string[] = [VENUE],
): { tally: Tally; restore: () => void } {
  const tally: Tally = { price: [], decimals: [], adapters: 0, serialDetails: 0, batches: [] };
  const real = globalThis.fetch;

  const answer = (to: string, data: string): string | null => {
    const sel = data.slice(0, 10).toLowerCase();
    switch (sel) {
      case SEL.bundle:
        return enc(F.bundle, [
          true, // depthTieredLtvEnabled
          100n, // liquiditySlippageBps — must be non-zero or the chain is skipped
          0n,
          0n,
          1_000n, // floorSizePad — likewise
          2_000n,
          3_000n,
          4_000n,
          0n,
          0n,
          0n,
        ]);
      case SEL.paa:
        return enc(F.paa, QUOTES.map((q) => q));
      // The adapter roster, read once per tick before any probe (#2480 r2).
      // One venue the keeper cannot name: every probe then quotes nothing,
      // which is fine — the reads under test happen before the quotes.
      case SEL.adapters:
        tally.adapters += 1;
        return enc(F.adapters, roster);
      case SEL.adapterDisabled:
        return enc(F.adapterDisabled, false);
      case SEL.adapterName:
        return enc(F.adapterName, to === MOCK ? 'Mock' : 'SomeVenue');
      // The testnet mock: live, unrestricted, 1:1, funded — it would pay.
      case MOCK_SEL.shouldRevert:
        return to === MOCK ? word(0n) : null;
      case MOCK_SEL.restrictedTo:
        return to === MOCK ? word(0n) : null;
      case MOCK_SEL.outputMultiplierBps:
        return to === MOCK ? word(10_000n) : null;
      case MOCK_SEL.tokenUsdPrice8:
        return to === MOCK ? word(0n) : null;
      case MOCK_SEL.balanceOf:
        return word(10n ** 30n);
      // Every asset reads as tier 1 on chain, read this hour, no hold.
      case SEL.confidence:
        return enc(F.confidence, {
          held: 1, readsAs: 1, cap: 1, proven: 1, lapsed: false, failingHours: 0, restoringHours: 0,
          lowered: false, loweredTo: 0, holdInForce: false, holdTier: 0, holdReason: 0, holdUntil: 0,
          lastReadingAt: BigInt(Math.floor(Date.now() / 1000)), counted: 0, needed: 24, heldLapseAt: 0n, leadPool: '0x0000000000000000000000000000000000000000', purchaseLeadPool: '0x0000000000000000000000000000000000000000',
        });
      case SEL.loanCount:
        return enc(F.loanCount, BigInt(ASSETS.length));
      case SEL.loanPage:
        return enc(F.loanPage, ASSETS.map((_, i) => BigInt(i + 1)));
      case SEL.details: {
        const { args } = decodeFunctionData({ abi: [F.details] as Abi, data: data as `0x${string}` });
        const id = Number((args as readonly unknown[])[0]);
        return loanDetails(ASSETS[(id - 1) % ASSETS.length]);
      }
      case SEL.price: {
        const { args } = decodeFunctionData({ abi: [F.price] as Abi, data: data as `0x${string}` });
        tally.price.push(String((args as readonly string[])[0]).toLowerCase());
        return enc(F.price, [1_000_000n, 8]);
      }
      case SEL.decimals:
        tally.decimals.push(to.toLowerCase());
        if (failDecimalsFor && to.toLowerCase() === failDecimalsFor.toLowerCase()) return null;
        return enc(F.decimals, 18);
      default:
        return null;
    }
  };

  globalThis.fetch = (async (input: unknown, init?: { body?: string }) => {
    const url = String(typeof input === 'string' ? input : (input as { url?: string })?.url ?? '');
    // Aggregator quote APIs and anything else non-RPC: a bland 200. Every quote
    // then fails, which is fine — the reads under test happen before the quotes.
    if (!url.includes('mock-rpc')) {
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    }
    const body = JSON.parse(init?.body ?? '{}');
    const reqs = Array.isArray(body) ? body : [body];
    const out = reqs.map((req: { method: string; params?: unknown[]; id?: unknown }) => {
      const ok = (result: unknown) => ({ jsonrpc: '2.0', id: req.id ?? 1, result });
      const fail = () => ({
        jsonrpc: '2.0',
        id: req.id ?? 1,
        error: { code: -32000, message: 'execution reverted' },
      });
      if (req.method === 'eth_chainId') return ok('0x14a34');
      if (req.method === 'eth_blockNumber') return ok('0x1312d00');
      // The head the hold's gate is pinned to.
      if (req.method === 'eth_getBlockByNumber') {
        return ok({ number: '0x1312d00', timestamp: `0x${Math.floor(Date.now() / 1000).toString(16)}`, transactions: [] });
      }
      if (req.method !== 'eth_call') return ok(null);
      const call = (req.params?.[0] ?? {}) as { to?: string; data?: string };
      const to = (call.to ?? '').toLowerCase();
      const data = (call.data ?? '0x').toLowerCase();

      if (data.slice(0, 10) === AGG_SEL) {
        const { args } = decodeFunctionData({ abi: [AGGREGATE3] as Abi, data: data as `0x${string}` });
        const calls = args[0] as readonly { target: string; callData: string }[];
        tally.batches.push({
          to,
          inner: calls.map((c) => c.callData.slice(0, 10).toLowerCase()),
        });
        return ok(
          enc(AGGREGATE3 as unknown as AbiFunction, calls.map((c) => {
            const r = answer(c.target.toLowerCase(), c.callData.toLowerCase());
            return { success: r !== null, returnData: (r ?? '0x') as `0x${string}` };
          })),
        );
      }

      if (data.slice(0, 10) === SEL.details) tally.serialDetails += 1;
      const r = answer(to, data);
      return r === null ? fail() : ok(r);
    });
    return new Response(JSON.stringify(Array.isArray(body) ? out : out[0]), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;

  return { tally, restore: () => { globalThis.fetch = real; } };
}

function db(): unknown {
  const stmt: Record<string, unknown> = {};
  stmt.bind = () => stmt;
  stmt.all = async () => ({ results: [], success: true, meta: {} });
  stmt.first = async () => null;
  // A guarded upsert reports its change (epochFence.ts); the fake lands every write.
  stmt.run = async () => ({ results: [], success: true, meta: { changes: 1 } });
  return { prepare: () => stmt, batch: async () => [], exec: async () => ({}) };
}

/** No random start in these tests: the reads, not the timing, are under test. */
const NO_WAIT = { sleep: async () => {}, random: () => 0 };

async function run(
  deadlineMs: number = Date.now() + 60_000,
  keeperDb: unknown = db(),
  env: Record<string, unknown> = {},
  scheduledTimeMs?: number,
  keepDecimals = false,
): Promise<void> {
  const { runLiquidityConfidence, resetKeptDecimals } = await import('../src/liquidityConfidence');
  // Decimals outlive a run; each test starts without them.
  if (!keepDecimals) resetKeptDecimals();
  // The fence holds for the chain the pass resolves (#2569 r5).
  armHeldFence([{ id: 84532, diamond: getDeployment(84532)!.diamond }]);
  await runLiquidityConfidence({
    DB: db(),
    KEEPER_DB: keeperDb,
    RPC_BASE_SEPOLIA: 'https://mock-rpc.invalid/base-sepolia',
    ...env,
  } as never, { scheduledTimeMs, deadlineMs }, NO_WAIT);
}

/** How many times `x` appears in `xs`. */
const count = (xs: string[], x: string): number =>
  xs.filter((v) => v === x.toLowerCase()).length;

describe('liquidityConfidence read budget (#1896)', () => {
  it('batches the loan-detail scan and reads each token price/decimals once', async () => {
    const { tally, restore } = install();
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await run();
    } finally {
      restore();
      spy.mockRestore();
      log.mockRestore();
    }

    // 1. The collateral scan is batched, and nothing fell back to per-loan.
    expect(tally.batches.length).toBeGreaterThan(0);
    for (const b of tally.batches) expect(b.to).toBe(MULTICALL3_ADDRESS.toLowerCase());
    expect(tally.batches.flatMap((b) => b.inner)).toContain(SEL.details);
    expect(tally.serialDetails).toBe(0);

    // 2. `decimals()` — immutable, and the worst offender — is read exactly
    //    once per token for the whole tick.
    for (const t of [...ASSETS, ...QUOTES]) {
      expect(count(tally.decimals, t), `decimals re-read for ${t}`).toBeLessThanOrEqual(1);
    }

    // 3. `getAssetPrice` is deliberately NOT memoised, and this asserts the
    //    absence rather than leaving it to a comment (Codex #1993 r1). It reads
    //    Chainlink `latestRoundData()` live, and a tick spans dozens of
    //    sequential aggregator round-trips, so reusing an early asset's
    //    quote-token price against a later asset's live quote would compute
    //    slippage across two market instants — and a hold is sent at once, so
    //    one stale price can hold an asset's tier down. Each of the 2
    //    assets re-reads every quote token's price.
    for (const q of QUOTES) {
      expect(count(tally.price, q), `price should NOT be cached for ${q}`).toBe(
        ASSETS.length,
      );
    }

    // 4. The adapter roster is read ONCE for the chain's tick, not once per
    //    (asset x quote token x size) probe (#2480 r2).
    expect(tally.adapters).toBe(1);

    // 5. The pass still did its work — a change that reduced counts by not
    //    running would satisfy everything above.
    expect(tally.price.length).toBeGreaterThan(0);
  });

  it('keeps decimals between runs for an hour, then asks again', async () => {
    const { DECIMALS_KEPT_MS } = await import('../src/liquidityConfidence');
    expect(DECIMALS_KEPT_MS).toBe(3_600_000);
    const { tally, restore } = install();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const started = Date.now();
    let at = started;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => at);
    const asked = async (keep: boolean) => {
      tally.decimals.length = 0;
      await run(at + 60_000, db(), {}, undefined, keep);
      return count(tally.decimals, QUOTES[1]);
    };
    try {
      expect(await asked(false)).toBe(1);
      at = started + DECIMALS_KEPT_MS - 1_000;
      expect(await asked(true)).toBe(0);
      at = started + DECIMALS_KEPT_MS;
      expect(await asked(true)).toBe(1);
    } finally {
      restore();
      clock.mockRestore();
      log.mockRestore();
    }
  });

  it('does NOT cache a failed decimals read — it retries', async () => {
    // The deliberate half of the design. `tokenDecimals` falls back to 18 on
    // failure; caching that would pin a wrong decimals for the rest of the tick
    // and silently skew every slippage figure computed from it. So a failure
    // must stay uncached, and this is what stops the "simplification".
    const { tally, restore } = install(QUOTES[0]);
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await run();
    } finally {
      restore();
      spy.mockRestore();
      log.mockRestore();
    }

    // Attempted once per asset rather than once per tick: 2 assets, so >= 2.
    expect(count(tally.decimals, QUOTES[0])).toBeGreaterThan(1);
    // And the tokens that DID answer are still cached.
    expect(count(tally.decimals, QUOTES[1])).toBeLessThanOrEqual(1);
  });

  it('(S) a run in which no sale route answers holds nothing and writes no evidence', async () => {
    // The default roster: one venue that quotes nothing.
    const { restore } = install();
    const sql: string[] = [];
    const base = db() as { prepare: () => unknown };
    const keeperDb = { ...base, prepare: (q: string) => (sql.push(q), base.prepare()) };
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    let lines: string[];
    try {
      await run(undefined, keeperDb);
      lines = log.mock.calls.map((c) => String(c[0]));
    } finally {
      restore();
      log.mockRestore();
    }
    expect(sql.some((q) => q.includes('keeper_tier_evidence'))).toBe(false);
    const routeLines = lines.filter((l) => l.includes('asset=') && l.includes('routes='));
    expect(routeLines.length).toBe(ASSETS.length);
    for (const l of routeLines) expect(l).toMatch(/routes=unanswered \(hold unchanged\)/);
  });

  it('tiers an asset at 0 when the Diamond lists no swap adapter (#2480 r6)', async () => {
    // No route a liquidation could execute through is evidence, not its
    // absence: the asset must not keep the tier it had.
    const { tally, restore } = install(undefined, []);
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    let lines: string[];
    try {
      await run();
      lines = log.mock.calls.map((c) => String(c[0]));
    } finally {
      restore();
      spy.mockRestore();
      log.mockRestore();
    }
    const tierLines = lines.filter((l) => l.includes('liq-confidence') && l.includes('routes='));
    expect(tierLines.length).toBe(ASSETS.length);
    for (const l of tierLines) expect(l).toMatch(/routes=0.*would hold at 0/);
    // And it got there without pricing anything.
    expect(tally.price).toEqual([]);
  });

  it('never tiers on the testnet mock adapter (#2480 r7)', async () => {
    // The mock pays a fixed, prefunded amount; that is not market depth.
    const { restore } = install(undefined, [MOCK]);
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    let lines: string[];
    try {
      await run();
      lines = log.mock.calls.map((c) => String(c[0]));
    } finally {
      restore();
      spy.mockRestore();
      log.mockRestore();
    }
    // A mock-only roster lists no real market, so every asset tiers at 0
    // rather than keeping its tier (#2480 r8).
    const tierLines = lines.filter((x) => x.includes('liq-confidence') && x.includes('routes='));
    expect(tierLines.length).toBe(ASSETS.length);
    for (const l of tierLines) expect(l).toMatch(/routes=0.*would hold at 0/);
  });

  it('starts no chain once the run deadline has passed (#2572 r4)', async () => {
    const { tally, restore } = install();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    let lines: string[];
    try {
      await run(Date.now() - 1);
      lines = log.mock.calls.map((c) => String(c[0]));
    } finally {
      restore();
      log.mockRestore();
    }
    expect(lines.some((l) => l.includes('run deadline reached before chain='))).toBe(true);
    expect(lines.filter((l) => l.includes('asset='))).toEqual([]);
    expect(tally.price).toEqual([]);
  });
});

describe('liquidity-tier asset discovery under the read cutoff (#2572 r8)', () => {
  it('reads no page once the cutoff has passed, and says it was cut short', async () => {
    const { activeLoanAssets } = await import('../src/liquidityConfidence');
    const calls: string[] = [];
    const client = {
      readContract: async (req: { functionName: string }) => {
        calls.push(req.functionName);
        if (req.functionName === 'getActiveLoansCount') return 500n;
        throw new Error(`unexpected read ${req.functionName}`);
      },
    };
    const out = await activeLoanAssets(client as never, '0x0000000000000000000000000000000000000001', 3, Date.now() - 1);
    expect(out).toEqual({ assets: [], cutShort: true, unread: 0 });
    expect(calls).toEqual(['getActiveLoansCount']);
  });

  it("takes a basket loan's assets from its legs, among ordinary loans (#4537)", async () => {
    const { activeLoanAssets } = await import('../src/liquidityConfidence');
    const a = (n: number) => `0x${n.toString(16).padStart(40, '0')}`;
    const collateral: Record<string, string> = { 1: a(0xa), 2: a(0), 3: a(0xb) };
    const client = {
      readContract: async (req: { functionName: string }) => (req.functionName === 'getActiveLoansCount' ? 3n : [1n, 2n, 3n]),
      multicall: async ({ contracts }: { contracts: { functionName: string; args: [bigint] }[] }) =>
        contracts.map(({ functionName, args: [id] }) => ({
          status: 'success',
          result:
            functionName === 'getLoanCollateral'
              ? [1, [{ asset: a(0xb) }, { asset: a(0xc) }]]
              : { principalAsset: a(0xd), assetType: 0, collateralAsset: collateral[String(id)], collateralAssetType: 0, status: 0 },
        })),
    };
    const out = await activeLoanAssets(client as never, a(1) as never, 0, Date.now() + 60_000);
    expect([...out.assets].sort()).toEqual([a(0xa), a(0xb), a(0xc), a(0xd)]);
  });
});

describe('which assets the confidence pass covers', () => {
  const asset = (n: number): string => `0x${n.toString(16).padStart(40, '0')}`;
  const CHAIN = 84532;

  it('takes both ERC-20 sides of an active loan once each, and counts a loan that does not answer', async () => {
    const { activeLoanAssets } = await import('../src/liquidityConfidence');
    const loan = (lent: string, lentType: number, pledged: string, pledgedType: number, status = 0) =>
      ({ principalAsset: lent, assetType: lentType, collateralAsset: pledged, collateralAssetType: pledgedType, status });
    const book = [
      loan(asset(1), 0, asset(2), 0),
      loan(asset(1), 0, asset(3), 1), // NFT collateral: only the lent side
      loan(asset(4), 1, asset(5), 0), // NFT rental: only the ERC-20 side
      loan(asset(6), 0, asset(0), 0), // no single collateral asset: a basket's are its legs
      loan(asset(7), 0, asset(8), 0, 1), // closed since the page was read
      null, // did not answer
    ];
    const client = {
      readContract: async (req: { functionName: string }) =>
        req.functionName === 'getActiveLoansCount' ? BigInt(book.length) : book.map((_, i) => BigInt(i)),
      multicall: async (req: { contracts: { functionName: string; args: readonly [bigint] }[] }) =>
        req.contracts.map((c) => {
          if (c.functionName === 'getLoanCollateral') return { status: 'success', result: [1, [{ asset: asset(9) }]] };
          const r = book[Number(c.args[0])];
          return r === null ? { status: 'failure', error: new Error('no answer') } : { status: 'success', result: r };
        }),
    };
    const out = await activeLoanAssets(client as never, asset(99) as `0x${string}`);
    expect([...out.assets].sort()).toEqual([1, 2, 5, 6, 9].map(asset));
    expect(out.unread).toBe(1);
  });

  it('takes both sides of open offers and funded Auto-lend slots, and what a basket slot accepts', async () => {
    const { bookAssets } = await import('../src/liquidityConfidence');
    const h = createSharedD1();
    const offer = (id: number, status: string, at: number, ct: number, stub = 0, chain = CHAIN) =>
      h.db
        .prepare(
          `INSERT INTO offers (chain_id, offer_id, status, creator, offer_type, lending_asset, collateral_asset,
             asset_type, collateral_asset_type, expires_at, is_stub, amount, interest_rate_bps, collateral_amount,
             duration_days, first_seen_block, first_seen_at, updated_at)
           VALUES (?, ?, ?, '0xc', 0, ?, ?, ?, ?, 0, ?, '1', 500, '1', 30, 1, 1, 1)`,
        )
        .run(chain, id, status, asset(id * 2), asset(id * 2 + 1), at, ct, stub);
    offer(10, 'active', 0, 0); // 20, 21
    offer(11, 'active', 0, 1); // 22 only
    offer(12, 'cancelled', 0, 0);
    offer(13, 'active', 0, 0, 1); // details not fetched yet
    offer(14, 'active', 0, 0, 0, 97); // another chain
    const slot = (lent: number, pledged: number, n: number, active: number) =>
      h.db
        .prepare('INSERT INTO auto_lend_slot (chain_id, owner, lending_asset, collateral_asset, slot, active, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1)')
        .run(CHAIN, '0xo', asset(lent), asset(pledged), n, active);
    const accepts = (lent: number, n: number, leg: number, a: number) =>
      h.db
        .prepare(
          `INSERT INTO basket_slot_assets (chain_id, owner, lending_asset, slot, leg_index, asset, lender_cap_bps, terms_block, terms_log, updated_at)
           VALUES (?, '0xo', ?, ?, ?, ?, 5000, 1, 1, 1)`,
        )
        .run(CHAIN, asset(lent), n, leg, asset(a));
    const funds = (lent: number, balance: string) =>
      h.db
        .prepare(`INSERT INTO lending_balance (chain_id, owner, lending_asset, balance, open_room, block_number, log_index, updated_at) VALUES (?, '0xo', ?, ?, '0', 1, 1, 1)`)
        .run(CHAIN, asset(lent), balance);
    const smallestFill = (lent: number, min: string) =>
      h.db.prepare('UPDATE auto_lend_slot SET min_fill = ? WHERE lending_asset = ?').run(min, asset(lent));
    for (const lent of [40, 42, 44, 47]) funds(lent, '1000');
    slot(50, 51, 0, 1); // no lending balance at all
    slot(52, 53, 0, 1);
    funds(52, '0'); // emptied
    slot(54, 55, 0, 1);
    smallestFill(54, '1000');
    funds(54, '999'); // below the slot's smallest fill
    slot(56, 57, 0, 1);
    smallestFill(56, '999');
    funds(56, '1000'); // above it, though it sorts below it as text
    slot(40, 41, 0, 1);
    slot(42, 43, 0, 0); // cancelled
    slot(44, 0, 1, 1); // a basket slot
    accepts(44, 1, 0, 45);
    accepts(44, 1, 1, 46);
    slot(47, 0, 0, 0); // a cancelled basket slot
    accepts(47, 0, 0, 48);
    const got = await bookAssets({ DB: h.d1 } as never, CHAIN);
    expect([...got].sort()).toEqual([20, 21, 22, 40, 41, 44, 45, 46, 56, 57].map(asset).sort());
  });

  it('keeps the offers when the slots cannot be read', async () => {
    const { bookAssets } = await import('../src/liquidityConfidence');
    const DB = {
      prepare: (sql: string) => ({
        bind: () => ({
          all: async () => {
            if (sql.includes('auto_lend_slot')) throw new Error('D1 down');
            return { results: [{ asset: asset(20) }] };
          },
        }),
      }),
    };
    expect(await bookAssets({ DB } as never, CHAIN)).toEqual([asset(20)]);
  });

  it('refuses an extra entry of neither shape instead of guessing', async () => {
    const { extraConfidenceAssets } = await import('../src/liquidityConfidence');
    expect(extraConfidenceAssets(`x:${asset(1)},0x12,${asset(2)},`, CHAIN)).toEqual({ assets: [asset(2)], refused: [`x:${asset(1)}`, '0x12'] });
    expect(extraConfidenceAssets(`97:${asset(1)}, ${CHAIN}:${asset(2)}`, CHAIN).assets).toEqual([asset(2)]);
    expect(extraConfidenceAssets(undefined, CHAIN)).toEqual({ assets: [], refused: [] });
  });

  it('covers a bounded number of book assets, each for a whole turn, and reaches all by turns', async () => {
    const { bookTurn, MAX_BOOK_ASSETS: MAX, resetHourReadings } = await import('../src/liquidityConfidence');
    resetHourReadings();
    const HOUR = 3_600_000;
    const TURN = 48;
    const many = (from: number, n: number) => Array.from({ length: n }, (_, i) => asset(from + i) as `0x${string}`);
    const book = many(100, 5 * MAX);
    const t0 = 1000 * TURN * HOUR;
    const at = (chain: number, list: `0x${string}`[], ms: number) => bookTurn(chain, list, ms, TURN);
    const first = at(CHAIN, book, t0);
    expect(first.covered).toHaveLength(MAX);
    expect(first.waiting).toBe(4 * MAX);
    // More assets put on the book change nothing, in this hour or later in the turn.
    expect(at(CHAIN, [...many(1, 90), ...book], t0 + HOUR - 1).covered).toEqual(first.covered);
    // Swapping the whole book inside the hour does not buy a wider hour.
    expect(at(CHAIN, many(5000, 50), t0 + HOUR - 1).covered).toEqual([]);
    for (let h = 1; h < TURN; h++) expect(at(CHAIN, [...many(1, 90), ...book], t0 + h * HOUR).covered).toEqual(first.covered);
    // Another chain has its own turn.
    expect(at(97, many(5000, 3), t0).covered).toHaveLength(3);
    const reached = new Set(first.covered);
    for (let t = 1; t < 5; t++) for (const a of at(CHAIN, book, t0 + t * TURN * HOUR).covered) reached.add(a);
    expect(reached.size).toBe(book.length);
    // A free place is taken by an asset that arrives inside the turn.
    const quiet = t0 + 10 * TURN * HOUR;
    expect(at(CHAIN, many(1, 2), quiet).covered).toHaveLength(2);
    expect(at(CHAIN, many(1, 3), quiet + 60_000).covered).toHaveLength(3);
    // A place whose asset left the book is free again from the next hour.
    expect(at(CHAIN, many(50, 40), quiet + 2 * 60_000).covered).toHaveLength(MAX - 3);
    expect(at(CHAIN, many(50, 40), quiet + HOUR).covered).toHaveLength(MAX);
    resetHourReadings();
  });

  it('gives each of many book assets the hours a first step needs, inside its window', async () => {
    const { bookTurn, bookTurnHours, resetHourReadings } = await import('../src/liquidityConfidence');
    resetHourReadings();
    const HOUR = 3_600_000;
    const book = Array.from({ length: 36 }, (_, i) => asset(100 + i) as `0x${string}`);
    for (const need of [24, 30]) {
      const turn = bookTurnHours(CHAIN, need);
      // A run that cannot read the setting keeps the turn's length.
      expect(bookTurnHours(CHAIN, null)).toBe(turn);
      const hours = new Map<string, number[]>();
      for (let h = 0; h < 3 * turn; h++) {
        for (const a of bookTurn(CHAIN, book, h * HOUR, turn).covered) hours.set(a, [...(hours.get(a) ?? []), h]);
      }
      expect(hours.size).toBe(book.length);
      for (const hs of hours.values()) {
        expect(hs.some((h) => hs.filter((x) => x >= h && x < h + 2 * need).length >= need)).toBe(true);
      }
      resetHourReadings();
    }
    expect(bookTurnHours(CHAIN, null)).toBe(48);
  });

  it('reads the named assets first, then the loans, then the book, on every run', async () => {
    const { resetHourReadings } = await import('../src/liquidityConfidence');
    const { restore } = install();
    const lines: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((l: unknown) => void lines.push(String(l)));
    const named = [asset(0x901), asset(0x902)];
    const offered = Array.from({ length: 40 }, (_, i) => asset(0x10 + i)); // all sort below the rest
    const DB = db() as { prepare: (sql: string) => unknown };
    const plain = DB.prepare;
    DB.prepare = (sql: string) =>
      sql.includes('FROM offers') ? { bind: () => ({ all: async () => ({ results: offered.map((a) => ({ asset: a })) }) }) } : plain(sql);
    try {
      for (const minute of [0, 1, 2]) {
        resetHourReadings();
        lines.length = 0;
        // eslint-disable-next-line no-await-in-loop
        await run(Date.now() + 60_000, db(), { DB, CONFIDENCE_EXTRA_ASSETS: named.join(',') }, minute * 60_000);
        const order: string[] = [];
        for (const l of lines) {
          const a = / asset=(0x[0-9a-f]{40}) held=/.exec(l)?.[1];
          if (a !== undefined && !order.includes(a)) order.push(a);
        }
        expect(order.slice(0, 2).sort()).toEqual(named);
        expect(order.slice(2, 4).sort()).toEqual([...ASSETS].sort());
        expect(order).toHaveLength(2 + 2 + 12);
        expect(order.slice(4).every((a) => offered.includes(a))).toBe(true);
      }
    } finally {
      log.mockRestore();
      restore();
      resetHourReadings();
    }
  });

  it('still covers every group in time when the turn setting never answers', async () => {
    const { resetHourReadings } = await import('../src/liquidityConfidence');
    const { SEND_RESERVE_MS } = await import('../src/runWindow');
    const { toFunctionSelector } = await import('viem');
    resetHourReadings();
    const { restore } = install();
    const answered = globalThis.fetch;
    const sel = toFunctionSelector('getConfidenceTierConfig()').slice(2);
    let stalled = 0;
    globalThis.fetch = ((url: string, init?: { body?: unknown }) => {
      if (!String(init?.body ?? '').includes(sel)) return answered(url, init as never);
      stalled += 1;
      return new Promise(() => {});
    }) as typeof fetch;
    const lines: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((l: unknown) => void lines.push(String(l)));
    const named = asset(0x901);
    const offered = Array.from({ length: 40 }, (_, i) => asset(0x10 + i));
    const DB = db() as { prepare: (sql: string) => unknown };
    const plain = DB.prepare;
    DB.prepare = (sql: string) =>
      sql.includes('FROM offers') ? { bind: () => ({ all: async () => ({ results: offered.map((a) => ({ asset: a })) }) }) } : plain(sql);
    try {
      await run(Date.now() + SEND_RESERVE_MS + 1_000, db(), { DB, CONFIDENCE_EXTRA_ASSETS: named });
      const covered = new Set(lines.flatMap((l) => / asset=(0x[0-9a-f]{40}) held=/.exec(l)?.[1] ?? []));
      expect(stalled).toBeGreaterThan(0);
      expect(covered.has(named)).toBe(true);
      expect(covered.size).toBe(1 + 2 + 12);
    } finally {
      globalThis.fetch = answered;
      log.mockRestore();
      restore();
      resetHourReadings();
    }
  });
});
