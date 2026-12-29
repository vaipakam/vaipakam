/**
 * #4537 part D2: the one way a pass sells a basket loan's collateral. The
 * contract is modelled only as far as the module depends on it: it walks the
 * legs in its OWN order, takes each place's amount in turn, refuses one outside
 * the range it computes from what is still needed, and names the leg, the
 * amount and the range when it does.
 */
import { ENDLESS_HOLDS } from '../src/saleHold';
import { describe, expect, it } from 'vitest';
import { decodeFunctionData, encodeErrorResult, encodeEventTopics, encodeAbiParameters, getAbiItem, type Address, type Hex, type PublicClient } from 'viem';
import {
  amountInRange,
  BASKET_SALE_ABI,
  judgeBasketStep,
  LIQUIDATION_FORM,
  openingSet,
  readEnding,
  type BasketStep,
  type LegQuotes,
} from '../src/basketSale';
import type { ServerOrchestrationResult } from '../src/serverQuotes';
import { AnsweredBy, withCloseOutReads, type ViewRead } from './helpers/closeOutAnswers';

const A = (n: number) => `0x${n.toString(16).padStart(40, '0')}` as Address;
const DIAMOND = A(0xd1);
const KEEPER = A(0x4e);
const USDC = A(0xc0);
const [WETH, WBTC] = [A(1), A(2)];
const LOAN = 7n;

/** A log of one of the module's events, with every argument given. */
function log(eventName: string, args: Record<string, unknown>) {
  const item = getAbiItem({ abi: BASKET_SALE_ABI, name: eventName }) as { inputs: readonly { name: string; type: string; indexed?: boolean }[] };
  const zero = (t: string) => (t === 'address' ? A(0) : t === 'bool' ? false : /^uint(8|16|32)$/.test(t) ? 0 : 0n);
  const full = Object.fromEntries(item.inputs.map((i) => [i.name, args[i.name] ?? zero(i.type)]));
  const data = item.inputs.filter((i) => !i.indexed);
  return {
    address: DIAMOND,
    topics: encodeEventTopics({ abi: BASKET_SALE_ABI, eventName, args: full } as never) as Hex[],
    data: encodeAbiParameters(data as never, data.map((i) => full[i.name]) as never),
  };
}

interface Leg {
  asset: Address;
  pledged: bigint;
  /** What one unit raises at its floor, and what it really raises. */
  floor: bigint;
  real?: bigint;
}

interface Scene {
  /** In the contract's walk order. */
  legs: Leg[];
  need: bigint;
  /** Extra added to what is needed at the final block only (a price move). */
  moved?: (finalRead: number) => bigint;
  /** The ending the run shows once every range is met. */
  ending?: 'sold' | 'deferred' | 'in-kind' | 'nothing';
  /** `getFallbackGate`: when the in-kind close opens, or 'unread'. */
  opensAt?: bigint | 'unread';
  /** The contract refuses this many times with BasketLegLowersHealth. */
  lowers?: number;
  /** No plan can be read. */
  noPlan?: boolean;
  quote?: (leg: Address, amount: bigint) => Partial<ServerOrchestrationResult>;
  gate?: string | null;
  /** Why a sale of the lender's position stops a settlement in kind. */
  saleHold?: string;
  step?: BasketStep;
  /** The form of liquidation the contract names, or 'unread'. */
  form?: number | 'unread';
}

const revertOf = (data: Hex) => Object.assign(new Error('execution reverted'), { data });
const START = 100n;
const FINAL = 101n;
const NOW = 5_000n;

async function run(scene: Scene) {
  const quoted: [Address, bigint][] = [];
  const sent: LegQuotes[] = [];
  let finals = 0;
  let lowers = scene.lowers ?? 0;
  let previews = 0;
  const step: BasketStep = scene.step ?? { step: 'default' };
  const doneEvent = { liquidation: 'BasketLiquidated', default: 'BasketDefaulted', periodic: 'BasketPeriodicInterestSettled', exit: 'BasketExitRun' }[step.step];
  const revert = (errorName: string, args: readonly unknown[]) => ({
    results: [{ status: 'failure', data: encodeErrorResult({ abi: BASKET_SALE_ABI, errorName, args } as never) }],
  });

  const simulate = (data: Hex, blockNumber: bigint) => {
    const { args } = decodeFunctionData({ abi: BASKET_SALE_ABI, data }) as { args: readonly unknown[] };
    const sets: LegQuotes[] =
      step.step === 'default' ? [{ quotes: args[1] as bigint[], calls: args[2] as never }] : step.step === 'liquidation' ? [args[scene.form === LIQUIDATION_FORM.bringBack ? 1 : 2] as LegQuotes] : [args[1] as LegQuotes];
    if (step.step === 'liquidation') {
      // The form not named carries no quote at all.
      expect(args[scene.form === LIQUIDATION_FORM.bringBack ? 2 : 1]).toEqual({ quotes: [], calls: [] });
    }
    const { quotes, calls } = sets[0];
    if (blockNumber === FINAL) finals += 1;
    const need = scene.need + (blockNumber === FINAL ? (scene.moved?.(finals) ?? 0n) : 0n);
    let left = need;
    let assured = 0n;
    for (let k = 0; k < scene.legs.length && left > 0n; k += 1) {
      const leg = scene.legs[k];
      const full = (left + leg.floor - 1n) / leg.floor;
      const least = full < leg.pledged ? full : leg.pledged;
      // The contract's most: the need plus 2% less the earlier sales' floors,
      // whatever they raised (`LibBasketSale.sizeLeg`).
      const upTo = (((need * 102n) / 100n - assured) + leg.floor - 1n) / leg.floor;
      const most = full >= leg.pledged || upTo > leg.pledged ? leg.pledged : upTo;
      const q = quotes[k];
      if (q < least || q > most) return revert('BasketLegQuoteOutOfRange', [LOAN, leg.asset, q, least, most]);
      expect(calls[k].length).toBeGreaterThan(0);
      left -= q * (leg.real ?? leg.floor);
      assured += q * leg.floor;
    }
    if (lowers > 0) {
      lowers -= 1;
      return revert('BasketLegLowersHealth', [LOAN, scene.legs[0].asset, 2n, 1n]);
    }
    if (blockNumber === FINAL) sent.push(sets[0]);
    const logs = {
      sold: [log(doneEvent, { loanId: LOAN })],
      deferred: [
        log('ForcedSaleFallbackDeferred', {
          loanId: LOAN,
          kind: 3,
          // A failed part sale is recorded, and opens nothing.
          fallbackOpensAt: scene.form === LIQUIDATION_FORM.bringBack ? 0n : NOW + 600n,
        }),
      ],
      'in-kind': [log(doneEvent, { loanId: LOAN }), log('BasketInKindSplit', { loanId: LOAN, failedAsset: scene.legs[0].asset })],
      nothing: [],
    }[scene.ending ?? 'sold'];
    return { results: [{ status: 'success', logs }] };
  };

  const plan = () => {
    let left = scene.need;
    return {
      need: scene.need,
      legs: scene.legs.map((l) => {
        const full = left > 0n ? (left + l.floor - 1n) / l.floor : 0n;
        const sell = full < l.pledged ? full : l.pledged;
        left -= sell * l.floor;
        return { asset: l.asset, pledged: l.pledged, floorBps: 400n, sell, floor: sell * l.floor };
      }),
    };
  };
  /** The plans a close-out reads, as the chain answers for a basket. */
  const closeOut = (({ functionName }) => {
    previews += 1;
    if (scene.noPlan) return new AnsweredBy('previewBasketSale', revertOf('0xdeadbeef'));
    switch (functionName) {
      case 'previewForcedSale':
        return new AnsweredBy('previewBasketSale', plan());
      case 'previewExit':
        return new AnsweredBy('previewBasketExit', { plan: plan() });
      case 'previewBasketReduce': {
        if (scene.form === 'unread') return revertOf('0xdeadbeef');
        const empty = { need: 0n, legs: [] };
        const back = scene.form === LIQUIDATION_FORM.bringBack;
        return { form: { form: scene.form ?? LIQUIDATION_FORM.close }, reduce: back ? plan() : empty, close: back ? empty : plan() };
      }
      default:
        throw new Error(`unexpected close-out read ${functionName}`);
    }
  }) as ViewRead;
  const client = {
    simulateContract: withCloseOutReads(closeOut),
    getBlockNumber: async () => START,
    getBlock: async () => ({ number: FINAL, timestamp: NOW }),
    simulateCalls: async (a: { calls: { data: Hex }[]; blockNumber: bigint }) => simulate(a.calls[0].data, a.blockNumber),
    readContract: async (a: { functionName: string; args?: readonly unknown[] }) => {
      switch (a.functionName) {
        case 'previewBasketPeriodic':
          return { plan: plan() };
        case 'getFallbackGate':
          if (scene.opensAt === 'unread') throw new Error('rpc down');
          return [scene.opensAt ? 1n : 0n, 0n, scene.opensAt ?? 0n];
        case 'getAssetPrice':
          // One unit of a leg is worth its floor; the lending asset is worth 1.
          return [scene.legs.find((l) => l.asset === (a.args as [Address])[0])?.floor ?? 1n, 0];
        case 'decimals':
          return 0;
        default:
          throw new Error(`unexpected read ${a.functionName}`);
      }
    },
  } as unknown as PublicClient;
  const out = await judgeBasketStep(
    {
      client,
      keeper: KEEPER,
      diamond: DIAMOND,
      readCutoff: Number.POSITIVE_INFINITY,
      gate: async () => scene.gate ?? null,
      saleHold: async () => scene.saleHold ?? null,
      holds: ENDLESS_HOLDS,
      routes: {
        prepare: async () => ({
          quote: async (leg, _principal, amount) => {
            quoted.push([leg, amount]);
            const given = scene.quote?.(leg, amount);
            return {
              ranked: [],
              calls: [{ adapterIdx: 1n, data: '0x' }],
              failed: [],
              notHeard: (given?.failed ?? []).filter((f) => !f.endsWith(':declined')),
              route: null,
              noQuote: null,
              marketDeclined: false,
              bareRoute: null,
              ...given,
            } as ServerOrchestrationResult;
          },
        }),
      },
    },
    // The stored order is not the walk order on purpose.
    { loanId: LOAN, principalAsset: USDC, legs: scene.legs.map((l) => l.asset).reverse() },
    step,
  );
  return { out, quoted, sent, previews: () => previews };
}

const reason = (r: Awaited<ReturnType<typeof run>>) => (r.out.kind === 'skipped' ? r.out.reason : `sent ${r.out.ending}`);

describe('the quoting rule', () => {
  it('one leg covers: need plus 1%, and nothing for the next leg', async () => {
    const r = await run({ need: 1_000n, legs: [{ asset: WETH, pledged: 5_000n, floor: 1n }, { asset: WBTC, pledged: 50n, floor: 10n }] });
    expect(reason(r)).toBe('sent sold');
    expect(r.quoted).toEqual([[WETH, 1_010n]]);
  });

  it('finds the place from the contract, in its walk order, and judges the range over the whole sale', async () => {
    // WETH is sold whole and really raises more than its floor. The second leg
    // is still quoted for need + 1% less WETH's FLOOR: 1010 - 600 = 410.
    const r = await run({
      need: 1_000n,
      legs: [{ asset: WETH, pledged: 600n, floor: 1n }, { asset: WBTC, pledged: 9_000n, floor: 1n }],
    });
    expect(reason(r)).toBe('sent sold');
    expect(r.quoted).toEqual([[WETH, 600n], [WBTC, 410n]]);
    expect(r.sent[0].quotes).toEqual([600n, 410n]);
  });

  it('quotes the leg after one that covers only just, for what is missing to need plus 1%', async () => {
    const r = await run({
      need: 1_000n,
      legs: [{ asset: WETH, pledged: 1_003n, floor: 1n }, { asset: WBTC, pledged: 900n, floor: 1n }],
    });
    expect(reason(r)).toBe('sent sold');
    expect(r.quoted[0]).toEqual([WETH, 1_003n]);
    expect(r.quoted[1][0]).toBe(WBTC);
    // 7 missing at the price, grossed up by the leg's own floor (4%).
    expect(r.quoted[1][1]).toBe(8n);
    expect(r.sent[0].quotes).toEqual([1_003n, 8n]);
  });

  it('takes the middle of the range when there is no plan', async () => {
    const r = await run({ need: 1_000n, noPlan: true, legs: [{ asset: WETH, pledged: 5_000n, floor: 1n }] });
    expect(r.quoted).toEqual([[WETH, 1_010n]]);
  });

  it('interest: the least plus 1% of the need, then once more nearer the least when it would lower health', async () => {
    const legs = [{ asset: WETH, pledged: 50_000n, floor: 1n }];
    const once = await run({ need: 10_000n, legs, step: { step: 'periodic' } });
    expect(once.quoted).toEqual([[WETH, 10_100n]]);
    const lowered = await run({ need: 10_000n, legs, step: { step: 'periodic' }, lowers: 1 });
    expect(reason(lowered)).toBe('sent sold');
    expect(lowered.quoted).toEqual([[WETH, 10_100n], [WETH, 10_010n]]);
    const stuck = await run({ need: 10_000n, legs, step: { step: 'periodic' }, lowers: 2 });
    expect(reason(stuck)).toContain('BasketLegLowersHealth');
  });

  it('never repeats an amount another place carries, so the echo names one place', () => {
    const range = { least: 100n, most: 200n };
    expect(amountInRange(range, null, WETH, { rule: 'cover', assured: 0n }, [])).toBe(150n);
    expect(amountInRange(range, null, WETH, { rule: 'cover', assured: 0n }, [150n, 151n])).toBe(149n);
    const all = openingSet(3).quotes;
    expect(new Set(all).size).toBe(3);
  });
});

describe('a range missed at the final block', () => {
  const legs = [{ asset: WETH, pledged: 50_000n, floor: 1n }];
  it('takes a new preview at once and quotes again instead of resending', async () => {
    // The price moves only on the first final read.
    const r = await run({ need: 1_000n, legs, moved: (n) => (n === 1 ? 500n : 0n) });
    expect(reason(r)).toBe('sent sold');
    expect(r.previews()).toBe(2);
    expect(r.quoted).toHaveLength(2);
  });
  it('gives up after the second try and says which range was missed', async () => {
    const r = await run({ need: 1_000n, legs, moved: () => 500n });
    expect(reason(r)).toMatch(/quote-out-of-range leg=0x0+1 quoted=1010 range=\[1500,/);
    expect(r.previews()).toBe(2);
  });
});

describe('what is sent and what is held', () => {
  const legs = [{ asset: WETH, pledged: 5_000n, floor: 1n }];
  const declined = { calls: [], failed: ['0x:declined'], marketDeclined: true, noQuote: 'declined' as const, bareRoute: { adapterIdx: 4n, data: '0x' as const } };

  it('sends a sale the contract only records as failed, when none is recorded yet', async () => {
    expect(reason(await run({ need: 10n, legs, ending: 'deferred' }))).toBe('sent deferred');
    expect(reason(await run({ need: 10n, legs, ending: 'deferred', opensAt: NOW - 1n }))).toBe('sent deferred');
  });
  it('holds one while an earlier failure is counted, and one whose record is unread', async () => {
    expect(reason(await run({ need: 10n, legs, ending: 'deferred', opensAt: NOW + 60n }))).toContain('already on record');
    expect(reason(await run({ need: 10n, legs, ending: 'deferred', opensAt: 'unread' }))).toContain('was not read');
  });
  it('holds a failure when a venue was not heard from on any leg it quotes, though another venue did quote', async () => {
    for (const failed of ['0x:unavailable', '0x:unconfigured', 'roster-incomplete', 'unrecognized-adapters:1']) {
      expect(reason(await run({ need: 10n, legs, ending: 'deferred', quote: () => ({ failed: [failed] }) }))).toMatch(/^sale-held .*deferred close held/);
    }
    // The leg whose venue was silent need not be the one that failed.
    const two = [{ asset: WETH, pledged: 6n, floor: 1n }, { asset: WBTC, pledged: 900n, floor: 1n }];
    const oneSilent = (leg: Address) => ({ failed: [leg === WBTC ? '0x:unavailable' : '0x:declined'] });
    expect(reason(await run({ need: 10n, legs: two, ending: 'deferred', quote: oneSilent }))).toMatch(/deferred close held/);
    // A sale that works is sent all the same, and a wait already running is not an alert.
    expect(reason(await run({ need: 10n, legs, quote: () => ({ failed: ['0x:unavailable'] }) }))).toBe('sent sold');
    expect(reason(await run({ need: 10n, legs, ending: 'deferred', opensAt: NOW + 60n, quote: () => ({ failed: ['0x:unavailable'] }) }))).toContain('already on record');
  });
  it('sells inside that window when a route works again', async () => {
    expect(reason(await run({ need: 10n, legs, ending: 'sold', opensAt: NOW + 60n }))).toBe('sent sold');
  });
  it('sends the in-kind end only when a failure is on record, every venue answered about the leg and no sale of the position stands', async () => {
    const over = NOW - 1n;
    expect(reason(await run({ need: 10n, legs, ending: 'in-kind' }))).toContain('no failed sale is on record');
    expect(reason(await run({ need: 10n, legs, ending: 'in-kind', opensAt: over, saleHold: 'sale-accepted' }))).toContain('sale-accepted');
    expect(reason(await run({ need: 10n, legs, ending: 'in-kind', opensAt: over, quote: () => ({ failed: ['0x:declined'] }) }))).toBe('sent in-kind');
    expect(reason(await run({ need: 10n, legs, ending: 'in-kind', opensAt: over, quote: () => ({ failed: ['0x:unavailable'] }) }))).toMatch(/^sale-held .*in-kind close held/);
  });
  it('gives a leg every venue declined one real route on a close-out, and passes the interest sale over', async () => {
    const r = await run({ need: 10n, legs, ending: 'deferred', quote: () => declined });
    expect(reason(r)).toBe('sent deferred');
    expect(r.sent[0].calls[0]).toHaveLength(1);
    expect(r.sent[0].calls[0][0].adapterIdx).toBe(4n);
    expect(reason(await run({ need: 10n, legs, quote: () => declined, step: { step: 'periodic' } }))).toMatch(/^sale-held/);
  });
  it('passes a close-out over when a venue did not answer, or none can be named', async () => {
    const silent = { ...declined, marketDeclined: false, bareRoute: null, failed: ['0x:unavailable'] };
    expect(reason(await run({ need: 10n, legs, quote: () => silent }))).toMatch(/^sale-held/);
    expect(reason(await run({ need: 10n, legs, quote: () => ({ ...declined, bareRoute: null }) }))).toMatch(/^sale-held/);
  });
  it("keeps the pass's own rule at the final block", async () => {
    expect(reason(await run({ need: 10n, legs, gate: 'hf-liquidatable' }))).toBe('basket default: gate:hf-liquidatable');
  });
  it('sends nothing for a run that shows no ending', async () => {
    expect(reason(await run({ need: 10n, legs, ending: 'nothing' }))).toContain('shows no ending');
  });
});

describe('a liquidation takes the form the contract names', () => {
  const legs = [{ asset: WETH, pledged: 5_000n, floor: 1n }];
  const step: BasketStep = { step: 'liquidation' };
  it('fills only that form', async () => {
    for (const form of [LIQUIDATION_FORM.bringBack, LIQUIDATION_FORM.close]) {
      const r = await run({ need: 1_000n, legs, step, form });
      expect(reason(r)).toBe('sent sold');
      expect(r.quoted).toEqual([[WETH, 1_010n]]);
    }
  });
  it('quotes nothing when it names none, and when it cannot be read', async () => {
    const none = await run({ need: 1_000n, legs, step, form: LIQUIDATION_FORM.none });
    expect(reason(none)).toContain('names no form');
    const unread = await run({ need: 1_000n, legs, step, form: 'unread' });
    expect(reason(unread)).toContain('form unread');
    expect([...none.quoted, ...unread.quoted]).toEqual([]);
  });
  it('does not send a part sale that fails: its record opens nothing', async () => {
    expect(reason(await run({ need: 10n, legs, step, form: LIQUIDATION_FORM.bringBack, ending: 'deferred' }))).toContain('opens nothing');
    expect(reason(await run({ need: 10n, legs, step, form: LIQUIDATION_FORM.close, ending: 'deferred' }))).toBe('sent deferred');
  });
});

describe('readEnding', () => {
  const read = (step: BasketStep, ...logs: ReturnType<typeof log>[]) => readEnding(step, DIAMOND, LOAN, logs);
  const exit: BasketStep = { step: 'exit', fn: 'runBasketExit', validUntil: 1n, toleranceBps: 50 };
  it('reads each step by its own event, for this loan and this contract only', () => {
    expect(read({ step: 'liquidation' }, log('BasketReduced', { loanId: LOAN }))).toEqual({ kind: 'ending', ending: 'sold' });
    expect(read({ step: 'default' }, log('BasketDefaulted', { loanId: 8n })).kind).toBe('nothing');
    expect(readEnding({ step: 'default' }, A(9), LOAN, [log('BasketDefaulted', { loanId: LOAN })]).kind).toBe('nothing');
  });
  it('an exit run that only reports a skip did nothing', () => {
    expect(read(exit, log('StandingInstructionSkipped', { loanId: LOAN, reason: 3 }))).toEqual({
      kind: 'nothing',
      why: 'the contract would pass it over (skip code 3)',
    });
  });
  it('a period with nothing to sell is a stamp; a deferral outside the close-outs is not sent', () => {
    expect(read({ step: 'periodic' })).toEqual({ kind: 'ending', ending: 'stamped' });
    expect(read(exit, log('ForcedSaleFallbackDeferred', { loanId: LOAN, kind: 3 })).kind).toBe('nothing');
  });
});
