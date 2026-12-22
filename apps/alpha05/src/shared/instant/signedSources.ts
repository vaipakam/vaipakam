/**
 * #4786 part 2 — signed lender orders as "Borrow now" sources.
 *
 * A signed lender order has no offer id until a fill writes one, so the
 * instant market's `borrowInstant` cannot name it. Where the borrower picks
 * signed orders, the borrow goes as ONE transaction through the protocol's
 * batch entry: each order's own fill (`acceptSignedOffer`, the taker's signed
 * terms with it), then `borrowInstant` for what the standing sources lend,
 * then `groupOpenedLoans(holder)`, which puts every loan this transaction
 * opened for the holder into one borrowing (VLT-169). Either every step lands
 * or none does.
 *
 * Two gates decide whether signed orders are offered at all, and both are
 * stated where they apply:
 *  - the deployment's switch (`VITE_GROUPED_BORROW`, ships off);
 *  - the network's own loupe: the grouping step must be routed. Where it is
 *    not, the batch carries no grouping step, the loans the orders open stay
 *    outside the borrowing, and the receipt offers the separate gather step.
 *
 * A signed fill takes the order whole: `acceptSignedOffer` marks the order's
 * ceiling filled, the amount is that ceiling and the collateral is the
 * order's own figure (`buildAcceptTerms` signs both). So a signed source is
 * all-or-nothing, an order already partly filled is left out, and the
 * collateral it locks is fixed by the order, not by the borrower's ratio.
 */
import { decodeFunctionResult, parseEventLogs, type Abi, type Log } from 'viem';
import { BorrowingFacetABI, InstantMarketFacetABI } from '@vaipakam/contracts/abis';
import { readSignedPreview, signedFillCall, signedFillFrom, storedOfferFromSigned } from '../desk/signedFill';
import { buildAcceptTerms, type AcceptContext, type AcceptTermsMessage } from '../offers/acceptTerms';
import { SIGNED_LENDER, signedStakeLeft } from '../desk/signedOrder';
import type { BatchStep } from '../tx/batch';
import { routeState, selectorOf } from '../capability/routes';
import { BEST_RATE, offerCandidate, orderSources, replayFills, type BorrowNowTerms, type Candidate, type InstantBorrowRequest, type InstantSource, type ReplayedFill, type RequestedTerms, type SourceOrder } from './borrowNow';
import type { PublicClient } from 'viem';
import type { OwnStateClient } from '../../chain/ownRail';
import type { IndexerClient } from '../reads/world/indexerClient';
import { freeKey, makerCover, readMarketSignedBook, readSignedBookChain, type BookSignedOrder } from '../desk/signedBook';

type Hex = `0x${string}`;

const BORROWING = BorrowingFacetABI as Abi;
const INSTANT = InstantMarketFacetABI as Abi;

// ─── The two gates ────────────────────────────────────────────────────────

/** The deployment's switch for signed sources in "Borrow now". Off unless
 *  the build sets exactly `on`. */
export function groupedBorrowOn(raw: string | undefined = import.meta.env.VITE_GROUPED_BORROW): boolean {
  return raw?.trim() === 'on';
}

/** Whether this network's Diamond routes the grouping step and the
 *  separate gather step: each `routed`, `absent` (the loupe answers no
 *  facet), or `unknown` (unread). */
export async function groupRoutes(c: PublicClient, diamond: Hex): Promise<{ group: RouteAnswer; gather: RouteAnswer }> {
  const [group, gather] = await Promise.all([
    routeState(c, diamond, selectorOf(BORROWING, 'groupOpenedLoans')),
    routeState(c, diamond, selectorOf(BORROWING, 'gather')),
  ]);
  return { group, gather };
}

/** The most loans one borrowing may hold on this network now. */
export async function readBorrowingCapacity(c: PublicClient, diamond: Hex): Promise<number> {
  const [maxLoans] = (await c.readContract({ address: diamond, abi: BORROWING, functionName: 'getBorrowingConfig' })) as readonly [bigint, bigint, bigint];
  return Number(maxLoans);
}

type RouteAnswer = 'routed' | 'absent' | 'unknown';

/** How the loans a borrow with signed sources opens end up grouped.
 *  `in-transaction`: the batch ends with the grouping step. `gather-after`:
 *  the network does not route it, but routes the gather step: the signed
 *  loans stay outside the borrowing until the borrower sends that step.
 *  `separate`: the network routes neither, so each signed loan stays a loan
 *  of its own, and the review says so before anything is signed. */
export type Grouping = 'in-transaction' | 'gather-after' | 'separate';

/** The grouping the route answers allow; an unread route offers no signed
 *  source (null), since the review could not say which grouping applies. */
export function groupingFor(routes: { group: RouteAnswer; gather: RouteAnswer }): Grouping | null {
  if (routes.group === 'routed') return 'in-transaction';
  if (routes.group === 'unknown') return null;
  if (routes.gather === 'routed') return 'gather-after';
  return routes.gather === 'absent' ? 'separate' : null;
}

// ─── The sources ──────────────────────────────────────────────────────────

/** A signed lender order this borrow could fill whole, with the figures
 *  the protocol's preview of this borrower's fill gives. */
export interface SignedSource {
  order: BookSignedOrder;
  rateBps: bigint;
  /** What the fill lends: the order's ceiling, as the loan records it. */
  amount: bigint;
  /** What the fill locks, from the wallet: the order's own collateral. */
  collateral: bigint;
  /** The loan initiation fee the preview gives, taken from the amount;
   *  null before the preview is read. */
  fee: bigint | null;
  /** What the maker's vault holds free of the lent asset, which every signed
   *  order of that maker draws on; null before the chain's figure is read. */
  makerFree: bigint | null;
}

/**
 * A signed order as a source, or null: a lender's ERC-20 order on the pair,
 * not the borrower's own, unfilled (`filled` 0 and open on the chain), whose
 * terms the stored-offer rule accepts for this request ({@link offerCandidate}:
 * rate, term, repayment choices, no interest schedule). `open` is the
 * chain's own standing (`standingOf(...) === 'open'`).
 */
export function signedSource(o: BookSignedOrder, open: boolean, lending: Hex, collateral: Hex, borrower: Hex, maxRateBps: bigint, want: RequestedTerms): SignedSource | null {
  if (!open || o.order.offerType !== SIGNED_LENDER) return null;
  const stored = storedOfferFromSigned(o.order);
  const c = offerCandidate(0n, stored, lending, collateral, borrower, maxRateBps, want);
  if (c === null) return null;
  // A signed fill opens its loan on the order's own terms: the instant
  // market's flexible choices do not apply to it. So the term, the partial
  // repayment choice and the prepay listing must be the borrower's own,
  // exactly, or the borrowing would hold a loan on other terms.
  if (stored.durationDays !== BigInt(want.termDays)) return null;
  if (stored.allowsPartialRepay !== want.allowsPartialRepay || stored.allowsPrepayListing) return null;
  const amount = stored.amountMax;
  if (amount === 0n) return null;
  return { order: o, rateBps: stored.interestRateBps, amount, collateral: stored.collateralAmount, fee: null, makerFree: null };
}

/** The most signed orders one review uses, taken in the borrower's chosen
 *  order, since only those the replay reaches first matter. */
export const SIGNED_PREVIEW_MAX = 6;

/** The most it previews to find them: an order the preview refuses is
 *  replaced by the next, up to here. */
export const SIGNED_PREVIEW_ASKED = 2 * SIGNED_PREVIEW_MAX;

/** What the review knows of the signed orders on the pair. */
export type SignedState =
  /** The deployment's switch is off: signed orders are not sources here. */
  | { kind: 'off' }
  /** The routes or the order book could not be read: no signed order is
   *  used, and the review says why. */
  | { kind: 'unread'; why: 'route' | 'no-index' | 'book' }
  /** The candidates the preview accepted, and the grouping
   *  this network allows. `left` counts open orders the review did not
   *  preview; `bookPartial` says the
   *  book answered with only part of its list. `capacity` is the most loans
   *  the one borrowing they join may hold (`getBorrowingConfig`), or null
   *  where the loans stay separate, with no borrowing to fill. */
  | { kind: 'read'; grouping: Grouping; capacity: number | null; sources: SignedSource[]; left: number; bookPartial: boolean };

/**
 * The signed lender orders on the pair at exactly the borrow's term (a
 * signed fill opens its loan at the order's own term, so only the borrow's
 * term keeps every loan of the borrowing on one term), open on the chain,
 * with their maker's vault covering the stake, each previewed as this
 * borrower's fill. An order the preview refuses is left out; the batch is
 * still dry-run whole before it is sent.
 */
export async function readSignedSources(
  own: Pick<OwnStateClient, 'read' | 'account'>,
  diamond: Hex,
  indexer: IndexerClient,
  chainId: number,
  t: BorrowNowTerms,
): Promise<SignedState> {
  if (!groupedBorrowOn()) return { kind: 'off' };
  const routes = await own.read((c) => groupRoutes(c, diamond)).then((x) => x.value);
  const grouping = groupingFor(routes);
  if (grouping === null) return { kind: 'unread', why: 'route' };
  if (indexer.origin === null) return { kind: 'unread', why: 'no-index' };
  // Without the borrowing's cap the review could plan more loans than the
  // grouping step can take, so no signed order is used.
  let capacity: number | null = null;
  if (grouping !== 'separate') {
    try {
      capacity = await own.read((c) => readBorrowingCapacity(c, diamond)).then((x) => x.value);
    } catch {
      return { kind: 'unread', why: 'route' };
    }
  }
  let book: Awaited<ReturnType<typeof readMarketSignedBook>>;
  try {
    book = await readMarketSignedBook(indexer, chainId, { lending: t.lending, collateral: t.collateral, durationDays: t.termDays });
  } catch {
    return { kind: 'unread', why: 'book' };
  }
  if (book.asks.length === 0) return { kind: 'read', grouping, capacity, sources: [], left: 0, bookPartial: book.truncated || book.unread > 0 };
  const chain = (await own.read((c) => readSignedBookChain(c, diamond, book.asks))).value;
  const covered = book.asks
    .filter((o) => makerCover(o.order, chain.standings.get(o.orderHash) ?? 'unread', chain.filled.get(o.orderHash), chain.free.get(freeKey(o.order.signer, signedStakeLeft(o.order, 0n).asset))).kind === 'covers')
    .map((o) => signedSource(o, chain.standings.get(o.orderHash) === 'open', t.lending, t.collateral, own.account, t.maxRateBps, t))
    .filter((x): x is SignedSource => x !== null)
    .map((s) => ({ ...s, makerFree: chain.free.get(freeKey(s.order.order.signer, t.lending)) ?? null }));
  const open = inOrder(covered, t);
  const preview = (s: SignedSource) =>
    own
      .read((c) => readSignedPreview(c, diamond, s.order, own.account))
      .then(
        (x): SignedSource | null =>
          x.value.accept.error !== 'None' ? null : { ...s, rateBps: x.value.accept.interestRateBps, amount: x.value.accept.effectivePrincipal, collateral: x.value.accept.collateralAmount, fee: x.value.accept.lifEstimate },
        () => null,
      )
      // The rate the fill would lend at is the preview's; it may be above the
      // rate the order states, and the borrower's limit holds either way.
      .then((x) => (x !== null && x.rateBps <= t.maxRateBps ? x : null));
  const sources: SignedSource[] = [];
  let asked = 0;
  while (sources.length < SIGNED_PREVIEW_MAX && asked < Math.min(open.length, SIGNED_PREVIEW_ASKED)) {
    const next = open.slice(asked, Math.min(asked + SIGNED_PREVIEW_MAX - sources.length, SIGNED_PREVIEW_ASKED));
    asked += next.length;
    sources.push(...(await Promise.all(next.map(preview))).filter((x): x is SignedSource => x !== null));
  }
  return { kind: 'read', grouping, capacity, sources, left: open.length - asked, bookPartial: book.truncated || book.unread > 0 };
}

/** The signed orders in the borrower's chosen order. One larger than the
 *  amount asked can never fill (it is taken whole), so it is left out. */
export function inOrder(signed: readonly SignedSource[], t: Pick<BorrowNowTerms, 'order' | 'amount'>): SignedSource[] {
  const of = new Map(signed.filter((s) => s.amount <= t.amount).map((s) => [asCandidate(s), s]));
  return orderSources([...of.keys()], t.order, of.size, t.amount).map((c) => of.get(c)!);
}

/** A signed source as the replay walks it: whole, at its own rate, drawing
 *  on the free vault balance its maker's orders share. That balance is apart
 *  from the maker's Auto-lend slots' (theirs is already committed), so its key
 *  is its own. The `source` is a placeholder the instant market never sees. */
function asCandidate(s: SignedSource): Candidate {
  const c: Candidate = { source: { kind: 1, owner: '0x0000000000000000000000000000000000000000', slot: 0, offerId: 0n }, rateBps: s.rateBps, room: s.amount, whole: true };
  if (s.makerFree === null) return c;
  const o = s.order.order;
  return { ...c, shared: { key: `signed:${freeKey(o.signer, o.lendingAsset)}`, balance: s.makerFree, minFill: s.amount } };
}

/** The borrow split in two: the signed orders filled whole, and what is
 *  left for `borrowInstant` (amount and collateral). */
export interface SignedSplit {
  signed: SignedSource[];
  signedAmount: bigint;
  signedCollateral: bigint;
  restAmount: bigint;
  restCollateral: bigint;
  /** The standing sources the instant borrow names, in the walk's order. */
  sources: Candidate[];
  /** Every fill the walk expects, signed and standing. */
  fills: ReplayedFill[];
}

/** What {@link splitSigned} walks by, beside the amounts. */
export interface SplitRule {
  /** The borrower's chosen order (BorrowingDesign §12), over both kinds. */
  order: SourceOrder;
  /** The most standing sources the instant borrow may name. */
  maxSources: number;
  /** The collateral the wallet holds: a signed fill takes all of its own from
   *  there, so one it does not cover cannot fill. */
  walletHas: bigint | null;
}

/**
 * Which signed orders the borrow takes. The signed and standing sources are
 * put in one list by the borrower's chosen order ({@link orderSources}) and
 * walked once by the one replay ({@link replayFills}), so neither kind goes
 * first for being its kind, and the walk stops where the loan bound stops.
 * The instant borrow then names the standing sources in that same order. A
 * maker's orders draw one free balance between them. A signed order
 * whose collateral is more than the borrower has left to offer is passed
 * over, as is one whose whole amount is more than is still wanted.
 */
export function splitSigned(
  signed: readonly SignedSource[],
  standing: readonly Candidate[],
  amount: bigint,
  collateralOffered: bigint,
  maxFills: number,
  { order, maxSources, walletHas }: SplitRule = { order: BEST_RATE, maxSources: Number.POSITIVE_INFINITY, walletHas: null },
): SignedSplit {
  const tagged = new Map<Candidate, SignedSource>();
  const merged: Candidate[] = [...standing];
  for (const s of signed) {
    const c = asCandidate(s);
    tagged.set(c, s);
    merged.push(c);
  }
  // The replay decides which sources fill; a signed pick also needs its
  // collateral within what is left, or it is dropped and the walk redone
  // without it, so the standing sources take that part. Each pass drops one
  // source, so the loop ends.
  let picked: SignedSource[] = [];
  let pool = merged;
  let fills: ReplayedFill[] = [];
  let sources: Candidate[] = [];
  const signedMost = walletHas !== null && walletHas < collateralOffered ? walletHas : collateralOffered;
  for (;;) {
    picked = [];
    let collateralLeft = signedMost;
    let blocked: Candidate | null = null;
    // Past the most standing sources one borrow may name, a source cannot be
    // counted on, whatever the order.
    let named = 0;
    const walk = orderSources(pool, order, pool.length, amount).filter((c) => tagged.has(c) || ++named <= maxSources);
    sources = walk.filter((c) => !tagged.has(c));
    fills = replayFills(walk, amount, maxFills);
    for (const f of fills) {
      const s = tagged.get(f.candidate);
      if (s === undefined) continue;
      if (s.collateral > collateralLeft) {
        blocked = f.candidate;
        break;
      }
      picked.push(s);
      collateralLeft -= s.collateral;
    }
    if (blocked === null) break;
    pool = pool.filter((c) => c !== blocked);
  }
  const signedAmount = picked.reduce((x, s) => x + s.amount, 0n);
  const signedCollateral = picked.reduce((x, s) => x + s.collateral, 0n);
  return {
    signed: picked,
    signedAmount,
    signedCollateral,
    restAmount: amount > signedAmount ? amount - signedAmount : 0n,
    restCollateral: collateralOffered - signedCollateral,
    sources,
    fills,
  };
}

// ─── The batch ────────────────────────────────────────────────────────────

/** One signed fill as the batch sends it: the order and the taker's terms
 *  with their signature. */
export interface SignedFillStep {
  order: BookSignedOrder;
  terms: AcceptTermsMessage;
  termsSignature: Hex;
}

/**
 * The steps of a borrow with signed sources, in the order the protocol needs
 * them: every signed fill, then `borrowInstant` when anything is left for the
 * standing sources, then the grouping step when the network routes it.
 */
export function groupedBorrowSteps(
  fills: readonly SignedFillStep[],
  instant: { req: InstantBorrowRequest; sources: readonly InstantSource[] } | null,
  holder: Hex,
  grouping: Grouping,
): BatchStep[] {
  // Each fill is the same call the single accept sends (one builder).
  const steps: BatchStep[] = fills.map((f) => signedFillCall(f.order, f.terms, f.termsSignature));
  if (instant !== null) steps.push({ abi: INSTANT, functionName: 'borrowInstant', args: [instant.req, instant.sources] });
  if (grouping === 'in-transaction') steps.push({ abi: BORROWING, functionName: 'groupOpenedLoans', args: [holder] });
  return steps;
}

/** The instant borrow's own result inside a batch's dry run: the step after
 *  the signed fills. Null when the batch carries no instant step or its
 *  result is missing (the review then has nothing to compare with). */
export function instantResultOfBatch(result: unknown, fillCount: number): unknown | null {
  const results = result as readonly { success: boolean; returnData: Hex }[] | undefined;
  const r = results?.[fillCount];
  if (r === undefined || !r.success) return null;
  return decodeFunctionResult({ abi: INSTANT, functionName: 'borrowInstant', data: r.returnData });
}

/** The separate gather step, where the batch could not group: each signed
 *  loan into the borrowing the instant fills opened, in one batch. */
export function gatherSteps(borrowingId: bigint, loanIds: readonly bigint[]): BatchStep[] {
  return loanIds.map((loanId) => ({ abi: BORROWING, functionName: 'gather', args: [borrowingId, loanId] }));
}

/** The terms the borrower signs for one signed fill: the order as the fill
 *  stores it, bound to the order's hash, at the rate the review showed
 *  (the preview's, which a rate-linked order's own figure does not give). */
export function signedFillTerms(s: SignedSource, ctx: Omit<AcceptContext, 'offerKey' | 'linkedLoanId' | 'sale' | 'reviewedRateBps'>): AcceptTermsMessage {
  return buildAcceptTerms(storedOfferFromSigned(s.order.order), { ...ctx, reviewedRateBps: s.rateBps, linkedLoanId: 0n, offerKey: s.order.orderHash });
}

// ─── The outcome ──────────────────────────────────────────────────────────

/** What one borrow with signed sources opened, from its own logs: the loan
 *  each signed fill opened (null when its log is missing), and the
 *  borrowing each loan sits in as the logs record it. */
export interface GroupedOutcome {
  signedLoans: { orderHash: Hex; loanId: bigint | null }[];
  /** loan id -> the borrowing it joined, from `BorrowingLoanAdded` and the
   *  instant market's own `InstantLoanOpened`. */
  borrowingOf: Map<bigint, bigint>;
}

export function groupedOutcome(logs: readonly Log[], diamond: Hex, orderHashes: readonly Hex[]): GroupedOutcome {
  const own = logs.filter((l) => l.address.toLowerCase() === diamond.toLowerCase());
  const signedLoans = orderHashes.map((orderHash) => ({ orderHash, loanId: signedFillFrom(own, diamond, orderHash)?.loanId ?? null }));
  const borrowingOf = new Map<bigint, bigint>();
  const added = parseEventLogs({ abi: BORROWING, logs: [...own], eventName: 'BorrowingLoanAdded', strict: false }) as unknown as { args: { borrowingId?: bigint; loanId?: bigint } }[];
  const opened = parseEventLogs({ abi: INSTANT, logs: [...own], eventName: 'InstantLoanOpened', strict: false }) as unknown as { args: { borrowingId?: bigint; loanId?: bigint } }[];
  for (const e of [...opened, ...added]) {
    if (e.args.borrowingId !== undefined && e.args.loanId !== undefined && e.args.borrowingId !== 0n) borrowingOf.set(e.args.loanId, e.args.borrowingId);
  }
  return { signedLoans, borrowingOf };
}

/** Where the gather step can put the signed loans: the one borrowing the
 *  instant fills opened, and the signed loans not already in it. Null when
 *  the instant fills opened none (nothing to gather into). */
export function gatherPlan(o: GroupedOutcome, instantLoans: readonly bigint[]): { borrowingId: bigint; loanIds: bigint[] } | null {
  const ids = new Set(instantLoans.map((l) => o.borrowingOf.get(l)).filter((b): b is bigint => b !== undefined));
  if (ids.size !== 1) return null;
  const borrowingId = [...ids][0]!;
  const loanIds = o.signedLoans.map((s) => s.loanId).filter((l): l is bigint => l !== null && o.borrowingOf.get(l) !== borrowingId);
  return { borrowingId, loanIds };
}

/** How many of the signed loans are outside the one borrowing every loan of
 *  this borrow should share: the borrowing the instant fills joined, or,
 *  with no instant fill, the one the signed loans share. A loan whose log is
 *  missing is counted as outside, never assumed grouped. */
export function signedOutsideBorrowing(o: GroupedOutcome, instantLoans: readonly bigint[]): number {
  const fromInstant = new Set(instantLoans.map((l) => o.borrowingOf.get(l)).filter((b): b is bigint => b !== undefined));
  const fromSigned = new Set(o.signedLoans.map((s) => (s.loanId === null ? undefined : o.borrowingOf.get(s.loanId))).filter((b): b is bigint => b !== undefined));
  const pool = instantLoans.length > 0 ? fromInstant : fromSigned;
  const target = pool.size === 1 ? [...pool][0]! : null;
  return o.signedLoans.filter((s) => target === null || s.loanId === null || o.borrowingOf.get(s.loanId) !== target).length;
}

/** What the gather step did, from its own logs: the loans that joined the
 *  borrowing, and the rest (on a protected account, a gather that loosens a
 *  setting waits the account's delay and joins nothing now). */
export function gatherResult(logs: readonly Log[], diamond: Hex, borrowingId: bigint, loanIds: readonly bigint[]): { joined: bigint[]; waiting: bigint[] } {
  const own = logs.filter((l) => l.address.toLowerCase() === diamond.toLowerCase());
  const added = parseEventLogs({ abi: BORROWING, logs: [...own], eventName: 'BorrowingLoanAdded', strict: false }) as unknown as { args: { borrowingId?: bigint; loanId?: bigint } }[];
  const into = new Set(added.filter((e) => e.args.borrowingId === borrowingId && e.args.loanId !== undefined).map((e) => e.args.loanId!));
  return { joined: loanIds.filter((l) => into.has(l)), waiting: loanIds.filter((l) => !into.has(l)) };
}
