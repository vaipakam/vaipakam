/**
 * apps/keeper — Range Orders matching + #625 auto-lend intent-fill pass.
 *
 * A cron sibling to the autonomous liquidator (keeper.ts). Each tick,
 * per chain: scan the order book, evaluate plausible (lender × borrower)
 * pairs via the on-chain `previewMatch` view, and submit
 * `matchOffers(lenderId, borrowerId)` for every pair the preview
 * accepts; THEN run the #625 WI-2c auto-lend intent-fill pass — page the
 * funded lending balances and their slots (`getFundedBalances`, #3811), size a fill
 * against the same hydrated borrower book, confirm it with `previewIntent`,
 * and submit `matchIntent`; and FINALLY the auto-roll pass — page the
 * fully-repaid intent loans (`getRollableIntentLoans`) and `rollIntentLoan`
 * each, re-lending the proceeds back into the lender's intent capital (this
 * pass runs even when there are no open offers). The match + fill paths earn
 * the keeper EOA the 1% LIF matcher kickback (see
 * `OfferFacet._acceptOffer` lender-asset path + `LibVPFIDiscount.*` VPFI
 * path). Ported from the public reference bot
 * (`vaipakam-keeper-bot/src/detectors/offerMatcher.ts`) into the Worker
 * shape — `Env` / `getChainConfigs` / `createPublicClient` /
 * `buildKeeperContext` / `console.*` logging / `@vaipakam/contracts/abis`.
 *
 * Per tick, per chain:
 *   1. `getActiveOffersCount` (O(1)) — short-circuit when 0.
 *   2. Page `getActiveOffersPaginated` for all live ids.
 *   3. Hydrate each id via `getOffer(id)`; split into lender / borrower.
 *   4. Bucket by the cheap continuity key (`(lendingAsset,
 *      collateralAsset, assetType, collateralAssetType)`) so the cartesian
 *      shrinks to per-bucket nested loops. The term is not in the key: a
 *      pro-rata pair may match across terms (#3615), so {@link termsFit}
 *      filters pairs instead.
 *   5. Within each bucket, `previewMatch(L, B)` for every pair whose terms
 *      fit, until a pair returns `errorCode == 0` (Ok).
 *   6. Submit `matchOffers(L, B)`. Reverts (lost a race, kill-switch
 *      off, …) are logged and treated as no-ops — next tick re-evaluates.
 *
 * Gated on the same flag as the liquidator: `KEEPER_ENABLED == 'true'`
 * AND `KEEPER_PRIVATE_KEY` set (`isKeeperEnabled`). Master kill-switch:
 * `OfferMatchFacet.matchOffers` reverts `FunctionDisabled(3)` while
 * `s.protocolCfg.partialFillEnabled` is false (the default until
 * governance flips it) — logged once per chain per warm isolate, then
 * the matcher keeps polling.
 *
 * Discovery is on-chain (count + paginate + getOffer) for now; a future
 * optimisation could read candidate pairs from the indexer's `offers`
 * table via the shared D1 binding and only `previewMatch` on-chain.
 */

import { decodeEventLog, parseAbi, zeroAddress, type Abi, type Account, type Address, type Hex, type PublicClient } from 'viem';
import { sendChecked } from './attempt';
import { ownReceipt } from './ownReceipt';
import {
  MetricsFacetABI,
  OfferCreateFacetABI,
  OfferAcceptFacetABI,
  OfferCancelFacetABI,
  OfferMatchFacetABI,
  OfferMatchIntentFacetABI,
  RiskAccessFacetABI,
  AdminFacetABI,
  LenderIntentFacetABI,
  LenderIntentViewFacetABI,
  ConfigFacetABI,
  AggregatorAdapterFactoryFacetABI,
  AggregatorAdapterImplementationABI,
  DIAMOND_ABI_VIEM,
} from '@vaipakam/contracts/abis';
import type { ChainConfig, Env } from './env';
import type { PassTick } from './passSchedule';
import { UnreadThisRun, batchedRead, settledChunkedRead, settledRead } from './batchRead';
import { pagedWalk, rotate, walkStart } from './rotate';
import { fairPairs, pairSpaceFrom, type FairUnit } from './fairPairs';
import { PreviewAhead } from './previewAhead';
import {
  DEFAULT_MIN_TERMS_AGE_SEC,
  FreshLaneTracker,
  freshBuckets,
  freshLaneBudget,
  freshLaneDeadline,
  freshLaneShare,
  type FreshLaneBudget,
} from './freshLane';
import { priorStageCutoffMs, readCutoffMs, runIndex, walkReadCutoffMs } from './runWindow';
import { getChainConfigs } from './env';
import {
  buildKeeperContext,
  passIsArmed,
  subStepArmed,
  type KeeperContext,
} from './keeper';
import { reportSendError } from './submissionQueue';
import { knownUnsent, SendBudget } from './sendBudget';
import { MATCH_ERR_NETWORK_CLOSING, isEntryGateRefusal } from './matchCodes';
import { refusalName } from './refusalBytes';
import { MATCH_ERR_TERMS_NOT_ACCEPTED, TermsNotCurrent, termsSideOf, type TermsSide } from './termsRefusal';
import { DUE_BY_MIN_TERM_DAYS, termWindow } from './dueBy';
import { summarizeFailure, redactedError } from '@vaipakam/lib/errorDescription';
import { revertErrorName } from '@vaipakam/lib/contractRevert';
import { reportScan } from './stepStatus';
import { revertArgs } from './callErrors';
import { ROLL_MIN_VALUE_TO_GAS, judgeRollValue } from './rollGasFloor';
import { estimateTxFeeWei, gasPricingReadiness, type GasPricingRefusal } from './txFee';
import {
  basketReadCutoffMs,
  borrowersWithAdmittedLegs,
  previewBasketMatch,
  basketKindCutoffMs,
  readBasketLegs,
  runBasketMatchWalk,
  submitBasketMatch,
  type BasketLegs,
} from './basketMatch';
import {
  isBasketSlot,
  previewBasketSlot,
  readBasketSlotLegs,
  runBasketSlotWalk,
  submitBasketSlotFill,
} from './basketSlotFill';
import {
  MATCH_BUNDLE_RESERVE_MS,
  matchBundleChainIO,
  matchBundleConfig,
  type BundleItemOutcome,
  type MatchBundleConfig,
  type MatchPair,
} from './matchBundle';
import { readClient } from './providers';

// `getActiveOffersCount` / `getActiveOffersPaginated` live on
// MetricsFacet; `getOffer` on OfferCancelFacet post the EIP-170 facet
// split; `previewMatch` / `matchOffers` on OfferMatchFacet. Merge the
// relevant facet ABIs so viem can resolve every selector against the
// Diamond.
// The intent feed (`getFundedBalances` + `getOwnerAssetSlots`, #3811) lives
// on LenderIntentViewFacet; `matchIntent` on OfferMatchIntentFacet (split out of
// OfferMatchFacet in the #1219 host split) — added for the #625
// WI-2c auto-lend intent-fill pass alongside the Range-Orders selectors.
// `previewIntent` is taken from the combined Diamond ABI rather than from its
// host facet's ABI: its host has moved twice (RiskAccessFacet, then
// RiskPreviewFacet in #1104, then IntentPreviewFacet in #3843), and a host's
// ABI that no longer carries it left the intent-fill confirmation unable to
// encode the call at runtime, hidden by the `as Abi` casts.
export const PREVIEW_INTENT_ABI: Abi = (DIAMOND_ABI_VIEM as Abi).filter((x) => x.type === 'function' && x.name === 'previewIntent');
// #4734 — `previewMatch` moved off OfferMatchFacet (to MatchPreviewFacet), so
// it is taken from the combined Diamond ABI for the same reason.
export const PREVIEW_MATCH_ABI: Abi = (DIAMOND_ABI_VIEM as Abi).filter((x) => x.type === 'function' && x.name === 'previewMatch');
const MATCHER_ABI: Abi = [
  ...(MetricsFacetABI as Abi),
  ...(OfferCreateFacetABI as Abi),
  ...(OfferAcceptFacetABI as Abi),
  ...(OfferCancelFacetABI as Abi),
  ...(OfferMatchFacetABI as Abi),
  ...(OfferMatchIntentFacetABI as Abi), // matchIntent — its own host since #1219
  ...(RiskAccessFacetABI as Abi),
  ...PREVIEW_INTENT_ABI,
  ...PREVIEW_MATCH_ABI,
  ...(AdminFacetABI as Abi), // keepersPaused() self-gate (Codex #748 r3)
  ...(LenderIntentFacetABI as Abi), // rollIntentLoan — #625 WI-2c part 2b
  ...(LenderIntentViewFacetABI as Abi), // the intent feeds + priority snapshot
];

/** Pagination size for `getActiveOffersPaginated`. */
const SCAN_PAGE = 200n;

/** Chunk size for the `getOffer` hydration fan-out — keeps the
 *  concurrent `eth_call` count off a single RPC endpoint bounded. */
const HYDRATE_CHUNK = 40;

/** Per-tick cap on `previewMatch` calls (one `eth_call` each). */
export const MAX_PREVIEW_CALLS_PER_TICK = 2000;

/** One chain's cap on sends per tick, across every stage of the matcher
 *  ({@link SendBudget}) — a busy book shouldn't burn the keeper's whole gas
 *  budget in one cron tick. */
export const MAX_SUBMITS_PER_TICK = 25;

/** Codex #176 round-2 P2 — per-chain wall-time budget. `submitMatch`
 *  awaits `waitForTransactionReceipt` (up to ~30 s per match post-#172);
 *  `runMatcher` runs chains sequentially. Without a budget, one
 *  congested chain can consume `MAX_SUBMITS_PER_TICK × 30 s` ≈ 12.5 min
 *  and push the scheduled invocation past the Workers cron wall-time
 *  limit, starving later chains for that tick. 90 s per chain leaves
 *  headroom for ~3 multi-chain ticks within a 5-min cron envelope. */
const PER_CHAIN_WALL_TIME_BUDGET_MS = 90_000;

/** `LibOfferMatch.MatchError` index 0 == Ok. */
const MATCH_ERR_OK = 0;
/** `LibOfferMatch.MatchError.SelfTrade` (the same-creator-both-sides
 *  classifier added in vaipakam #234). The contract-side load-bearing
 *  gate lives in `OfferAcceptFacet._acceptOffer`; `previewMatch`
 *  returns this variant when `L.creator == B.creator` so bots can
 *  short-circuit before submitting `matchOffers`. Numeric value 11 —
 *  the variant is the 12th in the enum (after `LtvAboveTier`). */
const MATCH_ERR_SELF_TRADE = 11;
/** `LibOfferMatch.MatchError.CapacityExhausted` (#1219) — this keeper's own fill
 *  capacity is spent: the same verdict for every pair this tick, so the match
 *  pass stops until the bucket refills. */
const MATCH_ERR_CAPACITY_EXHAUSTED = 18;
/** `LibOfferMatch.MatchError.TermsTooFresh` (#3443) — an offer's terms are
 *  younger than the terms-age rule allows. The fresh lane does not count such
 *  a preview as the offer's entry. */
export const MATCH_ERR_TERMS_TOO_FRESH = 25;
export { MATCH_ERR_TERMS_NOT_ACCEPTED };

/** `LibVaipakam.OfferType`. */
const OFFER_TYPE_LENDER = 0;
const OFFER_TYPE_BORROWER = 1;

/** Subset of the `Offer` struct the matcher needs. */
export interface OfferLite {
  id: bigint;
  /** Offer creator — used for the #235 self-trade pre-filter. Two
   *  offers with the same creator can never produce a valid loan
   *  (the contract reverts `SelfTradeForbidden(party)` in
   *  `_acceptOffer`), so we skip them client-side before paying for
   *  an `eth_call` to `previewMatch`. */
  creator: Address;
  offerType: number;
  accepted: boolean;
  assetType: number;
  collateralAssetType: number;
  lendingAsset: Address;
  collateralAsset: Address;
  durationDays: bigint;
  // #625 WI-2c — borrower-side fields the auto-lend intent-fill pass needs to
  // pre-size a fill + pre-filter on the WI-3 guards before paying for a
  // `previewIntent` eth_call. (Carried on every offer; only read for borrowers.)
  amount: bigint; // min fill (single-value lower bound)
  amountMax: bigint; // max fill ceiling
  expiresAt?: bigint; // exclusive funding cutoff in seconds
  amountFilled: bigint; // already consumed
  interestRateBpsMax: bigint; // borrower's rate ceiling (rate-overlap pre-filter)
  fillMode: number; // 0 = Partial, 1 = Aon
  useFullTermInterest: boolean; // intent fills require this true
  allowsPartialRepay: boolean; // intent fills require this false
  // #3622 B2 — when the offer was created and when its terms last changed
  // (block timestamps, seconds). The fresh lane reads them to find new and
  // re-priced offers.
  createdAt: bigint;
  termsSetAt: bigint;
  // #4475 — the borrower's bound on the loan's opening stamp: the lowest
  // liquidation line and the largest liquidation discount the borrower
  // accepts. Read only on a borrower's offer ({@link stampMissesBound}).
  minLiquidationLtvBps: number;
  maxLiqDiscountBps: number;
  // #4734 — a borrower request's due-by date (block timestamp, seconds; 0 or
  // absent = none). A fill of such a request takes the whole days left to the
  // date as its term, so `durationDays` is only its term at creation; the
  // terms a fill could take around the read are in `termWindow`.
  dueBy?: bigint;
  termWindow?: { lo: bigint; hi: bigint };
  /** #3621 / #4733 — the lender offer's "either" bits
   *  (`LibVaipakam.LIFECYCLE_FLEX_*`). Read only on a lender's offer
   *  ({@link termsFit}); 0 on an offer read from a Diamond that predates it. */
  lifecycleFlex: number;
}

/** #4733 — `LibVaipakam.LIFECYCLE_FLEX_SHORTER_TERM`: a full-term-interest
 *  lender offer takes a full-term borrower offer of the same or a shorter
 *  term. */
export const LIFECYCLE_FLEX_SHORTER_TERM = 4;

/** #4475 — what a loan on one collateral would stamp at opening now
 *  (`getOpeningStamp`), and whether the collateral is liquid: collateral
 *  that is not liquid stamps no line and no discount, so it meets any bound. */
export interface OpeningStamp {
  liquid: boolean;
  line: number;
  discount: number;
}

export interface MatchPreview {
  errorCode: number;
  matchAmount: bigint;
  matchRateBps: bigint;
  reqCollateral: bigint;
  lenderRemainingPostMatch: bigint;
}

/** Throttles the `FunctionDisabled(3)` kill-switch log to once per
 *  chain per warm isolate. */
const killSwitchLogged = new Map<number, boolean>();

/** Throttles the `keepersPaused` self-gate log to once per chain per warm
 *  isolate (Codex #748 r3). */
const keepersPausedLogged = new Map<number, boolean>();

// ═══════════════════════════════════════════════════════════════════════
// #625 WI-2c — auto-lend intent-fill pass
//
// Alongside the Range-Orders matcher, each tick also scans the funded,
// active LENDER INTENTS (`getFundedBalances` + `getOwnerAssetSlots`, #3811)
// and, for each, looks across the already-hydrated borrower book for a fillable
// counterparty. The keeper sizes the fill from the intent's + borrower's
// bounds, confirms it with the gas-free `previewIntent` view (WI-2b — the SAME
// predicates `matchIntent` runs), and only then submits `matchIntent`. The
// keeper EOA is the solver, so it earns the 1% LIF matcher kickback exactly as
// on the `matchOffers` path. A `requiresKeeperAuth` intent is skipped unless
// the keeper holds the lender's `KEEPER_ACTION_SIGNED_FILL` delegation — the
// `previewIntent` `KeeperUnauthorized` code surfaces that without a revert.
// ═══════════════════════════════════════════════════════════════════════

/** Pagination size for `getFundedBalances`. */
const INTENT_SCAN_PAGE = 100n;

/** `LibVaipakam.FillMode.Aon`. */
const FILL_MODE_AON = 1;

// `LibOfferMatch.IntentError` indices the intent-fill pass classifies a non-ok
// `previewIntent` by (Ok, Paused, Sanctioned, MatcherDisabled, IntentDisabled,
//  AggregatorPaused, Inactive, RetiredVpfiLending, KeeperUnauthorized,
//  BelowMinFill, ExposureExceeded, DurationTooLong, FullTermRequired,
//  PartialRepayNotAllowed, CollateralUnresolvable, CapitalInsufficient, …,
//  AcceptGateBlocked = 20, …, CapacityExhausted = 22, …, DueByTooClose = 31,
//  LenderCannotOpen = 32, RequestNotStored = 33, LenderSideRefused = 34,
//  RequestNotMatchable = 35, BorrowerCannotOpen = 36). The members named
//  Retired there are never returned. From 32 on, and for AcceptGateBlocked,
//  the preview's `refusal` carries the refusing step's own error; the numbers
//  are pinned against the contract's enum by the tests.

/** GLOBAL codes — identical for every intent + borrower this tick, so the whole
 *  pass stops (Codex #748 r2/r3). 3/4 (the master kill-switches) additionally
 *  log once. */
const INTENT_ERR_PASS_TERMINAL = new Set<number>([
  1, // Paused — diamond globally paused
  3, // MatcherDisabled — partialFillEnabled off
  4, // IntentDisabled — lenderIntentEnabled off
]);
/** `CapacityExhausted` (#1219) — this keeper's fill capacity is spent until it
 *  refills. NOT pass-terminal (#2564): the capacity is the SOLVER's, but since
 *  the priority-routing perk (#2550) an intent opted into priority whose owner
 *  holds a credit still fills on that credit, and `previewIntent` reports it
 *  Ok. So the refusal ends ordinary intents for the rest of the pass, and the
 *  pass carries on only with intents a credit unlocks ({@link intentRefusalScope}). */
const INTENT_ERR_CAPACITY_EXHAUSTED = 22;
const INTENT_ERR_MATCHER_DISABLED = 3;

/** How far a non-ok `previewIntent` verdict reaches — the ONE rule the intent
 *  pass acts on. `pass`: the same verdict for every intent and borrower this
 *  tick. `refusal` is the name of the step's own error, when the preview gave
 *  one. `capacity`: the solver's capacity is spent — the current intent ends,
 *  and only intents a priority credit unlocks are worth previewing after it
 *  (#2564). `intent`: the same for every borrower of this intent. `borrower`:
 *  this pairing only. Pure; pinned by the tests. */
export function intentRefusalScope(
  intentError: number,
  refusal: string | null = '',
): 'pass' | 'capacity' | 'intent' | 'borrower' {
  if (INTENT_ERR_PASS_TERMINAL.has(intentError)) return 'pass';
  if (intentError === INTENT_ERR_CAPACITY_EXHAUSTED) return 'capacity';
  if (INTENT_ERR_INTENT_TERMINAL.has(intentError)) return 'intent';
  if (intentError === INTENT_ERR_LENDER_SIDE_REFUSED && refusal !== null && LENDER_SIDE_SLOT_REFUSALS.has(refusal)) {
    return 'intent';
  }
  return 'borrower';
}

/** #3734 / #3864 — whether a non-ok intent preview is the opening rule's
 *  refusal: the network is closing (the same for every pair of the run), or a
 *  party is not current on the Terms. The intent preview has no member of its
 *  own for either: it reports them through `matchError`, with `intentError`
 *  Ok. Pure. */
export function intentOpeningVerdict(p: { intentError: number; matchError: number }): 'terms' | 'closing' | null {
  if (p.intentError !== 0) return null;
  if (p.matchError === MATCH_ERR_NETWORK_CLOSING) return 'closing';
  if (p.matchError === MATCH_ERR_TERMS_NOT_ACCEPTED) return 'terms';
  return null;
}
const INTENT_ERR_INTENT_DISABLED = 4;

/** `IntentError.DueByTooClose` (31, #4734): the borrower request names a
 *  due-by date with less than one whole day left, so no loan opens from it
 *  any more. It is the BORROWER
 *  request's verdict, so it stays in the borrower scope: this pairing is
 *  skipped and the slot goes on to its next borrower. */
export const INTENT_ERR_DUE_BY_TOO_CLOSE = 31;

/** INTENT-level codes — identical for every BORROWER of this intent, so abandon
 *  the intent (not just the one borrower) rather than burning a preview per
 *  borrower for the same verdict (Codex #748 r1/r3).
 *
 *  CollateralUnresolvable (14) is DELIBERATELY excluded (Codex #748 r4): it
 *  fires both when the pair is unpriceable (intent-level) AND when a tiny fill
 *  rounds the required collateral to zero (size-specific), indistinguishable
 *  from the code alone — abandoning the intent on a dust borrower would skip
 *  later fillable ones. Treated as borrower-specific (continue). */
const INTENT_ERR_INTENT_TERMINAL = new Set<number>([
  2, // Sanctioned — solver (keeper) or this lender
  5, // AggregatorPaused — this aggregator-adapter intent frozen
  6, // Inactive
  7, // RetiredVpfiLending — never returned since #2914; kept intent-level
  8, // KeeperUnauthorized — this keeper not delegated for a gated intent
  32, // LenderCannotOpen — the slot owner's account is locked, retired or recovered
]);

/** `IntentError.LenderSideRefused` (34): building the slot's lender side was
 *  refused, and `refusal` says by which rule. */
export const INTENT_ERR_LENDER_SIDE_REFUSED = 34;

/** The lender-side refusals that read only the slot (its owner and its two
 *  assets), so every borrower of the slot would meet them. Any other (the
 *  term cap, the cadence, a size rule, one this build does not know) can
 *  depend on the request, and ends only the pairing. */
const LENDER_SIDE_SLOT_REFUSALS = new Set<string>([
  'AssetPaused',
  'AccountRetired',
  'ProtectedVaultLocked',
  'SelfCollateralizedOffer',
  'RiskTierTooLow',
  'IlliquidPairNotConsented',
  'MidTierPairNotAcknowledged',
]);

/** The lender-side refusals a fill can meet only because it is too small. */
const LENDER_SIDE_SIZE_REFUSALS = new Set<string>(['MinCollateralBelowFloor', 'OfferBelowMinimumValue']);

/** `LibOfferMatch.MatchError.CollateralBelowRequired` — index 6. When a non-AON
 *  fill fails on this, the keeper binary-searches `previewIntent.ok` over
 *  [lo, hi) for the LARGEST viable fill, rather than re-attempting the same
 *  too-large amount every tick (Codex r4/r5). NOTE: `previewIntent` returns
 *  `reqCollateral == 0` on this failure (the match core returns before assigning
 *  it — LibOfferMatch CBR branches), so a reqCollateral-scaled single retry
 *  cannot work; the search probes the predicate directly. */
const MATCH_ERR_COLLATERAL_BELOW = 6;

/** Max `previewIntent` probes for the collateral size-down binary search,
 *  after the probe at the smallest legal fill. */
export const INTENT_SIZE_DOWN_MAX_PROBES = 6;

/** The refusals a probe can meet only because its fill is too SMALL (#2760).
 *  The search starts from a larger fill `hi` that passed every gate the preview
 *  runs before the match core, so at a smaller fill these name a low-end limit:
 *  `IntentError.BelowMinFill` (9, the intent's minimum fill),
 *  `CollateralUnresolvable` (14, which past `hi` can only be the required
 *  collateral rounding to zero), `LenderSideRefused` (34) by the collateral
 *  floor or the offer value floor (#3242), and
 *  `MatchError.AmountNoOverlap` (4, below the borrower's minimum amount, since
 *  `hi` overlapped). Every OTHER refusal is
 *  read as too big: the gates `hi` never reached (the risk gate, the accept
 *  gate's KYC tier, the solver's capacity) refuse larger fills, never only
 *  smaller ones. */
const INTENT_ERR_LOW_END = new Set<number>([9, 14]);
const MATCH_ERR_AMOUNT_NO_OVERLAP = 4;

/** What one `previewIntent` probe says about the fill size it was sent (#2760).
 *
 *  - `ok`: the fill is viable.
 *  - `belowWindow`: refused only because the fill is too small (see
 *    {@link INTENT_ERR_LOW_END}); the search moves up.
 *  - `tooBig`: refused for any other reason, and the search moves down. A
 *    collateral refusal is monotone in the fill (the collateral the slice
 *    requires never falls as the fill grows, while what the borrower can post is
 *    fixed), and so are the later gates `hi` never reached. A refusal that is in
 *    fact size-independent drives the search down to `lo`, where it ends.
 *  - `unread`: the preview read itself failed. It says nothing about the size,
 *    so the search stops with what it has. */
export type IntentProbeVerdict = 'ok' | 'tooBig' | 'belowWindow' | 'unread';

export function intentProbeVerdict(
  p: Pick<IntentPreview, 'ok' | 'intentError' | 'matchError' | 'refusal'> | null,
): IntentProbeVerdict {
  if (!p) return 'unread';
  if (p.ok) return 'ok';
  if (INTENT_ERR_LOW_END.has(p.intentError)) return 'belowWindow';
  if (p.intentError === INTENT_ERR_LENDER_SIDE_REFUSED && p.refusal !== null && LENDER_SIDE_SIZE_REFUSALS.has(p.refusal)) {
    return 'belowWindow';
  }
  if (p.intentError === 0 && p.matchError === MATCH_ERR_AMOUNT_NO_OVERLAP) return 'belowWindow';
  return 'tooBig';
}

/** The largest viable fill in `[lo, hi)`, given that `hi` was refused for
 *  collateral (#2760, Codex #748 r4–r6). It probes `lo` first: when the viable
 *  fill is a small fraction of `hi`, a search that starts in the middle could
 *  spend every probe above it. A `lo` refused as too big proves no fill in the
 *  range is viable (see {@link IntentProbeVerdict}). A `lo` refused as too
 *  small does NOT: a dust fill can fail on rounding where a larger one passes,
 *  so the search goes on above it. Then a bisection keeps the largest
 *  viable fill seen, moving down on `tooBig` and up on `ok` or `belowWindow`.
 *
 *  `probe` returns null once the caller's preview budget is spent; the search
 *  stops there. At most `1 + maxProbes` probes are sent. Pure apart from
 *  `probe`. */
export async function searchIntentFill<P>(
  lo: bigint,
  hi: bigint,
  probe: (fill: bigint) => Promise<{ verdict: IntentProbeVerdict; preview: P } | null>,
  maxProbes = INTENT_SIZE_DOWN_MAX_PROBES,
): Promise<{ fill: bigint; preview: P } | null> {
  if (lo >= hi) return null;
  let best: { fill: bigint; preview: P } | null = null;
  const first = await probe(lo);
  if (!first) return null;
  if (first.verdict === 'ok') best = { fill: lo, preview: first.preview };
  else if (first.verdict !== 'belowWindow') return null;
  let searchLo = lo + 1n;
  let searchHi = hi - 1n;
  for (let probes = 0; searchLo <= searchHi && probes < maxProbes; probes++) {
    const mid = (searchLo + searchHi) / 2n;
    // eslint-disable-next-line no-await-in-loop
    const r = await probe(mid);
    if (!r || r.verdict === 'unread') break;
    if (r.verdict === 'tooBig') {
      searchHi = mid - 1n;
      continue;
    }
    if (r.verdict === 'ok') best = { fill: mid, preview: r.preview };
    searchLo = mid + 1n;
  }
  return best;
}

/** One slot as `LenderIntentViewFacet.getOwnerAssetSlots` returns it
 *  (`LenderIntentSummary`, #3811). */
export interface LenderIntentSummary {
  owner: Address;
  lendingAsset: Address;
  collateralAsset: Address;
  /** #3626 — which of the owner's intents on the pair (0-7). Every intent
   *  read and fill names it. */
  slot: number;
  maxExposure: bigint;
  minRateBps: bigint;
  maxInitLtvBps: number;
  maxDurationDays: number;
  minFillAmount: bigint;
  requiresKeeperAuth: boolean;
  livePrincipal: bigint;
  /** #3811 — what the slot could lend now: the lesser of its unused exposure
   *  and its owner's lending balance in the asset, which every slot of the
   *  owner on the asset shares (so after one fill the others' figure is
   *  stale until the next read; the preview is what decides). */
  couldFill: bigint;
  /** #3618 — the lend-until time (unix seconds; 0 = none). The feed already
   *  leaves out an intent whose window cannot take a one-day loan; a longer
   *  request past it is refused by the protocol preview (`PastLendUntil`). */
  lendUntil: bigint;
  /** #3619 — the intent also fills pro-rata requests. */
  acceptsProRata: boolean;
}

/** `IntentPreviewFacet.previewIntent` → `LibOfferMatch.IntentPreviewResult`. */
interface IntentPreview {
  ok: boolean;
  intentError: number;
  matchError: number;
  riskBlock: number;
  matchAmount: bigint;
  matchRateBps: bigint;
  reqCollateral: bigint;
  /** #3811 — the owner's lending balance in the asset. */
  lendingBalance: bigint;
  /** The name of the refusing step's own error: '' when the preview gave
   *  none, null when this build cannot name it. */
  refusal: string | null;
}

// ═══════════════════════════════════════════════════════════════════════
// #625 WI-2c part 2b — auto-lend ROLL pass
//
// After the fill pass, the keeper pages the on-chain registry of fully-repaid
// intent loans (`getRollableIntentLoans`, the WI-2c part-2a discovery surface)
// and AUTO-ROLLS each via `rollIntentLoan` — re-lending the proceeds straight
// back into the lender's intent capital with no claim/refund round-trip. Since
// #3934 (K3) anyone may run the roll and the re-commit for a slot whose owner
// leaves "lend again what comes back" on (`getRelendReturns`); there is no
// keeper delegation and no `keepersPaused` gate on this step. The pass reads
// that setting once per slot and leaves every loan of a slot with it off to
// its owner. A slot the roll still refuses (`RelendReturnsOff`: the setting
// changed, or the owner's account is locked or retired) is skipped for the
// rest of the run.
// ═══════════════════════════════════════════════════════════════════════

/** Pagination size for `getRollableIntentLoans`. */
const ROLL_SCAN_PAGE = 100n;

/** One row of `LenderIntentFacet.getRollableIntentLoans` (`RollableIntentLoan`). */
export interface RollableIntentLoan {
  loanId: bigint;
  owner: Address;
  lendingAsset: Address;
  collateralAsset: Address;
  /** #3626 — the slot the loan was filled from; the roll returns to it, and
   *  its "lend again what comes back" setting decides whether the keeper may
   *  run the step (#3934 K3). */
  slot: number;
  amount: bigint;
  /** #3629 — an OPEN loan with payments held for the lender position (a
   *  `recommitHeldToIntent` candidate); false for a fully repaid loan (a
   *  `rollIntentLoan` candidate). */
  open: boolean;
  /** #3629 — what is held for the lender position now. */
  held: bigint;
}

function bucketKey(o: OfferLite): string {
  return [
    o.lendingAsset.toLowerCase(),
    o.collateralAsset.toLowerCase(),
    o.assetType,
    o.collateralAssetType,
  ].join('|');
}

/**
 * The match core's term rule (`LibOfferMatch._durationsAgree`, #3615,
 * #4733), checked before a preview is spent on a pair: equal terms always
 * fit. A borrower term below the lender's fits when both offers use the same
 * interest mode and either that mode is pro-rata, or it is full-term and the
 * lender offer is marked "this term or shorter" ({@link
 * LIFECYCLE_FLEX_SHORTER_TERM}); the loan runs the borrower's term. The
 * preview stays the authority; this only keeps pairs it would refuse from
 * using the budget.
 */
export function termsFit(lender: OfferLite, borrower: OfferLite): boolean {
  const l = fillTerms(lender);
  const b = fillTerms(borrower);
  if (l === null || b === null) return false;
  // Some term each side could take is equal (a fixed-term offer's window is
  // its one term).
  if (l.lo <= b.hi && b.lo <= l.hi) return true;
  // Otherwise only a borrower term below the lender's can fit, with the same
  // interest mode on both sides: pro-rata, or full-term with the lender's
  // "this term or shorter" mark (#4733).
  if (!(b.lo < l.hi)) return false;
  if (lender.useFullTermInterest !== borrower.useFullTermInterest) return false;
  return !lender.useFullTermInterest || (lender.lifecycleFlex & LIFECYCLE_FLEX_SHORTER_TERM) !== 0;
}

/** #4734 — the terms a fill of `o` could take, as an inclusive window with its
 *  low end raised to the shortest term a fill may take; null when no fill can
 *  be taken (a due-by request with less than one whole day left,
 *  `DueByTooClose`). An offer read without a window, or with no due-by date,
 *  has its own term at both ends. Pure. */
export function fillTerms(o: Pick<OfferLite, 'durationDays' | 'termWindow'>): { lo: bigint; hi: bigint } | null {
  const w = o.termWindow ?? { lo: o.durationDays, hi: o.durationDays };
  if (o.termWindow === undefined) return w;
  if (w.hi < DUE_BY_MIN_TERM_DAYS) return null;
  return { lo: w.lo < DUE_BY_MIN_TERM_DAYS ? DUE_BY_MIN_TERM_DAYS : w.lo, hi: w.hi };
}

export function liftOffer(raw: Record<string, unknown>, nowSec: bigint = BigInt(Math.floor(Date.now() / 1000))): OfferLite {
  const durationDays = BigInt(raw['durationDays'] as bigint | number);
  // An offer read from a Diamond that predates #4734 carries no due-by date.
  const dueBy = BigInt((raw['dueBy'] as bigint | number | undefined) ?? 0);
  return {
    ...(dueBy === 0n ? {} : { dueBy, termWindow: termWindow({ durationDays, dueBy }, nowSec) }),
    id: BigInt(raw['id'] as bigint | number),
    creator: raw['creator'] as Address,
    offerType: Number(raw['offerType']),
    accepted: Boolean(raw['accepted']),
    assetType: Number(raw['assetType']),
    collateralAssetType: Number(raw['collateralAssetType']),
    lendingAsset: raw['lendingAsset'] as Address,
    collateralAsset: raw['collateralAsset'] as Address,
    durationDays,
    amount: BigInt(raw['amount'] as bigint | number),
    amountMax: BigInt(raw['amountMax'] as bigint | number),
    expiresAt: BigInt((raw['expiresAt'] as bigint | number | undefined) ?? 0),
    amountFilled: BigInt(raw['amountFilled'] as bigint | number),
    interestRateBpsMax: BigInt(raw['interestRateBpsMax'] as bigint | number),
    fillMode: Number(raw['fillMode']),
    useFullTermInterest: Boolean(raw['useFullTermInterest']),
    allowsPartialRepay: Boolean(raw['allowsPartialRepay']),
    createdAt: BigInt((raw['createdAt'] as bigint | number | undefined) ?? 0),
    termsSetAt: BigInt((raw['termsSetAt'] as bigint | number | undefined) ?? 0),
    // An offer read from a Diamond that predates #4475 carries no bound:
    // read it as none, so nothing is skipped on its account.
    minLiquidationLtvBps: Number((raw['minLiquidationLtvBps'] as number | undefined) ?? 0),
    maxLiqDiscountBps: Number((raw['maxLiqDiscountBps'] as number | undefined) ?? 10_000),
    lifecycleFlex: Number((raw['lifecycleFlex'] as number | undefined) ?? 0),
  };
}

/**
 * #4475 — true when a loan opened from borrower offer `o` now would take a
 * stamp outside the borrower's bound, so any match or fill of it would revert
 * `OpeningStampBelowBound`. The keeper drops such an offer before paying for a
 * preview. A lender's offer, an unread stamp or a collateral that is not
 * liquid is never dropped: the contract is the judge, and this only saves a
 * call that would fail.
 */
export function stampMissesBound(o: OfferLite, stamp: OpeningStamp | undefined): boolean {
  if (o.offerType !== OFFER_TYPE_BORROWER || !stamp || !stamp.liquid) return false;
  return stamp.line < o.minLiquidationLtvBps || stamp.discount > o.maxLiqDiscountBps;
}

/** `getOpeningStamp` and `checkLiquidity`, from the combined Diamond ABI so a
 *  later move of either host cannot leave the read unencodable. */
const OPENING_STAMP_ABI: Abi = (DIAMOND_ABI_VIEM as Abi).filter(
  (x) => x.type === 'function' && (x.name === 'getOpeningStamp' || x.name === 'checkLiquidity'),
);

/** `LibVaipakam.LiquidityStatus.Liquid`. */
const LIQUIDITY_LIQUID = 0;

/**
 * #4475 — the opening stamp of each ERC-20 collateral a borrower's offer in
 * `offers` names, keyed by lower-cased address. One read for the lot, under
 * the run's read deadline (`settledRead`): an asset whose read fails or is
 * still in flight at `deadlineMs` is left out, so its offers are not dropped
 * and the filter never spends the walk's time.
 */
export async function readOpeningStamps(
  ctx: KeeperContext,
  offers: readonly OfferLite[],
  deadlineMs: number,
): Promise<Map<string, OpeningStamp>> {
  const assets = [
    ...new Set(
      offers
        .filter((o) => o.offerType === OFFER_TYPE_BORROWER && o.collateralAssetType === 0)
        .map((o) => o.collateralAsset.toLowerCase()),
    ),
  ] as Address[];
  const out = new Map<string, OpeningStamp>();
  if (assets.length === 0) return out;
  let results: Awaited<ReturnType<typeof settledRead>>;
  try {
    results = await settledRead(
      ctx.client,
      assets.flatMap((asset) => [
        { address: ctx.diamond, abi: OPENING_STAMP_ABI, functionName: 'checkLiquidity' as const, args: [asset] as const },
        { address: ctx.diamond, abi: OPENING_STAMP_ABI, functionName: 'getOpeningStamp' as const, args: [asset] as const },
      ]),
      `matcher chain=${ctx.chainId} openingStamp`,
      deadlineMs, // an unread stamp drops nothing
    );
  } catch (err) {
    console.log(`[matcher] chain=${ctx.chainId} opening stamp read failed: ${summarizeFailure(err, 200)}`);
    return out;
  }
  assets.forEach((asset, i) => {
    const liq = results[2 * i];
    const stamp = results[2 * i + 1];
    if (liq?.status !== 'success' || stamp?.status !== 'success') return;
    const [line, discount] = stamp.result as readonly [number, number];
    out.set(asset, { liquid: Number(liq.result) === LIQUIDITY_LIQUID, line: Number(line), discount: Number(discount) });
  });
  return out;
}

/** The active offers, walked from an offer that moves each run, each page
 *  hydrated before the next is listed, and stopped before the next page once
 *  `stop()` holds (#2572 r8/r9, `runWindow.ts` rules 2 and 3). A slow book
 *  still yields hydrated offers to match, and later runs reach the rest.
 *  Listing every id before hydrating any left a run the cutoff stopped during
 *  listing with ids and nothing to match. `listed` counts the ids read, so a
 *  caller can tell an empty book from offers that all hydrated as taken. */
export async function listActiveOffers(
  ctx: KeeperContext,
  run: number,
  stop: () => boolean,
): Promise<{ offers: OfferLite[]; listed: number }> {
  let total: bigint;
  try {
    total = (await ctx.client.readContract({
      address: ctx.diamond,
      abi: MATCHER_ABI,
      functionName: 'getActiveOffersCount',
    })) as bigint;
  } catch (err) {
    console.error(
      `[matcher] chain=${ctx.chainId} getActiveOffersCount failed: ${summarizeFailure(err, 200)}`,
    );
    return { offers: [], listed: 0 };
  }
  if (total === 0n) return { offers: [], listed: 0 };

  const offers: OfferLite[] = [];
  let listed = 0;
  // An offer id is listed once per run (#2760). The active set is read page by
  // page while it can change underneath (a removal moves another id into the
  // freed slot), so a later page can repeat an id an earlier one returned.
  // Dropping repeats here is what lets the match pass visit each lender ×
  // borrower pair at most once without keeping a set of the pairs it tried.
  const seen = new Set<bigint>();
  for (const { cursor: offset, limit } of pagedWalk(total, SCAN_PAGE, run)) {
    if (stop()) break;
    let page: readonly bigint[];
    try {
      // eslint-disable-next-line no-await-in-loop
      page = (await ctx.client.readContract({
        address: ctx.diamond,
        abi: MATCHER_ABI,
        functionName: 'getActiveOffersPaginated',
        args: [offset, limit],
      })) as readonly bigint[];
    } catch (err) {
      console.error(
        `[matcher] chain=${ctx.chainId} getActiveOffersPaginated offset=${Number(offset)} failed: ${summarizeFailure(err, 200)}`,
      );
      break;
    }
    listed += page.length;
    const fresh = page.filter((id) => !seen.has(id));
    for (const id of fresh) seen.add(id);
    // The page is hydrated whole even if the cutoff passes meanwhile: it is a
    // bounded read, and stopping inside it would leave ids with nothing to
    // match, which is the stall this order exists to prevent.
    // eslint-disable-next-line no-await-in-loop
    offers.push(...(await hydrateOffers(ctx, fresh)));
  }
  return { offers, listed };
}

async function hydrateOffers(
  ctx: KeeperContext,
  ids: readonly bigint[],
): Promise<OfferLite[]> {
  // BATCHED (#1896). This was one `getOffer` per offer id — `Promise.all`
  // made them concurrent but each is still its own SUBREQUEST, and the ceiling
  // is 50 per invocation. The matcher was the largest remaining consumer in the
  // #1945 pass table after the watcher was batched in #1987; hydration is the
  // bulk of it. One `aggregate3` per chunk instead of one call per offer.
  //
  // Per-offer failure isolation is preserved by `allowFailure: true`: a
  // cancelled-mid-tick offer comes back as a `failure` entry and is skipped,
  // exactly as the per-id catch did.
  const out: OfferLite[] = [];
  for (let i = 0; i < ids.length; i += HYDRATE_CHUNK) {
    const chunk = ids.slice(i, i + HYDRATE_CHUNK);
    // eslint-disable-next-line no-await-in-loop
    const results = await batchedRead(
      ctx.client,
      chunk.map((id) => ({
        address: ctx.diamond,
        abi: MATCHER_ABI,
        functionName: 'getOffer' as const,
        args: [id] as const,
      })),
      `matcher chain=${ctx.chainId} getOffer ${i}/${ids.length}`,
    );
    for (const r of results) {
      if (r.status !== 'success') continue;
      const o = liftOffer(r.result as Record<string, unknown>);
      if (o && !o.accepted) out.push(o);
    }
  }
  return out;
}

/** A bucket's offers grouped by creator, in the order each creator first
 *  appears (#2760). The match walk pairs groups, never offers
 *  ({@link offerMatchUnits}), so a creator on both sides of a bucket is passed
 *  over in one step, and a creator's offer count buys it no share of the
 *  preview budget (#3242 part 2). Creators are compared lower-cased: `getOffer`
 *  returns checksummed addresses, and the raw bytes are what the contract
 *  compares. */
export function groupByCreator(list: readonly OfferLite[]): Map<string, OfferLite[]> {
  const groups = new Map<string, OfferLite[]>();
  for (const o of list) {
    const creator = o.creator.toLowerCase();
    let group = groups.get(creator);
    if (!group) {
      group = [];
      groups.set(creator, group);
    }
    group.push(o);
  }
  return groups;
}

/**
 * The offer match's units (#3242 part 2): one per bucket and pair of distinct
 * creators, holding that lender creator's offers against that borrower
 * creator's. {@link fairPairs} walks them round-robin, so each pair of
 * counterparties gets a preview before any gets a second. A creator is never
 * paired with itself (#235 / #2760: the contract refuses a self-trade), so that
 * costs nothing. Round 0 starts at a point in the whole space of (bucket,
 * lender creator, borrower creator) cells that moves with the run
 * ({@link pairSpaceFrom}, {@link walkStart}), so when the budget reaches only
 * part of round 0, a different part is first next run and every cell is first
 * in turn. Lazy: a unit is built only when the walk reaches it.
 */
export function* offerMatchUnits(
  lenders: ReadonlyMap<string, readonly OfferLite[]>,
  borrowers: ReadonlyMap<string, readonly OfferLite[]>,
  run: number,
): Generator<FairUnit<OfferLite, OfferLite>> {
  const grids: { lenders: OfferLite[][]; lenderCreators: string[]; borrowers: OfferLite[][]; borrowerCreators: string[] }[] = [];
  for (const [key, lenderList] of lenders) {
    const borrowerList = borrowers.get(key);
    if (!borrowerList || borrowerList.length === 0) continue;
    const lg = groupByCreator(lenderList);
    const bg = groupByCreator(borrowerList);
    grids.push({ lenders: [...lg.values()], lenderCreators: [...lg.keys()], borrowers: [...bg.values()], borrowerCreators: [...bg.keys()] });
  }
  const sizes = grids.map((g) => [g.lenders.length, g.borrowers.length] as const);
  const total = sizes.reduce((n, [r, c]) => n + r * c, 0);
  for (const [g, i, j] of pairSpaceFrom(sizes, walkStart(run, total))) {
    const grid = grids[g];
    if (grid.lenderCreators[i] === grid.borrowerCreators[j]) continue;
    yield { as: grid.lenders[i], bs: grid.borrowers[j] };
  }
}

/**
 * One lender's intents on one pair (#3626: up to eight slots), cheapest
 * floor first. The protocol fills from whichever slot the caller names and
 * never ranks a lender's slots; the keeper's policy is that a ladder fills
 * from its lowest rung up, so a borrower both rungs could serve takes the
 * lower-floor slot and the higher one stays for borrowers who pay more. Ties
 * go to the lower slot number. The groups keep the order the first slot of
 * each appears in `intents`.
 */
export function groupIntentLadders(
  intents: readonly LenderIntentSummary[],
): LenderIntentSummary[][] {
  const ladders = new Map<string, LenderIntentSummary[]>();
  for (const i of intents) {
    const key = `${i.owner.toLowerCase()}|${i.lendingAsset.toLowerCase()}|${i.collateralAsset.toLowerCase()}`;
    let rungs = ladders.get(key);
    if (!rungs) {
      rungs = [];
      ladders.set(key, rungs);
    }
    rungs.push(i);
  }
  const out = [...ladders.values()];
  for (const rungs of out) {
    rungs.sort((a, b) => (a.minRateBps === b.minRateBps ? a.slot - b.slot : a.minRateBps < b.minRateBps ? -1 : 1));
  }
  return out;
}

/**
 * The intent fill's units (#3242 part 2): one per lender ladder (#3626, see
 * {@link groupIntentLadders}) and borrower creator, holding that lender's
 * slots on the pair, lowest floor first, against that creator's borrower
 * offers. Walked by {@link fairPairs} like the offer match, so a wallet with
 * many borrower offers gets one candidate per ladder per round, the same as a
 * wallet with one, and a lender with several slots gets no more turns than a
 * lender with one. Round 0 starts at a point in the ladder × creator space
 * that moves with the run, like {@link offerMatchUnits}. Lazy.
 */
export function* intentFillUnits(
  intents: readonly LenderIntentSummary[],
  borrowers: readonly OfferLite[],
  run: number,
  remaining?: ReadonlyMap<string, bigint>,
): Generator<FairUnit<LenderIntentSummary, OfferLite>> {
  const now = BigInt(Math.floor(Date.now() / 1000));
  const ladders = groupIntentLadders(intents);
  const groups = [...groupByCreator(borrowers).values()];
  for (const [, i, j] of pairSpaceFrom([[ladders.length, groups.length]], walkStart(run, ladders.length * groups.length))) {
    const first = ladders[i][0];
    const rows = groups[j];
    // Keep the rotating wallet walk and cheapest slot first. Alternate with
    // original order so large requests still get turns. Never copy a large
    // creator book per ladder or spend extra RPCs ranking a pairing.
    if (run % 2 || rows.length < 2 || rows.length > 32) {
      yield { as: ladders[i], bs: rows };
      continue;
    }
    const balance = remaining?.get(ownerBalanceKey(first));
    const ranked = rows.map((b) => {
      const fill = borrowerFitsIntent(first, b) ? sizeIntentFill(first, b, balance) : null;
      const left = b.amountMax - b.amountFilled;
      // Finish an existing loan request first, then single-fill requests,
      // then useful partials. Within a fill class, serve the earliest
      // live cutoff in the next day first. Never jump another wallet.
      const rank = fill === null ? 4 : fill === left ? (b.amountFilled ? 0 : 1) : left - fill >= b.amount ? 2 : 3;
      const until = (b.expiresAt ?? 0n) - now;
      const urgency = rank < 4 && until > 0n && until <= 86400n ? Number(until) : Infinity;
      return { b, rank, urgency };
    });
    ranked.sort((a, b) => a.rank - b.rank || a.urgency - b.urgency);
    yield { as: ladders[i], bs: ranked.map(({ b }) => b) };
  }
}

export function partitionByBucket(offers: readonly OfferLite[]): {
  lenders: Map<string, OfferLite[]>;
  borrowers: Map<string, OfferLite[]>;
} {
  const lenders = new Map<string, OfferLite[]>();
  const borrowers = new Map<string, OfferLite[]>();
  for (const o of offers) {
    const target =
      o.offerType === OFFER_TYPE_LENDER
        ? lenders
        : o.offerType === OFFER_TYPE_BORROWER
          ? borrowers
          : null;
    if (!target) continue;
    const key = bucketKey(o);
    let bucket = target.get(key);
    if (!bucket) {
      bucket = [];
      target.set(key, bucket);
    }
    bucket.push(o);
  }
  return { lenders, borrowers };
}

/**
 * The `previewMatch` read for THIS keeper: the preview checks the service
 * capacity the route charges for the matcher and initiator it is NAMED (#2459
 * r2 made the matcher an explicit argument, r4 the initiator), so the keeper
 * names itself for both — it calls `matchOffers` from its own transaction.
 * Before, the preview keyed on `msg.sender`, and an `eth_call` with no `from`
 * read as the zero address, whose never-seen bucket always reads covered.
 */
export function previewMatchRequest(
  ctx: Pick<KeeperContext, 'diamond' | 'wallet'>,
  lenderId: bigint,
  borrowerId: bigint,
) {
  const self = ctx.wallet.account?.address ?? zeroAddress;
  return {
    address: ctx.diamond,
    abi: MATCHER_ABI,
    functionName: 'previewMatch' as const,
    args: [lenderId, borrowerId, self, self] as const,
  };
}

/**
 * The `previewIntent` read for a fill THIS keeper submits: `solver` is the
 * keeper, and — since it sends its own transaction — also the route's outer
 * initiator (#2459 r4: the preview names it rather than reading the view's
 * transaction, whose originator an `eth_call` leaves unset).
 */
export function previewIntentRequest(
  diamond: Address,
  solver: Address,
  intent: { owner: Address; lendingAsset: Address; collateralAsset: Address; slot: number },
  borrowerId: bigint,
  fillAmount: bigint,
) {
  return {
    address: diamond,
    abi: MATCHER_ABI,
    functionName: 'previewIntent' as const,
    args: [
      solver,
      solver,
      intent.owner,
      intent.lendingAsset,
      intent.collateralAsset,
      intent.slot,
      borrowerId,
      fillAmount,
    ] as const,
  };
}

/** A `previewMatch` result struct as the walks read it. */
export function toMatchPreview(raw: Record<string, unknown>): MatchPreview {
  return {
    errorCode: Number(raw['errorCode']),
    matchAmount: BigInt(raw['matchAmount'] as bigint | number),
    matchRateBps: BigInt(raw['matchRateBps'] as bigint | number),
    reqCollateral: BigInt(raw['reqCollateral'] as bigint | number),
    lenderRemainingPostMatch: BigInt(
      raw['lenderRemainingPostMatch'] as bigint | number,
    ),
  };
}

async function previewMatch(
  ctx: KeeperContext,
  lenderId: bigint,
  borrowerId: bigint,
): Promise<MatchPreview | null> {
  try {
    const raw = (await ctx.client.readContract(
      previewMatchRequest(ctx, lenderId, borrowerId) as never,
    )) as Record<string, unknown>;
    return toMatchPreview(raw);
  } catch {
    return null;
  }
}

/** {@link previewMatch} for several pairs in one request, read by `deadlineMs`;
 *  undefined where the request gave no answer ({@link PreviewAhead}). */
export async function previewMatches(
  ctx: Pick<KeeperContext, 'client' | 'diamond' | 'wallet' | 'chainId'>,
  pairs: readonly (readonly [{ id: bigint }, { id: bigint }])[],
  deadlineMs: number,
): Promise<(MatchPreview | undefined)[]> {
  const read = await settledRead(
    ctx.client,
    pairs.map(([L, B]) => previewMatchRequest(ctx, L.id, B.id)),
    `matcher chain=${ctx.chainId} previewMatch`,
    deadlineMs,
  );
  return read.map((r) => (r.status === 'success' ? toMatchPreview(r.result as Record<string, unknown>) : undefined));
}

/** The longest a match's receipt wait may run (#176). */
const MATCH_RECEIPT_TIMEOUT_MS = 30_000;

/** How long a receipt wait that must end by `deadlineMs` may run: the time
 *  left, capped at {@link MATCH_RECEIPT_TIMEOUT_MS}, and at least 1 ms (a
 *  zero timeout would mean none). A wait that times out leaves the match
 *  uncertain, which the walks already handle by backing off both offers
 *  (#3622 B2: a walk's submission must not outlive its share of the pass). */
export function matchReceiptTimeoutMs(deadlineMs: number, nowMs: number): number {
  return Math.max(1, Math.min(MATCH_RECEIPT_TIMEOUT_MS, deadlineMs - nowMs));
}

/** `p`, or `fallback` once `deadlineMs` passes, whichever comes first. The
 *  call itself is not cancelled; its answer is just no longer waited for. */
async function beforeDeadline<T>(p: Promise<T>, deadlineMs: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), Math.max(0, deadlineMs - Date.now()));
  });
  try {
    return await Promise.race([p, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function submitMatch(
  ctx: KeeperContext,
  lenderId: bigint,
  borrowerId: bigint,
  preview: MatchPreview,
  deadlineMs: number,
): Promise<MatchSendOutcome> {
  const account = ctx.wallet.account;
  if (!account) return 'unsent';
  let hash: Hex;
  try {
    hash = await sendChecked(ctx, {
      address: ctx.diamond,
      abi: MATCHER_ABI,
      functionName: 'matchOffers',
      args: [lenderId, borrowerId],
    });
  } catch (err) {
    const errStr = redactedError(err, { stack: false });
    // FunctionDisabled(3) — the partialFillEnabled master kill-switch.
    // Log once per chain per warm isolate; keep polling so a governance
    // flip is picked up without a restart.
    if (errStr.includes('FunctionDisabled') || errStr.includes('0x96624a75')) {
      if (!killSwitchLogged.get(ctx.chainId)) {
        console.log(
          `[matcher] chain=${ctx.chainId} disabled: partialFillEnabled master flag is off; retrying every tick`,
        );
        killSwitchLogged.set(ctx.chainId, true);
      }
    } else {
      reportSendError(
        `[matcher] chain=${ctx.chainId} matchOffers lender=${Number(lenderId)} borrower=${Number(borrowerId)}`,
        err,
        `broadcast failed: ${summarizeFailure(err)}`,
        console.log,
      );
    }
    return knownUnsent(err) ? 'unsent' : 'uncertain';
  }

  // Codex #176 round-1 P1 — wait for inclusion before returning success.
  // Without this, the matcher tick's inner loop continues immediately
  // and the next `previewMatch` reads `latest` state which doesn't
  // include the just-broadcast tx's effects. Subsequent (L,B) pairs
  // then evaluate against PRE-match lender capacity, queue up multiple
  // matches against the SAME unallocated balance, and most of them
  // revert when mined — burning keeper gas AND wasting
  // `MAX_SUBMITS_PER_TICK` slots that should go to valid pairs.
  //
  // Pattern mirrors `apps/keeper/src/dailyOracleSnapshot.ts:127` (the
  // existing sibling that waits for receipt before continuing). 30s
  // timeout per match, or less when the walk's deadline is nearer (#3622
  // B2, `matchReceiptTimeoutMs`) — bounded by chain block time × small constant.
  // Worst-case tick duration: `MAX_SUBMITS_PER_TICK × ~block_time`,
  // which is acceptable given the cron cadence (the next cron either
  // overlaps via the Workers concurrency lock or starts fresh state).
  try {
    const receipt = await ownReceipt(ctx.client, {
      hash,
      timeout: matchReceiptTimeoutMs(deadlineMs, Date.now()),
    });
    if (receipt.status !== 'success') {
      // On-chain revert — another keeper / a borrower cancel / a
      // governance flip raced us. Log it; caller breaks the inner
      // loop on anything but `landed` because the lender's state has moved beyond
      // what previewMatch predicted, and subsequent submits would
      // likely revert for the same reason.
      console.log(
        `[matcher] chain=${ctx.chainId} matchOffers lender=${Number(lenderId)} borrower=${Number(borrowerId)} reverted on-chain tx=${hash}`,
      );
      return 'uncertain';
    }
  } catch (err) {
    // Timeout (tx dropped from mempool or RPC slow) — assume in-flight
    // and back off this lender for the tick.
    console.log(
      `[matcher] chain=${ctx.chainId} matchOffers lender=${Number(lenderId)} borrower=${Number(borrowerId)} receipt wait failed tx=${hash}: ${summarizeFailure(err, 200)}`,
    );
    return 'uncertain';
  }

  console.log(
    `[matcher] chain=${ctx.chainId} matched lender=${Number(lenderId)} borrower=${Number(borrowerId)} tx=${hash} amount=${preview.matchAmount.toString()} rateBps=${Number(preview.matchRateBps)} lenderRemaining=${preview.lenderRemainingPostMatch.toString()}`,
  );
  return 'landed';
}

// ─── #625 WI-2c intent-fill helpers ────────────────────────────────────────

function liftIntent(raw: Record<string, unknown>): LenderIntentSummary {
  return {
    owner: raw['owner'] as Address,
    lendingAsset: raw['lendingAsset'] as Address,
    collateralAsset: raw['collateralAsset'] as Address,
    slot: Number(raw['slot']),
    maxExposure: BigInt(raw['maxExposure'] as bigint | number),
    minRateBps: BigInt(raw['minRateBps'] as bigint | number),
    maxInitLtvBps: Number(raw['maxInitLtvBps']),
    maxDurationDays: Number(raw['maxDurationDays']),
    minFillAmount: BigInt(raw['minFillAmount'] as bigint | number),
    requiresKeeperAuth: Boolean(raw['requiresKeeperAuth']),
    livePrincipal: BigInt(raw['livePrincipal'] as bigint | number),
    couldFill: BigInt(raw['couldFill'] as bigint | number),
    lendUntil: BigInt(raw['lendUntil'] as bigint | number),
    acceptsProRata: Boolean(raw['acceptsProRata']),
  };
}

export async function listActiveIntents(
  ctx: KeeperContext,
  window: RegistryReadWindow,
  run = 0,
): Promise<LenderIntentSummary[]> {
  // #3811 — the feed lists funded lending balances (owner, lending asset);
  // each one's active slots, with what each could lend now, are one more
  // read. A slot that could lend nothing now is left out.
  //
  // Every read here goes through the window's one deadline: the registry
  // pages and the slot reads alike are refused past it and abandoned if still
  // in flight at it (`settledRead`), so this listing can never spend the
  // time the previews and sends after it need. Each page of balances has its
  // slots read (in batched chunks, one request per chunk) before the next
  // page is listed, so a run the deadline stops keeps the candidates of every
  // page it reached; later runs reach the rest from their moving start.
  const out: LenderIntentSummary[] = [];
  let unread = 0;
  await walkRegistry(
    ctx,
    'getFundedBalances',
    INTENT_SCAN_PAGE,
    run,
    window,
    (r) => ({
      owner: r['owner'] as Address,
      lendingAsset: r['lendingAsset'] as Address,
    }),
    async (page) => {
      const slots = await settledChunkedRead(
        ctx.client,
        page,
        HYDRATE_CHUNK,
        (b) => ({
          address: ctx.diamond,
          abi: MATCHER_ABI,
          functionName: 'getOwnerAssetSlots' as const,
          args: [b.owner, b.lendingAsset] as const,
        }),
        `matcher chain=${ctx.chainId} getOwnerAssetSlots`,
        window.deadlineMs,
        run,
      );
      for (const r of slots.values()) {
        if (r.status !== 'success') {
          unread += 1;
          continue;
        }
        for (const raw of r.result as readonly Record<string, unknown>[]) {
          const i = liftIntent(raw);
          if (i.couldFill > 0n) out.push(i);
        }
      }
    },
  );
  if (unread > 0) {
    console.log(
      `[matcher] chain=${ctx.chainId} ${unread} lending balance(s) had their slots unread this run (read deadline or a failed read); later runs read them`,
    );
  }
  return out;
}

/** The read window a registry listing runs in: one deadline every read in it
 *  honours, and the pass's own budget check. */
export interface RegistryReadWindow {
  /** No read starts at or past this time, and a read still in flight at it
   *  is abandoned (`settledRead`). */
  readonly deadlineMs: number;
  /** The pass's budget, checked between pages. */
  readonly overBudget: () => boolean;
}

/** The window a registry listing that feeds previews and then sends reads
 *  in (#2572 r8, `runWindow.ts` rule 3): the run's read cutoff, or the pass's
 *  own end when that is sooner, less the reserve the preview stage after it
 *  needs ({@link priorStageCutoffMs}). One rule for both registry walks. */
export function registryReadWindow(
  ctx: KeeperContext,
  overBudget: () => boolean,
  passEndMs: number = Number.POSITIVE_INFINITY,
): RegistryReadWindow {
  return {
    deadlineMs: priorStageCutoffMs(Math.min(readCutoffMs(ctx.notAfterMs), passEndMs)),
    overBudget,
  };
}

/** Read a registry view that returns `[rows, total]` per page: a zero-length
 *  read for the size, then every page from a start that moves each run
 *  (#2572 r8/r9, `runWindow.ts` rule 2), until the window closes. From
 *  offset 0 every run, a registry the budget cut short left its tail
 *  unreached run after run, and a full first page read only for its size
 *  would do the same to everything after it. Each page is read through
 *  `settledRead`, so none starts past the window's deadline or holds the
 *  walk past it. `onPage`, when given, consumes each page before the next is
 *  read, so a walk the window stops still leaves the pages it read consumed. */
async function walkRegistry<T>(
  ctx: KeeperContext,
  functionName: 'getFundedBalances' | 'getRollableIntentLoans',
  pageSize: bigint,
  run: number,
  window: RegistryReadWindow,
  lift: (row: Record<string, unknown>) => T,
  onPage?: (page: T[]) => Promise<void>,
  onScan?: () => void,
): Promise<T[]> {
  const out: T[] = [];
  const closed = () => window.overBudget() || Date.now() >= window.deadlineMs;
  const read = async (offset: bigint, limit: bigint): Promise<bigint | null> => {
    // A zero limit returns no rows and the registry's size (MetricsFacet).
    const [r] = await settledRead(
      ctx.client,
      [{ address: ctx.diamond, abi: MATCHER_ABI, functionName, args: [offset, limit] }],
      `matcher chain=${ctx.chainId} ${functionName} offset=${Number(offset)}`,
      window.deadlineMs,
    );
    let page: T[];
    let size: bigint;
    try {
      if (r === undefined || r.status !== 'success') throw r?.error ?? new UnreadThisRun(`${functionName} offset=${Number(offset)}: no result returned`);
      const [rows, total] = r.result as readonly [readonly Record<string, unknown>[], bigint];
      page = rows.map(lift);
      size = total;
    } catch (err) {
      console.error(
        `[matcher] chain=${ctx.chainId} ${functionName} offset=${Number(offset)} failed: ${summarizeFailure(err, 200)}`,
      );
      return null;
    }
    if (size === 0n || limit > 0n) onScan?.();
    out.push(...page);
    if (onPage && page.length > 0) await onPage(page);
    return size;
  };
  if (closed()) return out;
  const total = await read(0n, 0n);
  if (total === null) return out;
  for (const { cursor, limit } of pagedWalk(total, pageSize, run)) {
    if (closed()) break;
    // eslint-disable-next-line no-await-in-loop
    if ((await read(cursor, limit)) === null) break;
  }
  return out;
}

/** A `previewIntent` result struct as the pass reads it. */
function toIntentPreview(raw: Record<string, unknown>): IntentPreview {
  return {
    ok: Boolean(raw['ok']),
    intentError: Number(raw['intentError']),
    matchError: Number(raw['matchError']),
    riskBlock: Number(raw['riskBlock']),
    matchAmount: BigInt(raw['matchAmount'] as bigint | number),
    matchRateBps: BigInt(raw['matchRateBps'] as bigint | number),
    reqCollateral: BigInt(raw['reqCollateral'] as bigint | number),
    lendingBalance: BigInt(raw['lendingBalance'] as bigint | number),
    refusal: refusalName((raw['refusal'] as Hex | undefined) ?? '0x'),
  };
}

async function previewIntent(
  ctx: KeeperContext,
  solver: Address,
  intent: LenderIntentSummary,
  borrowerId: bigint,
  fillAmount: bigint,
): Promise<IntentPreview | null> {
  try {
    const raw = (await ctx.client.readContract(
      previewIntentRequest(ctx.diamond, solver, intent, borrowerId, fillAmount) as never,
    )) as Record<string, unknown>;
    return toIntentPreview(raw);
  } catch {
    return null;
  }
}

async function submitIntentFill(
  ctx: KeeperContext,
  intent: LenderIntentSummary,
  borrowerId: bigint,
  fillAmount: bigint,
  preview: IntentPreview,
): Promise<{ creditSpent: boolean } | null> {
  const account = ctx.wallet.account;
  if (!account) return null;
  let hash: Hex;
  try {
    hash = await sendChecked(ctx, {
      address: ctx.diamond,
      abi: MATCHER_ABI,
      functionName: 'matchIntent',
      args: [
        intent.owner,
        intent.lendingAsset,
        intent.collateralAsset,
        intent.slot,
        borrowerId,
        fillAmount,
      ],
    });
  } catch (err) {
    const errStr = redactedError(err, { stack: false });
    // partialFillEnabled (3) or lenderIntentEnabled (4) master flag off.
    if (errStr.includes('FunctionDisabled')) {
      if (!killSwitchLogged.get(ctx.chainId)) {
        console.log(
          `[matcher] chain=${ctx.chainId} intent-fill disabled: a master flag (partialFill/lenderIntent) is off; retrying every tick`,
        );
        killSwitchLogged.set(ctx.chainId, true);
      }
    } else {
      reportSendError(
        `[matcher] chain=${ctx.chainId} matchIntent lender=${intent.owner} slot=${intent.slot} borrower=${Number(borrowerId)}`,
        err,
        `broadcast failed: ${summarizeFailure(err)}`,
        console.log,
      );
    }
    return null;
  }
  let creditSpent = false;
  try {
    const receipt = await ownReceipt(ctx.client, {
      hash,
      timeout: 30_000,
    });
    if (receipt.status !== 'success') {
      console.log(
        `[matcher] chain=${ctx.chainId} matchIntent lender=${intent.owner} slot=${intent.slot} borrower=${Number(borrowerId)} reverted on-chain tx=${hash}`,
      );
      return null;
    }
    creditSpent = receiptSpentPriorityCredit(receipt.logs ?? [], ctx.diamond);
  } catch (err) {
    console.log(
      `[matcher] chain=${ctx.chainId} matchIntent lender=${intent.owner} slot=${intent.slot} borrower=${Number(borrowerId)} receipt wait failed tx=${hash}: ${summarizeFailure(err, 200)}`,
    );
    return null;
  }
  console.log(
    `[matcher] chain=${ctx.chainId} intent-filled lender=${intent.owner} slot=${intent.slot} borrower=${Number(borrowerId)} tx=${hash} amount=${fillAmount.toString()} rateBps=${Number(preview.matchRateBps)}${creditSpent ? ' on a priority credit' : ''}`,
  );
  return { creditSpent };
}

/** Whether a mined fill's logs carry the Diamond's `IntentPriorityFill` — the
 *  record that a priority credit paid for the fill (#2564 r1). Pure. */
export function receiptSpentPriorityCredit(
  logs: readonly { address: string; data: Hex; topics: readonly Hex[] }[],
  diamond: Address,
): boolean {
  for (const log of logs) {
    if (log.address.toLowerCase() !== diamond.toLowerCase()) continue;
    try {
      const ev = decodeEventLog({ abi: MATCHER_ABI, data: log.data, topics: log.topics as [Hex, ...Hex[]] });
      if (ev.eventName === 'IntentPriorityFill') return true;
    } catch {
      // not an event this ABI names
    }
  }
  return false;
}

/** Chains whose Diamond carries no priority-routing getter yet, logged once. */
const priorityGetterMissingLogged = new Map<number, boolean>();

/** What the fill would do for `intent` right now, while this solver's capacity
 *  was last seen spent (#2564): `capacity` — the capacity covers it again (it
 *  refilled), so ordinary scanning resumes; `credit` — a priority credit
 *  unlocks it; `blocked` — neither, or unread. */
export type PriorityState = 'capacity' | 'credit' | 'blocked';

/**
 * The fill's own verdict for `intent` (#2564) — `getLenderIntentPriority(...)`'s
 * `capacityCovers` and `creditUnlocks`, the SAME predicate the fill and
 * `previewIntent` use (`LibPriorityRouting`). The keeper is a direct solver, so
 * the outer initiator is the solver itself. Fails CLOSED: a Diamond without the
 * getter (the perk not yet deployed there) or a failed read is `blocked`, so the
 * pass skips the intent instead of spending a preview on it.
 */
export async function priorityState(
  ctx: Pick<KeeperContext, 'client' | 'diamond' | 'chainId'>,
  intent: Pick<LenderIntentSummary, 'owner' | 'lendingAsset' | 'collateralAsset' | 'slot'>,
  solver: Address,
): Promise<PriorityState> {
  try {
    const r = (await ctx.client.readContract({
      address: ctx.diamond,
      abi: MATCHER_ABI,
      functionName: 'getLenderIntentPriority',
      args: [intent.owner, intent.lendingAsset, intent.collateralAsset, intent.slot, solver, solver],
    })) as readonly [boolean, bigint, boolean, boolean];
    if (r[2] === true) return 'capacity';
    return r[3] === true ? 'credit' : 'blocked';
  } catch (err) {
    const msg = redactedError(err, { stack: false });
    if (/FunctionDoesNotExist|0xa9ad62f8/.test(msg)) {
      if (!priorityGetterMissingLogged.get(ctx.chainId)) {
        console.log(`[matcher] chain=${ctx.chainId} priority routing is not deployed on this Diamond: no credit can unlock a fill while capacity is spent`);
        priorityGetterMissingLogged.set(ctx.chainId, true);
      }
    } else {
      console.log(`[matcher] chain=${ctx.chainId} priority read for intent ${intent.owner} unread, skipped this tick: ${summarizeFailure(err, 160)}`);
    }
    return 'blocked';
  }
}

/** The client-side pre-filter of a borrower for `intent` — the continuity,
 *  WI-3 and rate-overlap conditions `matchIntent` enforces. ONE rule, read by
 *  the borrower scan and by the post-capacity gate (#2564 r1), so an intent no
 *  borrower could fill never spends a priority read. Pure. */
export function borrowerFitsIntent(intent: LenderIntentSummary, b: OfferLite): boolean {
  const terms = fillTerms(b);
  return !(
    b.lendingAsset.toLowerCase() !== intent.lendingAsset.toLowerCase() ||
    b.collateralAsset.toLowerCase() !== intent.collateralAsset.toLowerCase() ||
    b.creator.toLowerCase() === intent.owner.toLowerCase() || // self-trade
    // #4734 — a due-by request's term is the days left now; the shortest
    // term a fill of it could take must be within the slot's longest, and
    // a request too close to its date fills no more.
    terms === null ||
    Number(terms.lo) > intent.maxDurationDays ||
    // The protocol's lifecycle rule (#3619, `LibIntentTerms.lifecycleVerdict`):
    // pro-rata interest only from an intent that opted in, and partial
    // repayment only on pro-rata interest.
    (!b.useFullTermInterest && !intent.acceptsProRata) ||
    (b.useFullTermInterest && b.allowsPartialRepay) ||
    intent.minRateBps > b.interestRateBpsMax // rate overlap
  );
}

/** Read the operational keeper pause (Codex #748 r3/r4). Fail-CLOSED: a failed
 *  read returns `true` so the pass skips rather than risk originating loans
 *  during an unconfirmed pause. Cheap enough to re-read immediately before each
 *  submit, since the flag can flip mid-scan (the r4 P1 race). */
async function keepersPaused(ctx: KeeperContext): Promise<boolean> {
  try {
    return (await ctx.client.readContract({
      address: ctx.diamond,
      abi: MATCHER_ABI,
      functionName: 'keepersPaused',
    })) as boolean;
  } catch {
    return true;
  }
}

function logKeepersPausedOnce(ctx: KeeperContext): void {
  if (!keepersPausedLogged.get(ctx.chainId)) {
    console.log(
      `[matcher] chain=${ctx.chainId} intent-fill skipped: keepersPaused (or its read failed); retrying every tick`,
    );
    keepersPausedLogged.set(ctx.chainId, true);
  }
}

/**
 * Size the fill for an (intent, borrower) pair from BOTH sides' bounds, or
 * null when no legal amount exists. Mirrors `matchIntent`'s reserve accounting:
 *   lo = max(intent dust floor, borrower min);
 *   hi = min(remaining exposure headroom, un-lent funded capital, what this
 *           run has left of the owner's lending balance, borrower remaining
 *           capacity).
 * A non-AON fill deploys the most capital the window allows (`hi`); an AON
 * borrower pins the fill to its full `amount` (admits exactly one fill).
 *
 * `balanceLeft` is the owner's lending balance in the asset less what this run
 * has already drawn from it ({@link ownerBalanceKey}); undefined until the run
 * draws from that owner. `couldFill` alone cannot say it: it was read before
 * the run, and every slot of the owner on the asset shares the one balance.
 */
export function sizeIntentFill(
  intent: LenderIntentSummary,
  b: OfferLite,
  balanceLeft?: bigint,
): bigint | null {
  const exposureHeadroom =
    intent.maxExposure > intent.livePrincipal
      ? intent.maxExposure - intent.livePrincipal
      : 0n;
  const borrowerRemaining =
    b.amountMax > b.amountFilled ? b.amountMax - b.amountFilled : 0n;
  const lo = intent.minFillAmount > b.amount ? intent.minFillAmount : b.amount;
  let hi =
    exposureHeadroom < intent.couldFill
      ? exposureHeadroom
      : intent.couldFill;
  if (balanceLeft !== undefined && balanceLeft < hi) hi = balanceLeft;
  if (borrowerRemaining < hi) hi = borrowerRemaining;
  if (hi === 0n || hi < lo) return null;
  if (b.fillMode === FILL_MODE_AON) {
    return b.amount >= lo && b.amount <= hi ? b.amount : null;
  }
  return hi;
}

/** The key one owner's lending balance in one asset is drawn under: every
 *  slot of the owner on that asset shares it. */
function ownerBalanceKey(intent: LenderIntentSummary): string {
  return `${intent.owner.toLowerCase()}|${intent.lendingAsset.toLowerCase()}`;
}

/**
 * Auto-lend intent-fill pass: for each funded, active lender intent, scan the
 * already-hydrated borrower book for a fillable counterparty, confirm with the
 * gas-free `previewIntent` view, and submit `matchIntent`. Bounded by the
 * per-tick caps + the shared per-chain wall-time budget.
 */
export async function runIntentFillPass(
  ctx: KeeperContext,
  borrowers: readonly OfferLite[],
  overBudget: () => boolean,
  // The chain run's sends, shared with the walks before and the roll pass
  // after ({@link SendBudget}).
  budget: SendBudget,
  previewsUsed: number,
  // Codex #748 r2/r3 — borrowers whose submit (matchOffers OR matchIntent) was
  // uncertain this tick. Shared with the matchOffers loop so a borrower left
  // in-flight by an offer-match timeout isn't double-filled by an intent.
  uncertainBorrowers: Set<string>,
  // #2564 — the offer-match pass already found this keeper's fill capacity
  // spent: the pass starts where a capacity refusal would have left it.
  capacitySpentAtStart = false,
  // #2572 r8 — this run's index ({@link runIndex}), which moves where the
  // intent registry walk starts.
  run = 0,
  // #3734 — the run's record of wallets not current on the Terms, shared with
  // the offer match: their commitments are passed over without a preview.
  notCurrent: TermsNotCurrent = new TermsNotCurrent(),
  // The end of this chain's pass (its wall-time budget), which bounds the
  // registry reads with the run's own read cutoff ({@link registryReadWindow}).
  passEndMs = Number.POSITIVE_INFINITY,
  // #4537 part D (A3d-2) — the basket slot fill step: the borrower basket
  // offers and their legs, walked against the basket slots this pass lists,
  // after the pair walk and under the same limits. Absent or unarmed, basket
  // slots are listed and passed over, as before.
  basketSlots?: BasketSlotStepInput,
): Promise<void> {
  // Codex #748 r1/r2 — don't even PAGE the intent registry unless there is
  // budget left to act on it: the wall-time budget, AND the inherited shared
  // preview/submit caps the matchOffers loop may already have drained. Either
  // way the pass can do no legal work, so the intent-feed RPCs
  // would be pure waste (and could themselves blow the 90s budget).
  if (
    overBudget() ||
    budget.left === 0 ||
    previewsUsed >= MAX_PREVIEW_CALLS_PER_TICK
  ) {
    return;
  }
  const solver = ctx.wallet.account?.address;
  if (!solver) return;

  // Codex #748 r3 — self-gate on the OPERATIONAL keeper pause. For OPEN
  // (non-keeper-gated) intents `previewIntent` returns ok even while
  // `keepersPaused` is set — `LibAuth` is consulted only for gated intents — so
  // without this the keeper would keep ORIGINATING auto-lend loans during a
  // pause. The design requires the off-chain bot to self-gate
  // (AutoLendIntentUnificationDesign.md). Fail CLOSED: a failed read skips the
  // pass this tick rather than risk filling during an (unconfirmed) pause. The
  // flag is re-read immediately before each submit too (Codex r4 P1 race).
  if (await keepersPaused(ctx)) {
    logKeepersPausedOnce(ctx);
    return;
  }

  const listed = await listActiveIntents(ctx, registryReadWindow(ctx, overBudget, passEndMs), run);
  // #4537 A3d-2 — a basket slot (collateral key zero) is filled only by
  // `matchBasketSlot`, never by `matchIntent`, so it leaves the pair walk.
  const intents = listed.filter((i) => !isBasketSlot(i));
  const basketSlotList = listed.filter(isBasketSlot);
  const basketStep =
    basketSlots !== undefined && basketSlots.armed && basketSlots.borrowers.length > 0 && basketSlotList.length > 0;
  if ((intents.length === 0 || borrowers.length === 0) && !basketStep) return;

  // Codex #748 r1 — CONTINUE the outer tick's RPC/gas budget rather than
  // resetting it: the intent pass shares `MAX_PREVIEW_CALLS_PER_TICK` /
  // the send budget with the matchOffers loop, so the two passes can't
  // together exceed the documented per-chain rails on a busy book.
  let previews = previewsUsed;
  let intentFills = 0;
  /** #2564 — this solver's capacity is spent. From then on an intent is worth
   *  scanning only when a priority credit unlocks it; the read costs one
   *  preview slot, so the per-tick rails bound it like any other preview. */
  let capacitySpent = capacitySpentAtStart;
  let creditFills = 0;
  // #3242 part 2 — round-robin across (intent, borrower creator) units
  // ({@link intentFillUnits}), so one wallet's many borrower offers cannot use
  // up the previews an intent's other borrowers, or later intents, are owed.
  // The intent order is ROTATED by the tick (#2564 r1): the per-tick rails reach
  // a prefix of the registry when it is large, and a fixed start would reach
  // the same prefix every tick — a credit-backed intent past it would never be
  // served. An intent is `dead` once the walk is done with it this run: after
  // any submit attempt, or a refusal that holds for every borrower of it.
  const deadIntents = new Set<LenderIntentSummary>();
  /** #2564 — each time the capacity is seen spent, every live intent needs a
   *  fresh priority read before it is scanned again: `spentEpoch` counts those
   *  times, and `readAt` says in which one an intent was last read. */
  let spentEpoch = capacitySpent ? 1 : 0;
  const readAt = new Map<LenderIntentSummary, number>();
  /** Each owner's lending balance per asset as this run has drawn it
   *  ({@link ownerBalanceKey}): the balance the latest preview read, less
   *  every fill sent since. Two slots of one owner then plan against one
   *  balance rather than each against the whole of it; the contract re-checks
   *  at fill time either way. */
  const balanceLeft = new Map<string, bigint>();
  const sizeFor = (i: LenderIntentSummary, o: OfferLite) =>
    sizeIntentFill(i, o, balanceLeft.get(ownerBalanceKey(i)));
  const passOver = (i: LenderIntentSummary, o: OfferLite) =>
    // Cheap client-side pre-filters (they cut previewIntent eth_calls): the
    // borrowers left in flight this run, a borrower the intent cannot serve,
    // and one with no fill the intent can size. All three cost no preview, so
    // they are passed over inside the walk rather than handed out.
    uncertainBorrowers.has(o.id.toString()) ||
    notCurrent.has(i.owner) ||
    notCurrent.has(o.creator) ||
    !borrowerFitsIntent(i, o) ||
    sizeFor(i, o) === null;
  // The pairs' previews, several to a request, each with the fill it was asked
  // for: a pair whose size has moved since is read again.
  const walk = new PreviewAhead<readonly [LenderIntentSummary, OfferLite], { fill: bigint; preview: IntentPreview }>(
    fairPairs(intentFillUnits(rotate(intents, Math.floor(Date.now() / 60_000)), borrowers, run, balanceLeft), {
      deadA: (i) => deadIntents.has(i),
      skip: passOver,
      stop: overBudget,
      maxLive: MAX_PREVIEW_CALLS_PER_TICK,
    }),
    ([i, o]) => !deadIntents.has(i) && !passOver(i, o),
    async (pairs) => {
      const fills = pairs.map(([i, o]) => sizeFor(i, o) ?? 0n);
      const read = await settledRead(
        ctx.client,
        pairs.map(([i, o], n) => previewIntentRequest(ctx.diamond, solver, i, o.id, fills[n])),
        `matcher chain=${ctx.chainId} previewIntent`,
        passEndMs,
      );
      return read.map((r, n) =>
        r.status === 'success' ? { fill: fills[n], preview: toIntentPreview(r.result as Record<string, unknown>) } : undefined,
      );
    },
  );
  for (let pair = walk.take(); pair !== undefined; pair = walk.take()) {
    const [intent, b] = pair;
    if (
      previews >= MAX_PREVIEW_CALLS_PER_TICK ||
      budget.left === 0 ||
      overBudget()
    ) {
      break;
    }
    if (capacitySpent && readAt.get(intent) !== spentEpoch) {
      // Only an intent some borrower could fill reaches here, and the read
      // leaves at least one preview for the fill it may unlock.
      if (previews + 1 >= MAX_PREVIEW_CALLS_PER_TICK) break;
      previews += 1;
      const state = await priorityState(ctx, intent, solver);
      if (state === 'blocked') {
        deadIntents.add(intent);
        continue;
      }
      readAt.set(intent, spentEpoch);
      // The capacity refilled since it was seen spent: ordinary scanning resumes.
      if (state === 'capacity') capacitySpent = false;
    }
    // `b.amountFilled` is kept fresh as same-tick fills land (below + in the
    // matchOffers loop), so `sizeIntentFill` sees live residual capacity and
    // doesn't oversize into a `previewIntent` rejection (Codex #748 r1).
    let fillAmount = sizeFor(intent, b);
    if (fillAmount === null) continue;

    // While the capacity is spent the walk goes on for single intents only.
    const read = capacitySpent ? undefined : await walk.preview(pair, MAX_PREVIEW_CALLS_PER_TICK - previews);
    previews += 1;
    let preview =
      read?.fill === fillAmount ? read.preview : await previewIntent(ctx, solver, intent, b.id, fillAmount);
    if (!preview) continue;
    // Codex #748 r4/r5/r6 — a non-AON oversized fill that fails ONLY on the
    // borrower's collateral (intent LTV stricter than the offer was sized
    // for) can often succeed smaller. `previewIntent` returns reqCollateral=0
    // on that very failure, so rather than reqCollateral-scaling, probe `lo`
    // first (guaranteeing a viable fill is found when one exists) then
    // binary-search upward for the LARGEST viable fill — a bounded handful of
    // probes — instead of re-attempting the too-large amount every tick (which
    // would never auto-fill that borrower for this intent).
    if (
      !preview.ok &&
      preview.matchError === MATCH_ERR_COLLATERAL_BELOW &&
      b.fillMode !== FILL_MODE_AON &&
      previews < MAX_PREVIEW_CALLS_PER_TICK
    ) {
      const lo =
        intent.minFillAmount > b.amount ? intent.minFillAmount : b.amount;
      const found = await searchIntentFill(lo, fillAmount, async (fill) => {
        if (previews >= MAX_PREVIEW_CALLS_PER_TICK) return null;
        previews += 1;
        const p = await previewIntent(ctx, solver, intent, b.id, fill);
        return { verdict: intentProbeVerdict(p), preview: p };
      });
      if (found && found.preview) {
        fillAmount = found.fill;
        preview = found.preview;
      }
      // else: no viable fill was found: `preview` stays the original CBR
      // failure and the handler below continues to the next borrower.
    }
    // `ok` already folds intentError == Ok && matchError == Ok && riskBlock == 0.
    if (!preview.ok) {
      const e = preview.intentError;
      const verdict = intentOpeningVerdict(preview);
      // #3864 — the network is closing: no intent opens a loan here.
      if (verdict === 'closing') return;
      // #3734 — a party is not current on the Terms. The intent's owner ends
      // the intent for the run; the borrower's creator is passed over by every
      // intent. A side that cannot be read skips only this pairing.
      if (verdict === 'terms') {
        const t = await termsSideOf(ctx.client, ctx.diamond, intent.owner, b.creator);
        if (t?.side === 'a') {
          notCurrent.note(intent.owner, t.block);
          deadIntents.add(intent);
        } else if (t?.side === 'b') {
          notCurrent.note(b.creator, t.block);
        }
        continue;
      }
      const scope = intentRefusalScope(e, preview.refusal);
      // GLOBAL terminal — same verdict for EVERY intent + borrower this tick,
      // so stop the whole pass; the master kill-switches additionally log
      // once (sharing the matchOffers latch) (Codex #748 r2/r3).
      if (scope === 'pass') {
        if (
          (e === INTENT_ERR_MATCHER_DISABLED ||
            e === INTENT_ERR_INTENT_DISABLED) &&
          !killSwitchLogged.get(ctx.chainId)
        ) {
          console.log(
            `[matcher] chain=${ctx.chainId} intent-fill disabled: a master flag (partialFill/lenderIntent) is off; retrying every tick`,
          );
          killSwitchLogged.set(ctx.chainId, true);
        }
        return;
      }
      // CAPACITY (#2564) — this solver's capacity is spent. It ends THIS
      // intent (no credit covers it: a credit-backed intent previews Ok), and
      // from here on only intents a priority credit unlocks are scanned. A
      // credit-backed intent refused here ran out of credits mid-pass; the
      // next one may still hold some.
      if (scope === 'capacity') {
        if (!capacitySpent) {
          console.log(
            `[matcher] chain=${ctx.chainId} intent-fill: this keeper's fill capacity is spent; continuing only with intents a priority credit unlocks`,
          );
          capacitySpent = true;
          spentEpoch += 1;
        }
        deadIntents.add(intent);
        continue;
      }
      // INTENT-level terminal — same verdict for every BORROWER of this intent
      // (auth, aggregator-pause, inactive, VPFI-lending, unresolvable
      // collateral, …), so abandon the intent rather than burning a preview
      // per borrower for an identical result (Codex #748 r1/r3).
      if (scope === 'intent') {
        deadIntents.add(intent);
        continue;
      }
      // Borrower-specific — try the next borrower.
      continue;
    }

    // Codex #748 r4 P1 — re-read the pause immediately before committing gas:
    // `keepersPaused` may have flipped during the scan/paging since the
    // pass-start gate, and `matchIntent` does NOT enforce the pause for OPEN
    // intents, so without this re-check the keeper could originate a loan
    // moments after operators paused for an incident. Fail-closed (terminal).
    if (await keepersPaused(ctx)) {
      logKeepersPausedOnce(ctx);
      return;
    }

    // Draw the fill from the owner's balance before sending, whatever the
    // outcome: a mined fill spent it, and an uncertain one may have. The
    // preview's balance does not yet show a fill still in flight, so the
    // lesser of it and what the run already holds is the one drawn from.
    const key = ownerBalanceKey(intent);
    const held = balanceLeft.get(key);
    const before =
      held !== undefined && held < preview.lendingBalance ? held : preview.lendingBalance;
    const drawn = preview.matchAmount > fillAmount ? preview.matchAmount : fillAmount;
    balanceLeft.set(key, before > drawn ? before - drawn : 0n);

    budget.charge();
    const outcome = await submitIntentFill(ctx, intent, b.id, fillAmount, preview);
    walk.forget();
    if (outcome !== null) {
      intentFills += 1;
      // Counted from the MINED record (#2564 r1): `IntentPriorityFill` is
      // what says a credit was spent, never the capacity state seen before.
      if (outcome.creditSpent) creditFills += 1;
      // Keep the in-memory borrower snapshot live for later intents that
      // target the same borrower (the single-fill slice consumes exactly
      // `matchAmount`).
      b.amountFilled += preview.matchAmount;
    } else {
      // Uncertain (broadcast fail / receipt timeout) — quarantine this
      // borrower for the rest of the tick so no other intent double-fills it
      // before the possibly-in-flight tx lands (Codex #748 r2).
      uncertainBorrowers.add(b.id.toString());
    }
    // Back off this intent after ANY submit attempt — a success moved its
    // exposure/capital, an uncertain result leaves the tx possibly in-flight;
    // either way, sizing more fills for it against the stale snapshot would
    // queue reverting txs (mirrors the matchOffers path — Codex #748 r1).
    deadIntents.add(intent);
  }
  if (intentFills > 0) {
    console.log(
      `[matcher] chain=${ctx.chainId} intent-fill pass: ${intentFills} fill(s) across ${intents.length} active intent(s)${creditFills > 0 ? `, ${creditFills} on a priority credit while capacity was spent` : ''}`,
    );
  }

  // #4537 A3d-2 — the basket slot fill step, after the pair walk and under the
  // same per-run limits, drawing on the same owner balances. A fill only a
  // priority credit would cover is not tried, so the step does not start once
  // the capacity is spent.
  if (
    basketStep &&
    basketSlots !== undefined &&
    !capacitySpent &&
    previews < MAX_PREVIEW_CALLS_PER_TICK &&
    budget.left > 0 &&
    !overBudget()
  ) {
    const passEnd = Math.min(passEndMs, ctx.notAfterMs);
    const slotLegs = await readBasketSlotLegs(ctx, basketSlotList, basketReadCutoffMs(Date.now(), ctx.notAfterMs, passEnd));
    const bs = await runBasketSlotWalk({
      units: intentFillUnits(rotate(basketSlotList, Math.floor(Date.now() / 60_000)), basketSlots.borrowers, run),
      slotLegs,
      offerLegs: basketSlots.legs,
      fits: borrowerFitsIntent,
      size: sizeFor,
      // The owner's balance as this run has drawn it; for an owner the pair
      // walk did not draw from, what the slot could fill stands in for it
      // (never more than the balance, so the run plans low, never high).
      draw: (i, amount) => {
        const key = ownerBalanceKey(i);
        const before = balanceLeft.get(key) ?? i.couldFill;
        balanceLeft.set(key, before > amount ? before - amount : 0n);
      },
      uncertainBorrowers,
      notCurrent,
      passEndMs: passEnd,
      previewsLeft: MAX_PREVIEW_CALLS_PER_TICK - previews,
      submitsLeft: budget.left,
      io: {
        preview: (i, B, deadlineMs) => beforeDeadline(previewBasketSlot(ctx, i, B.id), deadlineMs, null),
        keepersPaused: () => keepersPaused(ctx),
        submit: (i, B, amount, deadlineMs) => submitBasketSlotFill(ctx, i, B.id, amount, deadlineMs),
        termsSide: (i, B, deadlineMs) =>
          beforeDeadline(termsSideOf(ctx.client, ctx.diamond, i.owner, B.creator), deadlineMs, null),
      },
      log: (line) => console.log(`[matcher] chain=${ctx.chainId} ${line}`),
    });
    previews += bs.previews;
    budget.charge(bs.attempts);
    for (const b of bs.uncertainBorrowers) uncertainBorrowers.add(b);
    console.log(
      `[matcher] chain=${ctx.chainId} basket slot fill: ${basketSlotList.length} basket slot(s), ${basketSlots.borrowers.length} borrower basket offer(s), ${bs.previews} preview(s), ${bs.submits} fill(s) of ${bs.attempts} sent, ${bs.refused} refused in simulation`,
    );
  }
}

/** #4537 A3d-2 — what the intent pass needs for its basket slot fill step. */
export interface BasketSlotStepInput {
  /** `BASKET_SLOT_FILL_ENABLED`. */
  armed: boolean;
  /** The borrower basket offers of this run's book. */
  borrowers: readonly OfferLite[];
  /** Each basket offer's pledged assets. */
  legs: BasketLegs;
}

// ─── #625 WI-2c part 2b roll-pass helpers ───────────────────────────────────

function liftRollable(raw: Record<string, unknown>): RollableIntentLoan {
  return {
    loanId: BigInt(raw['loanId'] as bigint | number),
    owner: raw['owner'] as Address,
    lendingAsset: raw['lendingAsset'] as Address,
    collateralAsset: raw['collateralAsset'] as Address,
    slot: Number((raw['slot'] as bigint | number | undefined) ?? 0),
    amount: BigInt(raw['amount'] as bigint | number),
    open: Boolean(raw['open']),
    held: BigInt((raw['held'] as bigint | number | undefined) ?? 0),
  };
}

/** #3629 — which step a registry row asks for: the roll of a fully repaid
 *  loan, the re-commit of an open loan's held payments (only when that step
 *  is armed), or nothing. Pure; pinned by the tests. */
export function rollStepFor(loan: RollableIntentLoan, recommitArmed: boolean): 'roll' | 'recommit' | 'skip' {
  if (!loan.open) return 'roll';
  return recommitArmed && loan.held > 0n ? 'recommit' : 'skip';
}

/** Who owns a roll-pass loan, as far as routing its step goes: an ordinary
 *  wallet (the step goes to the Diamond under the owner's keeper delegation),
 *  an aggregator adapter whose keeper is this wallet (the step goes through the
 *  adapter's own forwarder), an adapter run by another keeper (left to it), or
 *  unread this run (left for the next run). */
export type RollOwnerKind = 'wallet' | 'adapter' | 'otherAdapter' | 'unread';

/** Where a roll-pass step is sent. */
export interface RollRoute {
  address: Address;
  abi: Abi;
  functionName: 'rollIntentLoan' | 'recommitHeldToIntent' | 'rollLoan' | 'recommitHeld';
}

/** Every error a roll-pass step can come back with, whichever way it is sent:
 *  the Diamond's, and the owner's vault refusing to renew the lending balance
 *  outside the terms its owner signed (`LibVaultLienRows`, which no exported
 *  ABI carries). The adapter passes both straight through, so its route needs
 *  them as much as the Diamond's. */
const ROLL_ERRORS: Abi = [
  ...(DIAMOND_ABI_VIEM as Abi).filter((x) => x.type === 'error'),
  ...parseAbi(['error StandingWidenRefused(bytes32 key, uint8 reason)']),
];
const ROLL_ABI: Abi = [...(LenderIntentFacetABI as Abi).filter((x) => x.type === 'function'), ...ROLL_ERRORS];

/** The ABI of an aggregator adapter's keeper forwarders. */
const ADAPTER_ABI: Abi = [...(AggregatorAdapterImplementationABI as Abi), ...ROLL_ERRORS];

/**
 * Where a roll-pass step goes, or null when this keeper does not send it.
 * An aggregator adapter cannot grant the Diamond's keeper delegation, so its
 * slot loans are rolled and re-committed through the adapter's own
 * `rollLoan` / `recommitHeld`, which only the adapter's keeper (or its
 * principal) may call. Pure; pinned by the tests.
 */
export function rollRouteFor(
  step: 'roll' | 'recommit',
  owner: RollOwnerKind,
  loanOwner: Address,
  diamond: Address,
): RollRoute | null {
  if (owner === 'wallet') {
    return {
      address: diamond,
      abi: ROLL_ABI,
      functionName: step === 'roll' ? 'rollIntentLoan' : 'recommitHeldToIntent',
    };
  }
  if (owner === 'adapter') {
    return {
      address: loanOwner,
      abi: ADAPTER_ABI,
      functionName: step === 'roll' ? 'rollLoan' : 'recommitHeld',
    };
  }
  return null;
}

/**
 * Classify each distinct loan owner ({@link RollOwnerKind}): one batch asks the
 * Diamond which owners are aggregator adapters, a second asks each adapter for
 * its keeper. An owner whose answer did not read is `unread`, so its loans
 * wait for the next run rather than being sent on a guess.
 */
export async function readRollOwnerKinds(
  ctx: KeeperContext,
  owners: readonly Address[],
  solver: Address,
): Promise<Map<string, RollOwnerKind>> {
  const out = new Map<string, RollOwnerKind>();
  const distinct = [...new Set(owners.map((o) => o.toLowerCase()))] as Address[];
  if (distinct.length === 0) return out;
  const isAdapter = await batchedRead(
    ctx.client,
    distinct.map((o) => ({
      address: ctx.diamond,
      abi: AggregatorAdapterFactoryFacetABI as Abi,
      functionName: 'isAggregatorAdapter',
      args: [o],
    })),
    `roll pass chain=${ctx.chainId} adapter owners`,
    undefined,
    'unread',
  );
  const adapters: Address[] = [];
  distinct.forEach((o, i) => {
    const r = isAdapter[i];
    if (r?.status !== 'success') out.set(o, 'unread');
    else if (r.result === true) adapters.push(o);
    else out.set(o, 'wallet');
  });
  if (adapters.length === 0) return out;
  const keepers = await batchedRead(
    ctx.client,
    adapters.map((a) => ({ address: a, abi: ADAPTER_ABI, functionName: 'keeper' })),
    `roll pass chain=${ctx.chainId} adapter keepers`,
    undefined,
    'unread',
  );
  adapters.forEach((a, i) => {
    const r = keepers[i];
    if (r?.status !== 'success') out.set(a, 'unread');
    else out.set(a, String(r.result).toLowerCase() === solver.toLowerCase() ? 'adapter' : 'otherAdapter');
  });
  return out;
}

/**
 * Collect ALL fully-repaid intent loans from the on-chain registry up front.
 * Paged into memory (not rolled mid-page) because a successful roll REMOVES the
 * loan from the registry — paginating while mutating would skip entries. Rolling
 * happens afterward by stable `loanId`. `total` is the FULL registry size; each
 * page yields only its Repaid subset, so we advance by the page span.
 */
async function listRollableLoans(
  ctx: KeeperContext,
  window: RegistryReadWindow,
  run = 0,
  onScan?: () => void,
): Promise<RollableIntentLoan[]> {
  return walkRegistry(ctx, 'getRollableIntentLoans', ROLL_SCAN_PAGE, run, window, liftRollable, undefined, onScan);
}

/** The `rollIntentLoan` refusals that say the loan settles through its
 *  owner's normal claim instead: nothing the keeper can change by trying
 *  again, so the loan is counted as left to its owner rather than reported as
 *  a failed estimate. */
const ROLL_LEFT_TO_CLAIM = new Set([
  'LenderIntentVpfiRollUnsupported', // #2914 — VPFI proceeds stay reserved until claimed
  'LenderIntentLoanNotRollable',
  'LenderIntentPositionTransferred',
  'LenderIntentNothingToRoll',
  'LenderIntentEnded', // #3618 — the intent's lend-until time leaves no room
]);

/** `StandingWidenRefused`'s reason for an amount that is not free in the vault.
 *  Every other reason is the owner's signed terms (none signed, past their end
 *  date, over their ceiling, interest not lent again) or their vault's state
 *  (locked, recovered, changed since they signed). This one is neither: the
 *  books disagree, so it is reported. */
const WIDEN_NOT_FREE = 9;

/** The roll pass's verdict on a failed `rollIntentLoan` /
 *  `recommitHeldToIntent` estimate. `relendOff` is the slot's refusal to be
 *  run by anyone but its owner (#3934 K3). Pure; pinned by the tests. */
export function rollEstimateRefusal(err: unknown): 'relendOff' | 'leftToClaim' | 'failed' {
  const name = revertErrorName(err);
  if (name === 'RelendReturnsOff') return 'relendOff';
  if (name === 'StandingWidenRefused') return Number(revertArgs(err)[1]) === WIDEN_NOT_FREE ? 'failed' : 'leftToClaim';
  return name !== null && ROLL_LEFT_TO_CLAIM.has(name) ? 'leftToClaim' : 'failed';
}

/** A roll-pass step's dry run: what it would set aside in the slot to lend
 *  again, and its whole fee; or why it would not run. */
export type RollQuote =
  | { kind: 'quoted'; setAside: bigint; feeWei: bigint }
  | { kind: 'refused'; refusal: ReturnType<typeof rollEstimateRefusal>; err: unknown };

/**
 * Run a roll-pass step without sending it, and price it. The contract reports
 * the amount it sets aside, and that is what the gas floor values: what comes
 * back can be more, because interest the owner does not lend again is left
 * free in their vault (#3379). Rebuilding that figure here from the claim and
 * the owner's settings would be a second copy of the contract's rule.
 */
export async function quoteRoll(
  client: PublicClient,
  chainId: number,
  route: RollRoute,
  loanId: bigint,
  account: Account,
): Promise<RollQuote> {
  const call = { address: route.address, abi: route.abi, functionName: route.functionName, args: [loanId], account };
  try {
    const { result } = await client.simulateContract(call);
    if (typeof result !== 'bigint') throw new Error(`${route.functionName} did not report the amount it sets aside`);
    return { kind: 'quoted', setAside: result, feeWei: await estimateTxFeeWei(client, chainId, call) };
  } catch (err) {
    return { kind: 'refused', refusal: rollEstimateRefusal(err), err };
  }
}

/** The key of the slot a registry row's loan returns to: one
 *  `getRelendReturns` read answers every loan of the slot. Pure. */
export function relendSlotKey(loan: RollableIntentLoan): string {
  return [
    loan.owner.toLowerCase(),
    loan.lendingAsset.toLowerCase(),
    loan.collateralAsset.toLowerCase(),
    loan.slot,
  ].join('|');
}

/** Whether the slot lends again what comes back, so anyone may run its roll
 *  and re-commit (`LenderIntentViewFacet.getRelendReturns`, #3934 K3). Null
 *  when it cannot be read; the slot's loans then wait for the next run. */
async function readRelendReturns(ctx: KeeperContext, loan: RollableIntentLoan): Promise<boolean | null> {
  try {
    const [enabled] = (await ctx.client.readContract({
      address: ctx.diamond,
      abi: MATCHER_ABI,
      functionName: 'getRelendReturns',
      args: [loan.owner, loan.lendingAsset, loan.collateralAsset, loan.slot],
    })) as readonly [boolean, boolean];
    return enabled;
  } catch (err) {
    console.log(
      `[matcher] chain=${ctx.chainId} roll pass: re-lend setting unread for loan=${Number(loan.loanId)}'s slot, left for the next run: ${summarizeFailure(err, 200)}`,
    );
    return null;
  }
}

/** The platform's VPFI token, lower-cased, or null when it does not read (the
 *  roll estimate then refuses VPFI loans one by one instead). */
async function readVpfiToken(ctx: KeeperContext): Promise<string | null> {
  try {
    const token = (await ctx.client.readContract({
      address: ctx.diamond,
      abi: DIAMOND_ABI_VIEM,
      functionName: 'getVPFIToken',
    })) as Address;
    return token.toLowerCase() === zeroAddress ? null : token.toLowerCase();
  } catch (err) {
    console.log(
      `[matcher] chain=${ctx.chainId} roll pass: VPFI token unread, VPFI loans are refused at their estimate instead: ${summarizeFailure(err, 200)}`,
    );
    return null;
  }
}

async function submitRoll(
  ctx: KeeperContext,
  loanId: bigint,
  route: RollRoute,
): Promise<{ ok: boolean; relendOff: boolean }> {
  const account = ctx.wallet.account;
  if (!account) return { ok: false, relendOff: false };
  const { functionName } = route;
  let hash: Hex;
  try {
    hash = await sendChecked(ctx, {
      address: route.address,
      abi: route.abi,
      functionName,
      args: [loanId],
    });
  } catch (err) {
    // RelendReturnsOff — the slot stopped lending again what comes back (or
    // its owner's account was locked or retired) since the setting was read;
    // every later loan of the SAME slot is refused alike, so the caller skips
    // them rather than re-probing each.
    const relendOff = revertErrorName(err) === 'RelendReturnsOff';
    if (!relendOff) {
      reportSendError(
        `[matcher] chain=${ctx.chainId} ${functionName} loan=${Number(loanId)}`,
        err,
        `broadcast failed: ${summarizeFailure(err)}`,
        console.log,
      );
    }
    return { ok: false, relendOff };
  }
  try {
    const receipt = await ownReceipt(ctx.client, {
      hash,
      timeout: 30_000,
    });
    if (receipt.status !== 'success') {
      console.log(
        `[matcher] chain=${ctx.chainId} ${functionName} loan=${Number(loanId)} reverted on-chain tx=${hash}`,
      );
      return { ok: false, relendOff: false };
    }
  } catch (err) {
    console.log(
      `[matcher] chain=${ctx.chainId} ${functionName} loan=${Number(loanId)} receipt wait failed tx=${hash}: ${summarizeFailure(err, 200)}`,
    );
    return { ok: false, relendOff: false };
  }
  console.log(
    `[matcher] chain=${ctx.chainId} ${functionName === 'rollIntentLoan' || functionName === 'rollLoan' ? 'intent-rolled' : 'held-recommitted'} loan=${Number(loanId)}${route.address === ctx.diamond ? '' : ` via adapter ${route.address}`} tx=${hash}`,
  );
  return { ok: true, relendOff: false };
}

/**
 * Auto-roll pass: page all fully-repaid intent loans + roll each via
 * `rollIntentLoan`. Shares the chain run's send budget + wall-time
 * budget with the match/fill passes. It runs a slot's loans only while that
 * slot lends again what comes back (`getRelendReturns`, read once per slot,
 * #3934 K3); it does not read `keepersPaused`, which no longer gates this open
 * step. A slot the roll refuses with `RelendReturnsOff` is skipped for the
 * rest of the run. A loan worth
 * less than {@link ROLL_MIN_VALUE_TO_GAS} times its gas is left for its owner
 * (#2760 item 3, rollGasFloor.ts).
 */
async function runIntentRollPass(
  ctx: KeeperContext,
  gasReady: Promise<GasPricingRefusal | null>,
  overBudget: () => boolean,
  budget: SendBudget,
  run = 0,
  recommitArmed = false,
  passEndMs = Number.POSITIVE_INFINITY,
  onScan?: () => void,
): Promise<void> {
  if (overBudget() || budget.left === 0) return;
  if (!ctx.wallet.account) return;

  const rollable = await listRollableLoans(ctx, registryReadWindow(ctx, overBudget, passEndMs), run, onScan);
  if (rollable.length === 0) return;
  // #2760 item 3, #4855 — a chain whose fee the keeper cannot value now gets
  // no rolls at all: say it once, by its named reason, and leave the loans to
  // their owners. The steps row carries the same reason. The check started
  // with the chain's tick, so the match pass never waited for it.
  const gasRefusal = await gasReady;
  if (gasRefusal) {
    console.log(
      `[matcher] chain=${ctx.chainId} roll pass: not rolling, ${gasRefusal.code}: ${gasRefusal.detail}; owners can roll or claim their loans themselves`,
    );
    return;
  }

  // #2914 — a VPFI loan never rolls (`LenderIntentVpfiRollUnsupported`): its
  // proceeds stay reserved until the position holder claims them. One read
  // leaves every such loan to its owner without an estimate each.
  const vpfiToken = await readVpfiToken(ctx);
  // An aggregator adapter's slot loans go through the adapter's own
  // forwarders, and only when this wallet is that adapter's keeper.
  const ownerKinds = await readRollOwnerKinds(
    ctx,
    rollable.map((l) => l.owner),
    ctx.wallet.account.address,
  );

  let rolled = 0;
  let declinedDust = 0;
  let leftToClaim = 0;
  let recommitted = 0;
  let otherKeeper = 0;
  let relendOff = 0;
  // Per slot: whether it lends again what comes back. A slot the roll refused
  // during the run is set to false too.
  const relendBySlot = new Map<string, boolean | null>();
  for (const loan of rollable) {
    if (budget.left === 0 || overBudget()) break;
    // #3629 — an open loan's held payments are re-committed only when that
    // step is armed; a repaid loan is rolled as before.
    const step = rollStepFor(loan, recommitArmed);
    if (step === 'skip') continue;
    const kind = ownerKinds.get(loan.owner.toLowerCase()) ?? 'unread';
    const route = rollRouteFor(step, kind, loan.owner, ctx.diamond);
    if (route === null) {
      // Another keeper's adapter, or an owner not read this run.
      if (kind === 'otherAdapter') otherKeeper += 1;
      continue;
    }
    const functionName = route.functionName;
    if (vpfiToken !== null && loan.lendingAsset.toLowerCase() === vpfiToken) {
      leftToClaim += 1;
      continue;
    }
    // #3934 (K3) — the slot's owner decides whether anyone else may run this
    // step. Off: the loan is left to its owner. An adapter's own forwarder
    // calls as the owner, which the setting does not bind, so only the
    // Diamond route reads it.
    const slotKey = relendSlotKey(loan);
    if (route.address === ctx.diamond) {
      let relend = relendBySlot.get(slotKey);
      if (relend === undefined) {
        relend = await readRelendReturns(ctx, loan);
        relendBySlot.set(slotKey, relend);
      }
      if (relend !== true) {
        if (relend === false) relendOff += 1;
        continue;
      }
    }
    // #2760 item 3 — the keeper pays this step's whole fee and earns nothing
    // back, so it runs only when the amount it lends again is worth that fee
    // (see rollGasFloor.ts). The dry run also catches a slot whose setting
    // changed since it was read: it reverts `RelendReturnsOff` before
    // anything is signed.
    const quote = await quoteRoll(ctx.client, ctx.chainId, route, loan.loanId, ctx.wallet.account);
    if (quote.kind === 'refused') {
      if (quote.refusal === 'relendOff') {
        relendBySlot.set(slotKey, false);
        relendOff += 1;
      } else if (quote.refusal === 'leftToClaim') {
        leftToClaim += 1;
      } else {
        console.log(
          `[matcher] chain=${ctx.chainId} ${functionName} loan=${Number(loan.loanId)} not run: dry run or fee estimate failed: ${summarizeFailure(quote.err, 200)}`,
        );
      }
      continue;
    }
    const verdict = await judgeRollValue(
      ctx.client,
      ctx.diamond,
      ctx.chainId,
      loan.lendingAsset,
      quote.setAside,
      quote.feeWei,
    );
    if (verdict.kind === 'gasUnpriced') {
      // The same for every loan on this chain this run: say it once and stop.
      console.log(
        `[matcher] chain=${ctx.chainId} roll pass: not rolling, ${verdict.reason}; owners can roll or claim their loans themselves`,
      );
      break;
    }
    if (verdict.kind === 'assetUnpriced') {
      console.log(
        `[matcher] chain=${ctx.chainId} ${functionName} loan=${Number(loan.loanId)} not run: ${verdict.reason}`,
      );
      continue;
    }
    if (verdict.kind === 'dust') {
      declinedDust += 1;
      continue;
    }
    budget.charge();
    const res = await submitRoll(ctx, loan.loanId, route);
    if (res.ok) {
      if (step === 'roll') rolled += 1;
      else recommitted += 1;
    } else if (res.relendOff) {
      relendBySlot.set(slotKey, false);
      relendOff += 1;
    }
  }
  if (rolled > 0 || recommitted > 0 || declinedDust > 0 || leftToClaim > 0 || otherKeeper > 0 || relendOff > 0) {
    console.log(
      `[matcher] chain=${ctx.chainId} roll pass: ${rolled} loan(s) rolled, ${recommitted} open loan(s) re-committed their held payments, ${declinedDust} worth less than ${ROLL_MIN_VALUE_TO_GAS}x their gas left for their owners, ${leftToClaim} that settle through their owner's claim or fall outside the terms the owner signed, ${otherKeeper} owned by an adapter another keeper runs, ${relendOff} whose slot does not lend again what comes back left for their owners (${rollable.length} candidate(s))`,
    );
  }
}

/** One chain's fresh-lane record, kept for the life of the process
 *  (#3622 B2). */
const freshLaneTrackers = new Map<number, FreshLaneTracker>();

function freshLaneTracker(chainId: number): FreshLaneTracker {
  let t = freshLaneTrackers.get(chainId);
  if (!t) {
    t = new FreshLaneTracker();
    freshLaneTrackers.set(chainId, t);
  }
  return t;
}

/** The chain's terms-age rule (`ConfigFacet.getMinTermsAgeSec`, #3443), or
 *  the protocol default when it cannot be read. The preview stays the
 *  authority: an offer the lane takes too early is answered `TermsTooFresh`
 *  and stays fresh for the next pass. */
async function readMinTermsAgeSec(ctx: KeeperContext): Promise<number> {
  try {
    const v = (await ctx.client.readContract({
      address: ctx.diamond,
      abi: ConfigFacetABI as Abi,
      functionName: 'getMinTermsAgeSec',
    })) as bigint | number;
    return Number(v);
  } catch {
    return DEFAULT_MIN_TERMS_AGE_SEC;
  }
}

/** What became of one single-pair match send. */
export type MatchSendOutcome =
  /** Mined, and it matched. */
  | 'landed'
  /** Sent, or possibly sent, without a landed match to show for it. */
  | 'uncertain'
  /** Known not to have reached the network. */
  | 'unsent';

/** The two chain calls the match walks make, passed in so the walks can be
 *  tested without a chain. */
export interface MatchWalkIO {
  /** The pair's preview, or null when it cannot be read by `deadlineMs`.
   *  With a bundle, `queued` holds the pairs queued and not yet sent, and the
   *  preview reads the book as it will be after they have run (#4540). */
  preview(
    L: OfferLite,
    B: OfferLite,
    deadlineMs: number,
    queued?: readonly MatchPair[],
  ): Promise<MatchPreview | null>;
  /** Several pairs' previews in one request, undefined where it gave no
   *  answer. Absent: every pair is read alone. */
  previewMany?(
    pairs: readonly (readonly [OfferLite, OfferLite])[],
    deadlineMs: number,
  ): Promise<readonly (MatchPreview | undefined)[]>;
  /** Submits the match; its receipt wait ends at `deadlineMs`. Not used with
   *  a bundle. */
  submit(L: OfferLite, B: OfferLite, p: MatchPreview, deadlineMs: number): Promise<MatchSendOutcome>;
  /** #4540 — when present, cleared pairs are queued and sent several to a
   *  transaction ({@link MatchBundleWalkIO}); `submit` is then not called. */
  bundle?: MatchBundleWalkIO;
  /** #3734 — after a `TermsNotAccepted` preview, which side's creator the
   *  rule refuses ({@link termsSideOf}); null when it cannot tell. Absent: the
   *  pair is skipped and nothing is remembered. */
  termsSide?(L: OfferLite, B: OfferLite, deadlineMs: number): Promise<TermsSide>;
}

/** The bundled send as the walks use it (#4540, `matchBundle.ts`). */
export interface MatchBundleWalkIO {
  /** Items per bundle; a full bundle is sent at once. */
  maxItems: number;
  /** Time kept in hand before the pass's end so the last bundle can be sent
   *  and waited on: no pair is queued later than that. */
  reserveMs: number;
  /** Whether `queued` with `next` appended stays inside the gas cap (true
   *  for an empty queue). */
  fits(queued: readonly MatchPair[], next: MatchPair, deadlineMs: number): Promise<boolean>;
  /** Sends the bundle; one outcome per pair, in order. Nothing is sent after
   *  `deadlineMs`, and the receipt wait ends there. */
  send(pairs: readonly MatchPair[], deadlineMs: number): Promise<BundleItemOutcome[]>;
}

export interface MatchWalkArgs {
  lenders: ReadonlyMap<string, readonly OfferLite[]>;
  borrowers: ReadonlyMap<string, readonly OfferLite[]>;
  run: number;
  /** The fresh lane's offer ids this pass ({@link FreshLaneTracker.select}). */
  fresh: ReadonlySet<string>;
  /** The lane's caps; the walk gets the pass's whole caps less what the lane
   *  spent. */
  lane: FreshLaneBudget;
  /** When the pass must end (the chain budget or the run's deadline). */
  passEndMs: number;
  /** When the lane must end ({@link freshLaneDeadline}). Every lane call,
   *  receipt waits included, is bounded by it, so the walk keeps its time. */
  laneEndMs: number;
  /** The clock (tests pass their own). */
  now?: () => number;
  /** Called for each fresh offer a lane preview answered (other than
   *  `TermsTooFresh`): its one entry is used. */
  onEntered: (o: OfferLite) => void;
  io: MatchWalkIO;
  log: (line: string) => void;
  /** #3734 — the run's record of wallets not current on the Terms, shared
   *  with the intent pass. A fresh one when absent. */
  notCurrent?: TermsNotCurrent;
  /** The chain run's sends, shared with every later stage. A fresh one when
   *  absent. */
  budget?: SendBudget;
}

export interface MatchWalkResult {
  previews: number;
  /** Matches that landed. What was SENT is the budget's count. */
  submits: number;
  lanePreviews: number;
  /** Lane matches that landed. */
  laneSubmits: number;
  /** Lane sends (queued ones included), landed or not; what the lane's quota
   *  counts. One known not to have gone out is not counted. */
  laneAttempts: number;
  /** #4540 — bundles sent; 0 without a bundle. */
  bundles: number;
  capacitySpent: boolean;
  /** Borrowers left in flight by an uncertain submit; the intent pass passes
   *  over them too. */
  uncertainBorrowers: Set<string>;
  /** #3734 — wallets a preview found not current on the Terms this run; every
   *  later pair of theirs is passed over, here and in the intent pass. */
  notCurrent: TermsNotCurrent;
}

/**
 * The offer match's two walks over one chain's book (#3622 B2): the fresh
 * lane, then the ordinary rotating walk (#3242 part 2), sharing one set of
 * counters so the pass's caps hold across both.
 *
 * The lane walks only the buckets holding a new or re-priced offer, in the
 * same creator-pair units, and only pairs with a fresh side, until it has
 * spent its share of the previews, submissions or wall time. The walk then
 * has the pass's whole caps less what the lane spent, so it never gets less
 * than (1 - share) of them, and it passes over any pair the lane already
 * previewed this pass.
 */
export async function runMatchWalks(args: MatchWalkArgs): Promise<MatchWalkResult> {
  const { lenders, borrowers, run, fresh, lane, io, log } = args;
  const now = args.now ?? Date.now;
  const bundle = io.bundle;
  // #4540 — with a bundle, no pair is queued (and no pair previewed) once
  // less than the reserve is left: the last bundle still needs its send and
  // its receipt wait before the pass ends.
  const queueEnd = bundle ? args.passEndMs - bundle.reserveMs : args.passEndMs;
  const stop = () => now() >= queueEnd;
  const laneEnd = Math.min(args.laneEndMs, queueEnd);
  const laneStop = () => now() >= laneEnd;
  let previews = 0;
  let submits = 0;
  // Sends, successful or not: a reverted or uncertain match still spends gas,
  // so both the lane's quota (#3622 B2) and the run's cap count these.
  const budget = args.budget ?? new SendBudget(MAX_SUBMITS_PER_TICK);
  const budgetAtStart = budget.used;
  let gateRefused = false; // every pair of the run would be refused alike
  let capacitySpent = false; // #1219 — set once a preview says this keeper's fill capacity is spent
  // Codex #748 r3 — borrowers left in-flight by an UNCERTAIN matchOffers submit
  // (broadcast fail / receipt timeout). Shared with the intent-fill pass so it
  // doesn't queue a `matchIntent` for the same borrower while the offer-match
  // tx may still mine.
  const uncertainBorrowers = new Set<string>();
  // #3734 — wallets the rule refuses this run, by creator.
  const notCurrent = args.notCurrent ?? new TermsNotCurrent();
  const refusedOnTerms = (L: OfferLite, B: OfferLite) => notCurrent.has(L.creator) || notCurrent.has(B.creator);
  // A lender is `dead` once the walks are done with it for this run: fully
  // filled, or backed off after an uncertain submit.
  const doneLenders = new Set<OfferLite>();
  // Pairs the lane previewed, so the walk does not preview them again.
  const tried = new Set<string>();
  const pairKey = (L: OfferLite, B: OfferLite) => `${L.id}:${B.id}`;
  // #4540 — pairs queued for the next bundle, and whether each came from the
  // lane (so the lane's landed count is known once the bundle settles).
  const queue: { L: OfferLite; B: OfferLite; p: MatchPreview; lane: boolean }[] = [];
  const queuedPairs = (): MatchPair[] => queue.map((q) => ({ lenderId: q.L.id, borrowerId: q.B.id }));
  let inLane = false;
  let laneLanded = 0;
  let bundles = 0;
  /** The running walk's pairs, read ahead several to a request. */
  let ahead: PreviewAhead<readonly [OfferLite, OfferLite], MatchPreview> | null = null;
  const readAhead = (
    pairs: Iterator<readonly [OfferLite, OfferLite]>,
    live: (L: OfferLite, B: OfferLite) => boolean,
    deadlineMs: number,
  ) => {
    const many = io.previewMany;
    ahead = new PreviewAhead(pairs, ([L, B]) => live(L, B), many ? (items) => many(items, Math.min(deadlineMs, queueEnd)) : undefined);
    return ahead;
  };

  /** Neither walk previews, queues or retries a pair with such a side: the
   *  lender is done for the run, or the borrower is in flight. */
  const passedOver = (L: OfferLite, B: OfferLite) => doneLenders.has(L) || uncertainBorrowers.has(B.id.toString());

  /** Sends the queued bundle and books each item's outcome. A landed item
   *  counts as a match; a moved or unsent one backs the lender off for the run
   *  (an unsent one also gives its send back to the budget); an
   *  uncertain one backs the lender off and holds the borrower in flight, as a
   *  single uncertain match does. Each settled item's previewed amount is
   *  taken back, and a borrower with a landed item then holds what the chain
   *  says it filled, which can differ from the preview's amount when an
   *  earlier item failed. The receipt wait ends at `deadlineMs`: the lane's
   *  end inside the lane, the pass's end after it. */
  const flush = async (deadlineMs: number): Promise<void> => {
    if (!bundle || queue.length === 0) return;
    const items = queue.splice(0, queue.length);
    bundles += 1;
    ahead?.forget();
    const outcomes = await bundle.send(
      items.map((q) => ({ lenderId: q.L.id, borrowerId: q.B.id })),
      deadlineMs,
    );
    const chainFilled = new Map<OfferLite, bigint>();
    items.forEach((q, i) => {
      const o = outcomes[i] ?? 'uncertain';
      if (o === 'uncertain') {
        doneLenders.add(q.L);
        uncertainBorrowers.add(q.B.id.toString());
        return;
      }
      q.B.amountFilled -= q.p.matchAmount;
      if (o === 'unsent') budget.release();
      if (o === 'moved' || o === 'unsent') {
        doneLenders.add(q.L);
        return;
      }
      submits += 1;
      if (q.lane) laneLanded += 1;
      if (o.lenderRemaining === 0n) doneLenders.add(q.L);
      const filled = o.borrowerClosed ? q.B.amountMax : o.borrowerFilled;
      const was = chainFilled.get(q.B);
      if (was === undefined || filled > was) chainFilled.set(q.B, filled);
    });
    for (const [B, filled] of chainFilled) B.amountFilled = filled;
  };

  /** Previews one pair and submits it when the preview clears it. Returns
   *  the preview's code (null when it could not be read, or when the pair was
   *  put aside) and whether the pass must stop. `maxPreviews` is the walk's
   *  own cap on `previews`, which a second preview of the pair respects. */
  const tryPair = async (
    pair: readonly [OfferLite, OfferLite],
    deadlineMs: number,
    maxPreviews: number,
  ): Promise<{ code: number | null; stop: boolean }> => {
    const [L, B] = pair;
    // What was read ahead describes the book without the queued pairs, so it
    // serves only while nothing is queued.
    const read = queue.length === 0 ? await ahead?.preview(pair, maxPreviews - previews) : undefined;
    previews += 1;
    tried.add(pairKey(L, B));
    const p =
      read ??
      (bundle
        ? await io.preview(L, B, Math.min(deadlineMs, queueEnd), queuedPairs())
        : await io.preview(L, B, deadlineMs));
    if (p && p.errorCode === MATCH_ERR_CAPACITY_EXHAUSTED) {
      log("match pass: this keeper's fill capacity is spent; waiting for it to refill");
      capacitySpent = true;
      return { code: p.errorCode, stop: true };
    }
    if (p && isEntryGateRefusal(p.errorCode)) {
      log(`match pass: stopped for this run, entry gate refused (code ${p.errorCode})`);
      gateRefused = true;
      return { code: p.errorCode, stop: true };
    }
    if (p && p.errorCode === MATCH_ERR_TERMS_NOT_ACCEPTED && io.termsSide) {
      // #3734 — one side is not current on the Terms. Every other pair of that
      // wallet would answer the same until it accepts, so it is remembered and
      // passed over for the rest of the run; the run's summary names it.
      const t = await io.termsSide(L, B, deadlineMs);
      if (t !== null) {
        notCurrent.note(t.side === 'a' ? L.creator : B.creator, t.block);
        if (t.side === 'a') doneLenders.add(L);
      }
      return { code: p.errorCode, stop: false };
    }
    if (!p || p.errorCode !== MATCH_ERR_OK) {
      // Defence-in-depth: the units never pair a creator with itself (#235 /
      // #2760: the contract reverts `SelfTradeForbidden(party)` and
      // `previewMatch` returns `MatchError.SelfTrade`), but log here anyway in
      // case `getOffer` ever races against an in-flight ownership transfer or
      // the OfferLite struct loses the `creator` field in a future refactor.
      // Other typed errors are too noisy to log per-pair on a busy book; the
      // observability story for those lives in the per-tick submits /
      // previewCalls metric.
      if (p && p.errorCode === MATCH_ERR_SELF_TRADE) {
        log(`self-trade pair slipped pre-filter — L=${L.id} B=${B.id} creator=${L.creator}`);
      }
      return { code: p ? p.errorCode : null, stop: false };
    }

    // Out of time after the preview: nothing is sent, so nothing is uncertain.
    if (now() >= deadlineMs) return { code: p.errorCode, stop: true };
    if (bundle) {
      const next = { lenderId: L.id, borrowerId: B.id };
      const fitsBy = Math.min(deadlineMs, queueEnd);
      const fits = queue.length === 0 || (await bundle.fits(queuedPairs(), next, fitsBy));
      // Out of time for this walk, whatever the check said: nothing more is
      // queued, and the queue is kept for the flush the pass has time for.
      if (now() >= fitsBy) {
        tried.delete(pairKey(L, B));
        return { code: null, stop: true };
      }
      if (!fits) {
        // Past the gas cap with this pair: the queued bundle goes first, and
        // the pair is previewed again on its own (its preview assumed the
        // queued items had run), unless that bundle's outcome has put one of
        // its sides out of the run or the walk's previews are spent.
        await flush(deadlineMs);
        if (passedOver(L, B) || previews >= maxPreviews) {
          tried.delete(pairKey(L, B));
          return { code: null, stop: false };
        }
        return tryPair(pair, deadlineMs, maxPreviews);
      }
      budget.charge();
      queue.push({ L, B, p, lane: inLane });
      // The walk's own snapshot moves as if the item lands, matching what the
      // next preview reads; `flush` undoes it for an item that does not.
      B.amountFilled += p.matchAmount;
      if (p.lenderRemainingPostMatch === 0n) doneLenders.add(L);
      if (queue.length >= bundle.maxItems) await flush(deadlineMs);
      return { code: p.errorCode, stop: false };
    }
    budget.charge();
    const sent = await io.submit(L, B, p, deadlineMs);
    ahead?.forget();
    if (sent === 'landed') {
      submits += 1;
      if (inLane) laneLanded += 1;
      // Keep B's in-memory snapshot live so the later #625 intent-fill pass
      // sizes against B's true residual capacity, not its tick-start value
      // (Codex #748 r1).
      B.amountFilled += p.matchAmount;
      // Issue #172 / #102 — borrower offers are not single-fill: the same
      // lender may fan out across more borrowers this run, and the same
      // borrower may still have room another lender could fill. The next
      // `previewMatch` reads the updated on-chain state and returns the right
      // overlap (or `AmountNoOverlap` / dust-close). The lender is done only
      // when the preview reports it FULLY filled.
      if (p.lenderRemainingPostMatch === 0n) doneLenders.add(L);
      return { code: p.errorCode, stop: false };
    }
    if (sent === 'unsent') budget.release();
    // Codex #176 round-2 P1 — the match did not land. The three causes
    // (broadcast failure, on-chain revert, receipt timeout) all leave L's state
    // uncertain: the tx may still be in flight, or another keeper / a borrower
    // cancel raced us. Back off this lender for the run, so no duplicate match
    // is queued against stale state.
    //
    // #748 r3 — also mark B uncertain, so neither another lender here nor the
    // intent-fill pass fills the same borrower while this tx may still mine.
    doneLenders.add(L);
    uncertainBorrowers.add(B.id.toString());
    return { code: p.errorCode, stop: false };
  };

  // 1. The fresh lane.
  inLane = true;
  if (fresh.size > 0 && lane.previews > 0 && lane.submits > 0) {
    const isFresh = (o: OfferLite) => fresh.has(o.id.toString());
    const fb = freshBuckets(lenders, borrowers, fresh);
    const skip = (l: OfferLite, b: OfferLite) =>
      (!isFresh(l) && !isFresh(b)) || passedOver(l, b) || !termsFit(l, b) || refusedOnTerms(l, b);
    const walk = readAhead(
      fairPairs(offerMatchUnits(fb.lenders, fb.borrowers, run), {
        deadA: (l) => doneLenders.has(l),
        skip,
        stop: laneStop,
        maxLive: lane.previews,
      }),
      (l, b) => !skip(l, b),
      laneEnd,
    );
    for (let pair = walk.take(); pair !== undefined; pair = walk.take()) {
      const [L, B] = pair;
      if (previews >= lane.previews || budget.used - budgetAtStart >= lane.submits || budget.left === 0) break;
      if (laneStop()) break;
      const r = await tryPair(pair, laneEnd, lane.previews);
      if (r.code !== null && r.code !== MATCH_ERR_TERMS_TOO_FRESH && !gateRefused) {
        if (isFresh(L)) args.onEntered(L);
        if (isFresh(B)) args.onEntered(B);
      }
      if (r.stop) break;
    }
  }
  inLane = false;
  const lanePreviews = previews;
  const laneAttempts = budget.used - budgetAtStart;

  // 2. The ordinary walk. #3242 part 2 — the pairs are walked round-robin
  // across pairs of CREATORS ({@link offerMatchUnits}), so one wallet's many
  // offers cannot use up the preview budget before anyone else's are looked
  // at. A borrower left in flight is passed over by every lender.
  if (!capacitySpent && !gateRefused) {
    const skip = (l: OfferLite, b: OfferLite) =>
      passedOver(l, b) || !termsFit(l, b) || tried.has(pairKey(l, b)) || refusedOnTerms(l, b);
    const walk = readAhead(
      fairPairs(offerMatchUnits(lenders, borrowers, run), {
        deadA: (l) => doneLenders.has(l),
        skip,
        stop,
        maxLive: MAX_PREVIEW_CALLS_PER_TICK,
      }),
      (l, b) => !skip(l, b),
      args.passEndMs,
    );
    for (let pair = walk.take(); pair !== undefined; pair = walk.take()) {
      if (previews >= MAX_PREVIEW_CALLS_PER_TICK) break;
      // The queue holds slots its bundle may give back: settle it before
      // deciding that the run has no send left.
      if (budget.left === 0) await flush(args.passEndMs);
      if (budget.left === 0) break;
      if (stop()) break;
      const r = await tryPair(pair, args.passEndMs, MAX_PREVIEW_CALLS_PER_TICK);
      if (r.stop) break;
    }
  }

  // #4540 — whatever is still queued is sent before the walks hand over, so
  // the intent pass sees each borrower's true state.
  await flush(args.passEndMs);

  return {
    previews,
    submits,
    lanePreviews,
    laneSubmits: laneLanded,
    laneAttempts,
    bundles,
    capacitySpent,
    uncertainBorrowers,
    notCurrent,
  };
}

/** The walks' chain calls for one chain: one `matchOffers` transaction per
 *  cleared pair, or with `bundleCfg` the bundled send (#4540). */
function matchWalkChainIO(ctx: KeeperContext, bundleCfg: MatchBundleConfig | null): MatchWalkIO {
  const chain = bundleCfg ? matchBundleChainIO(ctx, bundleCfg) : null;
  return {
    preview: (L, B, deadlineMs, queued) =>
      beforeDeadline(
        chain && queued && queued.length > 0
          ? chain
              .previewAfter(queued, { lenderId: L.id, borrowerId: B.id })
              .then((raw) => (raw ? toMatchPreview(raw) : null))
          : previewMatch(ctx, L.id, B.id),
        deadlineMs,
        null,
      ),
    previewMany: (pairs, deadlineMs) => previewMatches(ctx, pairs, deadlineMs),
    submit: (L, B, p, deadlineMs) => submitMatch(ctx, L.id, B.id, p, deadlineMs),
    termsSide: (L, B, deadlineMs) => beforeDeadline(termsSideOf(ctx.client, ctx.diamond, L.creator, B.creator), deadlineMs, null),
    bundle:
      chain && bundleCfg
        ? {
            maxItems: bundleCfg.maxItems,
            reserveMs: MATCH_BUNDLE_RESERVE_MS,
            // Not known by the deadline is not known to fit.
            fits: (queued, next, deadlineMs) => beforeDeadline(chain.fits(queued, next), deadlineMs, false),
            send: (pairs, deadlineMs) => chain.send(pairs, deadlineMs),
          }
        : undefined,
  };
}

/** One pass over a chain's order book. */
async function runOfferMatcherTickForChain(
  ctx: KeeperContext,
  gasReady: Promise<GasPricingRefusal | null>,
  run: number,
  share: number,
  recommitArmed = false,
  basketArmed = false,
  basketSlotArmed = false,
  bundleCfg: MatchBundleConfig | null = null,
  onScan?: () => void,
): Promise<void> {
  // Codex #176 round-2 P2 — bound the chain's wall-time so a congested
  // chain can't starve later chains in the same cron tick. Each call
  // site checks `overBudget()` before doing more work.
  //
  // #2572 — the run's own deadline binds too: past it the send queue refuses
  // every match, fill and roll before broadcast, so the pass stops looking for
  // more and leaves the book to the next run.
  const tickStart = Date.now();
  const chainEnd = tickStart + PER_CHAIN_WALL_TIME_BUDGET_MS;
  const overBudget = () =>
    Date.now() - tickStart > PER_CHAIN_WALL_TIME_BUDGET_MS || Date.now() >= ctx.notAfterMs;

  const passEnd = Math.min(chainEnd, ctx.notAfterMs);
  // One count of sends for the whole run of this chain, every stage included.
  const budget = new SendBudget(MAX_SUBMITS_PER_TICK);

  // Every read of the book ahead of the walk stops at this one cutoff, and the
  // pass matches what they reached (#2572 r8/r9, `runWindow.ts` rules 2 and
  // 3). It is measured from where the walk stops taking new pairs, which with
  // the bundled send is earlier than the pass's end (#4540).
  const walkIO = matchWalkChainIO(ctx, bundleCfg);
  const bookReadCutoff = walkReadCutoffMs(passEnd, walkIO.bundle?.reserveMs ?? 0);
  // Listing feeds two later reads (the opening stamps and which offers are
  // baskets), so it leaves them their time (`priorStageCutoffMs`).
  const listingCutoff = priorStageCutoffMs(bookReadCutoff);
  const { offers, listed } = await listActiveOffers(ctx, run, () => Date.now() >= listingCutoff);
  if (listed === 0) {
    // No open offers to match/fill, but there may still be fully-repaid intent
    // loans to AUTO-ROLL (independent of the offer book) — #625 WI-2c part 2b.
    if (!overBudget()) await runIntentRollPass(ctx, gasReady, overBudget, budget, run, recommitArmed, chainEnd, onScan);
    return;
  }
  // #4475 — a borrower's offer whose bound the collateral's stamp would miss
  // now cannot be matched or filled; leave it out of this pass's walks.
  // #4537 part D — basket offers (a zero single collateral that reads as a
  // basket) leave the ordinary walk, whose single match refuses them, and
  // are walked by the basket step when it is armed. An offer whose kind was
  // not read is walked by neither step this run, and the count is logged.
  // The two reads need nothing from each other, so they run side by side.
  const [stamps, basketRead] = await Promise.all([
    readOpeningStamps(ctx, offers, bookReadCutoff),
    readBasketLegs(ctx, offers, basketKindCutoffMs(Date.now(), bookReadCutoff)),
  ]);
  const { legs: basketLegs, unread: kindUnread } = basketRead;
  if (kindUnread.size > 0) {
    console.log(
      `[matcher] chain=${ctx.chainId} ${kindUnread.size} offer(s) not walked this run: whether they are basket offers could not be read`,
    );
  }
  const basketOffers = offers.filter((o) => basketLegs.has(o.id));
  const { lenders, borrowers } = partitionByBucket(
    offers.filter(
      (o) =>
        !basketLegs.has(o.id) &&
        !kindUnread.has(o.id) &&
        !stampMissesBound(o, stamps.get(o.collateralAsset.toLowerCase())),
    ),
  );

  // #3622 B2 — the fresh lane's offers and caps for this pass.
  const nowSec = Math.floor(Date.now() / 1000);
  const tracker = freshLaneTracker(ctx.chainId);
  // The terms-age read is skipped when nothing changed recently, and bounded
  // by the read cutoff otherwise (the default stands in past it), so it never
  // spends the walk's time.
  const fresh =
    share > 0 && FreshLaneTracker.anyRecent(offers, nowSec)
      ? tracker.select(
          offers,
          nowSec,
          await beforeDeadline(
            readMinTermsAgeSec(ctx),
            bookReadCutoff,
            DEFAULT_MIN_TERMS_AGE_SEC,
          ),
        )
      : new Set<string>();
  const lane = freshLaneBudget(share, {
    previews: MAX_PREVIEW_CALLS_PER_TICK,
    submits: MAX_SUBMITS_PER_TICK,
  });

  // The lane's wall time is its share of what is LEFT of this pass, not of
  // the whole budget: listing and hydration have already spent part of it,
  // and the run's own deadline (#2572) can be shorter than the chain budget.
  // Measured from here, the walk keeps (1 - share) of the time it really has.
  const laneStart = Date.now();
  // With the bundled send that time ends where the walks stop queueing, ahead
  // of the bundle's reserve, or the lane's share would include the reserve and
  // leave the ordinary walk less than its own.
  const laneEnd = freshLaneDeadline(share, laneStart, passEnd - (walkIO.bundle?.reserveMs ?? 0));
  const walk = await runMatchWalks({
    lenders,
    borrowers,
    run,
    fresh,
    lane,
    passEndMs: passEnd,
    laneEndMs: laneEnd,
    onEntered: (o) => tracker.markEntered(o, nowSec),
    io: walkIO,
    log: (line) => console.log(`[matcher] chain=${ctx.chainId} ${line}`),
    budget,
  });
  let previewCalls = walk.previews;
  const { uncertainBorrowers, notCurrent } = walk;
  let capacitySpent = walk.capacitySpent;
  if (walk.bundles > 0) {
    console.log(`[matcher] chain=${ctx.chainId} bundled: ${walk.bundles} bundle(s), ${walk.submits} match(es) landed`);
  }
  if (walk.lanePreviews > 0) {
    console.log(
      `[matcher] chain=${ctx.chainId} fresh lane: ${fresh.size} new or re-priced offer(s), ${walk.lanePreviews} preview(s), ${walk.laneSubmits} match(es) of ${walk.laneAttempts} sent (caps ${lane.previews} / ${lane.submits})`,
    );
  }

  // #4829 — both basket steps take their borrower offers through one filter:
  // an offer pledging an asset below the lowest basket tier is refused at
  // every fill, and neither preview says so. Without the bound neither step
  // runs this run.
  const basket = partitionByBucket(basketOffers);
  const allBasketBorrowers = [...basket.borrowers.values()].flat();
  let basketBorrowers: OfferLite[] = [];
  if ((basketArmed || basketSlotArmed) && allBasketBorrowers.length > 0 && !capacitySpent && !overBudget()) {
    const admitted = await borrowersWithAdmittedLegs(
      ctx,
      allBasketBorrowers,
      basketLegs,
      basketReadCutoffMs(Date.now(), ctx.notAfterMs, passEnd),
    );
    if (admitted === null) {
      console.log(`[matcher] chain=${ctx.chainId} basket steps skipped this run: the lowest basket tier could not be read`);
    } else {
      basketBorrowers = admitted;
      if (admitted.length < allBasketBorrowers.length) {
        console.log(
          `[matcher] chain=${ctx.chainId} basket steps: ${allBasketBorrowers.length - admitted.length} of ${allBasketBorrowers.length} borrower basket offer(s) passed over, an asset is below the lowest basket tier or its tier was not read`,
        );
      }
    }
  }

  // #4537 part D — the basket match step, disarmed unless BASKET_MATCH_ENABLED.
  // It shares the matcher's per-run limits: what the ordinary walk spent is
  // not available to it, and it does not start when either is used up.
  const basketPreviewsLeft = MAX_PREVIEW_CALLS_PER_TICK - previewCalls;
  if (
    basketArmed &&
    basketBorrowers.length > 0 &&
    basketPreviewsLeft > 0 &&
    budget.left > 0 &&
    !capacitySpent &&
    !overBudget()
  ) {
    const bw = await runBasketMatchWalk({
      units: offerMatchUnits(basket.lenders, partitionByBucket(basketBorrowers).borrowers, run),
      legs: basketLegs,
      termsFit,
      uncertainBorrowers,
      notCurrent,
      passEndMs: passEnd,
      previewsLeft: basketPreviewsLeft,
      submitsLeft: budget.left,
      io: {
        preview: (L, B, deadlineMs) => beforeDeadline(previewBasketMatch(ctx, L.id, B.id), deadlineMs, null),
        submit: (L, B, p, deadlineMs) => submitBasketMatch(ctx, L.id, B.id, p, deadlineMs),
        termsSide: (L, B, deadlineMs) =>
          beforeDeadline(termsSideOf(ctx.client, ctx.diamond, L.creator, B.creator), deadlineMs, null),
      },
      log: (line) => console.log(`[matcher] chain=${ctx.chainId} ${line}`),
    });
    previewCalls += bw.previews;
    budget.charge(bw.attempts);
    capacitySpent ||= bw.capacitySpent;
    for (const b of bw.uncertainBorrowers) uncertainBorrowers.add(b);
    console.log(
      `[matcher] chain=${ctx.chainId} basket match: ${basketOffers.length} basket offer(s), ${bw.previews} preview(s), ${bw.submits} match(es) of ${bw.attempts} sent, ${bw.refused} refused in simulation`,
    );
  }

  // #625 WI-2c — auto-lend intent-fill pass. Reuses the hydrated borrower book
  // + the same per-chain wall-time budget. Runs AFTER the Range-Orders
  // matchOffers loop so an explicit lender-offer match is preferred when both
  // an offer and an intent could fill the same borrower.
  // #4537 A3d-2 — basket borrower offers the basket match step left open go
  // to the basket slot fill step inside the intent pass (disarmed by default).
  if (!overBudget() && (borrowers.size > 0 || (basketSlotArmed && basketBorrowers.length > 0))) {
    const allBorrowers: OfferLite[] = [];
    for (const list of borrowers.values()) {
      for (const b of list) allBorrowers.push(b);
    }
    // Hand the matchOffers loop's spent budget + uncertain-borrower set across
    // so the two passes share the per-tick rails and don't double-fill a
    // borrower left in flight (Codex #748 r1/r3).
    await runIntentFillPass(
      ctx,
      allBorrowers,
      overBudget,
      budget,
      previewCalls,
      uncertainBorrowers,
      capacitySpent,
      run,
      notCurrent,
      chainEnd,
      { armed: basketSlotArmed, borrowers: basketBorrowers, legs: basketLegs },
    );
  }
  const termsLine = notCurrent.summary();
  if (termsLine !== null) console.log(`[matcher] chain=${ctx.chainId} ${termsLine}`);

  if (budget.used > 0 || previewCalls > 0) {
    console.log(
      `[matcher] chain=${ctx.chainId} activeOffers=${offers.length} previewCalls=${previewCalls} sends=${budget.used} elapsedMs=${Date.now() - tickStart}`,
    );
  }

  // #625 WI-2c part 2b — auto-roll fully-repaid intent loans, sharing the
  // per-tick submit + wall-time budget carried through the match + fill passes.
  if (!overBudget()) {
    await runIntentRollPass(ctx, gasReady, overBudget, budget, run, recommitArmed, chainEnd, onScan);
  }

  if (overBudget()) {
    console.log(
      `[matcher] chain=${ctx.chainId} wall-time budget exhausted (${
        Date.now() - tickStart
      }ms); deferring remaining work to next tick`,
    );
  }
}

/**
 * Top-level matching pass — one tick across every configured chain.
 * No-op (and a single log line) when the keeper is disabled. Each
 * chain runs in its own try/catch so a transient RPC hiccup on one
 * can't wedge the rest.
 */
export async function runMatcher(env: Env, tick: PassTick): Promise<void> {
  if (!passIsArmed(env, 'matcher')) return;
  const chains: ChainConfig[] = getChainConfigs(env);
  const run = runIndex(tick, 60_000);
  const share = freshLaneShare(env.MATCHER_FRESH_LANE_SHARE);
  // #3629 — the roll pass's held-payment re-commit step ships disarmed. A
  // sub-step of the armed matcher pass: `subStepArmed`, never `passIsArmed`,
  // which records a runner of its own (#4584).
  const recommitArmed = subStepArmed(env, 'matcher', 'held-payment re-commit', 'HELD_RECOMMIT_ENABLED');
  // #4537 part D — the basket match step ships disarmed.
  const basketArmed = subStepArmed(env, 'matcher', 'basket match', 'BASKET_MATCH_ENABLED');
  // #4537 A3d-2 — the basket slot fill step ships disarmed.
  const basketSlotArmed = subStepArmed(env, 'matcher', 'basket slot fill', 'BASKET_SLOT_FILL_ENABLED');
  // #4540 — the bundled send ships disarmed; unarmed, every match is its own
  // transaction as before.
  const bundleCfg = subStepArmed(env, 'matcher', 'bundled send', 'MATCH_BUNDLE_ENABLED') ? matchBundleConfig(env) : null;
  // Chains side by side (#2572 r5, `runWindow.ts` rule 1): one deadline covers
  // the pass, so in series a slow chain would spend every later chain's window.
  await Promise.all(
    chains.map(async (chain) => {
      try {
        const publicClient = readClient(chain.providers);
        const ctx = buildKeeperContext(env, chain, publicClient, { notAfterMs: tick.deadlineMs });
        if (!ctx) return;
        // Observe a real registry read, including a successful empty scan.
        // Report after the pass so a slow database never consumes its send budget.
        // #4855 — one gas pricing check per chain per tick, started now and
        // read only by the roll step (it never rejects, and is bounded): the
        // roll runs only when it passes, and its row says why when it does not.
        const gasReady = gasPricingReadiness(publicClient, ctx.diamond as Address, ctx.chainId);
        let observedAt = 0;
        await runOfferMatcherTickForChain(ctx, gasReady, run, share, recommitArmed, basketArmed, basketSlotArmed, bundleCfg, () => {
          observedAt = Math.floor(Date.now() / 1000);
        });
        if (observedAt) {
          const gasRefusal = await gasReady;
          await reportScan(env.DB, ctx.chainId, ctx.diamond, 'roll', observedAt, gasRefusal === null, gasRefusal?.code ?? null);
          // The re-commit runs inside the roll pass, under the same gas check
          // and its own switch; a switch left off is not a named reason.
          await reportScan(env.DB, ctx.chainId, ctx.diamond, 'recommit', observedAt,
            recommitArmed && gasRefusal === null, recommitArmed ? gasRefusal?.code ?? null : null);
        }
      } catch (err) {
        console.error(
          `[matcher] chain=${chain.id} (${chain.name}) tick failed: ${summarizeFailure(err, 250)}`,
        );
      }
    }),
  );
}
