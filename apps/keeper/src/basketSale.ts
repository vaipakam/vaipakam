/**
 * apps/keeper: the one way a keeper pass sells a basket loan's collateral
 * (#4537 part D2). A basket loan holds two or three legs, and the contract
 * has a basket form of every step that sells one:
 *
 *   liquidator     triggerBasketLiquidation(loanId, reduce, close), of which
 *                  the contract runs the one form it names beforehand, so only
 *                  that form's quotes are filled in
 *   graceDefault   triggerBasketDefault(loanId, quotes, calls)
 *   periodicSettle settleBasketPeriodicInterest(loanId, quotes)
 *   exitRunner     runBasketExit / runBasketReduce(loanId, quotes, validUntil)
 *
 * Each takes, for every leg in the ORDER THE CONTRACT SELLS THEM (its own
 * walk, not the order the loan stores them), the amount that leg's swap routes
 * were quoted for, and refuses an amount outside the range it computes as it
 * sells (`BasketLegQuoteOutOfRange`, which names the leg and the range). Both
 * the order and a later leg's range are known only by running the step, so THE
 * QUOTES ARE FOUND BY RUNNING IT: every place starts at an amount no range
 * admits, the call is simulated, and the place the contract names is quoted
 * for the leg and inside the range it states, until the simulation runs
 * through. The contract's sizing rule is the only one there is.
 *
 * WHERE IN THE RANGE. The quotes are fixed before the call and the range
 * moves, so each amount is placed where it survives most (design ruling
 * 2026-12-22, #4537):
 *  - a close-out or a cure: the amount whose floor covers the need plus 1%,
 *    less the floors of the legs already quoted. The contract's most is the
 *    same sum at 2%, whatever the earlier legs raise, so this stays inside
 *    every range however far above its own floor each earlier leg lands. A leg after one that covers the
 *    need only just gets a small quote as well, in case it is reached.
 *  - the interest sale and the exit: the least plus 1% of the need, and nearer
 *    the least when the contract says the sale would lower the loan's health.
 * The need and each leg's floor come from the contract's own preview; without
 * one, or when that amount is outside the range, the middle of the range is
 * taken. A quote that misses its range at the final block (the price moved, or
 * two like legs changed places) is not resent: the whole attempt is made again
 * at once from a new preview.
 *
 * WHAT A STEP CAME TO is read from its events, never from its success alone:
 *
 *  - a sale: the step's own event.
 *  - `ForcedSaleFallbackDeferred`: a close-out whose routes failed. The
 *    contract undoes the sale and records the failure, and only a second
 *    failure ten minutes later (`LibFallbackGate`) opens the in-kind close, so
 *    the first is SENT: it is what starts the clock (#3538). A failed sale of
 *    a PART starts no clock (its event names no opening time), so it is not
 *    sent: it would only spend gas.
 *  - `BasketInKindSplit`: the lender receives collateral itself.
 *    Either failure is sent only as `failedSale.ts` allows: every venue
 *    answered about every leg the call quotes, and no recorded failure is
 *    still waiting. A route that works by then sells instead.
 *  - `StandingInstructionSkipped`, or none of these: nothing happened, and
 *    nothing is sent.
 *
 * A LEG NO VENUE QUOTES still needs a route in the call: the contract refuses
 * an empty list outright and then records nothing. On the two close-outs, when
 * every venue answered and declined, the leg is given one real route on a
 * venue the Diamond has enabled, so the attempt the contract records is one it
 * made itself. When a venue did not answer, or none can be named, the loan is
 * passed over and alerted. The interest sale and the exit have no in-kind
 * ending to open, so for them no route is a skip.
 *
 * Nothing here reads the switch that admits NEW basket loans. A basket loan
 * that is open is served whether or not another may be opened.
 */
import {
  decodeErrorResult,
  encodeFunctionData,
  erc20Abi,
  parseEventLogs,
  type Abi,
  type Address,
  type Hex,
  type PublicClient,
} from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { summarizeFailure } from '@vaipakam/lib/errorDescription';
import { extractRevertData } from '@vaipakam/lib/revertData';
import type { CloseOutAsk } from '@vaipakam/lib/closeOutPreview';
import { judgeFailedSale } from '@vaipakam/lib/routeBuilder';
import type { AdapterCall } from '@vaipakam/lib/swapRoutes';
import { gateOf } from './attempt';
import { deadlineFetch, readPhaseClient } from './batchRead';
import { readOneAsCloseOut } from './closeOutRead';
import type { Env } from './env';
import { heldWithoutRoute, saleHeld, venueHold, type HeldSale } from './failedSale';
import type { SaleHolds } from './saleHold';
import { orchestrateServerQuotes, readKeeperRouteStanding, type ServerOrchestrationResult } from './serverQuotes';

/** The Diamond's basket steps and views, with every error the Diamond can
 *  raise and the events the endings are read from. */
export const BASKET_SALE_ABI: Abi = (DIAMOND_ABI_VIEM as Abi).filter(
  (e) =>
    e.type === 'error' ||
    (e.type === 'function' &&
      [
        'triggerBasketLiquidation',
        'triggerBasketDefault',
        'settleBasketPeriodicInterest',
        'runBasketExit',
        'runBasketReduce',
        'previewBasketPeriodic',
        'getAssetPrice',
      ].includes(e.name)) ||
    (e.type === 'event' &&
      [
        'BasketReduced',
        'BasketLiquidated',
        'BasketDefaulted',
        'BasketInKindSplit',
        'BasketPeriodicInterestSettled',
        'BasketExitRun',
        'ForcedSaleFallbackDeferred',
        'StandingInstructionSkipped',
      ].includes(e.name)),
);

/** `BasketSaleFacet.LegQuotes`: one entry per place in the contract's walk. */
export interface LegQuotes {
  quotes: bigint[];
  calls: AdapterCall[][];
}

/** The basket form of one pass's step. */
export type BasketStep =
  | { step: 'liquidation' }
  | { step: 'default' }
  | { step: 'periodic' }
  | { step: 'exit'; fn: 'runBasketExit' | 'runBasketReduce'; validUntil: bigint; toleranceBps: number };

/** What a step's simulation showed it does. */
export type BasketEnding =
  | 'sold'
  /** A period closed with nothing to sell: the borrower had paid it. */
  | 'stamped'
  /** The routes failed; the contract records it and waits. */
  | 'deferred'
  /** The lender receives collateral itself. */
  | 'in-kind';

/** What an attempt needs to quote legs. `prepare` is called once an attempt
 *  is known to be on a basket loan, so a run without one costs nothing. It
 *  reads through the attempt's own client, so an attempt never decides on two
 *  providers' answers. */
export interface BasketRoutes {
  prepare: (reads: PublicClient, cutoff: number) => Promise<LegQuoter>;
}

export interface LegQuoter {
  quote: (leg: Address, principal: Address, amount: bigint, slippageBps?: number) => Promise<ServerOrchestrationResult>;
}

/** A sendable basket step: the call, and what it was judged on. */
export interface JudgedBasket {
  kind: 'send';
  data: Hex;
  ending: BasketEnding;
  /** The ending follows a sale whose routes failed, rather than a leg the
   *  contract could not price. */
  afterFailedSale: boolean;
  /** One line for the log: the legs quoted and the ending. */
  note: string;
  /** How many routes the call carries over all its legs. */
  routes: number;
}

export type BasketSkipped = { kind: 'skipped'; reason: string; held?: HeldSale };

/** Requests one basket attempt may add to its run's budget: up to three legs
 *  quoted on every venue, a simulation per round, the gate, and one more try
 *  when a quote missed its range. */
export const BASKET_EXTRA_REQUESTS = 75;

/** The live routes: the shared quote builder over one roster read. Each pass
 *  builds them only where its own basket step is armed
 *  (`BASKET_SERVICING_ENABLED`, asked with `subStepArmed` in the pass, where
 *  the step ledger reads which pass runs under which switch). */
export function basketRoutes(
  env: Env,
  o: {
    chainId: number;
    diamond: Address;
    keeper: Address;
    fetchFn?: typeof fetch;
    /** Called as an attempt starts, to widen the run's request budget. */
    onPrepare?: () => void;
  },
): BasketRoutes {
  return {
    async prepare(reads, cutoff) {
      o.onPrepare?.();
      const client = readPhaseClient(reads, cutoff);
      const standing = await readKeeperRouteStanding(env, client, o.chainId, o.diamond, o.keeper);
      return {
        quote: (leg, principal, amount, slippageBps) =>
          orchestrateServerQuotes(
            env,
            client,
            {
              chainId: o.chainId,
              diamond: o.diamond,
              sellToken: leg,
              buyToken: principal,
              sellAmount: amount,
              txOrigin: o.keeper,
              ...(slippageBps !== undefined ? { slippageBps } : {}),
              fetchFn: deadlineFetch(o.fetchFn ?? ((input, init) => fetch(input, init)), cutoff),
            },
            standing,
          ),
      };
    },
  };
}

/** Rounds of simulating and quoting one attempt may take: every leg once, two
 *  re-quotes for a range that moved with what the earlier legs raised, and the
 *  run that goes through. */
export const MAX_QUOTE_ROUNDS = 6;

const MAX_UINT256 = (1n << 256n) - 1n;

/** The form of liquidation the contract names for a loan
 *  (`LiquidationFormFacet`): sell a part to bring the loan back, or close it. */
export const LIQUIDATION_FORM = { none: 0, bringBack: 1, close: 2 } as const;
export type LiquidationForm = typeof LIQUIDATION_FORM.bringBack | typeof LIQUIDATION_FORM.close;

/** Every place at an amount no range admits, each its own, so the contract's
 *  echo of the amount names the place. */
export function openingSet(legs: number): LegQuotes {
  return {
    quotes: Array.from({ length: legs }, (_, k) => MAX_UINT256 - BigInt(k)),
    calls: Array.from({ length: legs }, () => []),
  };
}

const NO_QUOTES: LegQuotes = { quotes: [], calls: [] };

/** The step's call. `form` is the liquidation form the contract named; the
 *  other form's quotes go empty, since the contract does not read them. */
export function encodeBasketStep(step: BasketStep, loanId: bigint, set: LegQuotes, form: LiquidationForm = LIQUIDATION_FORM.close): Hex {
  const abi = BASKET_SALE_ABI;
  switch (step.step) {
    case 'liquidation':
      return encodeFunctionData({
        abi,
        functionName: 'triggerBasketLiquidation',
        args: form === LIQUIDATION_FORM.bringBack ? [loanId, set, NO_QUOTES] : [loanId, NO_QUOTES, set],
      });
    case 'default':
      return encodeFunctionData({ abi, functionName: 'triggerBasketDefault', args: [loanId, set.quotes, set.calls] });
    case 'periodic':
      return encodeFunctionData({ abi, functionName: 'settleBasketPeriodicInterest', args: [loanId, set] });
    case 'exit':
      return encodeFunctionData({ abi, functionName: step.fn, args: [loanId, set, step.validUntil] });
  }
}

interface SimLog {
  address: Address;
  topics: readonly Hex[];
  data: Hex;
}

type Simulated =
  | { kind: 'ran'; logs: readonly SimLog[] }
  | { kind: 'range'; asset: Address; quoted: bigint; least: bigint; most: bigint }
  | { kind: 'lowers-health'; asset: Address }
  | { kind: 'refused'; why: string };

/** One run of the step at `blockNumber`. A node that cannot simulate, or that
 *  ran the call without reporting its events, has shown nothing. */
async function simulateStep(
  client: PublicClient,
  account: Address,
  to: Address,
  data: Hex,
  blockNumber: bigint,
): Promise<Simulated> {
  let result: { status: string; logs?: readonly SimLog[]; data?: Hex; error?: unknown } | undefined;
  try {
    const { results } = await client.simulateCalls({ account, calls: [{ to, data }], blockNumber });
    result = results[0] as typeof result;
  } catch (err) {
    return { kind: 'refused', why: `simulation unanswered: ${summarizeFailure(err)}` };
  }
  if (result === undefined) return { kind: 'refused', why: 'simulation empty' };
  if (result.status === 'success') {
    return result.logs === undefined
      ? { kind: 'refused', why: 'simulation reported no events' }
      : { kind: 'ran', logs: result.logs };
  }
  const revert = (result.data && result.data !== '0x' ? result.data : extractRevertData(result.error)) as Hex | undefined;
  if (revert === undefined) return { kind: 'refused', why: 'simulation reverted' };
  try {
    const e = decodeErrorResult({ abi: BASKET_SALE_ABI, data: revert });
    if (e.errorName === 'BasketLegLowersHealth') return { kind: 'lowers-health', asset: (e.args as readonly [bigint, Address])[1] };
    if (e.errorName !== 'BasketLegQuoteOutOfRange') return { kind: 'refused', why: `simulation ${e.errorName}` };
    const [, asset, quoted, least, most] = e.args as readonly [bigint, Address, bigint, bigint, bigint];
    return { kind: 'range', asset, quoted, least, most };
  } catch {
    return { kind: 'refused', why: `simulation reverted ${revert.slice(0, 10)}` };
  }
}

/** What the simulated events say the step did, or why it is not one to send. */
export type EndingRead =
  | { kind: 'ending'; ending: BasketEnding; failedLeg?: Address }
  | { kind: 'nothing'; why: string };

export function readEnding(step: BasketStep, diamond: Address, loanId: bigint, logs: readonly SimLog[]): EndingRead {
  const mine = parseEventLogs({
    abi: BASKET_SALE_ABI,
    logs: logs.filter((l) => l.address.toLowerCase() === diamond.toLowerCase()) as never,
  }) as unknown as { eventName: string; args: Record<string, unknown> }[];
  const find = (name: string) => mine.find((e) => e.eventName === name && e.args.loanId === loanId);
  const done: Record<BasketStep['step'], readonly string[]> = {
    liquidation: ['BasketReduced', 'BasketLiquidated'],
    default: ['BasketDefaulted'],
    periodic: ['BasketPeriodicInterestSettled'],
    exit: ['BasketExitRun'],
  };
  if (done[step.step].some((name) => find(name) !== undefined)) {
    const split = find('BasketInKindSplit');
    return split === undefined
      ? { kind: 'ending', ending: 'sold' }
      : { kind: 'ending', ending: 'in-kind', failedLeg: split.args.failedAsset as Address };
  }
  const deferred = find('ForcedSaleFallbackDeferred');
  if (deferred !== undefined) {
    if (!hasFallback(step)) return { kind: 'nothing', why: 'a deferral this step has no gate for' };
    return deferred.args.fallbackOpensAt === 0n
      ? { kind: 'nothing', why: 'the part sale fails and its record opens nothing' }
      : { kind: 'ending', ending: 'deferred' };
  }
  if (step.step === 'periodic') return { kind: 'ending', ending: 'stamped' };
  const skipped = find('StandingInstructionSkipped');
  return {
    kind: 'nothing',
    why: skipped === undefined ? 'the run shows no ending for this loan' : `the contract would pass it over (skip code ${String(skipped.args.reason)})`,
  };
}

/** Whether the step has an in-kind close behind the contract's gate. */
function hasFallback(step: BasketStep): boolean {
  return step.step === 'liquidation' || step.step === 'default';
}

/** One leg of the contract's plan, as the previews state it. */
interface PlanLeg {
  asset: Address;
  pledged: bigint;
  floorBps: bigint;
  sell: bigint;
  floor: bigint;
}

/** What the quotes are to raise, and each leg's floor for what it sells. */
export interface SalePlan {
  need: bigint;
  legs: readonly PlanLeg[];
}

/** The amount of `leg` whose floor is worth `value`, rounded up; null when the
 *  plan sells none of it, so its rate is not known. */
function unitsFor(leg: PlanLeg | undefined, value: bigint): bigint | null {
  if (leg === undefined || leg.sell === 0n || leg.floor === 0n) return null;
  return value <= 0n ? 0n : (value * leg.sell + leg.floor - 1n) / leg.floor;
}

/** What `amount` of `leg` is worth at its floor. */
function floorOf(leg: PlanLeg | undefined, amount: bigint): bigint {
  return leg === undefined || leg.sell === 0n ? 0n : (amount * leg.floor) / leg.sell;
}

function planLeg(plan: SalePlan | null, asset: Address): PlanLeg | undefined {
  return plan?.legs.find((l) => l.asset.toLowerCase() === asset.toLowerCase());
}

/** How the amount in a stated range is chosen; see the module header. */
export type Placement =
  /** Need plus 1%, less the floors already quoted (`assured`). */
  | { rule: 'cover'; assured: bigint }
  /** The least, plus this share of the need in basis points. */
  | { rule: 'low'; bps: bigint };

/** The amount to quote for a stated range. Never one another place already
 *  carries (`taken`), so the contract's echo keeps naming one place. */
export function amountInRange(
  range: { least: bigint; most: bigint },
  plan: SalePlan | null,
  asset: Address,
  placement: Placement,
  taken: readonly bigint[],
): bigint {
  const { least, most } = range;
  const leg = planLeg(plan, asset);
  let want: bigint | null = null;
  if (plan !== null && placement.rule === 'cover') {
    const units = unitsFor(leg, (plan.need * 101n) / 100n - placement.assured);
    // The whole leg where that is smaller than what the rule asks.
    want = units !== null && leg !== undefined && units > leg.pledged ? leg.pledged : units;
  } else if (plan !== null && placement.rule === 'low') {
    const units = unitsFor(leg, (plan.need * placement.bps) / 10_000n);
    want = units === null ? null : least + units;
  }
  const base = want !== null && want >= least && want <= most ? want : least + (most - least) / 2n;
  for (const d of [0n, 1n, -1n, 2n, -2n]) {
    const a = base + d;
    if (a >= least && a <= most && !taken.includes(a)) return a;
  }
  return base;
}

export interface BasketJudgeDeps {
  /** The attempt's cutoff-bound reader. */
  client: PublicClient;
  keeper: Address;
  diamond: Address;
  routes: BasketRoutes;
  readCutoff: number;
  /** How long a close-out's failing sale has been held for a silent venue.
   *  A step that records no failure gives `ENDLESS_HOLDS`. */
  holds: SaleHolds;
  /** The pass's own rule for the loan at a block (whose it is, its sale
   *  hold): null when it may go on. Asked at the final block, through the
   *  attempt's own gate client. */
  gate: (gate: PublicClient, blockNumber: bigint) => Promise<string | null>;
  /** Why an accepted sale of the lender's position stops a settlement in
   *  kind, or null. Asked only before one, at the final block. */
  saleHold: (gate: PublicClient, blockNumber: bigint) => Promise<string | null>;
}

/** Attempts one run may make on a loan whose quotes missed their range. */
const MAX_TRIES = 2;

interface BasketLoan {
  loanId: bigint;
  principalAsset: Address;
  legs: readonly Address[];
}

/**
 * Judge one basket loan's step: find its quotes by running it, then run it
 * again at one fresh block together with the pass's own rule, and give the
 * call to send only when that run shows an ending this module sends.
 */
export async function judgeBasketStep(
  deps: BasketJudgeDeps,
  loan: BasketLoan,
  step: BasketStep,
): Promise<JudgedBasket | BasketSkipped> {
  const quoter = await deps.routes.prepare(deps.client, deps.readCutoff);
  let last: BasketSkipped = { kind: 'skipped', reason: `basket ${step.step}: not tried` };
  for (let i = 0; i < MAX_TRIES; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const judged = await judgeOnce(deps, quoter, loan, step);
    if (judged.kind !== 'missed') return judged;
    last = { kind: 'skipped', reason: judged.reason };
  }
  return last;
}

/** One quoted place: the leg the contract named there, and its quote. */
interface Placed {
  asset: Address;
  amount: bigint;
  least: bigint;
  most: bigint;
  quote: ServerOrchestrationResult | null;
}

async function judgeOnce(
  deps: BasketJudgeDeps,
  quoter: LegQuoter,
  loan: BasketLoan,
  step: BasketStep,
): Promise<JudgedBasket | BasketSkipped | { kind: 'missed'; reason: string }> {
  const { client, keeper, diamond } = deps;
  const { loanId } = loan;
  const skip = (reason: string): BasketSkipped => ({ kind: 'skipped', reason: `basket ${step.step}: ${reason}` });

  const startBlock = await client.getBlockNumber({ cacheTime: 0 });
  const planned = await readPlan(client, diamond, loanId, step, startBlock);
  if (planned.kind === 'none') return skip(planned.why);
  const { plan, form } = planned;

  const set = openingSet(loan.legs.length);
  const placed: (Placed | undefined)[] = set.quotes.map(() => undefined);
  const encode = () => encodeBasketStep(step, loanId, set, form);
  const quoteLeg = (asset: Address, amount: bigint) =>
    quoter.quote(asset, loan.principalAsset, amount, step.step === 'exit' ? step.toleranceBps : undefined);

  /** Quote `p` and put it at its place; the skip when it can have no route. */
  const place = async (k: number, p: Omit<Placed, 'quote'>): Promise<BasketSkipped | null> => {
    let quote: ServerOrchestrationResult | null = null;
    let calls: AdapterCall[] = [];
    // A leg with nothing to sell takes no route.
    if (p.amount > 0n) {
      quote = await quoteLeg(p.asset, p.amount);
      calls = [...quote.calls];
      if (calls.length === 0) {
        const real = hasFallback(step) ? quote.bareRoute : null;
        if (real === null) {
          const why = `no venue quoted leg ${p.asset} sell=${p.amount} (failed: ${quote.failed.join(',') || 'none listed'})`;
          return { kind: 'skipped', ...heldWithoutRoute(`basket ${step.step}`, why, [quote]) };
        }
        calls = [real];
      }
    }
    set.quotes[k] = p.amount;
    set.calls[k] = calls;
    placed[k] = { ...p, quote };
    return null;
  };
  /** Every amount the call carries but this place's own. */
  const taken = (k: number) => set.quotes.filter((_, j) => j !== k);
  /** The floors of what the call sells before place `before`. */
  const assured = (before: number) =>
    placed.slice(0, before).reduce((sum, p) => sum + (p === undefined ? 0n : floorOf(planLeg(plan, p.asset), p.amount)), 0n);

  let ran = false;
  let lowered = false;
  for (let round = 0; round < MAX_QUOTE_ROUNDS && !ran; round += 1) {
    // eslint-disable-next-line no-await-in-loop
    const sim = await simulateStep(client, keeper, diamond, encode(), startBlock);
    if (sim.kind === 'refused') return skip(sim.why);
    if (sim.kind === 'ran') {
      ran = true;
      break;
    }
    let k: number;
    let range: { least: bigint; most: bigint };
    let placement: Placement;
    if (sim.kind === 'lowers-health') {
      // Extra collateral sold pays no debt on the interest sale, so a high
      // quote can lower health where one nearer the least does not. Once.
      k = placed.findIndex((p) => p?.asset.toLowerCase() === sim.asset.toLowerCase());
      const p = placed[k];
      if (lowered || hasFallback(step) || p === undefined) return skip('simulation BasketLegLowersHealth');
      lowered = true;
      range = p;
      placement = { rule: 'low', bps: 10n };
    } else {
      k = set.quotes.indexOf(sim.quoted);
      if (k < 0) return skip(`the contract named an amount this call does not carry (leg ${sim.asset})`);
      range = sim;
      placement = hasFallback(step) ? { rule: 'cover', assured: assured(k) } : { rule: 'low', bps: 100n };
    }
    // eslint-disable-next-line no-await-in-loop
    const refused = await place(k, {
      asset: sim.asset,
      amount: amountInRange(range, plan, sim.asset, placement, taken(k)),
      least: range.least,
      most: range.most,
    });
    if (refused !== null) return refused;
  }
  if (!ran) return skip(`the leg amounts did not settle in ${MAX_QUOTE_ROUNDS} rounds`);

  // A leg that covers the need only just may not at the settling block, and
  // the contract then goes on to the next one. Give it a quote if one can be
  // had; a quote that is not reached is ignored.
  if (hasFallback(step)) {
    const next = await standbyLeg(client, diamond, loan, plan, placed.indexOf(undefined), assured(placed.length), startBlock);
    const q = next === null ? null : await quoteLeg(next.asset, next.amount);
    if (next !== null && q !== null && q.calls.length > 0) {
      set.quotes[next.at] = next.amount;
      set.calls[next.at] = [...q.calls];
      placed[next.at] = { asset: next.asset, amount: next.amount, least: 0n, most: next.amount, quote: q };
    }
  }

  // THE FINAL GATE, at one fresh block: the pass's rule and the step itself,
  // judged together, on the provider this attempt reads from.
  const gate = gateOf(client);
  const gateBlock = await gate.getBlock({ blockTag: 'latest' });
  const blockNumber = gateBlock.number;
  if (blockNumber === null) return skip('gate: no block number');
  const data = encode();
  const [refusal, sim] = await Promise.all([
    deps.gate(gate, blockNumber),
    simulateStep(gate, keeper, diamond, data, blockNumber),
  ]);
  if (refusal !== null) return skip(`gate:${refusal}`);
  if (sim.kind === 'range') {
    return { kind: 'missed', reason: skip(`gate:quote-out-of-range leg=${sim.asset} quoted=${sim.quoted} range=[${sim.least},${sim.most}]`).reason };
  }
  if (sim.kind === 'lowers-health') return { kind: 'missed', reason: skip('gate:simulation BasketLegLowersHealth').reason };
  if (sim.kind === 'refused') return skip(`gate:${sim.why}`);
  const end = readEnding(step, diamond, loanId, sim.logs);
  if (end.kind === 'nothing') return skip(`gate:${end.why}`);

  let afterFailedSale = false;
  if (end.ending === 'deferred' || end.ending === 'in-kind') {
    const failed = end.failedLeg?.toLowerCase();
    if (end.ending === 'in-kind' && !loan.legs.some((l) => l.toLowerCase() === failed)) {
      return skip('gate:an in-kind close naming no leg of this loan');
    }
    const quoted = placed.filter((p): p is Placed & { quote: ServerOrchestrationResult } => p !== undefined && p.quote !== null);
    // An in-kind close on a leg never quoted is on one the contract could not
    // price: it took no route, and no venue's answer would change that.
    const priced = end.ending === 'deferred' || quoted.some((p) => p.asset.toLowerCase() === failed);
    afterFailedSale = priced;
    if (priced) {
      const venues = venueHold({
        loanId,
        kind: step.step === 'liquidation' ? 'liquidation' : 'default',
        holds: deps.holds,
        quotes: quoted.map((p) => p.quote),
      });
      await venues.saleFailed();
      const { verdict } = await judgeFailedSale({
        client: gate,
        diamond,
        loanId,
        blockNumber,
        ending: end.ending === 'deferred' ? 'deferred' : 'fallback',
        triesSale: quoted.length > 0,
        notHeard: venues.notHeard,
        silence: venues.silence,
        saleHold: () => deps.saleHold(gate, blockNumber),
      });
      if (verdict.act !== 'send') {
        const why = `${end.ending} close held, ${verdict.reason}`;
        return verdict.act === 'wait' && verdict.lacks === 'venues'
          ? { kind: 'skipped', reason: saleHeld(`basket ${step.step}`, why), held: venues.held() }
          : skip(why);
      }
    }
  }
  const quotedLegs = placed
    .flatMap((p, k) => (p === undefined ? [] : [`${p.asset}:${p.amount}x${set.calls[k].length}`]))
    .join('+');
  return {
    kind: 'send',
    data,
    ending: end.ending,
    afterFailedSale,
    note: `ending=${end.ending} legs=${quotedLegs || 'none'}`,
    routes: set.calls.flat().length,
  };
}

/** What the step is to raise, and for a liquidation the form it takes. `plan`
 *  is null when there is no figure: the amounts are then taken from the ranges
 *  alone. */
type PlanRead = { kind: 'plan'; plan: SalePlan | null; form?: LiquidationForm } | { kind: 'none'; why: string };

/** The contract's own plan for the step at one block. A close-out's is read as
 *  the close-out itself would price it; the interest sale's is the ordinary
 *  view, since it keeps the ordinary price rule. A liquidation cannot be built
 *  without its form, so there an unread plan ends the attempt. */
async function readPlan(
  client: PublicClient,
  diamond: Address,
  loanId: bigint,
  step: BasketStep,
  blockNumber: bigint,
): Promise<PlanRead> {
  const ask = (kind: CloseOutAsk['kind']) => readOneAsCloseOut(client, diamond, { id: loanId, kind }, blockNumber);
  const orNull = async (read: Promise<unknown>, of: (v: never) => SalePlan): Promise<PlanRead> => {
    try {
      return { kind: 'plan', plan: toPlan(of((await read) as never)) };
    } catch {
      return { kind: 'plan', plan: null };
    }
  };
  switch (step.step) {
    case 'default':
      return orNull(ask('DefaultSale'), (v: SalePlan) => v);
    case 'periodic':
      return orNull(
        client.readContract({ address: diamond, abi: BASKET_SALE_ABI, functionName: 'previewBasketPeriodic', args: [loanId], blockNumber }),
        (v: { plan: SalePlan }) => v.plan,
      );
    case 'exit':
      return orNull(ask('ExitPlan'), (v: { plan: SalePlan }) => v.plan);
    case 'liquidation': {
      let v: { form: { form: number }; reduce: SalePlan; close: SalePlan };
      try {
        v = (await ask('ReducePlan')) as typeof v;
      } catch (err) {
        return { kind: 'none', why: `form unread: ${summarizeFailure(err)}` };
      }
      if (v.form.form === LIQUIDATION_FORM.bringBack) return { kind: 'plan', plan: toPlan(v.reduce), form: LIQUIDATION_FORM.bringBack };
      if (v.form.form === LIQUIDATION_FORM.close) return { kind: 'plan', plan: toPlan(v.close), form: LIQUIDATION_FORM.close };
      return { kind: 'none', why: 'not due: the contract names no form' };
    }
  }
}

/** A plan that sells something, or null. */
function toPlan(p: SalePlan): SalePlan | null {
  return p.need === 0n ? null : p;
}

/**
 * The leg after the last one quoted, when the quoted ones assure less
 * than the need plus 1%, and the amount that makes it up, at the plan's
 * rate, or at the contract's own price for a leg the plan sells none of. Null when there is no
 * such leg or no figure for it: the call then stands as it was judged.
 */
async function standbyLeg(
  client: PublicClient,
  diamond: Address,
  loan: BasketLoan,
  plan: SalePlan | null,
  /** The first place not quoted; none before it is empty. */
  at: number,
  assured: bigint,
  blockNumber: bigint,
): Promise<{ at: number; asset: Address; amount: bigint } | null> {
  if (plan === null || at <= 0) return null;
  const next = plan.legs[at];
  if (next === undefined || next.pledged === 0n) return null;
  const missing = (plan.need * 101n) / 100n - assured;
  if (missing <= 0n || next.floorBps >= 10_000n) return null;
  const capped = (amount: bigint) => ({ at, asset: next.asset, amount: amount > next.pledged ? next.pledged : amount });
  const planned = unitsFor(next, missing);
  if (planned !== null) return capped(planned);
  try {
    const price = async (asset: Address) => {
      const [[p, feedDecimals], decimals] = await Promise.all([
        client.readContract({ address: diamond, abi: BASKET_SALE_ABI, functionName: 'getAssetPrice', args: [asset], blockNumber }) as Promise<readonly [bigint, number]>,
        client.readContract({ address: asset, abi: erc20Abi, functionName: 'decimals', blockNumber }),
      ]);
      // Value of one unit = p / 10^(feed + token decimals).
      return { p, scale: 10n ** BigInt(Number(feedDecimals) + Number(decimals)) };
    };
    const [leg, principal] = await Promise.all([price(next.asset), price(loan.principalAsset)]);
    const amount =
      (missing * principal.p * leg.scale * 10_000n) / (principal.scale * leg.p * (10_000n - next.floorBps)) + 1n;
    return capped(amount);
  } catch {
    return null;
  }
}
