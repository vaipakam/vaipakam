/**
 * #4436 — "Lend now": lending at once to borrowers who are already waiting,
 * by hand, beside the Auto-lend slot that waits for them
 * (LenderKitDesign section 18). This module is the screen's rules, with no
 * reads: which source can fund a request, what the lender's typed filters
 * keep, the order the list is shown in, the running totals a pick is held
 * to, and how many wallet confirmations the picks will ask for.
 *
 * Facts only. Nothing is ranked, scored or picked for the lender: the list
 * opens ordered by how long each request has waited, longest first, and the
 * screen says so. Every fill is its own loan through a route that exists
 * today: a direct accept paid from the wallet, or a fill from the lender's
 * own Auto-lend slot paid from the lending balance (`matchIntent`).
 */
import type { StoredOffer } from '../offers/acceptTerms';
import type { NotTakeable } from '../offers/model';
import type { AcceptPreview } from '../offers/reads';
import type { IntentSummary } from '../offers/intents';
import type { IntentVerdict } from '../autolend/whyIntent';
import { verdictOk } from '../autolend/whyIntent';
import type { PriceRisk } from '../whatIf/whatIf';
import type { RiskNeed } from '../risk/riskAccess';
import { offerTermNow } from '@vaipakam/lib/dueBy';

type Hex = `0x${string}`;

const BPS = 10_000n;

/** The wallet's verdict on one request: the protocol's preview of a direct
 *  accept by this wallet; or that preview with a risk-access step this
 *  wallet can take itself in the review (a tier, a pair consent, a mid-tier
 *  acknowledgement), which the review asks before it signs; or the reason
 *  none can be taken. */
export type WalletVerdict = { kind: 'ok'; preview: AcceptPreview } | { kind: 'step'; preview: AcceptPreview; need: RiskNeed } | { kind: 'refused'; why: NotTakeable };

/** One of the lender's own running Auto-lend slots on the request's pair,
 *  with the protocol's preview of a fill from it, asked as the lender would
 *  send it. A null verdict: the preview gave no answer. */
export interface SlotVerdict {
  slot: IntentSummary;
  /** The amount the preview was asked for (`fillFor`). */
  fill: bigint;
  verdict: IntentVerdict | null;
  /** The loan-to-value this route would open at: the fill against the
   *  collateral the slot's preview says it locks, not the whole posted
   *  amount (the slot locks its own requirement and returns the rest). */
  price: PriceRisk;
}

/** A loan-to-value cap the network applies to a new loan against the
 *  collateral (`newLoanInitLtvCapBps`), or why it is not stated. */
export type LtvCapRead = { kind: 'bps'; bps: bigint } | { kind: 'unread' };

/** One waiting borrow request, read from the chain at one block. */
export interface WaitingRequest {
  offer: StoredOffer;
  /** When the request was posted (`Offer.createdAt`, unix seconds). */
  createdAt: bigint;
  /** What a lender funds: the request's lower amount at its highest rate. */
  amount: bigint;
  rateBps: bigint;
  /** The loan a refinance request pays off; null for an ordinary request. */
  refinanceLoanId: bigint | null;
  /** The loan-to-value at current prices and the ratio it would be
   *  liquidated at, or that the collateral has no price. */
  price: PriceRisk;
  ltvCap: LtvCapRead;
  wallet: WalletVerdict;
  /** Every running setting of the lender on this pair; empty for none. */
  slots: SlotVerdict[];
}

/** Where the money for one pick comes from. */
export type Source = { kind: 'wallet' } | { kind: 'slot'; collateral: Hex; slot: number };

/** A setting's identity: its number is per pair, so the collateral with it. */
export function slotKey(collateral: string, slot: number): string {
  return `${collateral.toLowerCase()}:${slot}`;
}

export function sameSource(a: Source, b: Source): boolean {
  if (a.kind === 'wallet' || b.kind === 'wallet') return a.kind === b.kind;
  return slotKey(a.collateral, a.slot) === slotKey(b.collateral, b.slot);
}

/** Why the wallet cannot fund a request. */
export type WalletWhy =
  | { kind: 'refused'; why: NotTakeable }
  | { kind: 'short'; have: bigint; need: bigint }
  | { kind: 'unread' }
  /** The protocol admits the accept, but it falls outside the lender's own
   *  limits ({@link routeOutside}); `amount` is what it would lend. */
  | { kind: 'outside'; reason: RouteOutside; amount: bigint; rateBps: bigint };

/** Why a setting cannot fund a request: its first refusal, or no answer. */
export type SlotWhy = {
  slot: IntentSummary;
  verdict: IntentVerdict | null;
  /** The preview admits the fill, but it falls outside the lender's own
   *  limits ({@link routeOutside}). */
  outside?: RouteOutside;
};

/** The lender's own limits that apply to each route on its own terms:
 *  the loan-to-value, rate and amount the route would actually open at. */
export type RouteLimits = Pick<LendFilters, 'maxLtvBps' | 'minRateBps' | 'amountMin' | 'amountMax'>;

export const NO_LIMITS: RouteLimits = { maxLtvBps: null, minRateBps: null, amountMin: null, amountMax: null };

/** Why one route falls outside the lender's limits: its loan-to-value is
 *  above the limit or could not be read against it, its rate is below the
 *  lowest, or what it lends is outside the amount range. */
export type RouteOutside = 'aboveLimit' | 'belowRate' | 'outsideAmount';

/** The terms one route would open at. A slot fill opens on its own
 *  collateral requirement, at the rate the match sets and for the amount
 *  the slot fills (up to the request's upper amount, capped by the slot's
 *  room); a wallet accept at the request's own figures. So the lender's
 *  limits are checked against these, never only against the request. */
export interface RouteTerms {
  price: PriceRisk;
  rateBps: bigint;
  amount: bigint;
}

/** The ONE rule for whether a route is inside the lender's limits; null
 *  when it is. Every route, wallet or slot, is checked by it. */
export function routeOutside(l: RouteLimits, t: RouteTerms): RouteOutside | null {
  if (l.maxLtvBps !== null && (t.price.kind !== 'ratio' || t.price.ltvBps > l.maxLtvBps)) return 'aboveLimit';
  if (l.minRateBps !== null && t.rateBps < l.minRateBps) return 'belowRate';
  if ((l.amountMin !== null && t.amount < l.amountMin) || (l.amountMax !== null && t.amount > l.amountMax)) return 'outsideAmount';
  return null;
}

/** What a slot route would lend: the preview's match amount, else the fill
 *  it was asked for. */
export function slotLends(v: Pick<SlotVerdict, 'fill' | 'verdict'>): bigint {
  return v.verdict !== null && v.verdict.matchAmount > 0n ? v.verdict.matchAmount : v.fill;
}

/** Which sources can fund a request now, and why each other one cannot. */
export interface Funding {
  usable: Source[];
  wallet: WalletWhy | null;
  slots: SlotWhy[];
  /** The lender has no running setting on this request's pair. */
  noSlot: boolean;
  /** The wallet can fund it after a risk-access step it takes in the review. */
  walletStep: RiskNeed | null;
}

/** The rate a direct accept by this wallet would open at: the preview's own
 *  figure, which for a rate-linked request is the effective rate now, not the
 *  stored endpoint. Null when the preview refused. */
export function walletRateBps(r: WaitingRequest): bigint | null {
  return r.wallet.kind === 'refused' ? null : r.wallet.preview.interestRateBps;
}

/** The best rate any route could open this request at now: the wallet's
 *  preview and each slot's previewed match rate. With no previewed route,
 *  the request's stored rate. The rate filter keeps a request while this
 *  meets it; each route is then held to it on its own rate. */
export function bestRateBps(r: WaitingRequest): bigint {
  const rates: bigint[] = [];
  const w = walletRateBps(r);
  if (w !== null) rates.push(w);
  for (const s of r.slots) if (s.verdict !== null && verdictOk(s.verdict)) rates.push(s.verdict.matchRateBps);
  return rates.length === 0 ? r.rateBps : rates.reduce((a, b) => (b > a ? b : a));
}

/** The amount a pick moves: the protocol's own figure for a direct accept,
 *  the fill asked of the preview for a setting. */
export function pickAmount(r: WaitingRequest, s: Source): bigint {
  if (s.kind === 'wallet') return r.wallet.kind === 'refused' ? r.amount : r.wallet.preview.effectivePrincipal;
  return r.slots.find((x) => slotKey(x.slot.collateralAsset, x.slot.slot) === slotKey(s.collateral, s.slot))?.fill ?? r.amount;
}

/**
 * The sources that can fund `r` now. The wallet can when the protocol's
 * preview of a direct accept by this wallet refuses nothing and the wallet
 * holds the amount (`walletBalance` null: the balance was not read, so the
 * wallet is not offered). A setting can when the protocol's preview of a
 * fill from it refuses nothing. Every source that cannot says why.
 */
export function fundingOf(r: WaitingRequest, walletBalance: bigint | null, limits: RouteLimits = NO_LIMITS): Funding {
  const usable: Source[] = [];
  let wallet: WalletWhy | null = null;
  if (r.wallet.kind === 'refused') wallet = { kind: 'refused', why: r.wallet.why };
  else if (walletBalance === null) wallet = { kind: 'unread' };
  else if (walletBalance < r.wallet.preview.effectivePrincipal) wallet = { kind: 'short', have: walletBalance, need: r.wallet.preview.effectivePrincipal };
  else {
    const amount = r.wallet.preview.effectivePrincipal;
    const rateBps = r.wallet.preview.interestRateBps;
    const out = routeOutside(limits, { price: r.price, rateBps, amount });
    if (out !== null) wallet = { kind: 'outside', reason: out, amount, rateBps };
    else usable.push({ kind: 'wallet' });
  }
  const slots: SlotWhy[] = [];
  for (const s of r.slots) {
    if (s.verdict === null || !verdictOk(s.verdict)) {
      slots.push({ slot: s.slot, verdict: s.verdict });
      continue;
    }
    const out = routeOutside(limits, { price: s.price, rateBps: s.verdict.matchRateBps, amount: slotLends(s) });
    if (out !== null) slots.push({ slot: s.slot, verdict: s.verdict, outside: out });
    else usable.push({ kind: 'slot', collateral: s.slot.collateralAsset, slot: s.slot.slot });
  }
  return { usable, wallet, slots, noSlot: r.slots.length === 0, walletStep: r.wallet.kind === 'step' && wallet === null ? r.wallet.need : null };
}

/** The filters the lender types. Every one starts empty: nothing is
 *  pre-filled for the lender. */
export interface LendFilters {
  collateral: Hex | null;
  /** The highest loan-to-value at current prices, in basis points. */
  maxLtvBps: bigint | null;
  maxTermDays: bigint | null;
  minRateBps: bigint | null;
  amountMin: bigint | null;
  amountMax: bigint | null;
}

export const NO_FILTERS: LendFilters = { collateral: null, maxLtvBps: null, maxTermDays: null, minRateBps: null, amountMin: null, amountMax: null };

/** The filters one of the lender's own settings would apply: its collateral,
 *  highest loan-to-value, longest term, lowest rate and smallest fill. The
 *  lender taps to fill them; they are never applied unasked. */
export function filtersFromSlot(s: Pick<IntentSummary, 'collateralAsset' | 'maxInitLtvBps' | 'maxDurationDays' | 'minRateBps' | 'minFillAmount'>): LendFilters {
  return {
    collateral: s.collateralAsset,
    maxLtvBps: s.maxInitLtvBps > 0 ? BigInt(s.maxInitLtvBps) : null,
    maxTermDays: s.maxDurationDays > 0 ? BigInt(s.maxDurationDays) : null,
    minRateBps: s.minRateBps > 0n ? s.minRateBps : null,
    amountMin: s.minFillAmount > 0n ? s.minFillAmount : null,
    amountMax: null,
  };
}

/** The lowest loan-to-value any route could open this request at now: the
 *  wallet's accept at the request's own ratio and each slot's previewed fill
 *  at its own collateral (a slot may lock more than the request's floor).
 *  With no previewed route, the request's own ratio. Null when no route's
 *  ratio was read. The loan-to-value filter keeps a request while this meets
 *  it; each route is then held to it on its own ratio ({@link routeOutside}). */
export function bestLtvBps(r: WaitingRequest): bigint | null {
  const prices: PriceRisk[] = [];
  if (r.wallet.kind !== 'refused') prices.push(r.price);
  for (const s of r.slots) if (s.verdict !== null && verdictOk(s.verdict)) prices.push(s.price);
  if (prices.length === 0) prices.push(r.price);
  let best: bigint | null = null;
  for (const p of prices) if (p.kind === 'ratio' && (best === null || p.ltvBps < best)) best = p.ltvBps;
  return best;
}

/** Whether a request passes the filters. A loan-to-value filter keeps only
 *  requests with a route whose ratio was read and meets it: one with no
 *  price, or an unread one, cannot be shown to be under it. */
export function passes(r: WaitingRequest, f: LendFilters): boolean {
  if (f.collateral !== null && r.offer.collateralAsset.toLowerCase() !== f.collateral.toLowerCase()) return false;
  if (f.maxLtvBps !== null) {
    const ltv = bestLtvBps(r);
    if (ltv === null || ltv > f.maxLtvBps) return false;
  }
  if (f.maxTermDays !== null && BigInt(offerTermNow(r.offer)) > f.maxTermDays) return false;
  if (f.minRateBps !== null && bestRateBps(r) < f.minRateBps) return false;
  // A ranged request can be filled anywhere from its lower amount to its
  // upper one, so it stays listed while that range meets the lender's; each
  // route is then held to the range on what it would actually lend
  // ({@link routeOutside}).
  const hi = r.offer.amountMax > r.amount ? r.offer.amountMax : r.amount;
  if (f.amountMin !== null && hi < f.amountMin) return false;
  if (f.amountMax !== null && r.amount > f.amountMax) return false;
  return true;
}

/** The list's one order: longest waited first (earliest posted), then the
 *  lower offer number. No other ordering is offered. */
export function byTimeWaited(rows: readonly WaitingRequest[]): WaitingRequest[] {
  return [...rows].sort((a, b) => (a.createdAt !== b.createdAt ? (a.createdAt < b.createdAt ? -1 : 1) : a.offer.id < b.offer.id ? -1 : a.offer.id > b.offer.id ? 1 : 0));
}

/** How long a request has waited, in seconds, as of `now`; 0 if posted
 *  after it. */
export function waitedSeconds(r: Pick<WaitingRequest, 'createdAt'>, now: bigint): bigint {
  return now > r.createdAt ? now - r.createdAt : 0n;
}

/** The health factor at opening, from the ratio the loan would be
 *  liquidated at over its loan-to-value now (scaled by 10,000, so 15,000
 *  reads 1.5); null without a ratio. */
export function openingHealthBps(p: PriceRisk): bigint | null {
  if (p.kind !== 'ratio' || p.ltvBps === 0n) return null;
  return (p.liqLtvBps * BPS) / p.ltvBps;
}

/** One pick: a request and the source the lender chose for it. */
export interface LendPick {
  offerId: bigint;
  source: Source;
}

/** What the lender has to lend from, each figure read at one block. A null
 *  figure was not read. */
export interface LendFunds {
  wallet: bigint | null;
  /** The lending balance in the asset, which every setting on it shares. */
  balance: bigint | null;
}

/** A pick past what its source holds, refused before anything is signed. */
export type PickRefusal =
  | { kind: 'wallet'; total: bigint; have: bigint | null }
  | { kind: 'balance'; total: bigint; have: bigint | null }
  | { kind: 'slot'; collateral: Hex; slot: number; total: bigint; have: bigint };

export interface Totals {
  wallet: bigint;
  /** Every setting's picks together: they share one lending balance. */
  balance: bigint;
  /** Keyed by {@link slotKey}. */
  bySlot: ReadonlyMap<string, bigint>;
}

/** The picks the current read does not cover (the list was read for fewer
 *  requests than when they were picked). Their amounts are in no total,
 *  check or confirmation count, so a batch holding one is not started. */
export function unaccountedPicks(picks: readonly LendPick[], rows: ReadonlyMap<bigint, WaitingRequest>): LendPick[] {
  return picks.filter((p) => !rows.has(p.offerId));
}

/** The picks the current read no longer lets be sent as chosen: the request
 *  is outside the lender's filters now, or its chosen source is not among
 *  the sources that can fund it under them (the limits were tightened, the
 *  source's preview now refuses, or the wallet no longer holds the amount).
 *  Each is checked by the same rules the list and its buttons use
 *  ({@link passes}, {@link fundingOf}), so a batch never sends a pick the
 *  list would not offer. Picks the read does not cover are
 *  {@link unaccountedPicks}, not these. */
export function picksOutside(picks: readonly LendPick[], rows: ReadonlyMap<bigint, WaitingRequest>, filters: LendFilters, walletBalance: bigint | null): LendPick[] {
  return picks.filter((p) => {
    const r = rows.get(p.offerId);
    if (!r) return false;
    if (!passes(r, filters)) return true;
    return !fundingOf(r, walletBalance, filters).usable.some((s) => sameSource(s, p.source));
  });
}

/** Drops the given picks, keeping the rest in their order. */
export function dropPicks(picks: readonly LendPick[], drop: readonly LendPick[]): LendPick[] {
  return picks.filter((p) => !drop.some((d) => d.offerId === p.offerId && sameSource(d.source, p.source)));
}

export function totalsOf(picks: readonly LendPick[], rows: ReadonlyMap<bigint, WaitingRequest>): Totals {
  let wallet = 0n;
  let balance = 0n;
  const bySlot = new Map<string, bigint>();
  for (const p of picks) {
    const r = rows.get(p.offerId);
    if (!r) continue;
    const a = pickAmount(r, p.source);
    if (p.source.kind === 'wallet') wallet += a;
    else {
      balance += a;
      const k = slotKey(p.source.collateral, p.source.slot);
      bySlot.set(k, (bySlot.get(k) ?? 0n) + a);
    }
  }
  return { wallet, balance, bySlot };
}

/** Every way the picks go past what their sources hold. An unread figure
 *  refuses any pick against it: a total is never judged against a figure
 *  the screen does not have. */
export function pickRefusals(picks: readonly LendPick[], rows: ReadonlyMap<bigint, WaitingRequest>, funds: LendFunds, slots: readonly IntentSummary[]): PickRefusal[] {
  const t = totalsOf(picks, rows);
  const out: PickRefusal[] = [];
  if (t.wallet > 0n && (funds.wallet === null || t.wallet > funds.wallet)) out.push({ kind: 'wallet', total: t.wallet, have: funds.wallet });
  if (t.balance > 0n && (funds.balance === null || t.balance > funds.balance)) out.push({ kind: 'balance', total: t.balance, have: funds.balance });
  for (const [k, total] of t.bySlot) {
    // A setting lends at most what it could fill now: the lesser of its
    // unused room and the shared balance. One it no longer lists has none.
    const s = slots.find((x) => slotKey(x.collateralAsset, x.slot) === k);
    const have = s?.couldFill ?? 0n;
    if (total > have) out.push({ kind: 'slot', collateral: s?.collateralAsset ?? (k.split(':')[0] as Hex), slot: s?.slot ?? Number(k.split(':')[1]), total, have });
  }
  return out;
}

/** The wallet confirmations the picks ask for, counted before the first. */
export interface Confirmations {
  /** Approvals of the lending asset, each its own transaction. */
  approvals: number;
  /** Accept-terms signatures: one per wallet-funded pick. They move
   *  nothing on their own and are counted apart from transactions. */
  signatures: number;
  /** Every transaction: the approvals and one fill per pick. */
  transactions: number;
}

/**
 * The confirmations, in the order the picks are sent. Each wallet-funded
 * pick approves exactly its own amount when the allowance left does not
 * cover it (two approvals where the token needs its allowance set to zero
 * first and it is not zero), and the fill then uses it. A setting's fill
 * moves the lending balance, which needs no approval. `resetFirst` null:
 * whether the token needs the reset was not read, so the higher count is
 * stated.
 */
export function confirmationsOf(picks: readonly LendPick[], rows: ReadonlyMap<bigint, WaitingRequest>, allowance: bigint, resetFirst: boolean | null): Confirmations {
  let left = allowance;
  let approvals = 0;
  let signatures = 0;
  let fills = 0;
  for (const p of picks) {
    const r = rows.get(p.offerId);
    if (!r) continue;
    fills += 1;
    if (p.source.kind !== 'wallet') continue;
    signatures += 1;
    const a = pickAmount(r, p.source);
    if (left >= a) {
      left -= a;
      continue;
    }
    approvals += left > 0n && resetFirst !== false ? 2 : 1;
    left = 0n;
  }
  return { approvals, signatures, transactions: approvals + fills };
}

/** The pick for a request, or null when it is not picked. */
export function pickOf(picks: readonly LendPick[], offerId: bigint): LendPick | null {
  return picks.find((p) => p.offerId === offerId) ?? null;
}

/** Picks a request from a source, or drops the pick when the same source is
 *  chosen again. A request carries at most one pick. */
export function togglePick(picks: readonly LendPick[], offerId: bigint, source: Source): LendPick[] {
  const at = picks.find((p) => p.offerId === offerId);
  const rest = picks.filter((p) => p.offerId !== offerId);
  if (at && sameSource(at.source, source)) return rest;
  return [...rest, { offerId, source }];
}
