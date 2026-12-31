/**
 * How the matcher and the liquidator do with many open offers and loans.
 *
 * The REAL passes against the repository's current contracts on a local
 * node. Each request is held back by a network's usual round trip
 * (`LOAD_RTT_MS`), because a local node answers at once.
 *
 * A book of offers, half lenders and half borrowers, is grown to every size in
 * `LOAD_SIZES`, with as many open loans beside it. It is one of two, one to a
 * run (`LOAD_BOOK`), since the keeper's own state lives in the process:
 *   - `one`: every offer names the same term, so every lender meets every
 *     borrower and only the rate keeps them apart;
 *   - `mixed`: six terms.
 * A book that has stood for a while holds no pair that matches, so neither
 * does this one: lenders ask at least 8%, borrowers pay at most 7.9%. One
 * lender in ten asks 5%, which meets most borrowers, and its wallet is then
 * flagged on the sanctions list: pairs only the contract can refuse.
 *
 * Then a pair that matches is posted, and the time until its match is sent is
 * measured from the start of the run that sends it.
 *
 * Knobs: LOAD_SIZES (offers in the book, a comma list), LOAD_BOOK, LOAD_RTT_MS,
 * LOAD_LOGS (set: the passes' own lines too), LOAD_RUNS,
 * LOAD_LOANS (as many loans as offers when unset; 0 for none).
 */
import { afterAll, describe, expect, it, vi } from 'vitest';
import { encodeFunctionData, keccak256, parseEther, toBytes, type Abi, type Address } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { openLoan, WETH } from '@vaipakam/anvil-harness/lending';
import { createOfferSigned } from '@vaipakam/anvil-harness/offerPost';
import { ScenarioChain, TOKEN_ABI } from '@vaipakam/anvil-harness/scenarioChain';
import { MULTICALL3_ADDRESS } from '@vaipakam/lib/multicall';
import { txValidUntil } from '@vaipakam/lib/txDeadline';
import { runLiquidator } from '../../src/liquidator';
import { liftOffer, runMatcher, type OfferLite } from '../../src/matcher';
import { armSigningGuard } from '../../src/signingGuard';
import { openScenario, OVERLAY_ABI, type KeeperChain } from '../harness/chain';
import { keeperEnvFor, tickNow, type KeeperHarness } from '../harness/keeperEnv';

const SIZES = (process.env.LOAD_SIZES ?? '20').split(',').map(Number);
const BOOK = process.env.LOAD_BOOK === 'mixed' ? 'mixed' : 'one';
const RTT_MS = Number(process.env.LOAD_RTT_MS ?? 80);
const RUNS = Number(process.env.LOAD_RUNS ?? 5);
const LOANS = process.env.LOAD_LOANS === undefined ? null : Number(process.env.LOAD_LOANS);
/** The most left-out pairs put to the contracts, spread over the book. */
const PROVED_PAIRS = 5000;
const OFFERS_PER_WALLET = 5;
const TERMS = [7, 14, 30, 60, 90, 180];
const ZERO: Address = '0x0000000000000000000000000000000000000000';

// ─── the network's round trip, and the count ────────────────────────────

const meter = { on: false, requests: 0, methods: new Map<string, number>(), firstSend: null as number | null };
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  if (!meter.on) return realFetch(input, init);
  const body = JSON.parse(String(init?.body ?? '{}')) as { method?: string } | { method?: string }[];
  for (const { method = '?' } of Array.isArray(body) ? body : [body]) {
    meter.requests += 1;
    meter.methods.set(method, (meter.methods.get(method) ?? 0) + 1);
    if (method === 'eth_sendRawTransaction') meter.firstSend ??= performance.now();
  }
  await new Promise((r) => setTimeout(r, RTT_MS));
  return realFetch(input, init);
}) as typeof fetch;

interface Measured { ms: number; cpuMs: number; requests: number; methods: string; sentAfterMs: number | null }
async function measured(work: () => Promise<unknown>): Promise<Measured> {
  Object.assign(meter, { on: true, requests: 0, firstSend: null });
  meter.methods.clear();
  const at = performance.now();
  const cpu = process.cpuUsage();
  try {
    await work();
  } finally {
    meter.on = false;
  }
  const used = process.cpuUsage(cpu);
  return {
    ms: Math.round(performance.now() - at),
    cpuMs: Math.round((used.user + used.system) / 1000),
    requests: meter.requests,
    methods: [...meter.methods].sort((a, b) => b[1] - a[1]).map(([m, n]) => `${m.replace('eth_', '')} ${n}`).join(', '),
    sentAfterMs: meter.firstSend === null ? null : Math.round(meter.firstSend - at),
  };
}
const say = (line: string) => process.stdout.write(`${line}\n`);
const show = (what: string, m: Measured) =>
  say(`[load] ${what}: ${(m.ms / 1000).toFixed(1)} s, ${m.requests} requests (${m.methods}), cpu ${(m.cpuMs / 1000).toFixed(1)} s${m.sentAfterMs === null ? '' : `, sent after ${(m.sentAfterMs / 1000).toFixed(1)} s`}`);

// ─── the book ───────────────────────────────────────────────────────────

/** The chain as wallet `i` of a crowd sees it: it acts as `other`. */
function asWallet(sc: KeeperChain, name: string): KeeperChain {
  return new ScenarioChain(sc.node, sc.fixture, sc.chain.id, { accounts: { other: privateKeyToAccount(keccak256(toBytes(`load ${name}`))) } }) as KeeperChain;
}

interface Post { type: 0 | 1; days: number; min: number; max: number; weth: string }

async function post(sc: KeeperChain, wallet: string, o: Post): Promise<bigint> {
  const w = asWallet(sc, wallet);
  const me = w.address('other');
  const amount = parseEther(o.weth);
  const collateral = amount * 8n;
  const tliq = (sc.fixture.artifact.testnetMocks as Record<string, Address>).liquidToken;
  if ((await w.pub.getBalance({ address: me })) < parseEther('10')) await sc.node.control.setBalance(me, parseEther('1000'));
  if (o.type === 0) {
    await w.write('other', WETH, TOKEN_ABI, 'deposit', [], amount);
    await w.write('other', WETH, TOKEN_ABI, 'approve', [sc.diamond, amount]);
  } else {
    await w.write('other', tliq, TOKEN_ABI, 'mint', [me, collateral]);
    await w.write('other', tliq, TOKEN_ABI, 'approve', [sc.diamond, collateral]);
  }
  const made = await createOfferSigned(
    w,
    'other',
    {
      offerType: o.type, lendingAsset: WETH, amount, interestRateBps: BigInt(o.min), collateralAsset: tliq,
      collateralAmount: o.type === 0 ? amount * 6n : collateral, durationDays: BigInt(o.days), assetType: 0, tokenId: 0n, quantity: 1n,
      creatorRiskAndTermsConsent: true, prepayAsset: ZERO, collateralAssetType: 0, collateralTokenId: 0n, collateralQuantity: 0n,
      allowsPartialRepay: true, amountMax: amount, interestRateBpsMax: BigInt(o.max),
      collateralAmountMax: o.type === 0 ? amount * 6n : collateral, periodicInterestCadence: 0, expiresAt: 0n, fillMode: 0,
      allowsPrepayListing: false, allowsParallelSale: false, refinanceTargetLoanId: 0n, useFullTermInterest: false, lifecycleFlex: 0,
      integrator: ZERO, linkKind: 0, linkMarginBps: 0, rateFarFromAverageAcknowledged: false, minLiquidationLtvBps: 0,
      maxLiqDiscountBps: 10_000, dueBy: 0n,
    },
    txValidUntil(BigInt(await sc.now())),
  );
  return BigInt(sc.decodeDiamondLogs(made.logs).find((e) => e.eventName === 'OfferCreated')!.args.offerId as bigint);
}

/** Offer `i` of a standing book (even: a lender). */
function standing(i: number): Post {
  const days = BOOK === 'one' ? 30 : TERMS[(i >> 1) % TERMS.length];
  const weth = (0.02 + ((i * 7) % 13) / 1000).toFixed(3);
  if (i % 2 === 1) return { type: 1, days, min: 0, max: 400 + ((i * 37) % 391), weth };
  if (flaggedLender(i)) return { type: 0, days, min: 500, max: 1500, weth };
  return { type: 0, days, min: 800 + ((i * 53) % 700), max: 1500, weth };
}
/** Whole wallets are flagged: one lender wallet in ten. */
const walletOf = (i: number) => `${i % 2 === 0 ? 'lender' : 'borrower'} ${Math.floor(i / 2 / OFFERS_PER_WALLET)}`;
const flaggedLender = (i: number) => i % 2 === 0 && Math.floor(i / 2 / OFFERS_PER_WALLET) % 10 === 1;

// ─── the measurement ────────────────────────────────────────────────────

/** A keeper module, or null in a checkout from before it existed. */
const optional = (file: string): Promise<unknown> => import(/* @vite-ignore */ `../../src/${file}.ts`).catch(() => null);

const reset = async () => {
  // The memory of earlier runs, as a restart empties it.
  for (const [file, fn] of [['offerBook', 'resetOfferBooks'], ['pairMemory', 'resetRefusals'], ['pairRuleCheck', 'resetPairRuleChecks']]) {
    const m = (await optional(file)) as Record<string, () => void> | null;
    m?.[fn]();
  }
};

describe(`the ${BOOK} book`, () => {
  let sc: KeeperChain;
  let k: KeeperHarness;
  afterAll(async () => {
    await sc?.stop();
  });

  /** A minute passes, with the blocks a network makes in it. */
  const minute = async () => {
    await sc.mineBlocks(30);
    await sc.warp(30);
  };

  it('is measured at every size', async () => {
    sc = await openScenario();
    k = await keeperEnvFor(sc, []);
    // A local node asks a thousand times the test network's gas price.
    armSigningGuard({ GAS_MAX_TX_FEE_WEI: `${sc.chain.id}=${parseEther('1')}` }, null);
    vi.spyOn(console, 'log').mockImplementation((...a) => void (process.env.LOAD_LOGS && say(a.map(String).join(' ').slice(0, 400))));
    const errors: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...a) => void errors.push(a.map(String).join(' ').slice(0, 300)));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const overlay = sc.fixture.rewards.sanctionsOverlay;
    let made = 0;
    let loans = 0;
    for (const size of SIZES) {
      for (; made < size; made += 1) {
        // eslint-disable-next-line no-await-in-loop
        await post(sc, walletOf(made), standing(made));
        // eslint-disable-next-line no-await-in-loop
        if (flaggedLender(made) && Math.floor(made / 2) % OFFERS_PER_WALLET === OFFERS_PER_WALLET - 1) {
          await sc.write('admin', overlay, OVERLAY_ABI as Abi, 'setFlagged', [asWallet(sc, walletOf(made)).address('other'), true]);
        }
      }
      for (; loans < (LOANS ?? size); loans += 1) {
        // eslint-disable-next-line no-await-in-loop
        await openLoan(sc, { lender: 'lender', borrower: 'borrower', principalWeth: '0.02', collateralTliq: '0.16', rateBps: 800, days: 365 });
      }
      await minute();
      const open = Number(await sc.read<bigint>('getActiveOffersCount'));
      say(`\n[load] ${BOOK}: ${open} open offers, ${loans} loans, ${RTT_MS} ms a request`);

      const matcher = () => runMatcher(k.env, tickNow(2 * 60_000));
      const liquidator = () => runLiquidator(k.env, tickNow(2 * 60_000));
      await reset();
      show('liquidator alone', await measured(liquidator));
      for (let run = 1; run <= RUNS; run += 1) {
        await minute();
        show(`matcher run ${run}`, await measured(matcher));
      }
      await minute();
      let beside: Measured | null = null;
      const both = await measured(async () => {
        const at = performance.now();
        await Promise.all([matcher(), liquidator().then(() => (beside = { ms: performance.now() - at } as Measured))]);
      });
      say(`[load] liquidator beside the matcher: ${(beside!.ms / 1000).toFixed(1)} s (both: ${(both.ms / 1000).toFixed(1)} s)`);

      // A pair that matches, seen by the next run.
      const days = 30;
      const L = await post(sc, `good lender ${size}`, { type: 0, days, min: 795, max: 795, weth: '0.03' });
      const B = await post(sc, `good borrower ${size}`, { type: 1, days, min: 0, max: 795, weth: '0.03' });
      await minute();
      const self = sc.address('keeper');
      const pair = [L, B, self, self];
      const preview = { address: sc.diamond, abi: DIAMOND_ABI_VIEM as Abi, functionName: 'previewMatch', args: pair };
      expect(Number((await sc.read<{ errorCode: number }>('previewMatch', pair)).errorCode)).toBe(0);
      const gas = await sc.pub.estimateGas({ to: sc.diamond, data: encodeFunctionData(preview) });
      say(`[load] the preview of a pair that matches: ${(Number(gas) / 1e6).toFixed(1)} M gas`);
      let sentIn = 0;
      for (let run = 1; run <= 5 && sentIn === 0; run += 1) {
        const from = await sc.blockNumber();
        // eslint-disable-next-line no-await-in-loop
        const m = await measured(matcher);
        show(`matcher with a pair that matches, run ${run}`, m);
        // eslint-disable-next-line no-await-in-loop
        await sc.mineBlocks(1);
        const done = await sc.diamondEvents('OfferMatched', from);
        if (done.some((e) => e.args.lenderOfferId === L && e.args.borrowerOfferId === B)) sentIn = run;
        // eslint-disable-next-line no-await-in-loop
        else await minute();
      }
      expect(sentIn, 'the good pair was matched').toBe(1);
      // The keeper's own part: looking at every pair of the book.
      const raws = await Promise.all((await sc.read<bigint[]>('getActiveOffersPaginated', [0n, 1000n])).map((id) => sc.read<never>('getOffer', [id])));
      const all = raws.map((r) => liftOffer(r));
      const rule = (await optional('pairRule')) as { neverMatches(l: OfferLite, b: OfferLite, nowSec: number): string | null } | null;
      if (rule !== null) {
        const now = await sc.now();
        const [ls, bs] = [all.filter((o) => o.offerType === 0), all.filter((o) => o.offerType === 1)];
        const t = performance.now();
        const left: [bigint, bigint][] = [];
        for (const l of ls) for (const b of bs) if (rule.neverMatches(l, b, now) !== null) left.push([l.id, b.id]);
        say(`[load] the pair rule: ${left.length} of ${ls.length * bs.length} pairs left out in ${Math.round(performance.now() - t)} ms`);
        // And the contracts agree: they refuse every pair it leaves out.
        const step = Math.ceil(left.length / PROVED_PAIRS);
        const asked = left.filter((_, i) => i % step === 0);
        const allowed: string[] = [];
        for (let i = 0; i < asked.length; i += 100) {
          // eslint-disable-next-line no-await-in-loop
          const said = await sc.pub.multicall({
            contracts: asked.slice(i, i + 100).map(([l, b]) => ({ ...preview, args: [l, b, self, self] })),
            allowFailure: false,
            batchSize: 0,
            multicallAddress: MULTICALL3_ADDRESS,
          });
          (said as { errorCode: number }[]).forEach((p, j) => {
            if (Number(p.errorCode) === 0) allowed.push(asked[i + j].join('+'));
          });
        }
        expect(allowed, 'pairs left out that the contracts would match').toEqual([]);
        say(`[load] the contracts refuse all ${asked.length} left-out pairs asked about`);
      }
      if (errors.length > 0) say(`[load] errors: ${errors.length}, first: ${errors[0]}`);
      errors.length = 0;
    }
  });
});
