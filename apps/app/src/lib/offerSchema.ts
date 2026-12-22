import { defaultGraceSeconds, formatGraceSeconds } from './grace';
import { isTooPrecise, parseExactUnits } from './format';
import { AssetType } from './types';

/**
 * COPIED VERBATIM from apps/defi/src/lib/offerSchema.ts (only the
 * AssetType import path changed). The role-asymmetric floor/ceiling
 * mapping in `toCreateOfferPayload` is subtle and battle-tested — do
 * not re-derive it here; if the wire shape changes, re-copy from the
 * defi original (or promote the module to packages/lib and delete
 * this copy — tracked as an app follow-up).
 *
 * Schema and normalisation rules for the Create Offer form.
 *
 * The form speaks strings (input values); the Diamond speaks BigInts + enums.
 * Everything that bridges those two worlds lives here so the page component
 * stays focused on JSX and event wiring.
 */

export const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

/** Mirrors `LibVaipakam.MAX_INTEREST_BPS` (10_000 = 100% APR) — the
 *  protocol's upper-sanity cap on rates. Exported so every surface
 *  that validates a rate input shares ONE ceiling; if the contract
 *  ever raises it, this constant follows. */
export const MAX_INTEREST_BPS = 10_000;

/** Percent-string → BPS, the ONE rounding rule every rate input uses
 *  ("7.5" → 750). Returns null for non-parseable input. */
export function percentToBps(s: string): number | null {
  if (s === '') return null;
  const parsed = parseFloat(s);
  if (!Number.isFinite(parsed)) return null;
  return Math.round(parsed * 100);
}

/**
 * Loan-duration bounds. Single source of truth — both the Create-Offer
 * validator and the Offer Book duration filter inputs read from here so
 * the constraint can't drift between surfaces. Mirrored in the user-
 * facing whitepaper / user guides ("1 day to 365 days"). The contracts
 * don't enforce these on-chain (Phase 1); they are a product convention.
 */
export const MIN_OFFER_DURATION_DAYS = 1;
export const MAX_OFFER_DURATION_DAYS = 365;

/**
 * Bucketed duration presets exposed in the Create-Offer dropdown.
 * Frontend convention only — the contract still accepts any integer
 * `1 ≤ durationDays ≤ MAX_OFFER_DURATION_DAYS` for power users
 * calling the Diamond directly. The product reason for buckets is
 * matching: with seven discrete duration values, exact-equal
 * matches between lender and borrower offers happen frequently
 * enough that the keeper bot's matching pass produces useful
 * pairs without a duration-range model.
 *
 * Spread covers the typical lending window: 1 week → 1 year, with
 * 30-day intervals through the first quarter (where most flow
 * concentrates) and quarterly steps beyond. Adjust here, every
 * surface that imports the constant follows.
 */
export const OFFER_DURATION_BUCKETS_DAYS: readonly number[] = [
  7, 14, 30, 60, 90, 180, 365,
] as const;

/** Default duration selected when the form first renders. Median of
 *  the bucket list — matches the previous placeholder "30". */
export const OFFER_DURATION_DEFAULT_DAYS = 30;

export type OfferSide = 'lender' | 'borrower';
export type OfferAssetKind = 'erc20' | 'erc721' | 'erc1155';

/** Raw form state — every field is the string the user typed.
 *  stored-term: the app's own post form; it posts undated offers only, so
 *  the term typed here is the term posted. */
export interface OfferFormState {
  offerType: OfferSide;
  assetType: OfferAssetKind;
  lendingAsset: string;
  amount: string;
  interestRate: string;
  collateralAsset: string;
  collateralAmount: string;
  durationDays: string;
  tokenId: string;
  quantity: string;
  prepayAsset: string;
  riskAndTermsConsent: boolean;
  keeperAccess: boolean;
  collateralAssetType: OfferAssetKind;
  collateralTokenId: string;
  collateralQuantity: string;
  /** Lender-opt-in gate for borrower-initiated partial repay on the
   *  resulting loan. The acceptor consents implicitly by accepting; the
   *  flag is set by whichever side authored the offer. Snapshotted to
   *  `Loan.allowsPartialRepay` at init and read by `RepayFacet.repayPartial`. */
  allowsPartialRepay: boolean;
  /** Range Orders — upper bound of the amount range. Empty string ⇒
   *  single-value mode (auto-collapses to `amountMax = 0` in the payload,
   *  which the contract reads as "match exactly `amount`"). The contract
   *  always accepts a range: the range master flags that once claimed to
   *  gate it gated nothing and were retired in #2812. No form input
   *  populates this field today, so it stays empty. */
  amountMax: string;
  /** Range Orders — upper bound of the interest-rate range (entered as a
   *  percent like the base `interestRate` field, e.g. "5.5"). Empty ⇒
   *  single-value mode. Always accepted by the contract (#2812); no form
   *  input populates it today. */
  interestRateMax: string;
  /** Issue #164 — borrower-side upper bound of the collateral range.
   *  Empty ⇒ single-value mode (auto-collapses to
   *  `collateralAmountMax = 0` in the payload, which the contract
   *  reads as "lock exactly `collateralAmount`"). Lender offers must
   *  leave this empty — the contract rejects a lender offer with
   *  `collateralAmountMax > collateralAmount` (the borrower-side
   *  collateral range flag was retired in #2812). The UI input lands with #165 (basic/advanced parity); for
   *  now the field stays empty everywhere and the contract sees
   *  single-value collateral on every offer. */
  collateralAmountMax: string;
  /** T-034 — the offer's Periodic Interest Payment cadence. Numeric
   *  value matches the on-chain enum (0 = None ... 4 = Annual). Default
   *  `0` (None). Chosen in `CadencePicker` (#2524), which offers only
   *  what the protocol's cadence rule admits for the entered terms
   *  (`previewCadenceAdmission`). */
  periodicInterestCadence: number;
  /** T-086 Round-8 (#358) §19.5 — borrower opt-in for parallel-sale
   *  listing on OpenSea / Seaport-conformant marketplaces. Only valid
   *  on Borrower offers with NFT collateral; the contract rejects the
   *  flag on lender / non-NFT-collateral offers. Visible only in
   *  Advanced mode when offerType=borrower AND collateralAssetType is
   *  erc721 or erc1155. */
  allowsParallelSale: boolean;
  /** T-092 #511 sub (#523) — refinance target loan id. Empty string
   *  ⇒ standard borrower offer (no refinance intent). When set, the
   *  offer is created with the intent to refinance the named loan;
   *  the contract enforces `params.fillMode == Aon` and the
   *  borrower's per-loan `autoRefinanceCaps` at both create and
   *  accept. Only valid on Borrower offers; the form auto-hides on
   *  Lender. */
  refinanceTargetLoanId: string;
  /** #408 / #410 / #413 (2026-06-12) — lender's election for the
   *  full-term floor interest settlement model. When `true` (the
   *  default), early repay charges the floor: `max(elapsed, duration)
   *  - interestSettled`. When `false`, falls back to pure pro-rata-
   *  elapsed. */
  useFullTermInterest: boolean;
}

/**
 * The offer's TERMS — everything in {@link OfferFormState} the user edits.
 * The risk-and-terms consent is not one of them: it is the user's
 * attestation that they reviewed these terms, held by the review that
 * shows them (`useReviewConsent`, #1696) and withdrawn there whenever the
 * terms change. A flow keeps its terms in state and joins the consent in
 * only when it builds the payload, so a terms edit can never carry an old
 * tick along with it.
 */
export type OfferTerms = Omit<OfferFormState, 'riskAndTermsConsent'>;

export const initialOfferForm: OfferFormState = {
  offerType: 'lender',
  assetType: 'erc20',
  lendingAsset: '',
  amount: '',
  interestRate: '',
  collateralAsset: '',
  collateralAmount: '',
  durationDays: String(OFFER_DURATION_DEFAULT_DAYS),
  tokenId: '',
  quantity: '1',
  prepayAsset: '',
  riskAndTermsConsent: false,
  keeperAccess: false,
  collateralAssetType: 'erc20',
  collateralTokenId: '',
  collateralQuantity: '0',
  allowsPartialRepay: false,
  amountMax: '',
  interestRateMax: '',
  collateralAmountMax: '',
  periodicInterestCadence: 0, // None
  allowsParallelSale: false, // T-086 Round-8 #358 — explicit opt-in
  refinanceTargetLoanId: '', // T-092 #511 sub (#523) — standard offer; non-empty enables refinance-tagged flow
  useFullTermInterest: true, // #408 — default true; lenders opt OUT for "soft" pro-rata loans
};

/** {@link initialOfferForm} without the consent — see {@link OfferTerms}. */
export const initialOfferTerms: OfferTerms = (() => {
  const { riskAndTermsConsent: _consent, ...terms } = initialOfferForm;
  return terms;
})();

/** `terms` with the consent the CALLER attests, for the readers that take
 *  a whole {@link OfferFormState}. Say `false` where only the figures are
 *  read, `true` only for a read-only preview of the signed calldata, and
 *  the review's live consent for what is actually sent. */
export function withConsent(terms: OfferTerms, consent: boolean): OfferFormState {
  return { ...terms, riskAndTermsConsent: consent };
}

/** Payload shape expected by `Diamond.createOffer`. */
export interface CreateOfferPayload {
  offerType: 0 | 1;
  lendingAsset: string;
  amount: bigint;
  interestRateBps: number;
  collateralAsset: string;
  collateralAmount: bigint;
  durationDays: number;
  assetType: 0 | 1 | 2;
  tokenId: bigint;
  quantity: bigint;
  creatorRiskAndTermsConsent: boolean;
  prepayAsset: string;
  collateralAssetType: 0 | 1 | 2;
  collateralTokenId: bigint;
  collateralQuantity: bigint;
  allowsPartialRepay: boolean;
  /** Range Orders Phase 1 — upper bound of the amount range.
   *  `0n` ⇒ auto-collapse to single value (the contract reads
   *  `amountMax == 0` as "use `amount`"). Otherwise must be
   *  ≥ `amount`. */
  amountMax: bigint;
  /** Range Orders Phase 1 — upper bound of the interest-rate range
   *  (BPS). `0` ⇒ auto-collapse. Otherwise must be ≥ `interestRateBps`. */
  interestRateBpsMax: number;
  /** Issue #164 — borrower-side upper bound of the collateral range.
   *  `0n` ⇒ auto-collapse (the contract reads `collateralAmountMax ==
   *  0` as "use `collateralAmount`"). Otherwise must be ≥
   *  `collateralAmount`. Lender offers must always pass `0n` here —
   *  the contract rejects ranged collateral on lender offers
   *  unconditionally. */
  collateralAmountMax: bigint;
  /** T-034 — Periodic Interest Payment cadence (0 = None ... 4 = Annual). */
  periodicInterestCadence: number;
  /** T-086 Round-8 (#358) §19.5 — borrower opt-in for parallel-sale
   *  listing on OpenSea / Seaport-conformant marketplaces. Wired
   *  through the createOffer ABI in commit `1938ba79`; the contract
   *  rejects the flag on lender / non-NFT-collateral offers. */
  allowsParallelSale: boolean;
  /** #125 — DEX-style fill mode flavour
   *    0 = Partial (default; today's behaviour)
   *    1 = Aon (all-or-nothing)
   *    2 = Ioc (immediate-or-cancel; paired with expiresAt)
   *  Round-8 Codex round-8 P2 #4 forces Aon on parallel-sale offers —
   *  partial / IOC fills create multiple loans against a single
   *  offer's collateral, incompatible with parallel-sale's single-loan
   *  split-on-fill assumption. {@link toCreateOfferPayload} sets this
   *  automatically based on `allowsParallelSale`. */
  fillMode: number;
  /** #195 — Good-Til-Time deadline as a uint64 unix-seconds stamp.
   *  `0n` ⇒ Good-Til-Cancelled (GTC; today's default). The contract
   *  enforces `expiresAt > block.timestamp` when non-zero. Surfaced
   *  on the payload so the createOffer ABI tuple matches the
   *  contract's `CreateOfferParams` shape exactly; the form has no
   *  UI for it yet, so we always pass `0n`. */
  expiresAt: bigint;
  /** T-086 step 4 — lender opt-in for borrower-initiated prepay
   *  collateral listing during the loan (distinct from the Round-8
   *  borrow-OR-sell parallel-sale opt-in `allowsParallelSale` above).
   *  See `LibVaipakam.CreateOfferParams.allowsPrepayListing` for
   *  full semantics. Default `false` is the safe behaviour; the form
   *  has no UI for it yet (Round-8 deferred; future enhancement). */
  allowsPrepayListing: boolean;
  /** T-092 Phase 2b (#506) — refinance-target loan id. When non-
   *  zero, the offer is created with the intent to refinance the
   *  named loan; the contract validates the offer's terms against
   *  `autoRefinanceCaps[refinanceTargetLoanId]` at both create AND
   *  accept. `0n` ⇒ standard borrower offer (no refinance intent).
   *  Standard create flow passes `0n`; the keeper-driven auto-
   *  refinance UX sets this when constructing the offer. */
  refinanceTargetLoanId: bigint;
  /** #408 — see `OfferFormState.useFullTermInterest`. Wire passes
   *  through unchanged to the on-chain `CreateOfferParams.
   *  useFullTermInterest` field. */
  useFullTermInterest: boolean;
  /** #3621 — the lender's "either" bits for partial repay (1) and
   *  prepay listing (2). This app posts none, so it is always 0. */
  lifecycleFlex: number;
  /** #3682 — the integrator the offer names (zero = none). This app names
   *  none, so it is always the zero address. */
  integrator: string;
  /** #3635 A — the market link on the rate limit (0 = none) and its margin
   *  in basis points. This form posts a typed rate only. */
  linkKind: number;
  linkMarginBps: number;
  /** #3713 — the maker confirmed a rate far from the term average. This form
   *  does not ask yet, so such a rate is refused by name on posting. */
  rateFarFromAverageAcknowledged: boolean;
  /** #4475 — a borrower maker's bound on the loan's opening stamp: the
   *  lowest liquidation line and the largest discount it accepts, in basis
   *  points (no bound = 0 and 10000). Read only on a borrower offer. */
  minLiquidationLtvBps: number;
  maxLiqDiscountBps: number;
  /** #4734 — a borrower request's due date (unix seconds) in place of a
   *  term, or 0 for an offer that names a term. This app posts terms only,
   *  so it is always 0, and its type says so: the term this payload names
   *  is its stored term. */
  dueBy: 0n;
}

/**
 * Discriminated error returned by {@link validateOfferForm}. Each `code`
 * maps to an `i18n` key under `createOffer.validate.<code>` so React
 * callers can localise without the schema module needing to import any
 * translator. `durationOutOfRange` carries the bound values as params
 * so the locale string can interpolate them.
 */
export type OfferFormError =
  | { code: 'lendingAssetInvalid' }
  | { code: 'amountNonPositive' }
  | { code: 'collateralNonPositive' }
  | { code: 'amountTooPrecise'; decimals: number }
  | { code: 'collateralTooPrecise'; decimals: number }
  | { code: 'rateNegative' }
  | { code: 'durationOutOfRange'; min: number; max: number }
  | { code: 'nftTokenIdRequired' }
  | { code: 'collateralAssetInvalid' }
  | { code: 'prepayAssetInvalid' }
  | { code: 'riskAndTermsConsentRequired' }
  | { code: 'amountMaxBelowMin' }
  | { code: 'rateMaxBelowMin' }
  | { code: 'collateralAmountMaxBelowMin' };

/**
 * Shallow field-by-field validation. Returns the first error found, or null
 * when everything looks submittable. We intentionally keep this simple —
 * the contract re-validates everything, so this is purely UX.
 *
 * `opts.maxDurationDays` lets a caller validate against the LIVE
 * protocol duration cap (ConfigFacet's governance-tunable
 * `maxOfferDurationDays`) instead of the static product convention —
 * the Rate Desk ticket passes its `useProtocolFees` value so a
 * governance-raised cap doesn't dead-lock posting a longer tenor
 * (Codex #1134 round-2 P2). Omitted ⇒ the static
 * `MAX_OFFER_DURATION_DAYS`, so the guided flows are unchanged.
 *
 * `opts.decimals` (#2390) — the ERC-20 legs' live `decimals()`. When a
 * leg's decimals are known, an amount with more fractional digits than
 * that token has is refused (`amountTooPrecise` / `collateralTooPrecise`)
 * rather than left for the payload stage to round into a different
 * figure. Unknown decimals skip the check; `toCreateOfferPayload` still
 * refuses such an amount once it is given the decimals to scale by.
 */
export function validateOfferForm(
  s: OfferFormState,
  opts?: { maxDurationDays?: number; decimals?: OfferPayloadDecimals },
): OfferFormError | null {
  return (
    validateOfferTerms(s, opts) ??
    (s.riskAndTermsConsent ? null : { code: 'riskAndTermsConsentRequired' })
  );
}

/**
 * {@link validateOfferForm} without the consent: the terms alone, for a
 * flow whose review holds the consent itself (#1696) and gates signing on
 * it there.
 */
export function validateOfferTerms(
  s: OfferTerms,
  opts?: { maxDurationDays?: number; decimals?: OfferPayloadDecimals },
): OfferFormError | null {
  const maxDurationDays = opts?.maxDurationDays ?? MAX_OFFER_DURATION_DAYS;
  if (!ADDRESS_RE.test(s.lendingAsset)) return { code: 'lendingAssetInvalid' };
  if (!s.amount || Number(s.amount) <= 0) return { code: 'amountNonPositive' };
  const lendDec = opts?.decimals?.lending;
  if (s.assetType === 'erc20' && lendDec !== undefined && isTooPrecise(s.amount, lendDec)) {
    return { code: 'amountTooPrecise', decimals: lendDec };
  }
  const collDec = opts?.decimals?.collateral;
  if (
    s.collateralAssetType === 'erc20' &&
    collDec !== undefined &&
    isTooPrecise(s.collateralAmount, collDec)
  ) {
    return { code: 'collateralTooPrecise', decimals: collDec };
  }
  // #2729 — an ERC-20 loan against ERC-20 collateral must post collateral.
  // The contract refuses zero (`CollateralMustBePositive`): only the
  // protocol's own lender-sale vehicle may carry none, and no form creates
  // one. Refused here too, so an empty field never reaches a signature.
  if (
    s.assetType === 'erc20' &&
    s.collateralAssetType === 'erc20' &&
    (!s.collateralAmount || !(Number(s.collateralAmount) > 0))
  ) {
    return { code: 'collateralNonPositive' };
  }
  if (s.interestRate === '' || Number(s.interestRate) < 0) return { code: 'rateNegative' };
  const duration = Number(s.durationDays);
  if (!Number.isFinite(duration) || duration < MIN_OFFER_DURATION_DAYS || duration > maxDurationDays) {
    return {
      code: 'durationOutOfRange',
      min: MIN_OFFER_DURATION_DAYS,
      max: maxDurationDays,
    };
  }
  if (isNFTRental(s.assetType) && !s.tokenId) return { code: 'nftTokenIdRequired' };
  if (s.collateralAsset && !ADDRESS_RE.test(s.collateralAsset)) {
    return { code: 'collateralAssetInvalid' };
  }
  if (s.prepayAsset && !ADDRESS_RE.test(s.prepayAsset)) {
    return { code: 'prepayAssetInvalid' };
  }
  // Range Orders Phase 1 — when an upper bound is populated it must
  // be ≥ the corresponding minimum. Empty bounds auto-collapse and
  // are not validated. Numeric comparison here is fine because both
  // fields share units and parseFloat tolerates the input shape (the
  // payload-stage `parseExactUnits` is the integer-precision conversion).
  if (s.amountMax.trim() !== '' && Number(s.amountMax) < Number(s.amount)) {
    return { code: 'amountMaxBelowMin' };
  }
  if (
    s.interestRateMax.trim() !== ''
    && Number(s.interestRateMax) < Number(s.interestRate)
  ) {
    return { code: 'rateMaxBelowMin' };
  }
  // Issue #164 — borrower-side collateral upper bound, when populated,
  // must be ≥ the posted minimum. The contract enforces the same
  // invariant on-chain with `InvalidCollateralAmountRange`; this
  // client-side check exists purely to surface the gap before the user
  // pays gas.
  if (
    s.collateralAmountMax.trim() !== ''
    && Number(s.collateralAmountMax) < Number(s.collateralAmount)
  ) {
    return { code: 'collateralAmountMaxBelowMin' };
  }
  return null;
}

export function isNFTRental(kind: OfferAssetKind): boolean {
  return kind === 'erc721' || kind === 'erc1155';
}

function kindToEnum(kind: OfferAssetKind): 0 | 1 | 2 {
  if (kind === 'erc20') return AssetType.ERC20;
  if (kind === 'erc721') return AssetType.ERC721;
  return AssetType.ERC1155;
}

/**
 * Converts validated form state into the BigInt/enum payload the Diamond
 * expects. Scaling uses the live on-chain `decimals()` values from each
 * ERC-20 (falls back to 18 for unknown/NFT-only offers) so entering "100"
 * produces 100 whole tokens regardless of whether the token is 6-decimal
 * (USDC) or 18-decimal (WETH). NFT quantities are treated as raw units.
 */
export interface OfferPayloadDecimals {
  lending?: number;
  collateral?: number;
}

/** #3242 — what the guided flow knows of the offer-book value floor for
 *  the lending token (read by `useOfferBookFloor`). */
export interface OfferBookFloor {
  /** The smallest admitted `amount` in the token's base units, when the
   *  floor binds this token; undefined when it does not, or is unknown. */
  minAmount?: bigint;
}

/**
 * #3242 — how close a wallet is to the per-wallet open-offer cap, for the
 * post flow: `full` stops the flow before signing (the protocol would refuse
 * with `TooManyOpenOffers`), `near` names the count so the wallet is not
 * surprised by the limit, `room` says nothing. A refinance request is not
 * counted against the cap, so it always has room.
 */
export type OpenOfferStanding = 'room' | 'near' | 'full';

/** Within this many offers of the cap, the flow names the count. */
export const OPEN_OFFER_NEAR_MARGIN = 5n;

export function openOfferStanding(
  count: { open: bigint; cap: bigint } | undefined,
  isRefinanceRequest: boolean,
): OpenOfferStanding {
  if (!count || isRefinanceRequest || count.cap === 0n) return 'room';
  if (count.open >= count.cap) return 'full';
  if (count.cap - count.open <= OPEN_OFFER_NEAR_MARGIN) return 'near';
  return 'room';
}

/** #3242 — a lender offer's smallest fill: 10% of the whole amount (at
 *  least one base unit), raised to the offer-book floor's amount when it
 *  binds, and never above the whole amount. */
export function lenderSmallestFill(total: bigint, floorAmount: bigint | undefined): bigint {
  const tenth = total / 10n > 0n ? total / 10n : 1n;
  const raised = floorAmount !== undefined && floorAmount > tenth ? floorAmount : tenth;
  return raised < total ? raised : total;
}

/**
 * Issue #165 Phase 1 — role-asymmetric UI LABELS over single-value
 * payloads.
 *
 * The user enters ONE value per field; the form labels in
 * `CreateOffer.tsx` are role-asymmetric per ADR-0010 §17.1 (lender
 * thinks "Lend up to X", borrower thinks "Borrow at least Y"), but the
 * **contract payload ships single-value** with the user's headline
 * number in the floor field and the `*Max` ceilings auto-collapsed to
 * zero. The contract reads `*Max == 0` as "treat as single-value at
 * the floor".
 *
 * Why NOT the ADR-0010 §17.1 split-floor/ceiling mapping yet:
 *
 * ADR-0010's mapping table (lender's `amount = 1 wei` + `amountMax = X`;
 * borrower's `collateralAmount = 0` + `collateralAmountMax = W`;
 * borrower's `interestRateBps = 0`; etc.) was written assuming the
 * `OfferMatchFacet.matchOffers` path is the canonical match flow.
 * The contract still exposes `OfferAcceptFacet.acceptOffer` for
 * single-match direct accepts — that path reads `offer.amount`,
 * `offer.interestRateBps`, and `offer.collateralAmount` DIRECTLY (see
 * `_acceptOffer`'s `matchOverride.active == false` branch). Shipping
 * the ADR split-mapping breaks the direct-accept path: e.g., a lender
 * offer with `amount = 1 wei` lets a borrower call `acceptOffer` and
 * walk away with a 1-wei loan; a borrower offer with `interestRateBps
 * = 0` is accepted at 0 % APR; a borrower offer with `collateralAmount
 * = 0` is direct-accepted without pulling any collateral. Codex
 * round-1 on PR #175 caught all of these as P1s.
 *
 * Phase 1 of #165 (this code) ships:
 *   - role-asymmetric LABELS in the form (the UX shift)
 *   - single-value payloads (the safe contract shape — both
 *     match paths land at the same loan terms)
 *
 * Phase 2 of #165 (now landed as #183 / PR #184) ships the role-aware
 * `_acceptOffer` reads + drops the create-time auto-collapse. The
 * frontend now ships **canonical role-asymmetric values**:
 *
 *   - Lender posts "I'll lend up to X" → `amountMax = X`,
 *     `amount = max(1, X × 10 / 100)` (the minPartialFillAmount default
 *     per design §2.3).
 *   - Lender posts "rate ≥ Y%" → `interestRateBps = Y`,
 *     `interestRateBpsMax = MAX_INTEREST_BPS` (no upper limit).
 *   - Lender collateral stays single-value (`collateralAmount ==
 *     collateralAmountMax`) — see #164 design "Lender side stays
 *     single-value because the lender's collateralAmount IS their
 *     derived requirement".
 *   - Borrower posts "need at least X" → `amount = X`. `amountMax`
 *     ships equal to `amount` for Phase 2 (single-value direct-accept
 *     locks at the borrower's floor; range borrower offers will lift
 *     this when the frontend exposes range inputs).
 *   - Borrower posts "rate ≤ Y%" → `interestRateBpsMax = Y`,
 *     `interestRateBps = 0` (no lower limit — borrower accepts any
 *     rate below their ceiling).
 *   - Borrower collateral: `collateralAmount = X`, `collateralAmountMax
 *     = X` (single-value; Phase 2 frontend doesn't yet expose the max
 *     commit range — borrowers post a single value).
 *
 * The `_acceptOffer` role-aware reads (LoanFacet §3 of the design)
 * give the loan the right terms whichever side direct-accepts. The
 * canonical mapping is now safe.
 */
/** #4475 — a borrower's bound on the loan's opening stamp, as the
 *  `CreateOfferParams`, `AcceptTerms` and signed-offer fields carry it: the
 *  lowest liquidation line and the largest liquidation discount accepted,
 *  in basis points. Read only on the borrower's side. */
export interface StampBound {
  minLiquidationLtvBps: number;
  maxLiqDiscountBps: number;
}

/** The bound that accepts any stamp: what a lender's offer, an NFT or
 *  rental offer and a collateral that is not liquid carry. A zero discount
 *  ceiling would refuse every loan with a discounted route, so "none" is
 *  the explicit 10000. */
export const NO_STAMP_BOUND: StampBound = Object.freeze({
  minLiquidationLtvBps: 0,
  maxLiqDiscountBps: 10_000,
});

/** Thrown by {@link toCreateOfferPayload} when an ERC-20 amount cannot be
 *  scaled exactly — malformed, or carrying more decimals than the token. */
export class OfferAmountError extends Error {
  readonly leg: 'lending' | 'collateral';
  readonly reason: 'invalid' | 'too-precise';
  constructor(leg: 'lending' | 'collateral', reason: 'invalid' | 'too-precise') {
    super(`offer ${leg} amount is ${reason}`);
    this.name = 'OfferAmountError';
    this.leg = leg;
    this.reason = reason;
  }
}

function exactOfferAmount(
  value: string,
  decimals: number,
  leg: 'lending' | 'collateral',
): bigint {
  const r = parseExactUnits(value, decimals);
  if (typeof r !== 'bigint') throw new OfferAmountError(leg, r);
  return r;
}

export function toCreateOfferPayload(
  s: OfferFormState,
  decimals: OfferPayloadDecimals,
  floor: OfferBookFloor,
  /** #4475 — the bound a borrower offer carries: the opening stamp its
   *  review showed. A lender's offer, an NFT rental listing and a
   *  collateral that stamps nothing pass {@link NO_STAMP_BOUND}. Required,
   *  so no posting path carries "no bound" by omission. */
  stampBound: StampBound,
): CreateOfferPayload {
  const lendingDecimals = decimals.lending ?? 18;
  const collateralDecimals = decimals.collateral ?? 18;

  // #2390 — ERC-20 amounts scale EXACTLY. viem's parseUnits rounds a
  // value with more decimals than the token has, so the offer would
  // carry a figure other than the one typed and reviewed; refusing here
  // is the backstop behind validateOfferForm's named error.
  const collateralWei = s.collateralAssetType === 'erc20'
    ? exactOfferAmount(s.collateralAmount || '0', collateralDecimals, 'collateral')
    : BigInt(s.collateralAmount || '0');

  const lendingAmount = s.assetType === 'erc20'
    ? exactOfferAmount(s.amount, lendingDecimals, 'lending')
    : BigInt(s.amount);

  const rateBps = percentToBps(s.interestRate) ?? 0;

  // #183 — canonical role-aware mapping. See doc-block above for the
  // full mapping table.

  const isLender = s.offerType === 'lender';

  // For lender ERC-20 offers, `minPartialFillAmount` defaults to 10%
  // of `lendingAmount` per design §2.3. Floor at 1 wei so the `> 0`
  // invariant holds even for tiny offers. #3242 — the protocol refuses an
  // offer whose smallest fill is worth less than the offer-book floor, so
  // the default is raised to the floor's amount when the floor binds this
  // token, and never above the whole amount (an offer smaller than the
  // floor is then refused as a whole, which the form says). NFT-lending
  // offers (rentals) ship `amount == amountMax` (single-value — the daily
  // rental fee).
  const lenderMinPartial = s.assetType === 'erc20'
    ? lenderSmallestFill(lendingAmount, floor.minAmount)
    : lendingAmount;

  return {
    offerType: isLender ? 0 : 1,
    lendingAsset: s.lendingAsset,
    // Storage `amount` field:
    //   - Lender: `minPartialFillAmount` (= 10% default, floored at 1 wei).
    //   - Borrower: the floor headline (what `_acceptOffer` reads on direct-accept).
    amount: isLender ? lenderMinPartial : lendingAmount,
    // Storage `interestRateBps` field:
    //   - Lender: their rate input — the floor / limit (DEX taker-favoring).
    //   - Borrower: 0 — no lower limit on what they'd pay.
    interestRateBps: isLender ? rateBps : 0,
    collateralAsset: s.collateralAsset || ZERO_ADDRESS,
    collateralAmount: collateralWei,
    durationDays: parseInt(s.durationDays, 10),
    assetType: kindToEnum(s.assetType),
    tokenId: BigInt(s.tokenId || '0'),
    quantity: BigInt(s.quantity || '1'),
    creatorRiskAndTermsConsent: s.riskAndTermsConsent,
    prepayAsset: s.prepayAsset || ZERO_ADDRESS,
    collateralAssetType: kindToEnum(s.collateralAssetType),
    collateralTokenId: BigInt(s.collateralTokenId || '0'),
    collateralQuantity: BigInt(s.collateralQuantity || '0'),
    allowsPartialRepay: s.allowsPartialRepay,
    // Storage `amountMax` field:
    //   - Lender: their headline `lendingAmount` (max provide).
    //   - Borrower: equals `amount` for Phase 2 frontend (single-
    //     value direct-accept). Future range-borrower UI will raise
    //     this past `amount`.
    amountMax: isLender ? lendingAmount : lendingAmount,
    // Storage `interestRateBpsMax` field:
    //   - Lender: MAX_INTEREST_BPS (no upper limit on rates they'd accept).
    //   - Borrower: their rate input — the ceiling / limit.
    interestRateBpsMax: isLender ? MAX_INTEREST_BPS : rateBps,
    // Storage `collateralAmountMax` field: single-value on both sides
    // for Phase 2 (lender by structural invariant per #164; borrower
    // until the frontend exposes a max-commit range).
    collateralAmountMax: collateralWei,
    periodicInterestCadence: s.periodicInterestCadence,
    // T-086 Round-8 (#358) §19.5 — wire the borrower opt-in through.
    // Contract gate (`OfferCreateFacet`) refuses lender + non-NFT-
    // collateral cases at create time; UI surface enforces the same.
    allowsParallelSale: s.allowsParallelSale,
    // #125 + Round-8 Codex round-8 P2 #4 — force Aon (1) when
    // `allowsParallelSale` is on; default to Partial (0) otherwise.
    // T-092 #511 sub (#523) — refinance-tagged offers MUST also be
    // Aon (the contract reverts `InvalidRefinanceTarget` otherwise).
    fillMode:
      s.allowsParallelSale || s.refinanceTargetLoanId !== ''
        ? 1
        : 0,
    // Codex round-14 P1 — add the remaining createOffer tuple fields
    // so the payload matches the contract's `CreateOfferParams` shape
    // exactly. `expiresAt = 0n` ⇒ GTC (today's behaviour);
    // `allowsPrepayListing = false` ⇒ no borrower-initiated prepay
    // listing during the loan (today's default). Form UI for both is
    // a future enhancement; the explicit zeros here just keep the wire
    // shape matching the ABI tuple instead of relying on the encoder
    // to default missing keys.
    expiresAt: 0n,
    allowsPrepayListing: false,
    // T-092 #511 sub (#523) — when the form's refinance-tag input
    // is filled, thread the loan id through. Standard offers leave
    // the field empty and the payload sees `0n`.
    refinanceTargetLoanId:
      s.refinanceTargetLoanId !== ''
        ? BigInt(s.refinanceTargetLoanId)
        : 0n,
    // #408 — carry the form's election unchanged.
    useFullTermInterest: s.useFullTermInterest,
    // #3621 — the lender's "either" marks; this form posts exact terms.
    lifecycleFlex: 0,
    // #3682 — this app names no integrator.
    integrator: ZERO_ADDRESS,
    // #3635 A, #3713 — no market link, no band acknowledgement.
    linkKind: 0,
    linkMarginBps: 0,
    rateFarFromAverageAcknowledged: false,
    minLiquidationLtvBps: stampBound.minLiquidationLtvBps,
    maxLiqDiscountBps: stampBound.maxLiqDiscountBps,
    // #4734 — a term, never a due-by date.
    dueBy: 0n,
  };
}

/** The live-loan fields {@link toRefinanceOfferPayload} copies. Kept
 *  structural (not the full LoanLive) so the schema module doesn't
 *  import from contracts/. */
export interface RefinanceSourceLoan {
  principal: bigint;
  principalAsset: `0x${string}`;
  allowsPartialRepay: boolean;
  useFullTermInterest: boolean;
  collateralAsset: `0x${string}`;
  /** LibVaipakam.AssetType as a number — copied verbatim, never
   *  inferred from tokenId/quantity shapes. */
  collateralAssetType: number;
  collateralAmount: bigint;
  collateralTokenId: bigint;
  collateralQuantity: bigint;
  prepayAsset: `0x${string}`;
}

/**
 * Builds the createOffer payload for a refinance-tagged Borrower
 * offer from the LIVE old loan (T-092-H atomic path). The wire rules
 * this encodes, all contract-enforced:
 *   - AON fill + `amount == amountMax == oldLoan.principal` exactly
 *     (LibAutoRefinanceCheck requires `amount ≤ principal ≤ amountMax`
 *     and AON requires a single-value amount).
 *   - Asset continuity: lending/collateral/prepay assets and the
 *     collateral asset type must equal the old loan's.
 *   - Collateral identity repeated EXACTLY (amount/tokenId/quantity,
 *     single-value) so the old collateral CARRIES OVER — nothing is
 *     pulled at create and the lien re-tags old→new at accept.
 *   - Borrower rate mapping: `interestRateBps = 0`,
 *     `interestRateBpsMax = <ceiling>` — same shape as the standard
 *     borrower post flow.
 * Values come from the on-chain loan (wei-native), never from form
 * strings — no decimals scaling here.
 */
export function toRefinanceOfferPayload(
  oldLoan: RefinanceSourceLoan,
  oldLoanId: number | bigint,
  terms: {
    rateBpsMax: number;
    durationDays: number;
    consent: boolean;
    /** Unix-seconds Good-Til-Time — the request's OWN on-chain
     *  expiry. Load-bearing: the reviewed "stays acceptable for ~N
     *  days" promise is enforced HERE (accept refuses an expired
     *  offer), not by the caps window, which may pre-exist looser. */
    expiresAt: bigint;
    /** #4475 — the borrower's bound on the replacement loan's opening
     *  stamp: the figures the request's review showed, or
     *  {@link NO_STAMP_BOUND} for collateral that stamps nothing. */
    stampBound: StampBound;
  },
): CreateOfferPayload {
  return {
    offerType: 1,
    lendingAsset: oldLoan.principalAsset,
    amount: oldLoan.principal,
    interestRateBps: 0,
    collateralAsset: oldLoan.collateralAsset,
    collateralAmount: oldLoan.collateralAmount,
    durationDays: terms.durationDays,
    assetType: AssetType.ERC20,
    tokenId: 0n,
    quantity: 1n,
    creatorRiskAndTermsConsent: terms.consent,
    prepayAsset: oldLoan.prepayAsset,
    collateralAssetType: oldLoan.collateralAssetType as 0 | 1 | 2,
    collateralTokenId: oldLoan.collateralTokenId,
    collateralQuantity: oldLoan.collateralQuantity,
    allowsPartialRepay: oldLoan.allowsPartialRepay,
    amountMax: oldLoan.principal,
    interestRateBpsMax: terms.rateBpsMax,
    collateralAmountMax: oldLoan.collateralAmount,
    periodicInterestCadence: 0,
    allowsParallelSale: false,
    fillMode: 1,
    expiresAt: terms.expiresAt,
    allowsPrepayListing: false,
    refinanceTargetLoanId: BigInt(oldLoanId),
    useFullTermInterest: oldLoan.useFullTermInterest,
    lifecycleFlex: 0,
    // #3682 — this app names no integrator.
    integrator: ZERO_ADDRESS,
    // #3635 A, #3713 — no market link, no band acknowledgement.
    linkKind: 0,
    linkMarginBps: 0,
    rateFarFromAverageAcknowledged: false,
    minLiquidationLtvBps: terms.stampBound.minLiquidationLtvBps,
    maxLiqDiscountBps: terms.stampBound.maxLiqDiscountBps,
    // #4734 — a term, never a due-by date.
    dueBy: 0n,
  };
}

/**
 * Human-readable grace period derived from loan duration. Matches the
 * buckets enforced by `LibVaipakam` on-chain.
 */
export function gracePeriodLabel(days: number): string {
  // Derived from the SAME table the submit-time grace gate uses — the
  // shown grace and the enforced grace can't drift apart.
  return formatGraceSeconds(defaultGraceSeconds(days));
}
