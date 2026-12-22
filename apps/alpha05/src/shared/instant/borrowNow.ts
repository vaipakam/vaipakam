/**
 * #3761 — "Borrow now" (`DefaultPathsDesign.md` §4, `InstantMarketDesign.md`).
 *
 * The borrower states the amount, the collateral, the term and the highest
 * rate. The app lists the standing sources that could fill it on the pair,
 * cheapest first (Auto-lend slots whose owners gave the instant market's
 * fills consent, and lender offers that charge interest by time), and asks
 * the protocol itself what `borrowInstant` would do with them in this block:
 * a simulation from the borrower's wallet. What is shown is what that call
 * does, labelled as what this block gives; the form simulates again right
 * before signing, and the transaction carries the figure shown as the least
 * it accepts (`minTotal`), so it cannot deliver less.
 *
 * The protocol's own preview for the borrower's entry is not built yet
 * (`InstantMarketDesign.md` §11); when it is, the read moves to it.
 *
 * Collateral comes from the borrower's free vault balance first, then from
 * the wallet, which needs an approval of exactly the wallet's part. Until that
 * approval exists a plain simulation would see every source refuse for want
 * of it, so the simulation is asked with the approval in place as a state
 * override (`allowanceOverride`); where the token's allowance cannot be
 * located that way, the figure is stated as not known until the approval is
 * given, never guessed.
 */
import { decodeEventLog, formatUnits, type Abi, type Log, type PublicClient } from 'viem';
import { InstantMarketFacetABI } from '@vaipakam/contracts/abis';
import type { InstantBorrowRequest, InstantBorrowResult, InstantPreviewResult, InstantSource } from '../abi/contractStructs';
import { FILL_AON, type StoredOffer } from '../offers/acceptTerms';
import type { RiskNeed } from '../risk/riskAccess';
import type { LifTerms } from '../offers/initiationFee';
import { balanceKey, intentTermDays, type IntentSummary } from '../offers/intents';
import { DEFAULT_INPUT, parseAmount, parseDays, parseRateBps, type ParseError, type PostInput } from '../post/postModel';
import type { Grouping, SignedSource, SignedState } from './signedSources';
import { NO_STAMP_BOUND, type StampBound } from '../risk/stampBound';
import type { OpeningStamp } from '../risk/openingStamp';
import type { AssetClass } from '../offers/assets';

type Hex = `0x${string}`;

export const INSTANT_MARKET = InstantMarketFacetABI as Abi;

/** `InstantMarketFacet.KIND_FIXED`: the only kind the market fills today. */
export const KIND_FIXED = 0;

/** One source as `borrowInstant` takes it: kind 0 = an Auto-lend slot
 *  (`owner`, `slot`), kind 1 = a lender offer (`offerId`). Typed from the
 *  compiled ABI, so the struct cannot drift from the contract. */
export type { InstantSource };

/** A source with what the app read about it, to order the list. */
export interface Candidate {
  source: InstantSource;
  rateBps: bigint;
  /** What it could lend now, as read (the protocol decides). For an
   *  Auto-lend slot this is the slot's own figure, capped at its owner's
   *  whole lending balance; {@link replayFills} then draws that balance
   *  fill by fill, as the protocol does. */
  room: bigint;
  /** Set on an Auto-lend slot whose owner's lending balance was read: the
   *  balance it shares with the owner's other slots on the asset (#3811),
   *  and the smallest fill the slot takes. */
  shared?: SharedBalance;
  /** Set on an all-or-nothing lender offer: it lends `room`, its whole
   *  amount, in one fill or not at all, so the protocol refuses it once
   *  less than that is still wanted. */
  whole?: true;
  /** Set on a lender offer filled in parts: the least it lends in one fill,
   *  below which the protocol's match refuses it. */
  least?: bigint;
}

/** An owner's one lending balance on an asset, as a slot draws on it. */
export interface SharedBalance {
  /** {@link balanceKey} of the owner and lending asset. */
  key: string;
  /** The whole balance, as read. */
  balance: bigint;
  /** The slot's smallest fill: below it the slot is left out. */
  minFill: bigint;
}

const ZERO: Hex = '0x0000000000000000000000000000000000000000';
const same = (a: Hex, b: Hex) => a.toLowerCase() === b.toLowerCase();

/**
 * The Auto-lend slots on the pair that could take this borrow, before their
 * instant-market consent is read: not the borrower's own, open to any
 * filler, taking interest by time, at or under the rate limit, and with a
 * term long enough. Room is not judged here: it depends on which of an
 * owner's slots consent, so {@link allocateSlots} sizes it afterwards.
 */
export function eligibleSlots(
  intents: readonly IntentSummary[],
  lending: Hex,
  collateral: Hex,
  at: bigint,
  borrower: Hex,
  termDays: number,
  maxRateBps: bigint,
): IntentSummary[] {
  return intents.filter(
    (i) =>
      same(i.lendingAsset, lending) &&
      same(i.collateralAsset, collateral) &&
      !same(i.owner, borrower) &&
      !i.requiresKeeperAuth &&
      i.acceptsProRata &&
      i.minRateBps <= maxRateBps &&
      intentTermDays(i, at) >= termDays &&
      termDays <= i.maxDurationDays,
  );
}

/**
 * The room each slot can offer on its own, given only slots whose owner
 * consented to instant fills. Pass the consenting slots alone: a slot
 * without consent must not take a share of its owner's balance, or a
 * cheaper slot the market cannot fill would crowd out a sibling it can.
 *
 * Each room is the lowest of the slot's exposure room, what it could fill,
 * the amount `wanted` (the protocol never fills a slot past what is still
 * wanted) and its owner's whole lending balance (`balances`, keyed by
 * {@link balanceKey}). A slot whose smallest fill is above that is left out.
 *
 * An owner's slots on the asset all lend from that one balance (#3811), but
 * which of them draws it, and how much, depends on the order and on what the
 * fills before it took, so no split is made here: each slot carries the
 * balance it shares, every slot stays in the list as a fallback for its
 * siblings, and {@link replayFills} draws the balance fill by fill. An owner
 * whose balance was not read is taken at each slot's own figure, which the
 * protocol still bounds.
 */
export function allocateSlots(
  consenting: readonly IntentSummary[],
  balances: ReadonlyMap<string, bigint> = new Map(),
  wanted?: bigint,
): Candidate[] {
  const out: Candidate[] = [];
  for (const i of consenting) {
    const key = balanceKey(i.owner, i.lendingAsset);
    const exposureRoom = i.maxExposure > i.livePrincipal ? i.maxExposure - i.livePrincipal : 0n;
    let room = exposureRoom < i.couldFill ? exposureRoom : i.couldFill;
    if (wanted !== undefined && wanted < room) room = wanted;
    const balance = balances.get(key);
    if (balance !== undefined && balance < room) room = balance;
    if (room === 0n || room < i.minFillAmount) continue;
    const source: InstantSource = { kind: 0, owner: i.owner, slot: i.slot, offerId: 0n };
    out.push(balance === undefined ? { source, rateBps: i.minRateBps, room } : { source, rateBps: i.minRateBps, room, shared: { key, balance, minFill: i.minFillAmount } });
  }
  return out;
}

/** The protocol's lifecycle "either" bits on a lender offer (#3621). */
const FLEX_PARTIAL_REPAY = 1;
const FLEX_PREPAY_LISTING = 2;

/** What the instant borrow's own request asks of a lender offer's terms. */
export interface RequestedTerms {
  termDays: number;
  allowsPartialRepay: boolean;
}

/**
 * A lender offer as a source: an open ERC-20 lender offer on the pair that
 * charges interest by time, not the borrower's own, at or under the limit,
 * and whose terms the protocol's match rule accepts for this request: a term
 * at least as long, the same partial-repayment choice (or "either"), no
 * collateral-sale listing (or "either") and no interest schedule, since the
 * instant request carries neither. An offer the match would refuse is left
 * out before the list is cut to the protocol's limit, so it cannot crowd
 * out one that can fill. `at` is the chain's time: an offer past its own
 * expiry stays listed until someone removes it, and is no source. Omitted
 * only where the caller has the chain's own standing of the order.
 */
export function offerCandidate(
  offerId: bigint,
  o: StoredOffer,
  lending: Hex,
  collateral: Hex,
  borrower: Hex,
  maxRateBps: bigint,
  want: RequestedTerms,
  at?: bigint,
): Candidate | null {
  if (at !== undefined && o.expiresAt !== 0n && at >= o.expiresAt) return null;
  if (o.accepted || o.offerType !== 0 || o.assetType !== 0) return null;
  if (!same(o.lendingAsset as Hex, lending) || !same(o.collateralAsset as Hex, collateral)) return null;
  if (same(o.creator, borrower) || o.useFullTermInterest) return null;
  if (o.interestRateBps > maxRateBps) return null;
  if (BigInt(want.termDays) > o.durationDays) return null;
  if (o.allowsPartialRepay !== want.allowsPartialRepay && (o.lifecycleFlex & FLEX_PARTIAL_REPAY) === 0) return null;
  if (o.allowsPrepayListing && (o.lifecycleFlex & FLEX_PREPAY_LISTING) === 0) return null;
  if (o.periodicInterestCadence !== 0) return null;
  const source: InstantSource = { kind: 1, owner: ZERO, slot: 0, offerId };
  // An all-or-nothing offer lends its whole amount or nothing, as the
  // protocol sizes it; any other mode lends what is left under its ceiling.
  if (o.fillMode === FILL_AON) return o.amount === 0n ? null : { source, rateBps: o.interestRateBps, room: o.amount, whole: true };
  const cap = o.amountMax === 0n ? o.amount : o.amountMax;
  const room = cap > o.amountFilled ? cap - o.amountFilled : 0n;
  // Less left than the least it lends in one fill: no fill fits any more.
  if (room === 0n || room < o.amount) return null;
  return { source, rateBps: o.interestRateBps, room, least: o.amount };
}

/**
 * How the source list is built (BorrowingDesign §12). `best-rate`: cheapest
 * first, so each part of the amount takes the lowest rate standing.
 * `fewest-lenders`: among the sources within `spreadBps` of the cheapest,
 * the largest first, so fewer lenders (fewer loans, less gas) cover the
 * amount at a rate up to that much higher; the rest follow cheapest first.
 * The app states both and recommends neither.
 */
export type SourceOrder = { kind: 'best-rate' } | { kind: 'fewest-lenders'; spreadBps: bigint };

export const BEST_RATE: SourceOrder = { kind: 'best-rate' };

/** Terms kept in the browser by an earlier build carry no order: read them
 *  as best rate, the order every earlier build used. */
export function withOrder(t: BorrowNowTerms): BorrowNowTerms {
  return t.order && (t.order.kind === 'best-rate' || t.order.kind === 'fewest-lenders') ? t : { ...t, order: BEST_RATE };
}

const byRate = (a: Candidate, b: Candidate) => (a.rateBps !== b.rateBps ? (a.rateBps < b.rateBps ? -1 : 1) : a.room > b.room ? -1 : a.room < b.room ? 1 : 0);

/** The sources in the chosen order, at most `maxSources`: the most one
 *  borrow may name on this network now (`getInstantSourceLimit`, #3985),
 *  since a longer list is refused (`InstantTooManySources`).
 *  Each fill is priced at its own source's rate. Every source stays in the
 *  list, a lender's sibling slots included: one the protocol refuses (its
 *  smallest fill no longer fits) is skipped and the next tried, so a sibling
 *  is the fallback for it. `wanted` is the amount asked: past it a larger
 *  room makes no fewer lenders, so there the cheaper source comes first. */
export function orderSources(cands: readonly Candidate[], order: SourceOrder, maxSources: number, wanted?: bigint): Candidate[] {
  const cheap = [...cands].sort(byRate);
  if (order.kind === 'best-rate' || cheap.length === 0) return cheap.slice(0, maxSources);
  const ceiling = cheap[0]!.rateBps + order.spreadBps;
  const useful = (c: Candidate) => (wanted !== undefined && c.room > wanted ? wanted : c.room);
  const within = cheap.filter((c) => c.rateBps <= ceiling).sort((a, b) => (useful(a) !== useful(b) ? (useful(a) > useful(b) ? -1 : 1) : byRate(a, b)));
  const beyond = cheap.filter((c) => c.rateBps > ceiling);
  return [...within, ...beyond].slice(0, maxSources);
}

/** One fill the read expects the protocol to make. */
export interface ReplayedFill {
  candidate: Candidate;
  amount: bigint;
}

/** What a source would lend once `left` is still wanted and its owner's
 *  shared balance has given `drawn`: zero when it is refused. The one sizing
 *  rule of the replay. */
function offeredNow(c: Candidate, left: bigint, drawn: ReadonlyMap<string, bigint>): bigint {
  if (c.whole && c.room > left) return 0n;
  let take = c.room < left ? c.room : left;
  if (c.least !== undefined && take < c.least) return 0n;
  if (c.shared !== undefined) {
    const used = drawn.get(c.shared.key) ?? 0n;
    const balanceLeft = c.shared.balance > used ? c.shared.balance - used : 0n;
    if (balanceLeft < take) take = balanceLeft;
    if (take < c.shared.minFill) return 0n;
  }
  return take;
}

/** One source, as the protocol tells sources apart. */
export function sourceKey(s: InstantSource): string {
  return s.kind === 0 ? `slot:${s.owner.toLowerCase()}:${s.slot}` : `offer:${s.offerId}`;
}

/**
 * The candidates corrected by what the protocol answered for the list
 * `named`: a source it passed over although, as read, it had something to
 * lend is taken out (it cannot fill now, whatever the reason), and one it
 * filled at another rate or amount carries what it filled at. The same array
 * when the answer agrees with the read, so a caller knows nothing was learned.
 */
export function learnFrom(cands: readonly Candidate[], named: readonly Candidate[], fills: readonly PlannedFill[], amount: bigint, maxFills: number): readonly Candidate[] {
  const filled = new Map(fills.map((f) => [sourceKey(f.source), f]));
  const drawn = new Map<string, bigint>();
  const now = new Map<string, Candidate | null>();
  let left = amount;
  let made = 0;
  for (const c of named) {
    if (left <= 0n || made >= maxFills) break;
    const key = sourceKey(c.source);
    const expected = offeredNow(c, left, drawn);
    const f = filled.get(key);
    if (f === undefined) {
      if (expected > 0n) now.set(key, null);
      continue;
    }
    made += 1;
    left -= f.amount;
    if (c.shared !== undefined) drawn.set(c.shared.key, (drawn.get(c.shared.key) ?? 0n) + f.amount);
    if (f.rateBps !== c.rateBps || f.amount !== expected) now.set(key, { ...c, rateBps: f.rateBps, room: f.amount !== expected ? f.amount : c.room });
  }
  if (now.size === 0) return cands;
  return cands.flatMap((c) => {
    const known = now.get(sourceKey(c.source));
    return known === undefined ? [c] : known === null ? [] : [known];
  });
}

/**
 * The protocol's own walk over a source list, replayed on what the app read:
 * sources in order, while something is still wanted and fewer than
 * `maxFills` have filled. A source offers the lowest of its room and what is
 * still wanted; an Auto-lend slot also of what its owner's lending balance
 * has left after the earlier fills of this borrow. An all-or-nothing offer
 * whose amount is more than is still wanted is refused and skipped. A slot whose offer is
 * below its smallest fill is refused and skipped, and the walk goes on to the
 * next source, its siblings included; the balance is drawn only by a fill
 * that is made. The one replay both orders' estimates use. An estimate from
 * the read only: the protocol decides each fill, and the review's figures
 * come from its preview.
 */
export function replayFills(ordered: readonly Candidate[], amount: bigint, maxFills: number = Number.POSITIVE_INFINITY): ReplayedFill[] {
  const drawn = new Map<string, bigint>();
  const out: ReplayedFill[] = [];
  let left = amount;
  for (const c of ordered) {
    if (left === 0n || out.length >= maxFills) break;
    const take = offeredNow(c, left, drawn);
    if (take === 0n) continue;
    if (c.shared !== undefined) drawn.set(c.shared.key, (drawn.get(c.shared.key) ?? 0n) + take);
    left -= take;
    out.push({ candidate: c, amount: take });
  }
  return out;
}

/** What a list would give, as {@link replayFills} walks it up to `amount`:
 *  how many lenders, and the lowest, highest and amount-weighted rates
 *  across them. An estimate from the read only; the protocol decides each
 *  fill, and the review's figures come from it. */
export interface SourceEstimate {
  lenders: number;
  covered: bigint;
  lowBps: bigint;
  highBps: bigint;
  /** The rate across the fills, weighted by amount, rounded down. */
  acrossBps: bigint;
}

export function estimateFills(ordered: readonly Candidate[], amount: bigint, maxFills: number = Number.POSITIVE_INFINITY): SourceEstimate | null {
  return estimateOf(replayFills(ordered, amount, maxFills));
}

/** {@link SourceEstimate} of fills already worked out. */
export function estimateOf(fills: readonly ReplayedFill[]): SourceEstimate | null {
  if (fills.length === 0) return null;
  let covered = 0n;
  let low = fills[0]!.candidate.rateBps;
  let high = low;
  let weighted = 0n;
  for (const f of fills) {
    const rate = f.candidate.rateBps;
    covered += f.amount;
    if (rate < low) low = rate;
    if (rate > high) high = rate;
    weighted += f.amount * rate;
  }
  return { lenders: fills.length, covered, lowBps: low, highBps: high, acrossBps: weighted / covered };
}

/** The chosen list's estimate beside the other order's, so the review can
 *  say what choosing the other way would change. Each order is built from
 *  the same candidates and replayed on its own, so neither estimate inherits
 *  the other's draw on a shared lending balance. Both cover the whole borrow,
 *  signed orders included (`planChoice`). */
export interface SourceChoice {
  order: SourceOrder;
  chosen: SourceEstimate | null;
  other: { order: SourceOrder; estimate: SourceEstimate | null };
}

/** What the borrower states, parsed. */
export interface BorrowNowTerms {
  lending: Hex;
  collateral: Hex;
  amount: bigint;
  collateralOffered: bigint;
  termDays: number;
  maxRateBps: bigint;
  allowsPartialRepay: boolean;
  /** How the source list is built (BorrowingDesign §12). */
  order: SourceOrder;
}

/** The request `borrowInstant` and its preview take, typed from the compiled ABI. */
export type { InstantBorrowRequest };

/** `borrowingId` for a request that starts a new borrowing (#3808). */
export const NEW_BORROWING = 0n;

/** The request as the call carries it. `minTotal` is the least the
 *  borrower accepts: 0 for the question "what would fill", the figure shown
 *  for the transaction. */
/** `bound` (#4475) is the borrower's bound on the opening stamp, from the
 *  stamp the review showed; every question and the call carry the same one. */
export function instantRequest(t: BorrowNowTerms, minTotal: bigint, validUntil: bigint, bound: StampBound = NO_STAMP_BOUND): InstantBorrowRequest {
  return {
    lendingAsset: t.lending,
    collateralAsset: t.collateral,
    amountWanted: t.amount,
    collateralOffered: t.collateralOffered,
    kind: KIND_FIXED,
    termDays: t.termDays,
    maxRateBps: t.maxRateBps,
    allowsPartialRepay: t.allowsPartialRepay,
    minTotal,
    validUntil,
    riskAndTermsConsent: true,
    rateFarFromAverageAcknowledged: false,
    minLiquidationLtvBps: bound.minLiquidationLtvBps, // #4475
    maxLiqDiscountBps: bound.maxLiqDiscountBps,
    borrowingId: NEW_BORROWING,
  };
}

export function borrowNowCall(req: InstantBorrowRequest, sources: readonly InstantSource[]) {
  return { abi: INSTANT_MARKET, functionName: 'borrowInstant' as const, args: [req, sources] as const };
}

/** One fill the call would open, as its result states it. */
export interface PlannedFill {
  source: InstantSource;
  amount: bigint;
  rateBps: bigint;
  collateral: bigint;
}

/** What this block gives. */
export interface BorrowNowPlan {
  fills: PlannedFill[];
  total: bigint;
  collateralLocked: bigint;
}

/** The plan from `borrowInstant`'s result. */
export function planFrom(result: unknown, sources: readonly InstantSource[]): BorrowNowPlan {
  const [, fills] = result as InstantBorrowResult;
  const out: PlannedFill[] = fills.map((f) => ({ source: sources[Number(f.sourceIndex)]!, amount: f.amount, rateBps: f.rateBps, collateral: f.collateral }));
  return { fills: out, total: out.reduce((s, f) => s + f.amount, 0n), collateralLocked: out.reduce((s, f) => s + f.collateral, 0n) };
}

/** The protocol's preview of an instant borrow (`previewBorrowInstant`),
 *  read before any approval: what each source would lend, the sources it
 *  would skip with their reasons, and where the collateral would come from.
 *  It sizes each source by the fill's own rule but does not run the loan
 *  checks a fill runs when it opens its loan, so it is shown as a preview
 *  and the borrow is simulated again before it is signed. */
export interface BorrowPreview {
  plan: BorrowNowPlan;
  skipped: { source: InstantSource; reason: Hex }[];
  fromVault: bigint;
  fromWallet: bigint;
}

export function previewBorrowCall(req: InstantBorrowRequest, sources: readonly InstantSource[], borrower: Hex) {
  return { abi: INSTANT_MARKET, functionName: 'previewBorrowInstant' as const, args: [req, sources, borrower] as const };
}

/** The preview from `previewBorrowInstant`'s result. */
export function previewFrom(result: unknown, sources: readonly InstantSource[]): BorrowPreview {
  const [fills, skipped, , fromVault, fromWallet] = result as InstantPreviewResult;
  // A preview naming a source the app did not send is refused, never read
  // as some other source.
  const at = (i: bigint): InstantSource => {
    const s = i < BigInt(sources.length) ? sources[Number(i)] : undefined;
    if (s === undefined) throw new Error(`The protocol's preview named source ${i}, which this borrow did not send.`);
    return s;
  };
  const planned: PlannedFill[] = fills.map((f) => ({ source: at(f.sourceIndex), amount: f.amount, rateBps: f.rateBps, collateral: f.collateral }));
  return {
    plan: { fills: planned, total: planned.reduce((x, f) => x + f.amount, 0n), collateralLocked: planned.reduce((x, f) => x + f.collateral, 0n) },
    skipped: skipped.map((k) => ({ source: at(k.sourceIndex), reason: k.reason })),
    fromVault,
    fromWallet,
  };
}

/** How the stated amount is covered now. */
export type Coverage = 'all' | 'part' | 'none';

export function coverage(plan: BorrowNowPlan | null, amount: bigint): Coverage {
  if (plan === null || plan.total === 0n) return 'none';
  return plan.total >= amount ? 'all' : 'part';
}

/** What a request for the rest asks for: exactly the amount not filled, and
 *  the collateral the fills did not lock. */
export function restOf(t: BorrowNowTerms, plan: BorrowNowPlan): { amount: bigint; collateral: bigint } {
  return {
    amount: t.amount > plan.total ? t.amount - plan.total : 0n,
    collateral: t.collateralOffered > plan.collateralLocked ? t.collateralOffered - plan.collateralLocked : 0n,
  };
}

/** The outcome as the transaction's own logs record it. */
export interface BorrowNowLogs {
  total: bigint;
  collateralLocked: bigint;
  fromWallet: bigint;
  loans: bigint[];
  skipped: number;
}

export function borrowNowLogs(logs: readonly Log[], diamond: Hex, borrower: Hex): BorrowNowLogs | null {
  let found: BorrowNowLogs | null = null;
  const loans: bigint[] = [];
  for (const l of logs) {
    if (!same(l.address as Hex, diamond)) continue;
    try {
      const d = decodeEventLog({ abi: INSTANT_MARKET, data: l.data, topics: l.topics });
      if (d.eventName === 'InstantLoanOpened') loans.push((d.args as unknown as { loanId: bigint }).loanId);
      if (d.eventName === 'InstantBorrowed') {
        const a = d.args as unknown as { borrower: Hex; totalBorrowed: bigint; collateralLocked: bigint; fromWallet: bigint; skipped: readonly unknown[] };
        if (!same(a.borrower, borrower)) continue;
        found = { total: a.totalBorrowed, collateralLocked: a.collateralLocked, fromWallet: a.fromWallet, loans: [], skipped: a.skipped.length };
      }
    } catch {
      // Not one of the instant market's events.
    }
  }
  return found === null ? null : { ...found, loans };
}

/** How many fills one borrow may open on this network now, and how many
 *  sources it may name (the fill bound plus the refusals the list may
 *  carry, #3985). Both follow the network's gas limit, so they are read,
 *  never assumed. */
export interface InstantLimit {
  maxFills: number;
  maxSources: number;
}

/** The instant market's switch and its limits, at one block. */
export async function readInstantConfig(c: PublicClient, diamond: Hex): Promise<{ enabled: boolean } & InstantLimit> {
  const blockNumber = await c.getBlockNumber();
  const [[enabled], [maxSources, maxFills]] = await Promise.all([
    c.readContract({ address: diamond, abi: INSTANT_MARKET, functionName: 'getInstantMarketConfig', blockNumber }) as Promise<readonly [boolean, number]>,
    c.readContract({ address: diamond, abi: INSTANT_MARKET, functionName: 'getInstantSourceLimit', blockNumber }) as Promise<readonly [bigint, bigint, bigint, bigint]>,
  ]);
  return { enabled, maxFills: Number(maxFills), maxSources: Number(maxSources) };
}

// ─── What the borrower types ──────────────────────────────────────────────

/** Text as typed, kept so a navigation away and back keeps it. */
export interface BorrowNowInput {
  amount: string;
  collateral: string;
  days: string;
  rate: string;
  allowsPartialRepay: boolean;
  /** How the source list is built, and for fewest lenders the rate
   *  difference above the cheapest the borrower accepts, in percent. */
  order: SourceOrder['kind'];
  spread: string;
}

/** The rate difference offered for fewest lenders until the borrower
 *  states one, in percent. It recommends nothing: best rate is the default. */
export const DEFAULT_SPREAD = '0.5';
export const DEFAULT_SPREAD_BPS = 50n;

export const DEFAULT_BORROW_NOW: BorrowNowInput = { amount: '', collateral: '', days: '30', rate: '', allowsPartialRepay: true, order: 'best-rate', spread: DEFAULT_SPREAD };

export type BorrowNowField = 'amount' | 'collateral' | 'days' | 'rate' | 'spread';
export type BorrowNowError = ParseError | 'high' | 'empty' | 'invalid' | 'zero';

export function parseBorrowNow(
  input: BorrowNowInput,
  lending: Hex,
  collateral: Hex,
  decimals: { lending: number; collateral: number },
  maxDays: number,
): { ok: true; terms: BorrowNowTerms } | { ok: false; errors: Partial<Record<BorrowNowField, BorrowNowError>> } {
  const errors: Partial<Record<BorrowNowField, BorrowNowError>> = {};
  const amount = parseAmount(input.amount, decimals.lending);
  if (!amount.ok) errors.amount = amount.error;
  const coll = parseAmount(input.collateral, decimals.collateral);
  if (!coll.ok) errors.collateral = coll.error;
  const days = parseDays(input.days, maxDays);
  if (!days.ok) errors.days = days.error;
  const rate = parseRateBps(input.rate);
  if (!rate.ok) errors.rate = rate.error;
  // The spread is read only when it is used, so a stale entry never blocks
  // a best-rate borrow.
  const spread = input.order === 'fewest-lenders' ? parseRateBps(input.spread) : null;
  if (spread !== null && !spread.ok) errors.spread = spread.error;
  if (!amount.ok || !coll.ok || !days.ok || !rate.ok || (spread !== null && !spread.ok)) return { ok: false, errors };
  const order: SourceOrder = spread !== null && spread.ok ? { kind: 'fewest-lenders', spreadBps: spread.value } : BEST_RATE;
  return {
    ok: true,
    terms: { lending, collateral, amount: amount.value, collateralOffered: coll.value, termDays: days.value, maxRateBps: rate.value, allowsPartialRepay: input.allowsPartialRepay, order },
  };
}

// ─── The review's read ────────────────────────────────────────────────────

/** Why nothing can be borrowed now, where the protocol says so up front. */
export type BorrowNowState =
  | { kind: 'plan'; plan: BorrowNowPlan }
  /** The instant market's switch is off on this network. */
  | { kind: 'market-off' }
  /** No standing source on the pair could take this borrow (every source
   *  on the network was searched). */
  | { kind: 'no-source' }
  /** None of the sources the bounded search read could take it, and more
   *  exist that it did not read: not known to be none. */
  | { kind: 'none-found' }
  /** The wallet holds less collateral than its part. */
  | { kind: 'short-collateral'; have: bigint; need: bigint }
  /** The figure needs the approval in place and the token's allowance could
   *  not be set for the question: stated as not known until approved.
   *  `preview` is the protocol's preview, which needs no approval (null
   *  when it could not be read). */
  | { kind: 'needs-approval'; preview: BorrowPreview | null }
  /** The protocol refused the call as stated (its first refusal, by name). */
  | { kind: 'refused'; code: string; reason: string };

export interface BorrowNowReview {
  terms: BorrowNowTerms;
  sources: InstantSource[];
  /** Whether the source search read every source on the network (false when
   *  a list was longer than the view reads: a fill may exist beyond it). */
  searchComplete: boolean;
  state: BorrowNowState;
  /** The collateral the wallet supplies (the rest comes from the vault's
   *  free balance), and the approval that needs. */
  walletPart: bigint;
  allowance: bigint;
  approvalNeeded: boolean;
  /** The wallet prompts the approval takes (0, 1, or 2 where the token must
   *  be set to zero first). */
  approvalSteps: number;
  /** The wallet and network the review was read under (`reviewIdentity`). */
  identity: string;
  /** The chosen list's estimate beside the other order's (§12), each
   *  stopped at {@link maxFills} lenders. */
  choice: SourceChoice;
  /** The most lenders one borrow fills from in one transaction, as the
   *  network's instant market sets it now (`getInstantMarketConfig`, #4067),
   *  signed fills counted; lower where one borrowing holds fewer loans (#4786).
   *  Read, never assumed: governance may move it inside its bounds. */
  maxFills: number;
  /** The risk-access step a fill on the pair would refuse without, if any. */
  risk: RiskNeed | null;
  /** The loan initiation fee's term rule, or null when it could not be read
   *  (the fee is then stated as unknown, never as zero). */
  lif: LifTerms | null;
  /** #4475 — the liquidation line and discount each loan would fix at
   *  opening, read before the plan, which the borrow signs as its bound;
   *  null for collateral with no market price, which records none (the
   *  borrow then signs no bound). */
  stamp: OpeningStamp | null;
  /** #4475 — the lent asset's class: the stamp is liquidated on only while
   *  the lent asset is priced. */
  lendingClass: AssetClass;
  /** #4475 — the collateral's class: only priced collateral records a stamp. */
  collateralClass: AssetClass;
  /** #4786 — the signed lender orders on the pair, as read (switch off,
   *  unread, or the ones the preview accepted). */
  signed: SignedState;
  /** The signed orders this borrow fills whole, in the same transaction and
   *  before the instant borrow; empty when it takes none. */
  signedFills: SignedSource[];
  /** How the loans end up grouped when `signedFills` is not empty. */
  grouping: Grouping | null;
  /** What the instant borrow itself sends: the terms less the signed fills'
   *  amount and collateral (the terms themselves when there are none). */
  instantTerms: BorrowNowTerms;
  readAt: number;
}

/** The signed fills' amount and the collateral they lock. */
export function signedTotals(r: Pick<BorrowNowReview, 'signedFills'>): { amount: bigint; collateral: bigint } {
  const fills = r.signedFills ?? [];
  return { amount: fills.reduce((x, s) => x + s.amount, 0n), collateral: fills.reduce((x, s) => x + s.collateral, 0n) };
}

/** The whole borrow as this block gives it: the instant plan's figures with
 *  the signed fills added (the plan's own fills listed as they are). Null
 *  when the state carries no plan. */
export function combinedPlan(r: BorrowNowReview): BorrowNowPlan | null {
  const plan = planOf(r);
  if (plan === null) return null;
  const s = signedTotals(r);
  return { fills: plan.fills, total: plan.total + s.amount, collateralLocked: plan.collateralLocked + s.collateral };
}

/** The empty plan: the instant borrow is not sent (the signed fills cover
 *  what the borrow takes, or the instant market cannot add to them). */
export const NO_INSTANT_PLAN: BorrowNowPlan = { fills: [], total: 0n, collateralLocked: 0n };

/** The plan under review, when the state carries one. */
export function planOf(r: BorrowNowReview): BorrowNowPlan | null {
  return r.state.kind === 'plan' ? r.state.plan : null;
}

/** A request for exactly what was not borrowed, as the request form takes
 *  it: the same pair, rate limit and term, interest by time (as every
 *  instant-market loan), and the borrower's choice on repaying in parts. */
export function restRequestInput(t: BorrowNowTerms, rest: { amount: bigint; collateral: bigint }, decimals: { lending: number; collateral: number }): PostInput {
  return {
    ...DEFAULT_INPUT,
    amount: formatUnits(rest.amount, decimals.lending),
    collateral: formatUnits(rest.collateral, decimals.collateral),
    rate: formatUnits(t.maxRateBps, 2),
    customTerm: true,
    termDays: String(t.termDays),
    fullTerm: false,
    allowsPartialRepay: t.allowsPartialRepay,
  };
}

/**
 * The most the borrow can take from the wallet: the split between vault and
 * wallet is worked out again when the call runs, so if the vault's free
 * collateral drops before then, more comes from the wallet, up to what the
 * approval allows (the allowance the approval sets, or the one already
 * given), and never more than the collateral offered. The receipt states it
 * as the binding figure and the review key carries it, so any change to it
 * asks for a new confirmation.
 */
export function walletDrawCeiling(r: Pick<BorrowNowReview, 'approvalNeeded' | 'walletPart' | 'allowance' | 'terms' | 'signedFills' | 'state'>): bigint {
  const allowanceAfter = r.approvalNeeded ? r.walletPart : r.allowance;
  const most = collateralCeiling(r);
  return allowanceAfter < most ? allowanceAfter : most;
}

/** The most collateral the borrow can lock: all that is offered while an
 *  instant borrow is sent, and exactly the signed orders' own when they are
 *  the whole transaction. */
export function collateralCeiling(r: Pick<BorrowNowReview, 'terms' | 'signedFills' | 'state'>): bigint {
  const signedOnly = (r.signedFills ?? []).length > 0 && r.state.kind === 'plan' && r.state.plan.total === 0n;
  return signedOnly ? signedTotals(r).collateral : r.terms.collateralOffered;
}
