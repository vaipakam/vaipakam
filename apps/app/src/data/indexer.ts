/**
 * Typed consumer for the apps/indexer worker — the subset app
 * needs (active offers, a wallet's loans, claimables). Same contract
 * as apps/defi's client: the indexer is a CACHE, not an oracle —
 * every call returns `null` on error/timeout/unset origin and the UI
 * degrades to an honest "couldn't load" state (never a fake empty
 * market). Types mirror apps/defi/src/lib/indexerClient.ts; keep the
 * field shapes in sync with the worker.
 */

import type { ProtocolKnobKey } from '@vaipakam/lib/protocolKnobs';
import type { SignedOrderWire } from '../lib/signedOffer';
import { signedOrderProblem, type SignedOfferPlacement } from '@vaipakam/lib/signedOfferWire';
import { indexerOrigin, indexerWsOrigin as wsOriginOf } from '../lib/endpoints';
import { probeIndexerRead, type IndexerReadOutcome } from '../lib/readProbe';
import { referenceOf, serviceFetch } from '../lib/serviceRequest';
import { readRequestReference } from '@vaipakam/lib/requestReference';
import type { IndexerFailureSink } from '../lib/failedRead';
import type { CollateralLegsJson } from './basketLegs';
import { offChainFetch } from '../lib/offChainNetwork';
import { parseIngestReplay, type IngestReplay } from './ingestReplay';

const TIMEOUT_MS = 4_000;

function baseUrl(): string | null {
  return indexerOrigin(import.meta.env);
}

export function indexerConfigured(): boolean {
  return baseUrl() !== null;
}

/** #757 Phase B — the origin of the indexer's realtime push channel, or
 *  `null` when it is off (the app keeps its normal polling). Resolved in
 *  `lib/endpoints.ts`, beside the policy that must allow it. */
export function indexerWsOrigin(): string | null {
  return wsOriginOf(import.meta.env);
}

/**
 * The one GET helper every indexer read goes through: 4s timeout, `null`
 * on any non-2xx, network error, abort or unset origin.
 *
 * Exported (M5, #1349) so a feature module with its own wire types and
 * validation — `data/recycling.ts` — reads through the SAME failure
 * contract rather than growing a second fetch wrapper whose timeout or
 * error mapping could drift from this one. The `T` is a claim about the
 * body, not a check of it: a caller that renders the result must validate
 * it, which is exactly what the recycling module does.
 *
 * Each read's outcome, and why one failed, goes to a live-review driver
 * when one is installed (#2784): the `null` a caller gets is "unavailable"
 * to the page and a success to the query cache, so this is the only place
 * an unserved indexer read can be seen.
 */
export async function getJson<T>(path: string, onFailure?: IndexerFailureSink): Promise<T | null> {
  const outcome = await probeIndexerRead(path, () => fetchIndexerJson<T>(path));
  if (outcome.ok) return outcome.value;
  // #3922 option A — a caller that shows an unavailable state is told the
  // read failed, whether the indexer answered, and the reference its answer
  // carried (null when it carried none). A build with no indexer made no
  // request: nothing to report.
  if (outcome.failure !== 'unconfigured') {
    onFailure?.({ answered: outcome.answered === true, reference: outcome.reference ?? null });
  }
  return null;
}

/**
 * #4358 — {@link getJson} with the outcome kept, for a caller that must tell
 * "the indexer refused this caller for now" (HTTP 429) from any other
 * failure. Same fetch, timeout and probe report as `getJson`.
 */
export function getJsonOutcome<T>(path: string): Promise<IndexerReadOutcome<T>> {
  return probeIndexerRead(path, () => fetchIndexerJson<T>(path));
}

/**
 * #4358 — how far behind the chain the indexer's record is, per network, in
 * seconds (`/health/ingest`'s `ageSeconds`: now minus when its cursor last
 * advanced). A network the answer does not list, or lists without a cursor,
 * is absent. `null` when the read failed: the page then says it could not
 * tell, never that the record is current.
 */
export async function fetchIngestAges(): Promise<Map<number, number> | null> {
  const body = await getJson<{ chains?: { chainId: number; ageSeconds: number | null }[] }>('/health/ingest');
  if (!body || !Array.isArray(body.chains)) return null;
  const ages = new Map<number, number>();
  for (const c of body.chains) {
    if (typeof c.chainId === 'number' && typeof c.ageSeconds === 'number') ages.set(c.chainId, c.ageSeconds);
  }
  return ages;
}

/** One indexer GET, with the reason it failed when it did. */
async function fetchIndexerJson<T>(path: string): Promise<IndexerReadOutcome<T>> {
  const root = baseUrl();
  if (!root) return { ok: false, failure: 'unconfigured' };
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), TIMEOUT_MS);
  let res: Response;
  try {
    res = await offChainFetch(root + path, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: ac.signal,
    });
  } catch {
    clearTimeout(timer);
    return { ok: false, failure: ac.signal.aborted ? 'timeout' : 'network' };
  }
  // A read sends no reference; the indexer makes one and returns it.
  // Reading it never changes how the read failed.
  let reference: string | null = null;
  try {
    reference = readRequestReference(res);
  } catch {
    reference = null;
  }
  try {
    if (!res.ok) return { ok: false, failure: 'http', status: res.status, reference, answered: true };
    return { ok: true, value: (await res.json()) as T };
  } catch {
    // The body is read under the same timer, so an abort mid-body is a
    // timeout, and anything else is a body that was not JSON. Either way
    // the indexer answered, so its reference is kept.
    return { ok: false, failure: ac.signal.aborted ? 'timeout' : 'body', reference, answered: true };
  } finally {
    clearTimeout(timer);
  }
}

/** Offer row as the indexer serves it (bigints as strings). */
export interface IndexedOffer {
  chainId: number;
  offerId: number;
  status: 'active' | 'accepted' | 'cancelled' | 'expired' | 'consumed_by_sale';
  creator: string;
  offerType: number; // 0 = lender offer, 1 = borrower offer
  lendingAsset: string;
  collateralAsset: string;
  assetType: number;
  collateralAssetType: number;
  principalLiquidity: number;
  collateralLiquidity: number;
  tokenId: string;
  collateralTokenId: string;
  quantity: string;
  collateralQuantity: string;
  amount: string;
  amountMax: string;
  amountFilled: string;
  interestRateBps: number;
  interestRateBpsMax: number;
  collateralAmount: string;
  /** #2382 — a borrower offer's effective collateral ceiling, and the part
   *  earlier matched fills consumed. `null` = the indexer has not read it
   *  yet; absent = an older indexer build. Both mean UNKNOWN, never "same
   *  as the floor". */
  collateralAmountMax?: string | null;
  collateralAmountFilled?: string | null;
  /** #4537 — a basket offer's collateral legs. `null` = single collateral
   *  (the columns above state it); absent = an older indexer build or a
   *  chain-read row. See `data/basketLegs.ts`. */
  collateralLegs?: CollateralLegsJson;
  durationDays: number;
  positionTokenId: string;
  prepayAsset: string;
  useFullTermInterest: boolean;
  creatorRiskAndTermsConsent: boolean;
  allowsPartialRepay: boolean;
  firstSeenBlock: number;
  firstSeenAt: number;
  updatedAt: number;
  createdAt?: number;
  expiresAt?: number;
  fillMode?: number;
  /** Lender-sale vehicle marker (0029) — a borrower-style offer linked
   *  to an existing loan; bookkeeping, never quotable market liquidity.
   *  Optional: older workers (and the chain-hydration path) omit it. */
  isSaleVehicle?: boolean;
  /** Preclose Option-3 OFFSET vehicle marker (0031) — a lender-style
   *  offer pinned to an existing loan (Codex #1134 round-5); same
   *  bookkeeping-not-liquidity rationale as `isSaleVehicle` on the
   *  other side of the book. Optional: older workers omit it. */
  isOffsetVehicle?: boolean;
  /** #3845 (migration 0117) — the loan this offer was posted to take over;
   *  only that loan's obligation handover can consume it, so it is never
   *  book liquidity. null = an ordinary offer. Optional: older workers omit
   *  it. */
  takeoverLoanId?: number | null;
  /** #2528 (migration 0068) — the running loan this borrow request asks to
   *  refinance; 0 = not a refinance request. `null` / absent = UNKNOWN (a row
   *  the indexer has not read, or an older worker), never "not a refinance". */
  refinanceTargetLoanId?: number | null;
  /** #4734 (migration 0163) — the date (unix seconds) a borrower request
   *  must be repaid by, or 0 when it names a term. On a dated request
   *  `durationDays` is the term as of creation or the latest fill; read the
   *  term now with `offerTermNow`. `null` / absent = UNKNOWN (not read yet,
   *  or an older worker). */
  dueBy?: number | null;
  /** #3205 (migration 0085) — for an offer bound to a loan position (a
   *  lender-sale listing, an offset offer, a refinance request): which flow
   *  it is, the side it binds and whether that side's position NFT moved
   *  since the offer opened. A moved flow can never complete. `null` = bound
   *  to no position; absent = an older worker (UNKNOWN). Within it,
   *  `movedSinceOpened: null` = the indexer cannot tell. */
  positionFlow?: IndexedPositionFlow | null;
}

/** #3205 — see {@link IndexedOffer.positionFlow}. */
export interface IndexedPositionFlow {
  kind: 'loanSale' | 'offset' | 'refinance';
  side: 'lender' | 'borrower';
  loanId: number | null;
  movedSinceOpened: boolean | null;
}

/** #3205 — what `/loans/:id` says about the flows bound to the loan's
 *  positions. Every field is optional: an older worker omits them, which
 *  reads as UNKNOWN, never as "not moved". */
export interface IndexedLoanFlows {
  /** The loan's collateral listing, when the indexer holds one. */
  prepayListing?: { positionMovedSinceOpened?: boolean | null };
  /** The loan's swap-to-repay intent, when the indexer holds one. */
  swapToRepayIntent?: { positionMovedSinceOpened?: boolean | null };
  /** The open offers bound to the loan's positions. */
  positionFlows?: (IndexedPositionFlow & { offerId: number; status: string })[];
  /** #3334 — the loan's live grace-period sale order and the agent's record
   *  of handing it to the order relay. Absent on an older worker, null when
   *  the indexer holds no live order; `relay` null when nothing was sent.
   *  Both read as UNKNOWN, never as "shown to buyers". */
  graceSale?: IndexedGraceSale | null;
}

/** #3334 — see {@link IndexedLoanFlows.graceSale}. */
export interface IndexedGraceSale {
  orderHash: string;
  poster: string;
  byAnyone: boolean;
  endTime: number;
  relay: {
    status: string;
    attempts: number;
    lastAttemptAt: number | null;
    acknowledgedAt: number | null;
    lastError: string | null;
  } | null;
}

export function fetchLoanFlows(chainId: number, loanId: number): Promise<IndexedLoanFlows | null> {
  return getJson<IndexedLoanFlows>(`/loans/${loanId}?chainId=${chainId}`);
}

export interface ActiveOffersPage {
  chainId: number;
  offers: IndexedOffer[];
  nextBefore: number | null;
}

/** Optional server-side market scoping (Rate Desk #1129): the worker
 *  filters on the exact (pair, tenor) triple, riding a purpose-built
 *  index. Client-filtering the GLOBAL page instead would silently
 *  blank any market whose rows sit past the 200-row page cap. */
export interface MarketScope {
  lendingAsset?: string;
  collateralAsset?: string;
  durationDays?: number;
}

function applyMarketScope(params: URLSearchParams, scope: MarketScope): void {
  if (scope.lendingAsset) params.set('lendingAsset', scope.lendingAsset.toLowerCase());
  if (scope.collateralAsset) {
    params.set('collateralAsset', scope.collateralAsset.toLowerCase());
  }
  if (scope.durationDays !== undefined) {
    params.set('durationDays', String(scope.durationDays));
  }
}

/** `excludeExpired` / `excludeSaleVehicles` / `excludeOffsetVehicles` /
 *  `excludeTakeoverOffers` (#3845) are opt-in server-side drops (Codex #1134 round-3 + round-5):
 *  lazily-expired GTT rows and sale/offset bookkeeping offers are not
 *  book liquidity, and letting them through wastes the desk fallback's
 *  bounded page-walk budget. Older workers ignore the params — callers
 *  keep their client-side filters as belt-and-suspenders. */
export function fetchActiveOffers(
  chainId: number,
  opts: {
    limit?: number;
    before?: number;
    excludeExpired?: boolean;
    excludeSaleVehicles?: boolean;
    excludeOffsetVehicles?: boolean;
    excludeTakeoverOffers?: boolean;
  } & MarketScope = {},
  onFailure?: IndexerFailureSink,
): Promise<ActiveOffersPage | null> {
  const params = new URLSearchParams({ chainId: String(chainId) });
  if (opts.limit) params.set('limit', String(opts.limit));
  if (opts.before) params.set('before', String(opts.before));
  if (opts.excludeExpired) params.set('excludeExpired', '1');
  if (opts.excludeSaleVehicles) params.set('excludeSaleVehicles', '1');
  if (opts.excludeOffsetVehicles) params.set('excludeOffsetVehicles', '1');
  if (opts.excludeTakeoverOffers) params.set('excludeTakeoverOffers', '1');
  applyMarketScope(params, opts);
  return getJson<ActiveOffersPage>(`/offers/active?${params}`, onFailure);
}

/** One market row from `GET /offers/markets` — a distinct ERC-20/ERC-20
 *  (lendingAsset, collateralAsset, durationDays) triple with live-offer
 *  counts and per-side best headline rates. The Rate Desk's pair chips
 *  + tenor emphasis derive from this endpoint (never from walking the
 *  paginated active feed, whose page cap would drop markets). */
export interface MarketSummary {
  lendingAsset: string;
  collateralAsset: string;
  durationDays: number;
  lenderOffers: number;
  borrowerOffers: number;
  /** Lowest lender floor rate (bps) — best ask. Null when no lender side. */
  bestAskBps: number | null;
  /** Highest borrower ceiling rate (bps) — best bid. Null when no borrower side. */
  bestBidBps: number | null;
}

export interface OffersMarketsResponse {
  chainId: number;
  markets: MarketSummary[];
  /** #1247 PAG-010 — true when the server clipped discovery at its
   *  deepest-markets cap. Optional so a not-yet-redeployed Worker
   *  still parses. */
  truncated?: boolean;
}

export function fetchOffersMarkets(
  chainId: number,
): Promise<OffersMarketsResponse | null> {
  return getJson<OffersMarketsResponse>(`/offers/markets?chainId=${chainId}`);
}

export interface CreatorOffersPage {
  chainId: number;
  creator: string;
  offers: IndexedOffer[];
  nextBefore: number | null;
}

export function fetchOfferById(
  chainId: number,
  offerId: number,
  onFailure?: IndexerFailureSink,
): Promise<IndexedOffer | null> {
  return getJson<IndexedOffer>(`/offers/${offerId}?chainId=${chainId}`, onFailure);
}

export function fetchOffersByCreator(
  chainId: number,
  creator: string,
  opts: { limit?: number; before?: number } = {},
  onFailure?: IndexerFailureSink,
): Promise<CreatorOffersPage | null> {
  const params = new URLSearchParams({ chainId: String(chainId) });
  if (opts.limit) params.set('limit', String(opts.limit));
  if (opts.before) params.set('before', String(opts.before));
  return getJson<CreatorOffersPage>(
    `/offers/by-creator/${creator.toLowerCase()}?${params}`,
    onFailure,
  );
}

export interface HolderOffersPage {
  chainId: number;
  offers: IndexedOffer[];
  nextBefore: number | null;
}

/** Offers whose position NFT the wallet CURRENTLY holds — the manage/
 *  cancel surface must key on this, not the immutable creator, so a
 *  transferred offer NFT follows its new owner. */
/** #3744 — one offer amount the indexer lists as kept for an offer token's
 *  holder: what one `collectOfferRefund` call collects. A client reads the
 *  amount and the token's holder on chain before it offers that step. */
export interface IndexedKeptAmount {
  positionTokenId: string;
  offerId: number;
  /** 0 ERC-20, 1 ERC-721, 2 ERC-1155; null = the indexer does not know. */
  assetKind: 0 | 1 | 2 | null;
  asset: string;
  tokenId: string;
  amount: string;
  heldSince: number;
}

/** The most pages one read of the list asks for. */
export const KEPT_AMOUNTS_MAX_PAGES = 5;

/** A run of one holder's list, and where the rest of it starts (`null` = it
 *  ended). */
export interface KeptAmountsBlock {
  kept: IndexedKeptAmount[];
  nextBefore: string | null;
}

/** Up to {@link KEPT_AMOUNTS_MAX_PAGES} pages of one holder's list, from
 *  `from` on (newest first; no `from` = the newest). `null` when any page
 *  could not be read: the others would read as the whole run. */
export async function fetchKeptOfferAmounts(
  chainId: number,
  holder: string,
  from: string | null = null,
): Promise<KeptAmountsBlock | null> {
  // A line that gains an amount between two pages moves to the front, so one
  // line can be served twice: it is one collection, listed once.
  const lines = new Map<string, IndexedKeptAmount>();
  let before = from;
  for (let page = 0; page < KEPT_AMOUNTS_MAX_PAGES; page += 1) {
    const params = new URLSearchParams({ chainId: String(chainId) });
    if (before) params.set('before', before);
    const got: KeptAmountsBlock | null = await getJson(
      `/offers/kept-amounts/${holder.toLowerCase()}?${params}`,
    );
    if (got === null) return null;
    for (const k of got.kept) {
      const key = `${k.positionTokenId}|${k.asset}|${k.tokenId}`;
      if (!lines.has(key)) lines.set(key, k);
    }
    before = got.nextBefore ?? null;
    if (before === null) break;
  }
  return { kept: [...lines.values()], nextBefore: before };
}

export function fetchOffersByCurrentHolder(
  chainId: number,
  holder: string,
  opts: { limit?: number; before?: number } = {},
  onFailure?: IndexerFailureSink,
): Promise<HolderOffersPage | null> {
  const params = new URLSearchParams({ chainId: String(chainId) });
  if (opts.limit) params.set('limit', String(opts.limit));
  if (opts.before) params.set('before', String(opts.before));
  return getJson<HolderOffersPage>(
    `/offers/by-current-holder/${holder.toLowerCase()}?${params}`,
    onFailure,
  );
}

export type IndexedLoanStatus =
  | 'active'
  | 'repaid'
  | 'defaulted'
  | 'liquidated'
  | 'settled'
  | 'fallback_pending'
  | 'internal_matched';

/** Loan row as the indexer serves it. */
export interface IndexedLoan {
  chainId: number;
  loanId: number;
  offerId: number;
  status: IndexedLoanStatus;
  lender: string;
  borrower: string;
  /** LIVE outstanding principal — reduced by partial repayment, partial
   *  swap-to-repay and internal matching (zero after a full match). */
  principal: string;
  /** #2453 — the principal the loan was initiated with, stamped once by the
   *  indexer and never rewritten. `null` when the row does not carry it (a
   *  live-chain row, or a worker that predates the field — optional for the
   *  same reason). Read through `initiatedPrincipal`, never `principal`, for
   *  what was lent or borrowed. */
  initPrincipal?: string | null;
  /** #2467 — the rate and duration the loan EXECUTED at, as opposed to the
   *  live `interestRateBps` / `durationDays` that `LoanTermsChanged` rewrites.
   *  `null` unless the indexer can back both against the chain's own
   *  initiation event; optional because older workers omit them. Read
   *  through `initiatedTerms`. */
  initRateBps?: number | null;
  initDurationDays?: number | null;
  /** #1142 — the tenor market this loan is a fill of: its agreed duration
   *  when the indexer has confirmed the agreed terms, `null` when it has not
   *  (the loan is in no market, since any tenor would be a guess). The key
   *  the candles and the market-scoped tape select on. Absent on a row that
   *  did not come from the indexer's loan routes; the desk reads absent as
   *  "in no market". */
  marketDurationDays?: number | null;
  /** #4537 — a basket loan's legs, as on an offer: null = no basket, absent
   *  on a row read from the chain. Read through `loanCollateralShape`. */
  collateralLegs?: CollateralLegsJson;
  collateralAmount: string;
  assetType: number;
  collateralAssetType: number;
  lendingAsset: string;
  collateralAsset: string;
  durationDays: number;
  tokenId: string;
  collateralTokenId: string;
  lenderTokenId: string;
  borrowerTokenId: string;
  interestRateBps: number;
  startTime: number;
  allowsPartialRepay: boolean;
  /** Lender-sale temp bookkeeping loan marker (0029) — never a fresh
   *  market fill. Optional: older workers omit it, so tape consumers
   *  filter `isSaleVehicle !== true` (belt-and-suspenders alongside
   *  the equally-ignorable excludeSaleVehicles=1 param). */
  isSaleVehicle?: boolean;
  startBlock: number;
  startAt: number;
  terminalBlock: number | null;
  terminalAt: number | null;
  updatedAt: number;
  /** #2808 — an Active loan's deadlines on the D2 loan clock (#668 / #935),
   *  as the indexer computed them at `asOf`: the original due date, the pause
   *  credit, and the due date and grace end it moved them to. Absent on a row
   *  that is not Active, that did not come from the indexer's loan routes (a
   *  live-chain fallback row) or that an older Worker served — and absent is
   *  read as UNKNOWN, never as "use the original date". Read it through
   *  `rowDeadline` (`lib/loanDeadline`). */
  deadlines?: IndexedLoanDeadlines;
}

/** See {@link IndexedLoan.deadlines}. Seconds since the epoch throughout. */
export type IndexedLoanDeadlines =
  | {
      available: true;
      originalMaturity: number;
      pauseCredit: number;
      maturity: number;
      graceEnd: number;
      /** #3525 — the grace end was computed without the network's sequencer
       *  outage window (not read), so a recent outage may still move it
       *  later. Absent from an older Worker: read as unknown, i.e. true. */
      graceEndMayMove?: boolean;
      /** A pause was in force at `asOf`: every deadline is still moving. */
      pauseInForce: boolean;
      asOf: number;
    }
  | {
      available: false;
      /** Why the indexer could not compute them (its pause record is missing,
       *  unread, damaged, or the loan is not fully indexed yet). */
      reason: string;
    };

export interface ParticipantLoansPage {
  chainId: number;
  side: 'lender' | 'borrower';
  address: string;
  loans: IndexedLoan[];
  nextBefore: number | null;
}

export function fetchLoansByLender(
  chainId: number,
  lender: string,
  opts: { limit?: number; before?: number } = {},
  onFailure?: IndexerFailureSink,
): Promise<ParticipantLoansPage | null> {
  const params = new URLSearchParams({ chainId: String(chainId) });
  if (opts.limit) params.set('limit', String(opts.limit));
  if (opts.before) params.set('before', String(opts.before));
  return getJson<ParticipantLoansPage>(
    `/loans/by-lender/${lender.toLowerCase()}?${params}`,
    onFailure,
  );
}

export function fetchLoansByBorrower(
  chainId: number,
  borrower: string,
  opts: { limit?: number; before?: number } = {},
  onFailure?: IndexerFailureSink,
): Promise<ParticipantLoansPage | null> {
  const params = new URLSearchParams({ chainId: String(chainId) });
  if (opts.limit) params.set('limit', String(opts.limit));
  if (opts.before) params.set('before', String(opts.before));
  return getJson<ParticipantLoansPage>(
    `/loans/by-borrower/${borrower.toLowerCase()}?${params}`,
    onFailure,
  );
}

export function fetchLoanById(
  chainId: number,
  loanId: number,
  onFailure?: IndexerFailureSink,
): Promise<IndexedLoan | null> {
  return getJson<IndexedLoan>(`/loans/${loanId}?chainId=${chainId}`, onFailure);
}

export interface RecentLoansPage {
  chainId: number;
  loans: IndexedLoan[];
  nextBefore: number | null;
  /** The scope the page was read under, as the worker applied it.
   *  `placement` names the rule that chose the tenor (#1142); null when
   *  no tenor was asked for. A market-scoped reader requires it: an empty
   *  page has no row from which to tell a scoped answer from an unscoped
   *  one. */
  scope?: RecentLoansScope | null;
  /** #1142 — on a page scoped to one full (pair, tenor) market: loans on
   *  the PAIR, all time, that no tenor market holds (agreed terms
   *  unconfirmed), capped like the candles' count. Null otherwise. */
  unplaced?: UnplacedCount | null;
}

export interface RecentLoansScope {
  lendingAsset: string | null;
  collateralAsset: string | null;
  durationDays: number | null;
  placement: string | null;
  excludeSaleVehicles: boolean;
}

/** Cross-status recent loans, optionally market-scoped server-side —
 *  the Rate Desk's tape (executed fills for one (pair, tenor) market).
 *  `excludeSaleVehicles` drops the lender-sale temp bookkeeping loans:
 *  a secondary position sale is not a fresh rate print. */
export function fetchRecentLoans(
  chainId: number,
  opts: {
    limit?: number;
    before?: number;
    excludeSaleVehicles?: boolean;
  } & MarketScope = {},
): Promise<RecentLoansPage | null> {
  const params = new URLSearchParams({ chainId: String(chainId) });
  if (opts.limit) params.set('limit', String(opts.limit));
  if (opts.before) params.set('before', String(opts.before));
  if (opts.excludeSaleVehicles) params.set('excludeSaleVehicles', '1');
  applyMarketScope(params, opts);
  return getJson<RecentLoansPage>(`/loans/recent?${params}`);
}

// ---------------------------------------------------------------------------
// Rate Desk phase 2 (#1130)
// ---------------------------------------------------------------------------

export type CandleInterval = '1h' | '4h' | '1d';
export type CandleRange = '7d' | '30d' | '90d' | 'all';

/** One executed-rate bucket from `GET /loans/rate-candles`. Only
 *  buckets with >= 1 fill exist — gaps in the series are REAL gaps
 *  (§5.3 rule 1: no interpolation, ever). */
export interface RateCandleBucket {
  /** Bucket start, unix SECONDS (ascending in the response). */
  t: number;
  /** Executed rates in BPS. */
  open: number;
  high: number;
  low: number;
  close: number;
  /** Fill count in the bucket (>= 1 by construction). */
  fills: number;
  /** Total principal as a decimal STRING in the lending asset's raw
   *  base units — format with the token's decimals metadata, same as
   *  every other indexer amount field. Sums only the fills whose
   *  principal is recorded. */
  principalTotal: string;
  /** #1142 — fills whose principal is NOT recorded and so is left out of
   *  `principalTotal`; above zero the total is a floor. Required: a bucket
   *  without it cannot say whether its total is complete, so the desk treats
   *  such a response as unavailable. */
  unrecordedPrincipalFills: number;
}

export interface RateCandlesResponse {
  chainId: number;
  buckets: RateCandleBucket[];
  /** #1247 PAG-009 — true when the server's newest-10,000-fill scan
   *  dropped older fills (the OLDEST candles are missing, never recent
   *  ones). Optional so a not-yet-redeployed Worker parses fine. */
  truncated?: boolean;
  /** #1142 — loans on this PAIR in the range (any tenor) that no tenor
   *  market holds, because their agreed terms are not confirmed. Required: a
   *  response without it cannot say whether the drawn fills are everything,
   *  so the desk treats it as unavailable. */
  unplaced: UnplacedCount;
}

/** #1142 — the candle response's unplaced disclosure. The server stops
 *  counting at a cap; `capped: true` means MORE than `count` such loans. */
export interface UnplacedCount {
  count: number;
  capped: boolean;
}

/** Executed-rate candles for one (pair, tenor) market — the Rate Desk
 *  chart (#1130). Market fills only (sale vehicles excluded
 *  server-side); `Cache-Control: max-age=60` on the worker, mirrored
 *  by the hook's 60 s staleTime. */
export function fetchRateCandles(
  chainId: number,
  market: {
    lendingAsset: string;
    collateralAsset: string;
    durationDays: number;
  },
  interval: CandleInterval,
  range: CandleRange,
): Promise<RateCandlesResponse | null> {
  const params = new URLSearchParams({
    chainId: String(chainId),
    lendingAsset: market.lendingAsset.toLowerCase(),
    collateralAsset: market.collateralAsset.toLowerCase(),
    durationDays: String(market.durationDays),
    interval,
    range,
  });
  return getJson<RateCandlesResponse>(`/loans/rate-candles?${params}`);
}

export type ParticipantRole = 'lender' | 'borrower';

/** Loan row + the wallet's role(s) in it, from the persisted
 *  participation history (`loan_participants`) — NOT current-holder
 *  filtered, so a repaid+claimed lender position stays visible. */
export interface IndexedParticipantLoan extends IndexedLoan {
  roles: ParticipantRole[];
  /** When the wallet's newest participation on the loan was observed
   *  (unix seconds) — the value the route's newest-participation
   *  ordering and cursor run on. */
  participatedAt: number;
}

export interface ParticipantLoansHistoryPage {
  chainId: number;
  loans: IndexedParticipantLoan[];
  /** Opaque composite cursor (`<participatedAt>_<loanId>`) matching the
   *  route's (participation time DESC, loan_id DESC) ordering — pass
   *  back verbatim as `before` for the next page. */
  nextBefore: string | null;
}

/** A wallet's PERMANENT desk history — every loan the wallet ever
 *  participated in (as lender, borrower, or a position-NFT transferee),
 *  ALL statuses, newest first. This is the true historical-participant
 *  route the design's History tab requires (§3): the by-lender /
 *  by-borrower / by-current-holder reads all drop a lender whose loan
 *  was repaid and claimed. */
export function fetchLoansByParticipant(
  chainId: number,
  wallet: string,
  opts: { limit?: number; before?: string; scope?: 'desk' | 'all' } = {},
): Promise<ParticipantLoansHistoryPage | null> {
  const params = new URLSearchParams({
    chainId: String(chainId),
    wallet: wallet.toLowerCase(),
  });
  if (opts.limit) params.set('limit', String(opts.limit));
  if (opts.before) params.set('before', opts.before);
  // #1023 — 'all' drops the route's desk market-shape scoping (ERC-20
  // both legs, non-sale-vehicle): Activity's participation filter
  // needs EVERY loan the wallet ever touched. Default stays the desk
  // History view.
  if (opts.scope) params.set('scope', opts.scope);
  return getJson<ParticipantLoansHistoryPage>(
    `/loans/by-participant?${params}`,
  );
}

/** #1023 — the wallet's raw participation loan-id set in ONE bounded
 *  response (`fields=ids`, all-history scope; server cap 5,000 ids +
 *  `truncated`). The `loanIds` array is REQUIRED in the response: an
 *  older deployed Worker ignores the params and answers the loans
 *  shape, and treating that desk-scoped page as all-history would
 *  silently reopen the filter gap — so a missing array fails closed
 *  to `null` (unavailable). */
export async function fetchParticipantLoanIds(
  chainId: number,
  wallet: string,
): Promise<{ ids: number[]; truncated: boolean } | null> {
  const params = new URLSearchParams({
    chainId: String(chainId),
    wallet: wallet.toLowerCase(),
    scope: 'all',
    fields: 'ids',
  });
  const res = await getJson<{
    chainId: number;
    loanIds?: unknown;
    truncated?: boolean;
  }>(`/loans/by-participant?${params}`);
  if (res === null || res.chainId !== chainId) return null;
  if (!Array.isArray(res.loanIds)) return null; // pre-#1023 worker → fail closed
  return {
    ids: res.loanIds.filter((v): v is number => typeof v === 'number'),
    truncated: res.truncated === true,
  };
}

/** Activity event row — mirrors the worker's shape (see apps/defi
 *  indexerClient IndexedActivityEvent). */
export interface IndexedActivityEvent {
  chainId: number;
  blockNumber: number;
  logIndex: number;
  txHash: string;
  kind: string;
  loanId: number | null;
  offerId: number | null;
  actor: string | null;
  args: Record<string, unknown> | string;
  /** The block's chain time. `null` only on a PENDING event (#3411): its
   *  block may still be replaced, so the indexer states no time for it. */
  blockAt: number | null;
  /** #3411 — `false` on an event above the chain's safe block, served in
   *  {@link ActivityPage.pending}; absent on every final event. */
  final?: false;
  /** #3411 — the hash of the block a pending event was read in. */
  blockHash?: string;
  /** #2383 — what the row moved or offered, normalized by the indexer.
   *  `amount` / `amountMax` are base units of an ERC-20 `asset` (a range
   *  when `amountMax` is set); `tokenId` names an NFT and `quantity` an
   *  ERC-1155's copies (#2383 r1). null = not
   *  established; absent = an indexer that predates the fields. Never
   *  reconstruct either from `args`. */
  asset?: string | null;
  assetType?: number | null;
  amount?: string | null;
  amountMax?: string | null;
  tokenId?: string | null;
  quantity?: string | null;
}

export interface ActivityPage {
  chainId: number;
  events: IndexedActivityEvent[];
  /** #2643 — repaired loans' endings, merged into the page's order, when
   *  asked for with `repairObservations`. Raw: read it only through
   *  `readRepairObservations` (`lib/repairObservation.ts`), which treats
   *  null, absent and malformed alike as NOT KNOWN. */
  repairObservations?: unknown;
  /** #3411 — events above the chain's safe block, NOT FINAL YET, when asked
   *  for with `pending` (first page only). Raw: read it only through
   *  {@link readPendingActivity}, which treats null, absent and malformed
   *  alike as NOT KNOWN. */
  pending?: unknown;
  nextBefore: string | null;
}

/** #3411 — the pending lane as the app uses it. */
export interface PendingActivity {
  /** Newest first; every one has `final: false` and `blockAt: null`. */
  events: IndexedActivityEvent[];
  /** False when the indexer's read did not reach the chain's latest block or
   *  kept only the first events it found: more may be pending than listed. */
  complete: boolean;
}

/** #3411 — validate the pending lane. `null` = NOT KNOWN (an indexer that
 *  predates the lane, no recent read, or a malformed answer), never "nothing
 *  pending". */
export function readPendingActivity(raw: unknown, chainId: number): PendingActivity | null {
  if (raw === null || typeof raw !== 'object') return null;
  const lane = raw as { events?: unknown; complete?: unknown };
  if (!Array.isArray(lane.events) || typeof lane.complete !== 'boolean') return null;
  const events: IndexedActivityEvent[] = [];
  for (const e of lane.events as Record<string, unknown>[]) {
    if (
      e === null ||
      typeof e !== 'object' ||
      e.chainId !== chainId ||
      e.final !== false ||
      typeof e.blockNumber !== 'number' ||
      typeof e.logIndex !== 'number' ||
      typeof e.kind !== 'string'
    ) {
      return null;
    }
    events.push({ ...(e as unknown as IndexedActivityEvent), blockAt: null, final: false });
  }
  return { events, complete: lane.complete };
}

/** NOTE: do NOT filter by `actor=` for a user's history — the worker's
 *  single actor column is non-exhaustive (OfferAccepted stores only the
 *  acceptor; LoanDefaulted/LoanRepaid/etc. store null). Fetch broadly
 *  and filter client-side by participation, like apps/defi does. */
export function fetchActivity(
  chainId: number,
  opts: {
    actor?: string;
    /** #4068 — only the rows filed under this loan (`activity_events.loan_id`,
     *  `@vaipakam/lib/activityRefs`). */
    loanId?: number;
    /** Event kinds, read as one stream in feed order. With `actor`, exact
     *  for a kind the shared actor rule (`@vaipakam/lib/activityActor`)
     *  files under that wallet. */
    kinds?: readonly string[];
    limit?: number;
    before?: string;
    repairObservations?: boolean;
    /** #3411 — also ask for the events above the chain's safe block. The
     *  indexer serves them on the first page only. */
    pending?: boolean;
  } = {},
): Promise<ActivityPage | null> {
  const params = new URLSearchParams({ chainId: String(chainId) });
  if (opts.actor) params.set('actor', opts.actor.toLowerCase());
  if (opts.loanId !== undefined) params.set('loanId', String(opts.loanId));
  if (opts.kinds?.length) params.set('kind', opts.kinds.join(','));
  if (opts.limit) params.set('limit', String(opts.limit));
  if (opts.before) params.set('before', opts.before);
  // #2643 — opt-in: the merged entries take page slots, so only a caller
  // that renders them asks. The indexer serves them only on an unfiltered
  // feed (no actor, offer or kind), which is how Activity reads it.
  if (opts.repairObservations) params.set('repairObservations', '1');
  if (opts.pending) params.set('pending', '1');
  return getJson<ActivityPage>(`/activity?${params}`);
}

// ---------------------------------------------------------------------------
// In-app notification center (#1213 / E-11) — GET /notifications/:addr
// ---------------------------------------------------------------------------

/** The notification taxonomy the worker materializes (see
 *  apps/indexer/src/notifications.ts `NOTIF_KINDS`). The client renders
 *  copy + icon from `kind`; an unknown future kind renders a generic row. */
export type NotifKind =
  | 'loan_matched'
  | 'partial_repay'
  | 'loan_repaid'
  | 'loan_defaulted'
  | 'internal_matched';

/** One inbox row as `GET /notifications/:addr` serves it. The chain-order
 *  key `(blockNumber, logIndex)` is what the feed sorts + paginates by AND
 *  what the client's per-wallet last-seen cursor compares against — NOT
 *  `createdAt`, which is a best-effort display timestamp (wall-clock
 *  fallback on a mid-catch-up read failure; see the worker's r5 note). */
export interface IndexedNotification {
  id: number;
  kind: string;
  loanId: number | null;
  offerId: number | null;
  eventKind: string | null;
  data: Record<string, unknown> | null;
  createdAt: number;
  blockNumber: number | null;
  logIndex: number | null;
}

export interface NotificationsPage {
  chainId: number;
  address: string;
  notifications: IndexedNotification[];
  nextBefore: string | null;
}

/** Fetch a wallet's inbox page, newest-first by chain order. `before` is
 *  the opaque `block:logIndex:id` keyset cursor the previous page returned
 *  as `nextBefore`. Returns `null` on any error/timeout/unset origin (the
 *  indexer-is-a-cache contract) — the bell degrades to a quiet, honest
 *  "no unread" affordance rather than a fake state. */
export function fetchNotifications(
  chainId: number,
  addr: string,
  opts: { limit?: number; before?: string } = {},
): Promise<NotificationsPage | null> {
  const params = new URLSearchParams({ chainId: String(chainId) });
  if (opts.limit) params.set('limit', String(opts.limit));
  if (opts.before) params.set('before', opts.before);
  return getJson<NotificationsPage>(
    `/notifications/${addr.toLowerCase()}?${params}`,
  );
}

// (The /claimables endpoint client was removed with #988: claimables
// are on-chain-authoritative now — see data/claimables.ts.)

// ---------------------------------------------------------------------------
// Rate Desk phase 3, slice D (#1131) — the gasless SIGNED-offer book
// ---------------------------------------------------------------------------

/** One signed-book row as `GET /signed-offers` serves it: the exact
 *  order JSON + signature a taker replays into `acceptSignedOffer`,
 *  plus the worker's lifecycle projection (status / filledAmount). */
export interface IndexedSignedOffer {
  orderHash: string;
  signer: string;
  order: SignedOrderWire;
  signature: string;
  status: string;
  filledAmount: string;
  /** GTT expiry, unix seconds; 0 = GTC. */
  expiresAt: number;
  /** Signature validity deadline, unix seconds; 0 = no deadline. */
  deadline: number;
  /** #3411 — present (true) only in a signer-scoped read, while a reorg
   *  rebuild of the offer book is re-reading this order's fills and
   *  cancellation from the chain: its `status` and `filledAmount` are not
   *  yet known, so it is not offered to takers, but its signature is still
   *  valid and the maker can still cancel it. */
  replayPending?: boolean;
  /** #3327 part 2 — where the order sits in the set its maker signed with
   *  one signature, which the fill sends with it; null when it was signed
   *  alone. Optional so an older Worker, which serves no sets, still parses. */
  set?: SignedOfferPlacement | null;
}

export interface SignedOffersBook {
  chainId: number;
  offers: IndexedSignedOffer[];
  /** #1247 PAG-011 — true when a side overflowed the per-side cap and
   *  depth was dropped. Optional so a not-yet-redeployed Worker still
   *  parses. */
  truncated?: boolean;
  /** #3411 — how many of this market's signed offers a reorg rebuild is
   *  re-reading from the chain: left out of the shared book until it has
   *  (listed, flagged `replayPending`, in a signer-scoped read). Optional
   *  so an older Worker still parses. */
  awaitingReplay?: number;
  /** How many rows of the answer were left out because this release can't
   *  read their order ({@link fetchSignedOffers} counts them). */
  unreadable: number;
}

/** The ACTIVE, unexpired signed book for one (pair, tenor) market. All
 *  three market params are REQUIRED by the route (an unscoped signed
 *  book has no consumer). `null` = unavailable, same contract as every
 *  other fetch here. */
export async function fetchSignedOffers(
  chainId: number,
  market: {
    lendingAsset: string;
    collateralAsset: string;
    durationDays: number;
  },
  /** #1247 PAG-011 — signer-scoped read: the per-side book cap keeps
   *  only the best-priced 100 rows, so an own-orders view must scope
   *  by signer or a maker's cancellable orders can hide behind other
   *  makers' depth. */
  signer?: string,
): Promise<SignedOffersBook | null> {
  const params = new URLSearchParams({
    chainId: String(chainId),
    lendingAsset: market.lendingAsset.toLowerCase(),
    collateralAsset: market.collateralAsset.toLowerCase(),
    durationDays: String(market.durationDays),
  });
  if (signer) params.set('signer', signer.toLowerCase());
  const book = await getJson<Omit<SignedOffersBook, 'unreadable'>>(`/signed-offers?${params}`);
  if (book === null || !Array.isArray(book.offers)) return null;
  // The one place served orders enter the app: a row whose order is of
  // another shape (a service from another release) is left out here and
  // counted, so no later reader meets a missing field.
  const offers = book.offers.filter((r) => r !== null && typeof r === 'object' && signedOrderProblem(r.order) === null);
  return { ...book, offers, unreadable: book.offers.length - offers.length };
}

/** POST /signed-offers outcome, keeping the three cases the ticket's
 *  copy must distinguish apart: accepted (201 first post / 200
 *  idempotent re-post), rejected with the route's per-field error
 *  (4xx/409 — the order will never be accepted as-is), and transport
 *  failure (`null` — retrying may succeed; nothing can be claimed). */
export type SignedOfferPostResult =
  | { kind: 'ok'; orderHash: string }
  // #3922 — a refusal or failure carries the indexer's request reference.
  | { kind: 'rejected'; error: string; reference: string | null }
  | { kind: 'unavailable'; reference: string | null };

export async function postSignedOffer(
  chainId: number,
  order: SignedOrderWire,
  signature: string,
): Promise<SignedOfferPostResult | null> {
  const root = baseUrl();
  if (!root) return null;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), TIMEOUT_MS);
  let reference: string | null = null;
  try {
    const sent = await serviceFetch(root + '/signed-offers', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ chainId, order, signature }),
      signal: ac.signal,
    });
    const res = sent.res;
    reference = sent.reference;
    const body = (await res.json().catch(() => null)) as
      | { orderHash?: string; error?: string }
      | null;
    if (res.ok && body?.orderHash) {
      return { kind: 'ok', orderHash: body.orderHash };
    }
    // 4xx/409 carry a machine-readable reason; 5xx is a transport-class
    // failure (the order may be fine — treat as unavailable).
    if (res.status >= 400 && res.status < 500) {
      return { kind: 'rejected', error: body?.error ?? `http-${res.status}`, reference };
    }
    return { kind: 'unavailable', reference };
  } catch (e) {
    return { kind: 'unavailable', reference: referenceOf(e) ?? reference };
  } finally {
    clearTimeout(timer);
  }
}

/** Indexer ingest-cursor freshness, piggybacked on /offers/stats
 *  (F-20260703-003, #988). `null` = endpoint unreachable OR the chain
 *  has no cursor yet — "unknown", never treated as fresh OR stale. */
export interface IndexerFreshness {
  lastBlock: number;
  /** Unix SECONDS of the cursor's last advance. */
  updatedAt: number;
}

/** How far ahead of us a source's clock may legitimately be.
 *
 *  Machine clocks differ by seconds; anything beyond this is not skew,
 *  it is a stamp we cannot interpret. Exported so the pages that RENDER
 *  an age apply the same threshold this guard does — two different
 *  answers to "is this timestamp usable" is how one surface calls a
 *  reading fresh while the other calls it unknown. */
export const CLOCK_SKEW_ALLOWANCE_SEC = 120;

/** How old a config snapshot may be before it is presented as
 *  historical rather than current. Named rather than inlined because
 *  `resolveSnapshotAge` decides the console's banner from the same
 *  threshold, and two copies of it would let the guard and the warning
 *  disagree about what "a day old" means. */
export const CONFIG_MAX_AGE_SEC = 24 * 3600;

/** Snapshot freshness guard: config flips reach the snapshot within
 *  ~one ingest scan (event-triggered), so a row older than a day means
 *  the refresh rail is wedged — refuse it and let the chain fallback
 *  serve display.
 *
 *  A FUTURE STAMP IS NOT FRESH (review round 22 P2). This was a bare
 *  `now - updatedAt < 24h`, which a negative age satisfies trivially —
 *  so a clock-skewed or corrupted timestamp was treated as the most
 *  current reading possible, and the page beside it printed "0s ago".
 *  The spec is explicit that an unknown age must never be presented as
 *  a fresh one, and this was the exact inverse. */
export function protocolConfigFresh(updatedAt: number): boolean {
  const age = Date.now() / 1000 - updatedAt;
  return age >= -CLOCK_SKEW_ALLOWANCE_SEC && age < CONFIG_MAX_AGE_SEC;
}

/** RPC read-diet PR C (§4.2.3) — the additive claim-candidate hint
 *  from GET /claim-candidates/:address. ADDITIVE by contract: callers
 *  may union these into their own discovery but must never let the
 *  hint SUPPRESS a chain-enumerated candidate (D1 can lag a fresh
 *  position-NFT transfer). `null` = unconfigured/unreachable — callers
 *  simply proceed without the hint. */
export interface ClaimCandidateHint {
  loanId: number;
  role: 'lender' | 'borrower';
  status: string;
}

export async function fetchClaimCandidates(
  chainId: number,
  address: string,
): Promise<{ candidates: ClaimCandidateHint[]; truncated: boolean } | null> {
  if (!indexerConfigured()) return null;
  const res = await getJson<{
    candidates: ClaimCandidateHint[];
    truncated?: boolean;
  }>(`/claim-candidates/${address}?chainId=${chainId}`);
  if (!res || !Array.isArray(res.candidates)) return null;
  return {
    candidates: res.candidates.filter(
      (c) =>
        typeof c?.loanId === 'number' &&
        (c.role === 'lender' || c.role === 'borrower'),
    ),
    // The server marks a capped response; treat absence (older
    // worker) as complete — matches the pre-cap behaviour.
    truncated: res.truncated === true,
  };
}

/** The cursor and the replay state together (#3733). Both come from one
 *  answer, so a surface never pairs one moment's cursor with another's
 *  replay. `replay` is null when the indexer did not state it. */
export interface IndexerStatus {
  freshness: IndexerFreshness | null;
  replay: IngestReplay | null;
}

type StatsBody = {
  indexer: { lastBlock: number; updatedAt: number } | null;
  ingest?: unknown;
};

const statusOf = (res: StatsBody): IndexerStatus => ({
  freshness: res.indexer ?? null,
  replay: parseIngestReplay(res.ingest),
});

/** `null` = the endpoint was unreachable. */
export async function fetchIndexerStatus(
  chainId: number,
): Promise<IndexerStatus | null> {
  const res = await getJson<StatsBody>(`/offers/stats?chainId=${chainId}`);
  return res === null ? null : statusOf(res);
}

export async function fetchIndexerFreshness(
  chainId: number,
): Promise<IndexerFreshness | null> {
  return (await fetchIndexerStatus(chainId))?.freshness ?? null;
}

/** Freshness probe for the Support drawer (#1028 item 4) — unlike
 *  `fetchIndexerFreshness`, this keeps "endpoint unreachable" and
 *  "reachable but this chain has no ingest cursor yet" apart: a fresh
 *  deployment or newly added chain must not read as an outage in a
 *  user-facing health check. A reachable answer also carries the replay
 *  state (#3733), so a chain rebuilt from a cleared cursor says it is
 *  rebuilding rather than that it has no data. */
export type IndexerFreshnessProbe =
  | { kind: 'unreachable' }
  | { kind: 'no-cursor'; replay: IngestReplay | null }
  | { kind: 'cursor'; freshness: IndexerFreshness; replay: IngestReplay | null };

export async function probeIndexerFreshness(
  chainId: number,
): Promise<IndexerFreshnessProbe> {
  const status = await fetchIndexerStatus(chainId);
  if (status === null) return { kind: 'unreachable' };
  return status.freshness
    ? { kind: 'cursor', freshness: status.freshness, replay: status.replay }
    : { kind: 'no-cursor', replay: status.replay };
}

/* ── Public protocol statistics (/analytics) ───────────────────────────
 *
 * The transparency dashboard reads the SAME keyless, open-CORS endpoints
 * any third party can call. That is deliberate and is the page's whole
 * claim: a number a visitor cannot reproduce independently is a number
 * they have to take on trust, which is the opposite of transparency.
 *
 * Every field is optional on the wire. The indexer adds counters over
 * time, and an older Worker answering a newer app must degrade to "not
 * reported" rather than render 0 — a fabricated zero is worse than an
 * absent figure on a page whose purpose is accuracy.
 */
export interface LoanStats {
  chainId: number;
  active?: number;
  repaid?: number;
  defaulted?: number;
  liquidated?: number;
  settled?: number;
  /** Normal lifecycle states the dashboard must render, because `total`
   *  counts them — see the endpoint's own note. Without these a reader
   *  adding up the visible buckets got less than the published Total. */
  fallbackPending?: number;
  internalMatched?: number;
  /** Any status the endpoint has not been taught to name yet. */
  other?: number;
  total?: number;
  erc20ActiveLoans?: number;
  nftRentalsActive?: number;
  /** asset address → summed principal, as a decimal STRING in the
   *  asset's smallest unit. Kept as a string on purpose: these exceed
   *  Number.MAX_SAFE_INTEGER for 18-decimal assets, and parsing them
   *  into a float here would silently round the very figures the page
   *  exists to report honestly. */
  volumeByAsset?: Record<string, string>;
  loansByAsset?: Record<string, number>;
  /** Loans in `loansByAsset` whose opening principal is not confirmed: not in the volume. */
  unrecordedPrincipalLoansByAsset?: Record<string, number>;
  /** Ingest cursor, mirroring `/offers/stats`. `/loans/stats` has
   *  always returned this and the type simply omitted it — which
   *  mattered once the transparency page began requiring a cursor
   *  before treating counters as authoritative, since a missing type
   *  made this endpoint look unable to answer that question. */
  indexer?: { lastBlock: number; updatedAt: number } | null;
}

export interface OfferStats {
  chainId: number;
  active?: number;
  accepted?: number;
  cancelled?: number;
  expired?: number;
  consumedBySale?: number;
  /** Terminal state for a filled (or dust-remainder) range offer, plus
   *  the catch-all — both counted in `total`, so both are rendered. */
  fullyFilled?: number;
  /** Active on chain but with unhealed expiry metadata, so fillability
   *  is unknown — counted apart from `active` rather than asserted. */
  activeUnknownExpiry?: number;
  other?: number;
  total?: number;
  indexer?: { lastBlock: number; updatedAt: number } | null;
}

export async function fetchLoanStats(chainId: number): Promise<LoanStats | null> {
  return getJson<LoanStats>(`/loans/stats?chainId=${chainId}`);
}

export async function fetchOfferStats(chainId: number): Promise<OfferStats | null> {
  return getJson<OfferStats>(`/offers/stats?chainId=${chainId}`);
}

/* ── Named protocol knobs (/protocol-console) ──────────────────────────
 *
 * The endpoint also serves the bundle POSITIONALLY, for outside consumers
 * with their own decoder. Nothing in this app reads it that way any more
 * (#2812: the display hooks indexed it by position, and taking two flags out
 * of the middle of the bundle moved every later field): the release
 * record has a whole incident about hand-typed tuples silently shifting
 * field positions, and a governance parameter shown against the wrong
 * label is worse than one not shown at all.
 *
 * So this reads the endpoint's NAMED `values` object instead. Every
 * field is optional — the indexer adds knobs as governance gains them,
 * and an older Worker must degrade to "not reported" rather than
 * mislabel whatever happens to sit at that index.
 */
export interface ProtocolKnobValues {
  treasuryFeeBps?: string;
  loanInitiationFeeBps?: string;
  liquidationHandlingFeeBps?: string;
  maxLiquidationSlippageBps?: string;
  maxLiquidatorIncentiveBps?: string;
  volatilityLtvThresholdBps?: string;
  rentalBufferBps?: string;
  lifMatcherFeeBps?: string;
  autoPauseDurationSeconds?: string;
  maxOfferDurationDays?: string;
  tierThresholds?: string[];
  tierDiscountBps?: string[];
  /** The matching kill-switch. (The range master flags that sat beside it
   *  were retired in #2812.) */
  partialFillEnabled?: boolean;
  // #2071 — the single-output settings read beside the bundle
  // (`PROTOCOL_KNOB_GETTERS` in `@vaipakam/lib/protocolKnobs`, which both the
  // indexer and this app's chain read use). Integers as decimal strings,
  // addresses and 32-byte ids as hex text.
  minHealthFactor?: string;
  maxSwapToRepaySlippageBps?: string;
  rateModel?: string;
  rateModelMaxDeviationBps?: string;
  rateModelRelativeDeviationBps?: string;
  rateModelMinDeviationBps?: string;
  /** #3272 part 2 — the registry the Diamond recorded, and the price
   *  guard it names. */
  protocolRegistry?: string;
  priceGuard?: string;
  rewardGraceSeconds?: string;
  periodicInterestEnabled?: boolean;
  numeraireSymbol?: string;
  minPrincipalForFinerCadence?: string;
  preNotifyDays?: string;
  autoRefinanceEnabled?: boolean;
  autoExtendEnabled?: boolean;
  keepersPaused?: boolean;
  /** #2843 — seconds, the effective value. */
  autoPauseCooldownSeconds?: string;
  /** #2843 — unix seconds; `'0'` while no auto-pause window has ever frozen
   *  the protocol. A recorded time, not a reading of the clock. */
  autoPauseAvailableAt?: string;
  lenderIntentEnabled?: boolean;
  minIntentFillNumeraire?: string;
  /** #3242 — the offer value floor (1e18 numeraire) and the per-wallet
   *  open-offer cap, each the effective value. */
  minOfferValueNumeraire?: string;
  maxOpenOffersPerWallet?: string;
  // #3606 — the remaining switches the console reports.
  riskAccessGateEnabled?: boolean;
  serviceCapacityEnabled?: boolean;
  keeperRewardEnabled?: boolean;
  prepayListingEnabled?: boolean;
  /** #4537 — whether basket offers (2-3 collateral legs) may be posted. */
  basketsEnabled?: boolean;
  /** #4829 — the lowest liquidity tier an asset may have to be named in a
   *  basket, `'1'` (thinnest) to `'3'` (deepest); unset reads `'3'`. */
  basketLowestTier?: string;
  prepayListingBufferBps?: string;
  /** #4736 — whether a side's collection may be run by another. */
  claimRunEnabled?: boolean;
  /** Rewards and recycling: the platform margin in bps, the claim horizon
   *  in days (`'0'`: off, the deploy default) and the current lapse
   *  schedule version (`'0'`: none set). */
  recycleMarginBps?: string;
  rewardClaimHorizonDays?: string;
  lapseScheduleVersion?: string;
  treasury?: string;
  pancakeswapV3Factory?: string;
  sushiswapV3Factory?: string;
  // #2680 — settings read as one part of a multi-part answer
  // (`LABELLED_KNOB_GETTERS`), each published only when the code that
  // answered is the code this build's ABI describes.
  /** The liquidator discount per VPFI tier, effective values in bps. */
  tier1LiqDiscountBps?: string;
  tier2LiqDiscountBps?: string;
  tier3LiqDiscountBps?: string;
  /** #3649 — the loan initiation fee's term rule beyond the base rate
   *  (the bundle's `loanInitiationFeeBps`): the base term and one-year
   *  point in days, the yearly rate in bps, effective values. */
  lifFirstPeriodDays?: string;
  lifYearlyBps?: string;
  /** The most the opening fee may come to for each year of the term. */
  lifYearlyLimitBps?: string;
  /** Every announced fee rise that has not applied yet, one record per
   *  figure of the fee; an empty list means none waits. */
  waitingFeeRises?: { fee: string; part: string; inForce: string; announced: string; effectiveAt: string }[];
  /** #3606 — the full fee tariff. `feeEntitlementActive` is the switch as
   *  it acts: on only while the stored switch is on and this is the
   *  canonical VPFI chain. `tariffKPerLifYear` is 1e18-scaled. */
  feeEntitlementActive?: boolean;
  tariffKPerLifYear?: string;
  rewardHaircutBps?: string;
  /** #3606 — internal-match liquidation; `internalMatchIncentiveSet` is
   *  false while the per-leg incentive is the default. */
  internalMatchEnabled?: boolean;
  internalMatchIncentivePerLegBps?: string;
  internalMatchIncentiveSet?: boolean;
  /** #3606 — the depth-tiered loan-to-value rule. Trade sizes in PAD
   *  units times 1e6; the TWAP window in seconds. */
  depthTieredLtvEnabled?: boolean;
  liquiditySlippageBps?: string;
  twapWindowSeconds?: string;
  twapConsistencyBps?: string;
  liquidityFloorSizePad?: string;
  liquidityTier1SizePad?: string;
  liquidityTier2SizePad?: string;
  liquidityTier3SizePad?: string;
  tier1MaxInitLtvBps?: string;
  tier2MaxInitLtvBps?: string;
  tier3MaxInitLtvBps?: string;
  /** Each tier's liquidation line; an open loan keeps the one it recorded. */
  tier1LiquidationLtvBps?: string;
  tier2LiquidationLtvBps?: string;
  tier3LiquidationLtvBps?: string;
  /** The least margin between a cap and its line, the least cap, the most
   *  open priced loans may owe in one asset (hundredths of a multiple of its
   *  depth size), and how a liquidation closes a loan opened now: its closing
   *  line and part-sale target (basis points of a health factor of 1) and the
   *  very small debt (1e18 numeraire). */
  capLineMarginBps?: string;
  leastCapBps?: string;
  lendingLimitX100?: string;
  closingLineBps?: string;
  closingTargetBps?: string;
  verySmallDebt?: string;
  /** #3606 — the cross-chain reward reporter. */
  rewardMessenger?: string;
  rewardBaseChainId?: string;
  isCanonicalRewardChain?: boolean;
  // #3272 part 2 — the pricing settings, read from the price guard
  // (`PRICE_GUARD_KNOB_GETTERS`): its governance, its fixed numeraire
  // identity, its chain wiring and its cross-checks.
  priceGuardOwner?: string;
  priceGuardGuardian?: string;
  priceGuardDelaySeconds?: string;
  /** The keys the feed registry knows the numeraire, the pricing anchor
   *  (PAD) and ETH by. The anchor is the numeraire's key unless the guard
   *  was built with a separate one; it is the key main prices are asked
   *  under. */
  numeraireDenominator?: string;
  feedRegistryPrimaryKey?: string;
  feedRegistryEthKey?: string;
  feedRegistry?: string;
  wethContract?: string;
  ethNumeraireFeed?: string;
  ethPadFeed?: string;
  padNumeraireRateFeed?: string;
  sequencerUptimeFeed?: string;
  pythOracle?: string;
  pythCrossCheckFeedId?: string;
  pythMaxStalenessSeconds?: string;
  pythCrossCheckMaxDeviationBps?: string;
  pythConfidenceMaxBps?: string;
  secondaryOracleMaxDeviationBps?: string;
  secondaryOracleMaxStalenessSeconds?: string;
  /** The notification fee per loan side, in VPFI (1e18), effective. */
  notificationFeeVpfi?: string;
  /** The loan-default grace schedule; an empty list means none is set and
   *  the compile-time default applies. Values as decimal strings. */
  graceBuckets?: { maxDurationDays: string; graceSeconds: string }[];
}

/** Compile-time proof that every setting the shared reader publishes is
 *  declared above: adding a getter to `PROTOCOL_KNOB_GETTERS` without a
 *  field here fails the typecheck instead of arriving untyped. */
type UndeclaredKnobKeys = Exclude<ProtocolKnobKey, keyof ProtocolKnobValues>;
export const KNOB_KEYS_DECLARED: [UndeclaredKnobKeys] extends [never] ? true : never = true;

export interface ProtocolKnobSnapshot {
  values: ProtocolKnobValues;
  /** The deployment HAS a snapshot, but this app will not put names to
   *  its numbers (round 65 P2).
   *
   *  Reached two ways: an older Worker that returns only the positional
   *  bundle, and — the important one — the indexer deliberately omitting
   *  `values` because a stored bundle's length no longer matches the
   *  current ABI. That second case is the console's founding rule doing
   *  its job: a governance parameter shown against the wrong label is
   *  worse than one not shown, because it looks authoritative.
   *
   *  This is NOT "no snapshot exists", and collapsing the two threw away
   *  what the deployment actually knows — the provenance, the flags, the
   *  age, the staleness verdict — while telling the reader nothing is
   *  there. `values` is empty here; everything else still applies. */
  labelsUnavailable?: boolean;
  /** #2071 — the settings the snapshot asked the chain for and got no
   *  answer to. `undefined` when the snapshot carries no such list (an
   *  older indexer, or a row whose settings read failed): then it is not
   *  known which of the settings it would have reported. */
  unreported?: string[];
  /** #2812 — the indexer could not decode the bundle (the chain's
   *  ConfigFacet answered a shape this build does not describe), so the
   *  snapshot carries none of its figures, and this says why. */
  bundleUnreported?: string;
  sourceBlock?: number;
  /** Unix SECONDS. Callers MUST surface this — see `protocolConfigFresh`. */
  updatedAt?: number;
  /** The indexer's own verdict: this snapshot predates a governance
   *  event a catch-up scan already saw. Distinct from an unknown age —
   *  it is a positive statement that the values are out of date. */
  stale?: boolean;
  /** #2071 (Codex #2683 r7) — on a stale snapshot, the block of the
   *  governance event that staled it, when the indexer recorded one. A
   *  read of the chain from an earlier block cannot have seen that change,
   *  so it is no fresher than the snapshot. `undefined` when the row was
   *  marked stale before the indexer recorded the boundary. */
  staleAtBlock?: number;
}

export async function fetchProtocolKnobs(
  chainId: number,
): Promise<ProtocolKnobSnapshot | null> {
  const res = await getJson<{
    available?: boolean;
    values?: ProtocolKnobValues;
    unreported?: unknown;
    bundleUnreported?: unknown;
    sourceBlock?: number;
    updatedAt?: number;
    stale?: boolean;
    staleAtBlock?: unknown;
  }>(`/config/${chainId}`);
  if (!res || res.available !== true) return null;
  return {
    // An available snapshot whose values cannot be trusted to their
    // names is preserved rather than collapsed to `null` — see
    // `labelsUnavailable`. Everything the response DOES carry (the
    // provenance, the staleness verdict) is still true and still worth
    // showing.
    values: res.values ?? {},
    labelsUnavailable: res.values === undefined,
    unreported:
      Array.isArray(res.unreported) && res.unreported.every((u) => typeof u === 'string')
        ? (res.unreported as string[])
        : undefined,
    bundleUnreported:
      typeof res.bundleUnreported === 'string' && res.bundleUnreported.length > 0
        ? res.bundleUnreported
        : undefined,
    sourceBlock: res.sourceBlock,
    updatedAt: res.updatedAt,
    // CARRY THE VERDICT, DON'T RE-DERIVE IT. The indexer sets `stale`
    // when a catch-up scan saw a governance event this snapshot
    // predates — it KNOWS the values are behind, which is strictly more
    // than "we cannot tell how old this is". Dropping the flag left the
    // page showing its undated copy, which says the values may be
    // current; they are known not to be.
    stale: res.stale === true,
    staleAtBlock:
      res.stale === true &&
      typeof res.staleAtBlock === 'number' &&
      Number.isSafeInteger(res.staleAtBlock) &&
      res.staleAtBlock >= 0
        ? res.staleAtBlock
        : undefined,
  };
}

/**
 * #2812 — the snapshot's NAMED values, when they may stand in for a chain
 * read on a display surface: the snapshot exists, carries its labels, is not
 * known to be stale, and its capture time is within {@link CONFIG_MAX_AGE_SEC}.
 * `null` otherwise, and the caller reads the chain.
 *
 * This replaced a positional reader of the same endpoint. Every display hook
 * now asks for a field by its name, so a change to the bundle's outputs
 * leaves a field absent (and the hook on its chain read) instead of moving
 * a different number into it.
 */
export async function fetchFreshConfigValues(chainId: number): Promise<ProtocolKnobValues | null> {
  if (!indexerConfigured()) return null;
  const snap = await fetchProtocolKnobs(chainId);
  if (
    snap === null ||
    snap.labelsUnavailable ||
    snap.stale === true ||
    typeof snap.updatedAt !== 'number' ||
    !protocolConfigFresh(snap.updatedAt)
  ) {
    return null;
  }
  return snap.values;
}
