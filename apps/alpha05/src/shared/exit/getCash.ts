/**
 * #3763 / #3760 — "Get cash from this loan", the lender position's one door
 * for getting lent funds back before the due date, with today's routes:
 *
 *   - Leave it: the loan runs to its due date (always listed first);
 *   - Sell now: every buyer that would take the loan now, through the
 *     protocol's one door (`LenderCashOutFacet.sellNow`): an Auto-lend slot
 *     that takes it over at face value, a slot that buys existing loans at
 *     its own price, or a standing buy offer. Each is listed by what reaches
 *     the seller's vault, measured by the door's own preview
 *     (`previewSellNow`), most first, with its source;
 *   - Sell at my price: a sale listing at a rate the lender states.
 *
 * Whether each route is open is the protocol's own answer: the sale-exit
 * verdict (`saleExitVerdict`, every refusal with the earliest time it can
 * lift) for the route, and a dry run from the lender's wallet for each
 * candidate buyer, the door's preview, which runs each fill exactly as the
 * sale would and unwinds it. What the lender receives is that preview's
 * figure: what reached the seller's vault. A buy offer's preview
 * (`previewDirectSale`) also gives the funds held for the lender that move
 * with the position. The sale is sent with the buyers best first and the
 * reviewed figure as its least, so it fills only at that figure or better.
 * Nothing here re-derives a rule the contracts hold.
 */
import { isBasketCollateral } from '../eligibility/singleCollateral';
import { isSingle } from '../offers/offerCollateral';
import type { LegOutcome } from '../tx/outcome';
import { parseEventLogs, type Abi, type Log, type PublicClient } from 'viem';
import {
  EarlyWithdrawalDirectFacetABI,
  EarlyWithdrawalFacetABI,
  LenderCashOutFacetABI,
  LoanFacetABI,
  MarketLedgerFacetABI,
  SaleAdmissionFacetABI,
  SaleExitVerdictFacetABI,
  SHARED_ABI,
} from '@vaipakam/contracts/abis';
import type { OwnStateClient } from '../../chain/ownRail';
import { readInstantSlot } from '../autolend/preset';
import { refusalFromData } from '../eligibility/refusal';
import type { Refusal } from '../eligibility/types';
import { readLenderIntents, type IntentSummary } from '../offers/intents';
import type { StoredOffer } from '../offers/acceptTerms';
import { readOffer, readPairOfferIds } from '../offers/reads';
import { takeoverRouted } from '../capability/routes';
import { mapLimit } from '../reads/mapLimit';

type Hex = `0x${string}`;

export const SALE_VERDICT = SaleExitVerdictFacetABI as Abi;
/** The lender's one door for cash (#3760). */
export const CASH_OUT = LenderCashOutFacetABI as Abi;
export const DIRECT_SALE = EarlyWithdrawalDirectFacetABI as Abi;
export const LISTING = EarlyWithdrawalFacetABI as Abi;
const LEDGER = MarketLedgerFacetABI as Abi;
const PREVIEW = SaleAdmissionFacetABI as Abi;
const LOAN = LoanFacetABI as Abi;

/** How many of the pair's offers and slots are looked at as counterparties. */
const OFFER_PAGE = 20;
/** `LenderCashOutFacet.MAX_SELL_NOW_SOURCES`: buyers per call. */
export const MAX_SELL_NOW_SOURCES = 8;
/** How many buyers the preview runs (in calls of `MAX_SELL_NOW_SOURCES`). */
export const SELL_NOW_PROBES = 3 * MAX_SELL_NOW_SOURCES;

/** The loan facts the door reads from the loan page. */
export interface CashLoan {
  loanId: bigint;
  lending: Hex;
  collateral: Hex;
  principal: bigint;
  rateBps: bigint;
  fullTermInterest: boolean;
  borrower: Hex | null;
}

/** One route's standing for the reader now. */
export type RouteState = { kind: 'open' } | { kind: 'closed'; refusals: Refusal[]; reopensAt: number | null };

/** The verdict's rows for one route, as a state: open when it lists none.
 *  A closed route reopens when its last refusal lifts, so the time is the
 *  latest stated; one refusal with no time makes the whole route wait on
 *  a decision. */
export function routeState(rows: readonly { reason: Hex; reopensAt: bigint }[]): RouteState {
  if (rows.length === 0) return { kind: 'open' };
  const refusals = rows.map((r) => refusalFromData(r.reason, r.reopensAt));
  let reopensAt: number | null = 0;
  for (const r of refusals) {
    if (r.reopensAt === null) {
      reopensAt = null;
      break;
    }
    reopensAt = Math.max(reopensAt, r.reopensAt);
  }
  return { kind: 'closed', refusals, reopensAt };
}

/** Whether this loan may be handed over at all: the instant market's
 *  takeover is deployed, the loan was opened through it, and it takes
 *  interest by time. Also what the loan's statement says about the route. */
export type HandoverReach = 'yes' | 'unrouted' | 'not-instant' | 'full-term';

/** One buyer for the sale now, as the door names it
 *  (`LenderCashOutFacet.SourceKind`): an Auto-lend slot with the takeover
 *  consent (face value), a slot that buys existing loans (its own price,
 *  never above par), or a standing buy offer. */
export type SellSource =
  | { kind: 'takeover'; owner: Hex; slot: number }
  | { kind: 'buyingSlot'; owner: Hex; slot: number }
  | { kind: 'buyOffer'; offerId: bigint; rateBps: bigint };

/** A buyer the door's preview filled: what reached the seller's vault, and,
 *  for a buy offer, the funds held for the lender that move with the
 *  position. */
export interface SellOption {
  source: SellSource;
  received: bigint;
  held: bigint;
}

/** Every buyer read for the sale now: the ones that would take it, most to
 *  the seller first; the ones that would refuse, with the protocol's reason;
 *  and whether the search saw every candidate (false when a list was longer
 *  than what was read, or more buyers were found than the preview runs). */
export interface SellNow {
  options: SellOption[];
  refused: { source: SellSource; refusal: Refusal }[];
  complete: boolean;
  /** The most held funds the buy offers' previews would move: the bound the
   *  sale is sent with. */
  maxHeld: bigint;
}

export interface GetCash {
  direct: RouteState;
  listing: RouteState;
  reach: HandoverReach;
  sellNow: SellNow;
  /** The principal outstanding when read (the page's figure can be older). */
  principal: bigint;
  readAt: number;
}

/** The door's argument for one buyer (`CashSource`). */
export function sourceArg(s: SellSource): { kind: number; slotOwner: Hex; slot: number; offerId: bigint } {
  const none = '0x0000000000000000000000000000000000000000' as Hex;
  if (s.kind === 'buyOffer') return { kind: 1, slotOwner: none, slot: 0, offerId: s.offerId };
  return { kind: s.kind === 'takeover' ? 0 : 2, slotOwner: s.owner, slot: s.slot, offerId: 0n };
}

/** The same buyer, by identity. */
export function sameSource(a: SellSource, b: SellSource): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'buyOffer' || b.kind === 'buyOffer') return a.kind === 'buyOffer' && b.kind === 'buyOffer' && a.offerId === b.offerId;
  return a.owner.toLowerCase() === b.owner.toLowerCase() && a.slot === b.slot;
}

/** A buyer's identity as text, for keys. */
export function sourceKey(s: SellSource): string {
  return s.kind === 'buyOffer' ? `o${s.offerId}` : `${s.kind}:${s.owner.toLowerCase()}:${s.slot}`;
}

/** The buyers by what reaches the seller, most first; equal figures keep the
 *  order they were read in. */
export function rankOptions(options: readonly SellOption[]): SellOption[] {
  return options
    .map((o, i) => ({ o, i }))
    .sort((a, b) => (a.o.received === b.o.received ? a.i - b.i : a.o.received > b.o.received ? -1 : 1))
    .map((x) => x.o);
}

/** The sale now: the first `MAX_SELL_NOW_SOURCES` buyers in the order given,
 *  filling only if the seller's vault receives at least `least`. */
export function sellNowCall(tokenId: bigint, options: readonly SellOption[], least: bigint, maxHeld: bigint, validUntil: bigint) {
  const sources = options.slice(0, MAX_SELL_NOW_SOURCES).map((o) => sourceArg(o.source));
  return { abi: CASH_OUT, functionName: 'sellNow', args: [tokenId, sources, least, maxHeld, validUntil] as const };
}

/** The pair's slots that could take the loan over at face value, by their
 *  own terms: the rate and room for the whole principal. */
export function handoverCandidates(intents: readonly IntentSummary[], loan: CashLoan, me: Hex): IntentSummary[] {
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  return intents
    .filter(
      (i) =>
        same(i.lendingAsset, loan.lending) &&
        same(i.collateralAsset, loan.collateral) &&
        !same(i.owner, me) &&
        (loan.borrower === null || !same(i.owner, loan.borrower)) &&
        i.minRateBps <= loan.rateBps &&
        i.couldFill >= loan.principal,
    );
}

/** The standing buy offers a direct sale could fill: a single-valued
 *  lender offer for exactly the principal, on the loan's pair, by someone
 *  else. A basket loan is bought by a basket offer on its lending asset
 *  only. The sale itself judges the rest, the basket's assets included. */
export function buyOfferCandidate(o: StoredOffer, loan: CashLoan, me: Hex): boolean {
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  if (o.accepted || o.offerType !== 0 || o.assetType !== 0) return false;
  if (!same(o.lendingAsset, loan.lending)) return false;
  if (isBasketCollateral(loan.collateral) ? o.collateralKind !== 'basket' : !isSingle(o) || !same(o.collateralAsset, loan.collateral)) return false;
  if (same(o.creator, me)) return false;
  if (o.amountMax !== 0n && o.amountMax !== o.amount) return false;
  return o.amount === loan.principal && o.amountFilled === 0n;
}

export function listingCall(loanId: bigint, rateBps: bigint, consent: boolean, listingSeconds: bigint, minNet: bigint, maxHeld: bigint, validUntil: bigint) {
  return { abi: LISTING, functionName: 'createLoanSaleOffer', args: [loanId, rateBps, consent, listingSeconds, minNet, maxHeld, validUntil] as const };
}

/** Whether the loan is in the handover's reach at all. */
export async function readHandoverReach(c: PublicClient, diamond: Hex, loan: CashLoan): Promise<HandoverReach> {
  if (!(await takeoverRouted(c, diamond))) return 'unrouted';
  // The takeover's own test: the loan's lent record says it was lent
  // through the instant market.
  const lent = (await c.readContract({ address: diamond, abi: LEDGER, functionName: 'getLoanLentRecord', args: [loan.loanId] })) as { instant: boolean };
  if (!lent.instant) return 'not-instant';
  return loan.fullTermInterest ? 'full-term' : 'yes';
}

/** The protocol's preview of a sale into one standing buy offer. */
export async function previewDirectSale(c: PublicClient, diamond: Hex, loanId: bigint, offerId: bigint, seller: Hex) {
  const [accepted, refusal, net, shortfall, held] = (await c.readContract({
    address: diamond,
    abi: DIRECT_SALE,
    functionName: 'previewDirectSale',
    args: [loanId, offerId, seller],
  })) as readonly [boolean, Hex, bigint, bigint, bigint];
  return { accepted, refusal, net, shortfall, held };
}

/** The pair's Auto-lend slots that could buy the loan: on the loan's pair,
 *  someone else's and not the borrower's. What a slot could lend NEW is not
 *  asked: a buying slot pays the loan's price, which can sit below its
 *  smallest new fill, so the door's preview judges the rest (rate, terms,
 *  price, balance, room). */
export function buyingCandidates(intents: readonly IntentSummary[], loan: CashLoan, me: Hex): IntentSummary[] {
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  return intents.filter(
    (i) =>
      same(i.lendingAsset, loan.lending) &&
      same(i.collateralAsset, loan.collateral) &&
      !same(i.owner, me) &&
      (loan.borrower === null || !same(i.owner, loan.borrower)),
  );
}

/** Slots whose consents are read at once. */
const CONSENT_READS = 12;

/** The door's own preview of selling to these buyers, each run on its own
 *  and unwound (an `eth_call`: the preview writes before it unwinds). */
export async function previewSellNow(c: PublicClient, diamond: Hex, tokenId: bigint, caller: Hex, sources: readonly SellSource[], maxHeld: bigint) {
  const { result } = await c.simulateContract({
    address: diamond,
    abi: CASH_OUT,
    functionName: 'previewSellNow',
    args: [tokenId, caller, sources.map(sourceArg), maxHeld],
    account: caller,
  });
  return result as unknown as readonly { filled: boolean; received: bigint; reason: Hex }[];
}

/** Every buyer that would take the loan now, by the door's preview. A
 *  consent or offer that could not be read is not a buyer that refused:
 *  with no buyer found, an unread one makes the answer unknown (thrown),
 *  never "none"; with buyers found, it makes the search partial. */
async function readSellNow(own: OwnStateClient, diamond: Hex, loan: CashLoan, tokenId: bigint, reach: HandoverReach): Promise<SellNow> {
  let unread: string | null = null;
  const note = (e: unknown) => {
    unread = e instanceof Error ? e.message : String(e);
  };
  // A slot is priced on one pair, so the protocol sells a basket loan to an
  // offer only (`cashOptions.sourceKinds`): no slot is looked at for one.
  const [intents, offerPage] = await Promise.all([
    isBasketCollateral(loan.collateral) ? { intents: [], scanned: 0, total: 0n } : own.read((c) => readLenderIntents(c, diamond, { includeEmpty: true })).then((x) => x.value),
    own.read((c) => readPairOfferIds(c, diamond, loan.lending, loan.collateral, OFFER_PAGE)).then((x) => x.value),
  ]);
  let complete = BigInt(intents.scanned) >= intents.total && BigInt(offerPage.ids.length) >= offerPage.total;

  const sources: SellSource[] = [];
  const held = new Map<string, bigint>();
  // Each slot's two consents, read CONSENT_READS slots at a time: one slot
  // after another took a round trip per slot on a busy pair.
  const consents = await mapLimit(buyingCandidates(intents.intents, loan, own.account), CONSENT_READS, async (i) => {
    const [instant, buying] = await Promise.all([
      reach === 'yes' && handoverCandidates([i], loan, own.account).length > 0
        ? own.read((c) => readInstantSlot(c, diamond, i.owner, loan.lending, loan.collateral, i.slot)).then((x) => x.value.takeover, (e: unknown) => (note(e), false))
        : Promise.resolve(false),
      own
        .read(
          (c) =>
            c.readContract({ address: diamond, abi: CASH_OUT, functionName: 'getBuyingSlot', args: [i.owner, loan.lending, loan.collateral, i.slot] }) as Promise<{ consent: boolean }>,
        )
        .then((x) => x.value.consent, (e: unknown) => (note(e), false)),
    ]);
    return { i, instant, buying };
  });
  for (const { i, instant, buying } of consents) {
    if (instant) sources.push({ kind: 'takeover', owner: i.owner, slot: i.slot });
    if (buying) sources.push({ kind: 'buyingSlot', owner: i.owner, slot: i.slot });
  }
  const offers = await Promise.all(offerPage.ids.map((id) => own.read((c) => readOffer(c, diamond, id)).then((x) => ({ id, o: x.value }), (e: unknown) => (note(e), null))));
  for (const x of offers) {
    if (x === null || !buyOfferCandidate(x.o, loan, own.account)) continue;
    // The sale's own preview gives the held funds that move with it.
    const p = await own.read((c) => previewDirectSale(c, diamond, loan.loanId, x.id, own.account)).then((r) => r.value, (e: unknown) => (note(e), null));
    if (p === null) continue;
    const src: SellSource = { kind: 'buyOffer', offerId: x.id, rateBps: x.o.interestRateBps };
    sources.push(src);
    held.set(x.id.toString(), p.held);
  }
  if (sources.length > SELL_NOW_PROBES) complete = false;
  const probed = sources.slice(0, SELL_NOW_PROBES);
  const maxHeld = [...held.values()].reduce((m, h) => (h > m ? h : m), 0n);

  const options: SellOption[] = [];
  const refused: SellNow['refused'] = [];
  for (let at = 0; at < probed.length; at += MAX_SELL_NOW_SOURCES) {
    const chunk = probed.slice(at, at + MAX_SELL_NOW_SOURCES);
    const out = await own.read((c) => previewSellNow(c, diamond, tokenId, own.account, chunk, maxHeld)).then((x) => x.value, (e: unknown) => (note(e), null));
    if (out === null) continue;
    out.forEach((r, n) => {
      const source = chunk[n]!;
      if (r.filled) options.push({ source, received: r.received, held: source.kind === 'buyOffer' ? (held.get(source.offerId.toString()) ?? 0n) : 0n });
      else if (r.reason !== '0x') refused.push({ source, refusal: refusalFromData(r.reason, 0n) });
    });
  }
  if (unread !== null) {
    if (options.length === 0) throw new Error(unread);
    complete = false;
  }
  return { options: rankOptions(options), refused, complete, maxHeld };
}

/** The principal outstanding now. The handover pays exactly this, so it is
 *  read with the routes, never taken from the page: a part repayment since
 *  the page loaded lowers it, and the review key then shows the change. */
export async function readPrincipalNow(c: PublicClient, diamond: Hex, loanId: bigint): Promise<bigint> {
  const d = (await c.readContract({ address: diamond, abi: LOAN, functionName: 'getLoanDetails', args: [loanId] })) as { principal: bigint };
  return d.principal;
}

export async function readGetCash(own: OwnStateClient, diamond: Hex, page: CashLoan, tokenId: bigint): Promise<GetCash> {
  const principal = (await own.read((c) => readPrincipalNow(c, diamond, page.loanId))).value;
  const loan: CashLoan = { ...page, principal };
  const [verdict, reach] = await Promise.all([
    own
      .read(
        (c) =>
          c.readContract({ address: diamond, abi: SALE_VERDICT, functionName: 'saleExitVerdict', args: [loan.loanId, own.account] }) as Promise<
            readonly [readonly { reason: Hex; reopensAt: bigint }[], readonly { reason: Hex; reopensAt: bigint }[]]
          >,
      )
      .then((x) => x.value),
    own.read((c) => readHandoverReach(c, diamond, loan)).then((x) => x.value),
  ]);
  const direct = routeState(verdict[0]);
  const listing = routeState(verdict[1]);
  const sellNow: SellNow = direct.kind === 'open' ? await readSellNow(own, diamond, loan, tokenId, reach) : { options: [], refused: [], complete: true, maxHeld: 0n };
  return { direct, listing, reach, sellNow, principal, readAt: Date.now() };
}

/** What a listing at this rate and expiry records: the least the lender
 *  nets if it fills before it expires, and the most set aside for the
 *  lender that moves to the buyer. */
export async function quoteListing(c: PublicClient, diamond: Hex, loanId: bigint, rateBps: bigint, expiresAt: bigint): Promise<{ minNet: bigint; maxHeld: bigint }> {
  const [minNet, maxHeld] = (await c.readContract({ address: diamond, abi: PREVIEW, functionName: 'quoteSellerBounds', args: [loanId, rateBps, expiresAt] })) as readonly [
    bigint,
    bigint,
  ];
  return { minNet, maxHeld };
}

/** Whether the search for buyers saw every candidate. */
export function searchedAll(g: Pick<GetCash, 'sellNow'>): boolean {
  return g.sellNow.complete;
}

/** A key for the read: a re-read that differs is a change. */
export function getCashKey(g: GetCash): string {
  const r = (s: RouteState) => (s.kind === 'open' ? 'open' : `closed:${s.reopensAt}:${s.refusals.map((x) => x.code).join(',')}`);
  const now = g.sellNow.options.map((o) => `${sourceKey(o.source)}=${o.received}/${o.held}`).join(',');
  return [r(g.direct), r(g.listing), g.reach, now, g.sellNow.complete, g.sellNow.maxHeld, g.principal].join('|');
}

/** What a transaction of this door did, from its own logs: the handover's
 *  payment, the sale, or the listing, for this loan only. */
export interface CashLogs {
  takenOverPaid: bigint | null;
  sold: boolean;
  listed: boolean;
  /** What the door's sale measured into the seller's vault
   *  (`SellNowFilled.received`), and the buyer's kind (null for a kind this
   *  build does not know). */
  soldNow: { received: bigint; kind: SellSource['kind'] | null } | null;
}

export function cashLogs(logs: readonly Log[], diamond: Hex, loanId: bigint): CashLogs {
  const out: CashLogs = { takenOverPaid: null, sold: false, listed: false, soldNow: null };
  const kinds: SellSource['kind'][] = ['takeover', 'buyOffer', 'buyingSlot'];
  const mine = logs.filter((l) => l.address.toLowerCase() === diamond.toLowerCase());
  const parsed = parseEventLogs({ abi: SHARED_ABI as Abi, logs: mine as Log[], strict: false }) as unknown as readonly { eventName: string; args: Record<string, unknown> }[];
  for (const e of parsed) {
    if (e.args.loanId !== loanId) continue;
    if (e.eventName === 'InstantTakenOver' && typeof e.args.principalPaid === 'bigint') out.takenOverPaid = e.args.principalPaid;
    if (e.eventName === 'LoanSold') out.sold = true;
    if (e.eventName === 'LoanSaleOfferLinked') out.listed = true;
    if (e.eventName === 'SellNowFilled' && typeof e.args.received === 'bigint') out.soldNow = { received: e.args.received, kind: kinds[Number(e.args.kind)] ?? null };
  }
  return out;
}

/** What a transaction that SUCCEEDED is said to have done. The event missing
 *  from its logs is not proof that nothing happened, so it is `unknown`, and
 *  no amount is named: only a measured one is ever stated. */
export function cashLegs(
  got: CashLogs,
  route: 'now' | 'list',
  words: { sold: (received: bigint) => string; listed: string; sale: string; listing: string; unread: string },
): LegOutcome[] {
  if (route === 'now') {
    return [got.soldNow ? { status: 'done', label: words.sold(got.soldNow.received) } : { status: 'unknown', label: words.sale, reason: words.unread }];
  }
  return [got.listed ? { status: 'done', label: words.listed } : { status: 'unknown', label: words.listing, reason: words.unread }];
}
