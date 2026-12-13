/**
 * #3319 — the lenders standing ready for a pair: the protocol's own list of
 * funded lending balances (`LenderIntentViewFacet.getFundedBalances`, #3811)
 * and, for each, the owner's active intents on that lending asset with what
 * each could fill now (`getOwnerAssetSlots`), read through the wallet's
 * connection and narrowed to the pair. A standing
 * intent is not an offer the borrower can take: a matching service fills a
 * request against it when the request's terms fit the lender's limits, so
 * the page states what is ready and never promises a fill.
 */
import type { Abi, PublicClient } from 'viem';
import { AdminFacetABI, AggregatorAdapterFactoryFacetABI, LenderIntentFacetABI, LenderIntentViewFacetABI } from '@vaipakam/contracts/abis';
import type { LifecycleTerms } from '../post/postModel';
import { CONFIG } from './reads';

const INTENT = LenderIntentFacetABI as Abi;
/** The standing-intent reads (split off LenderIntentFacet). */
const INTENT_VIEW = LenderIntentViewFacetABI as Abi;
const ADMIN = AdminFacetABI as Abi;
const FACTORY = AggregatorAdapterFactoryFacetABI as Abi;

type Hex = `0x${string}`;

/** One row of `LibMetricsTypes.LenderIntentSummary`. */
export interface IntentSummary {
  owner: Hex;
  lendingAsset: Hex;
  collateralAsset: Hex;
  /** #3626 — which of the owner's intents on the pair this is (0-7). A
   *  lender may hold several, each with its own terms; all of an owner's
   *  slots on a lending asset lend from one balance (#3811). */
  slot: number;
  maxExposure: bigint;
  minRateBps: bigint;
  maxInitLtvBps: number;
  maxDurationDays: number;
  minFillAmount: bigint;
  requiresKeeperAuth: boolean;
  livePrincipal: bigint;
  /** #3811 — what this slot could lend now: the lesser of its unused
   *  exposure and its owner's lending balance in the asset (which every
   *  slot of the owner on the asset shares), 0 below its smallest fill. */
  couldFill: bigint;
  /** #3618 — the lend-until time (unix seconds; 0 = none). */
  lendUntil: bigint;
  /** #3619 — the intent also fills pro-rata requests. */
  acceptsProRata: boolean;
}

/** One row of `LibMetricsTypes.FundedBalance` (#3811): a lending balance
 *  the keeper feed lists, which every active intent of its owner on the
 *  asset draws on. */
export interface FundedBalance {
  owner: Hex;
  lendingAsset: Hex;
  balance: bigint;
  activeSlots: bigint;
}

/** How many funded balances one call reads, and how many calls one view makes. */
export const INTENT_PAGE = 50;
export const INTENT_PAGES = 4;

export interface IntentsRead {
  intents: IntentSummary[];
  /** Every funded lending balance the network lists, on every asset (#3811):
   *  each one backs one or more intents. */
  total: bigint;
  /** The read block's time (unix seconds): each lender's end date is
   *  counted from it, so the terms shown are as of this reading. */
  at: bigint;
  /** How many of those balances were read with their intents: fewer than
   *  `total` when the list is longer than this view reads, or when one
   *  balance's intents could not be read, which the page states. Counts
   *  balances read, so one whose intents could fill nothing now still counts. */
  scanned: number;
  /** Each read balance (key {@link balanceKey}): every intent of the owner on
   *  the asset lends from it, so what they can lend together is at most
   *  this, however many there are (#3811). */
  balances: ReadonlyMap<string, bigint>;
  /** Each network gate below, read at the same block as the list: true when
   *  it is closed, null when it could not be read. */
  closed: Record<IntentGate, boolean | null>;
  /** The owners (lower-cased) that are lending aggregators, whose intents
   *  cannot fill while the aggregator gate is closed: read only then, empty
   *  while it is open, and null when they could not be read. */
  pausedOwners: readonly string[] | null;
}

/**
 * Every network-level guard the protocol's intent fill applies, in its
 * order, and what a closed one stops: every fill (`all`: the global pause,
 * then the matching and standing-intent switches); only the protocol's own
 * matching service (`service`: the keeper pause, which the service obeys
 * while a lender or another filler may still fill); or only the intents a
 * lending aggregator owns (`aggregators`). `closedWhen` is the value that
 * closes it. Every gate is read from this one list, so a guard added here
 * reaches both the read and the verdict.
 */
export const INTENT_GATES = {
  protocolPaused: { abi: 'admin', fn: 'paused', closedWhen: true, stops: 'all' },
  matching: { abi: 'config', fn: 'getPartialFillEnabled', closedWhen: false, stops: 'all' },
  intents: { abi: 'intent', fn: 'isLenderIntentEnabled', closedWhen: false, stops: 'all' },
  keepers: { abi: 'admin', fn: 'keepersPaused', closedWhen: true, stops: 'service' },
  aggregators: { abi: 'admin', fn: 'aggregatorAdaptersPaused', closedWhen: true, stops: 'aggregators' },
} as const;

export type IntentGate = keyof typeof INTENT_GATES;

const GATE_ABI: Readonly<Record<(typeof INTENT_GATES)[IntentGate]['abi'], Abi>> = { admin: ADMIN, config: CONFIG, intent: INTENT };

/** Whether a request can be filled against the standing lenders now: every
 *  gate open (`on`); the protocol paused, so nothing is filled or posted
 *  (`halted`); a switch off, so no intent fill at all (`off`); only the
 *  matching service stopped, so a lender or another filler still may
 *  (`paused`); or not known, because a gate that decides it was unread. */
export type IntentMatching = 'on' | 'halted' | 'off' | 'paused' | 'unknown';

export function intentMatching(r: Pick<IntentsRead, 'closed' | 'pausedOwners'>): IntentMatching {
  const c = r.closed;
  if (c.protocolPaused === true) return 'halted';
  if (c.matching === true || c.intents === true) return 'off';
  if (c.protocolPaused === null || c.matching === null || c.intents === null) return 'unknown';
  if (c.keepers === true) return 'paused';
  if (c.keepers === null || c.aggregators === null || r.pausedOwners === null) return 'unknown';
  return 'on';
}

/** Every gate in {@link INTENT_GATES}, read at `blockNumber`: true when it
 *  is closed, null when it could not be read. One reading for the borrow
 *  side's standing lenders and the lender's own Auto-lend setup, so the two
 *  never disagree on whether intents fill. */
export async function readIntentGates(client: PublicClient, diamond: Hex, blockNumber: bigint): Promise<Record<IntentGate, boolean | null>> {
  const gateKeys = Object.keys(INTENT_GATES) as IntentGate[];
  const values = await Promise.all(
    gateKeys.map((k) => {
      const g = INTENT_GATES[k];
      return (client.readContract({ address: diamond, abi: GATE_ABI[g.abi], functionName: g.fn, blockNumber }) as Promise<boolean>).then(
        (v) => v === g.closedWhen,
        (): boolean | null => null,
      );
    }),
  );
  return Object.fromEntries(gateKeys.map((k, i) => [k, values[i]])) as Record<IntentGate, boolean | null>;
}

/**
 * Reads the network's active lender intents, up to the view's cap, and
 * every gate a fill against them passes. Everything is read at one block:
 * the list is a swap-and-pop set, so pages read at different blocks could
 * skip an intent that moved between them and still look complete, and a
 * gate read at another block could describe a different moment.
 */
export async function readLenderIntents(client: PublicClient, diamond: Hex, opts: { includeEmpty?: boolean } = {}): Promise<IntentsRead> {
  const blockNumber = await client.getBlockNumber();
  const atRead = client.getBlock({ blockNumber }).then((b) => b.timestamp);
  const read = <T>(abi: Abi, functionName: string, args?: readonly unknown[]) =>
    client.readContract({ address: diamond, abi, functionName, args, blockNumber }) as Promise<T>;
  const gatesRead = readIntentGates(client, diamond, blockNumber);
  const intents: IntentSummary[] = [];
  const balances = new Map<string, bigint>();
  let total = 0n;
  let scanned = 0;
  for (let page = 0; page < INTENT_PAGES; page++) {
    const offset = BigInt(page * INTENT_PAGE);
    const [rows, all] = await read<readonly [readonly FundedBalance[], bigint]>(INTENT_VIEW, 'getFundedBalances', [offset, BigInt(INTENT_PAGE)]);
    total = all;
    // Each listed balance, then the owner's intents on that asset, at the
    // same block. A slot whose lend-until time has closed, or whose share of
    // the balance is below its smallest fill, could fill nothing now and is
    // left out, unless the caller asks for every slot (`includeEmpty`): a
    // slot that buys an existing loan is judged on the loan's price, not on
    // what it could lend new, so the cash-out door keeps it. A balance whose intents could not be read is not counted as
    // read, so the list reads as incomplete rather than as fewer lenders.
    const slots = await Promise.allSettled(rows.map((b) => read<readonly IntentSummary[]>(INTENT_VIEW, 'getOwnerAssetSlots', [b.owner, b.lendingAsset])));
    slots.forEach((r, k) => {
      if (r.status !== 'fulfilled') return;
      const b = rows[k]!;
      balances.set(balanceKey(b.owner, b.lendingAsset), b.balance);
      intents.push(...(opts.includeEmpty ? r.value : r.value.filter((i) => i.couldFill > 0n)));
      scanned += 1;
    });
    if (offset + BigInt(INTENT_PAGE) >= all) break;
  }
  const closed = await gatesRead;
  let pausedOwners: string[] | null = [];
  if (closed.aggregators === true) {
    const owners = [...new Set(intents.map((i) => i.owner.toLowerCase()))];
    try {
      const flags = await Promise.all(owners.map((o) => read<boolean>(FACTORY, 'isAggregatorAdapter', [o])));
      pausedOwners = owners.filter((_, i) => flags[i]);
    } catch {
      pausedOwners = null;
    }
  }
  const at = await atRead;
  return { intents, total, at, scanned, balances, closed, pausedOwners };
}

/** The key of one owner's lending balance in one asset (#3811). */
export function balanceKey(owner: string, lendingAsset: string): string {
  return `${owner.toLowerCase()}:${lendingAsset.toLowerCase()}`;
}

/** What lenders hold ready for one pair, from their intents on it. */
export interface StandingReady {
  /** Lenders on the pair with something ready to lend. A lender with
   *  several intents on the pair (#3626) is counted once. */
  lenders: number;
  /** The most any ONE of them can lend now: the smaller of its un-lent
   *  capital and the room left under its exposure cap. A request is filled
   *  from one intent, so a sum across lenders is not an amount one request
   *  can draw, and none is given. */
  largest: bigint;
  /** The lowest rate floor among them. */
  minRateBps: bigint;
  /** The longest term any of them can fill now (each lender's term limit,
   *  shortened by its end date), and the highest loan-to-value any accepts. */
  maxDays: number;
  maxLtvBps: number;
}

const same = (a: Hex, b: Hex) => a.toLowerCase() === b.toLowerCase();

const DAY = 86_400n;

/**
 * #3618 — the longest term an intent can still fill at time `at`: its own
 * term limit, shortened by its end date when it has one. The protocol fills
 * only a loan whose agreed end (now plus the term in whole days) falls at or
 * before that date, so this is the same rule read at one moment; 0 when not
 * even a one-day loan fits.
 */
export function intentTermDays(i: Pick<IntentSummary, 'maxDurationDays' | 'lendUntil'>, at: bigint): number {
  if (i.lendUntil === 0n) return i.maxDurationDays;
  if (i.lendUntil <= at) return 0;
  const left = (i.lendUntil - at) / DAY;
  return left < BigInt(i.maxDurationDays) ? Number(left) : i.maxDurationDays;
}

/**
 * Narrows the read to the pair; null when no lender stands ready on it. The
 * reader's own intents are left out (`exclude`): the protocol refuses a match
 * whose two sides share a creator, so they can never fill the reader's own
 * request. So are the intents of `unavailable` owners (a lending aggregator
 * while aggregators are paused), which cannot fill now. `limited` keeps only
 * the intents whose lender lets only fillers it has chosen fill against them
 * (`requiresKeeperAuth`, true) or only the rest, which any filler may fill
 * (false); left out, it keeps both. The two are stated apart, because
 * whether the matching service is among a lender's chosen fillers is not
 * something this read knows.
 */
export function standingReady(
  intents: readonly IntentSummary[],
  lending: Hex,
  collateral: Hex,
  at: bigint,
  opts: { exclude?: Hex | null; limited?: boolean; unavailable?: readonly string[] | null; request?: IntentRequestTerms } = {},
): StandingReady | null {
  const { exclude, limited, unavailable, request } = opts;
  let out: StandingReady | null = null;
  const owners = new Set<string>();
  for (const i of intents) {
    if (!same(i.lendingAsset, lending) || !same(i.collateralAsset, collateral)) continue;
    if (exclude && same(i.owner, exclude)) continue;
    if (limited !== undefined && i.requiresKeeperAuth !== limited) continue;
    if (unavailable?.includes(i.owner.toLowerCase())) continue;
    // A request this lender's terms refuse (pro-rata without its opt-in) is
    // not one it can fill.
    if (request !== undefined && intentTermsBlock(i, request) !== null) continue;
    const days = intentTermDays(i, at);
    if (days === 0) continue;
    const room = i.maxExposure > i.livePrincipal ? i.maxExposure - i.livePrincipal : 0n;
    const ready = room < i.couldFill ? room : i.couldFill;
    // Less than the lender's smallest fill cannot be lent at all.
    if (ready === 0n || ready < i.minFillAmount) continue;
    if (out === null) out = { lenders: 0, largest: 0n, minRateBps: i.minRateBps, maxDays: 0, maxLtvBps: 0 };
    owners.add(i.owner.toLowerCase());
    out.lenders = owners.size;
    if (ready > out.largest) out.largest = ready;
    if (i.minRateBps < out.minRateBps) out.minRateBps = i.minRateBps;
    if (days > out.maxDays) out.maxDays = days;
    if (i.maxInitLtvBps > out.maxLtvBps) out.maxLtvBps = i.maxInitLtvBps;
  }
  return out;
}

/** A request's lifecycle terms, as the protocol call states them
 *  (`lifecycleTerms`), widened so any value can be checked. */
export type IntentRequestTerms = { [K in keyof LifecycleTerms]: LifecycleTerms[K] extends boolean ? boolean : number };

/** Why no standing intent can fill a request, whatever the lender's own
 *  limits. */
export type IntentRequestBlock = 'pro-rata' | 'partial-repay' | 'prepay-listing' | 'cadence';

/**
 * One check per lifecycle term, in the order the protocol's intent fill
 * applies them (#3619): pro-rata interest only from an intent that opted in
 * (`LenderIntentFullTermRequired`), partial repayment only on pro-rata
 * interest (`LenderIntentPartialRepayNotAllowed`), and then no listing
 * consent and no interest schedule, which no intent carries
 * (`LifecycleTermsMismatch`). Keyed by the terms the protocol call carries,
 * so a new term there is a type error here until it has a check.
 */
const INTENT_TERM_CHECKS: {
  readonly [K in keyof IntentRequestTerms]: (v: IntentRequestTerms[K], t: IntentRequestTerms, acceptsProRata: boolean) => IntentRequestBlock | null;
} = {
  useFullTermInterest: (v, _t, acceptsProRata) => (v || acceptsProRata ? null : 'pro-rata'),
  allowsPartialRepay: (v, t) => (v && t.useFullTermInterest ? 'partial-repay' : null),
  allowsPrepayListing: (v) => (v ? 'prepay-listing' : null),
  periodicInterestCadence: (v) => (v !== 0 ? 'cadence' : null),
};

/** Why this intent cannot fill a request with these terms; null when its
 *  terms allow it. */
export function intentTermsBlock(i: Pick<IntentSummary, 'acceptsProRata'>, t: IntentRequestTerms): IntentRequestBlock | null {
  for (const key of Object.keys(INTENT_TERM_CHECKS) as (keyof IntentRequestTerms)[]) {
    const check = INTENT_TERM_CHECKS[key] as (v: IntentRequestTerms[typeof key], t: IntentRequestTerms, a: boolean) => IntentRequestBlock | null;
    const block = check(t[key], t, i.acceptsProRata);
    if (block !== null) return block;
  }
  return null;
}

/** Why no standing intent can fill a request with these terms, whatever the
 *  lenders opted into; null when some intent could. A pro-rata request is
 *  not refused here: it depends on the lenders, so {@link standingReady}
 *  with the request counts only the ones that opted in. */
export function intentRequestBlock(t: IntentRequestTerms): IntentRequestBlock | null {
  return intentTermsBlock({ acceptsProRata: true }, t);
}
