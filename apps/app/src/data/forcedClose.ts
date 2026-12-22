/**
 * Lender-side forced close-out of a loan that ran past its grace period
 * — the decision half of `DefaultedFacet.triggerDefault`.
 *
 * The contract has always exposed this and the app never has, so a
 * lender whose borrower simply stopped paying had no way to close the
 * position from the product. That is what this module is for.
 *
 * It is pure and chain-free ON PURPOSE. Every fact it needs arrives as
 * an argument, so the ordering rules below can be tested without a
 * node — and the one rule that is genuinely easy to get wrong (the
 * sequencer, see below) is tested rather than reasoned about.
 *
 * ## Three things this module refuses to do
 *
 * **1. It never decides for itself whether the loan is past grace.**
 * `LibVaipakam.gracePeriod` walks `s.graceBuckets`, which is
 * governance-configurable storage; the 1h/1d/3d/1w/2w/30d ladder in the
 * code is only the fallback used when that array is EMPTY. A client
 * that reproduces the ladder is correct until the first deployment
 * configures buckets, and then it is silently wrong in whichever
 * direction the operator tuned. So `defaultable` comes from the chain's
 * own `isLoanDefaultable(loanId)` and is never derived here. Grace
 * seconds are still read separately, but only to DISPLAY a countdown —
 * never to gate the action.
 *
 * **2. It never promises what the lender will receive.** `triggerDefault`
 * has three possible outcomes and picks between them mid-transaction: an
 * internal-match auto-dispatch settles at oracle price, a successful DEX
 * swap ends `Liquidated`, and a failed swap routes to
 * `_fullCollateralTransferFallback` and ends `FallbackPending` — still
 * curable, paid out later at claim. Nothing observable before the
 * transaction distinguishes them, so no state here carries an amount.
 *
 * **3. It never implies the lender is the only one who can do this.**
 * `triggerDefault` is permissionless. A keeper, or any passer-by, may
 * fire first and collect the internal-match bonus. The lender is the
 * beneficiary, not the gatekeeper, and the copy has to say so — a card
 * promising an exclusive right would be describing a different
 * contract.
 *
 * ## The lender-KYC gate is asked, not modelled (#2083)
 *
 * Between `whenNotPaused` and the grace check, `triggerDefault` carries a
 * tiered KYC gate on the loan's LENDER, reverting `KYCRequired`. Until
 * #2083 this module left it out, on the argument that the retail deploy
 * keeps KYC enforcement off, so the gate cannot fire there — which left a
 * deployment that turns it on (owner decision 2026-10-28: the gate is
 * kept for one) offering a close-out the chain refuses, with nothing
 * saying why.
 *
 * The verdict now comes from the contract's own view,
 * `DefaultedFacet.defaultKycAdmission`, which applies the same rule the
 * transaction does (the loan's value, the lender's tier, and an
 * unconditional pass while enforcement is off). Restating that valuation
 * here would be a second copy of an oracle-priced rule; asking for it is
 * one read in the aggregate the card already makes. It resolves in the
 * contract's position, after the pause and before the repayment window.
 *
 */

/** What the lender can do about this position right now.
 *
 *  Not a boolean and not `ready | blocked`. Each state below leads to a
 *  DIFFERENT sentence and a different affordance, and collapsing any
 *  two of them produces a card that is confidently wrong about the one
 *  thing it exists to say. */
export type ForcedCloseReadiness =
  /** Past grace, and this loan needs no DEX route to close. Submitting
   *  `triggerDefault(loanId, [])` is valid: the collateral moves in
   *  kind and the lender claims it afterwards. */
  | 'ready-in-kind'
  /** Past grace, but the collateral is liquid ERC-20 below the collapse
   *  threshold, so the contract REQUIRES a non-empty swap try-list.
   *
   *  This is not a softer version of `ready-in-kind` — an empty
   *  `adapterCalls` reverts `NoEnabledSwapRoute(loanId)` rather than
   *  falling back, deliberately, so that a permissionless caller cannot
   *  push an eligible loan into full-collateral disposition with zero
   *  DEX attempts (`LibSwap.swapWithFailover`, #1005 S9). So the card
   *  submits this state only with a route the app has built and quoted
   *  (#2463, `data/closeOutRoute`), and only where the Diamond lists a
   *  venue the app can ask — see {@link canSubmitFromApp}. */
  | 'ready-needs-route'
  /** Past grace, liquid non-collapsed collateral — so the swap branch
   *  WOULD demand a try-list — but the protocol has an opposing
   *  position it can settle this one against instead.
   *
   *  `triggerDefault` attempts `attemptInternalMatchAutoDispatch`
   *  BEFORE it reaches the DEX branch and returns on success, so an
   *  empty `adapterCalls` never gets near `NoEnabledSwapRoute` here
   *  (round 31 P2). Treating this as `ready-needs-route` withheld a
   *  close-out the app can execute today. Kept as its own state rather
   *  than folded into `ready-in-kind` because what the lender receives
   *  differs — an internal match settles at oracle price in the LENT
   *  asset, not in collateral — and the copy has to say so. */
  | 'ready-internal-match'
  /** Past grace on an NFT RENTAL. Submittable, and deliberately not
   *  `ready-in-kind` (round 34 P2).
   *
   *  A rental default is a different transaction in what it recovers:
   *  `DefaultedFacet` clears the renter, leaves the lender's NFT where
   *  it already is, and records a claim for the PREPAID RENTAL asset
   *  after fees. Nothing moves out of a borrower's vault, and no
   *  collateral valuation decides the outcome — so the in-kind copy,
   *  which says exactly those two things, was wrong about both. */
  | 'ready-rental'
  /** Past grace on a loan liquid at opening whose PAIR has no usable
   *  price now (#2419, #4474): a leg reads `Unavailable` or a zero price,
   *  or its token's decimals cannot be used. `LibDefaultRoute.erc20Route`
   *  answers `UnpricedFallback`: nothing is sold, the whole collateral
   *  leaves the borrower's vault and the loan enters the fallback, where
   *  the lender can claim collateral and the borrower can still cure.
   *  Submittable with an empty try-list, since no sale is attempted. Its
   *  own state because neither the in-kind copy (the loan ends) nor the
   *  sale copy (an exchange route) describes it. */
  | 'ready-unpriced-fallback'
  /** Still inside the term or its grace period. The chain said so. */
  | 'not-yet'
  /** The L2 sequencer is down or inside its 1h recovery window.
   *  `triggerDefault` reverts `SequencerUnhealthy` before it routes
   *  anything, so nothing is offered — and see `decideForcedClose` for
   *  why this must be judged BEFORE liquidity. */
  | 'blocked-sequencer'
  /** Governance has paused the protocol. `triggerDefault` carries
   *  `whenNotPaused` as its FIRST modifier, so the call reverts before
   *  any of the routing below is reached — no read further down can
   *  make it submittable (round 28 P2). */
  | 'blocked-paused'
  /** The deployment enforces KYC and the loan's lender does not meet the
   *  tier for this loan's value (#2083). `triggerDefault` checks it right
   *  after `whenNotPaused` and before the repayment window, so the call
   *  reverts `KYCRequired` for every caller, whatever else holds. Its own
   *  state, because the reason is the deployment's configuration and the
   *  lender's verification — neither a wait nor a missing route — and the
   *  card has to say so. */
  | 'blocked-kyc'
  /** Past grace, in-kind route, but the loan was opened without
   *  `riskAndTermsConsentFromBoth`.
   *
   *  The contract's ILLIQUID in-kind branch is guarded on that flag and
   *  falls through to `revert LiquidationFailed()` without it
   *  (`DefaultedFacet.sol` — `liquidity == Illiquid && consent`), so
   *  this position genuinely cannot be closed by anyone until the flag
   *  changes. Distinct from `ready-needs-route`, where the app is the
   *  limitation and a keeper could act; here nobody can (round 28 P2). */
  | 'blocked-no-consent'
  /** Past grace on a loan liquid at opening, but a leg's price is one the
   *  oracle quorum DISTRUSTS (`PriceStatus.Divergent`, #666), and the
   *  price guard refuses it as a close-out's too (#4009: a close-out may
   *  use the primary price once an announced silence's wait has passed;
   *  `pairPriceOf` asks). The route rule refuses rather than guess: the
   *  whole `triggerDefault` reverts `OraclePriceDivergence` for every
   *  caller until the feeds agree. A
   *  wait, not a missing route and not a refusal on the loan's terms. */
  | 'blocked-price-distrusted'
  /** Past grace and priced for a close-out, but the loan-to-value, which
   *  decides between a sale and handing the collateral over, can't be read.
   *  The other facts of the same read answered, so this is a refusal of that
   *  one figure and not a check still running. */
  | 'value-unread'
  /** Past grace on a loan whose collateral is a BASKET (#4537). Its default
   *  is a separate entry (`triggerBasketDefault`) with a sale plan per leg,
   *  which this app does not send, so the card says so and offers nothing.
   *  None of the single-collateral answers below describes it. */
  | 'basket-elsewhere'
  /** A read this decision depends on has not answered, or failed.
   *
   *  Distinct from `not-yet` because they are opposite errors: showing
   *  `not-yet` for an unread loan tells a lender their position is not
   *  yet closable when it may have been closable for weeks, and showing
   *  a ready state would offer a button whose transaction the chain may
   *  refuse. Unknown says neither. */
  | 'unknown'
  /** The loan is not Active — already repaid, defaulted, liquidated or
   *  sitting in fallback. There is nothing to force. The card does not
   *  render at all in this state. */
  | 'not-applicable';

/** The pair's price as the default's route rule reads it (#4474): see
 *  `pairPriceOf` in `forcedCloseReads.ts`. */
export type PairPrice = 'priced' | 'unpriced' | 'distrusted';

export interface ForcedCloseInput {
  /** `LoanStatus.Active`. Affirmative only — an unread status is not
   *  an active one, so pass `false` while it is unknown and let the
   *  caller's own unknown-handling decide. */
  /** Whether the loan is still open, from the CHAIN's status read.
   *
   *  ROUND 65 P2 — `boolean | undefined`, not `boolean`. Collapsing an
   *  unread status to `false` resolves `not-applicable` and removes the
   *  card outright, which makes a slow or failing status read
   *  indistinguishable from the capability not existing. That is the
   *  failure `Alpha02ConnectedApp.md` forbids in as many words: the
   *  surface appears while checks are still running and stays visible in
   *  its unresolved state. An unread status is now `unknown` — visible,
   *  non-submittable, and saying a check is running — which is what
   *  every other unread input here already resolves to. */
  active: boolean | undefined;
  /** The chain's `DefaultedFacet.isLoanDefaultable(loanId)`.
   *
   *  `undefined` while in flight or after a failed read. NEVER compute
   *  this locally from `startTime + durationDays + grace` — see the
   *  module header. */
  defaultable: boolean | undefined;
  /** `OracleFacet.sequencerHealthy()`. `undefined` = unread. */
  sequencerHealthy: boolean | undefined;
  /** The Diamond's `paused()`. `undefined` = unread. */
  paused: boolean | undefined;
  /** `DefaultedFacet.defaultKycAdmission(loanId).admitted` — the
   *  contract's own verdict on its lender-KYC gate. Always true where the
   *  deployment leaves KYC enforcement off. `undefined` = unread. */
  lenderKycAdmitted: boolean | undefined;
  /** ERC-20 loan or NFT rental. NFT rentals never take the swap path.
   *  `undefined` = unread. */
  assetType: 'erc20' | 'rental' | undefined;
  /** The COLLATERAL leg is an ERC-721/1155, on an ERC-20 loan.
   *
   *  A separate axis from `assetType`, which describes the PRINCIPAL
   *  leg — conflating them is what round 28 caught: an ERC-20 loan
   *  secured by an NFT is a supported shape, it is not a rental, and
   *  the liquidity read is an ERC-20 question that was simply never
   *  issued for it. The card then waited on an answer that could never
   *  arrive. NFT collateral has no oracle feed, so `_checkLiquidity`
   *  resolves it Illiquid and `triggerDefault` takes the same in-kind
   *  branch (its explicit ERC-721 / ERC-1155 vault-withdraw legs),
   *  consent gate included. `undefined` = the loan is unread. */
  collateralIsNft: boolean | undefined;
  /** The collateral is a basket of ERC-20 legs. The single-collateral reads
   *  (KYC admission, match, prices, loan-to-value) do not answer for one.
   *  `undefined` = unread. */
  collateralIsBasket: boolean | undefined;
  /** `loan.riskAndTermsConsentFromBoth`, as stored at init.
   *
   *  Read on the in-kind ILLIQUID route only — the LTV-collapse route
   *  into the same branch is not consent-guarded, and rentals never
   *  enter it. `undefined` = unread. */
  consentFromBoth: boolean | undefined;
  /** `MetricsFacet.hasInternalMatchCandidate(loanId).found`.
   *
   *  The SAME view `attemptInternalMatchAutoDispatch` consults, which
   *  is why this is a read rather than a reimplementation: it already
   *  folds in the `internalMatchEnabled` config flag, the subject's
   *  status, and the matchable-collateral filter. Asking the contract's
   *  own question is the only way this stays correct when any of those
   *  move. `undefined` = unread. */
  internalMatchCandidate: boolean | undefined;
  /** Both legs were Liquid WHEN THE LOAN OPENED — the loan's stored
   *  `collateralLiquidity` and `principalLiquidity`.
   *
   *  This, not a live depth read, is what `LibDefaultRoute.erc20Route`
   *  decides on since #4474 (PRC-525, PRC-534, PRC-622): depth moves
   *  between the opening and the close-out and must never decide who is
   *  paid what. A loan liquid at opening is never sent in kind on a depth
   *  reading; one that was not moves in kind only with both parties'
   *  consent. The app used to ask `checkLiquidityOnActiveNetwork` here,
   *  which predicted an in-kind close (or a refusal) for a loan the chain
   *  now sells. `undefined` = unread. */
  liquidAtOpening: boolean | undefined;
  /** The pair's price now, for a loan liquid at opening: `priced`,
   *  `unpriced` (the default enters the fallback without a sale) or
   *  `distrusted` (the default reverts). `undefined` = unread. */
  pairPrice: PairPrice | undefined;
  /** `RiskFacet.calculateLTV(loanId) > cfgVolatilityLtvThresholdBps()`
   *  — the >110% value collapse that hands the lender the collateral
   *  in kind with no swap attempt.
   *
   *  Only meaningful for a loan liquid at opening with a priced pair:
   *  `calculateLTV` reverts `IlliquidLoanNoRiskMath` on a loan illiquid at
   *  opening, and needs both prices, which is why the order below never
   *  reaches this field otherwise. `undefined` = unread. */
  ltvCollapsed: boolean | undefined;
}

/**
 * Resolve what this lender can do, from facts only.
 *
 * ## The ordering rule that matters
 *
 * **Sequencer health is judged BEFORE the pair's price, and that is
 * load-bearing rather than stylistic.** While the sequencer is down the
 * price reads stop answering as priced, so judging the price first would
 * route a perfectly priced position to `ready-unpriced-fallback` and
 * offer a one-click close, which `triggerDefault` refuses at its own
 * `SequencerUnhealthy` check before it ever looks at collateral. The
 * lender pays gas to be told no, and the card's explanation of what would
 * have happened is wrong as well: it would have described a fallback for
 * a loan that is destined for a sale once the sequencer recovers. (Until
 * #4474 the same held for the live liquidity read, which read every asset
 * illiquid during an outage.)
 *
 * That is the same defect shape as inferring grace locally — a
 * derived answer standing in for the chain's — and it is why both are
 * covered by tests rather than left to reading.
 */
export function decideForcedClose(input: ForcedCloseInput): ForcedCloseReadiness {
  // Nothing to force on a loan that already reached a terminal state.
  // Checked first because every question below is meaningless for one.
  //
  // UNREAD IS NOT TERMINAL (round 65 P2). `undefined` means the status
  // read has not answered — in flight, or failed — and answering
  // `not-applicable` to that removes the whole surface, so a persistent
  // RPC failure looks exactly like a protocol that has no such feature.
  // It is `unknown`, like every other unread input in this resolver.
  if (input.active === undefined) return 'unknown';
  if (!input.active) return 'not-applicable';

  // `whenNotPaused` is `triggerDefault`'s first modifier, so this sits
  // ahead of every other gate — mirroring the contract's own order
  // rather than picking one.
  if (input.paused === true) return 'blocked-paused';
  if (input.paused === undefined) return 'unknown';

  // The lender-KYC gate is next in `triggerDefault`, ahead of the
  // repayment window (#2083), so a lender below the tier is refused
  // whether or not the loan is due yet.
  // It values the single collateral, so it has no answer for a basket, and
  // the basket's own entry is not one this app sends.
  if (input.collateralIsBasket === undefined) return 'unknown';
  if (!input.collateralIsBasket) {
    if (input.lenderKycAdmitted === false) return 'blocked-kyc';
    if (input.lenderKycAdmitted === undefined) return 'unknown';
  }

  // THE REPAYMENT WINDOW COMES FIRST, and this order was inverted until
  // round 42 P2. `triggerDefault` rejects a pre-grace loan at line 249
  // with `NotDefaultedYet`, BEFORE it reaches the sequencer check at
  // line 260 — so a loan three days into a ninety-day term is refused
  // for being early, whatever the sequencer is doing. Asking the
  // sequencer first told that lender their close-out was merely paused
  // until the sequencer recovered, which reads as "this is available and
  // temporarily unavailable" about a position the borrower has most of
  // the term left to save.
  //
  // The earlier ordering was a deliberate choice too, and it was wrong
  // for a reason worth keeping: it was aimed at the heading claiming
  // "This loan is overdue" during an outage. That is a real problem and
  // it already has its own fix — `overdueEstablished` in the card admits
  // only states downstream of an affirmative `defaultable`. Solving it
  // twice, once by mis-ordering the resolver, bought nothing and cost
  // the truthful answer.
  //
  // The chain's answer, never a local recomputation.
  if (input.defaultable === undefined) return 'unknown';
  if (!input.defaultable) return 'not-yet';

  // Everything below is the single-collateral route.
  if (input.collateralIsBasket) return 'basket-elsewhere';

  // BEFORE the pair's price — see the doc comment above. Still ahead of
  // every collateral question, because the price reads fail for
  // EVERY asset while the sequencer is down, so classifying collateral
  // during an outage misroutes a priced position into the fallback arm.
  if (input.sequencerHealthy === false) return 'blocked-sequencer';
  if (input.sequencerHealthy === undefined) return 'unknown';

  // A live swap-to-repay intent commit is deliberately NOT a blocker
  // here. `triggerDefault` opens by calling
  // `forceCancelIntentFor(loanId, TimeDefaultDue)`, which force-cancels the
  // commit and proceeds once the loan is past `endTime + grace` — and
  // we only reach this line when `defaultable` is true, which is that
  // same condition. Pre-grace commits keep their window, but a
  // pre-grace loan already returned `not-yet` above. The borrower's
  // pending intent being cancelled is a consequence worth DISCLOSING in
  // the copy; it is not a reason to withhold the action.

  // THE INTERNAL MATCH COMES FIRST, and this ordering is the contract's
  // rather than a preference (round 34 P2).
  //
  // `triggerDefault` calls `attemptInternalMatchAutoDispatch` at line
  // 287 and returns when it dispatches — BEFORE the liquidity read
  // (312), before the ERC-20 branch (319), and before the LTV-collapse
  // calculation (339). And `hasInternalMatchCandidate` does not exclude
  // a collapsed subject. So a collapsed-but-matchable loan settles as a
  // match, in the LENT asset, possibly partially — while the earlier
  // version of this function had already returned `ready-in-kind` and
  // promised the collateral would move as-is.
  //
  // I had this the wrong way round AND pinned it with a test that
  // asserted the wrong answer for an illiquid matchable loan. Both are
  // corrected; the case is now written as the ordering assertion it
  // should always have been.
  //
  // An unread or failed probe is UNKNOWN, exactly like every other
  // unread input here — and round 35 P2 is why that uniformity matters
  // rather than being tidiness.
  //
  // I first let an unresolved probe fall through to the classification
  // below, reasoning that it "keeps every route's own explanation
  // available and never offers a button on an unproven match". The
  // second half was false the moment the reorder above landed: with the
  // probe unresolved and the collateral illiquid or collapsed, the
  // fallthrough reached `ready-in-kind` — SUBMITTABLE, with copy
  // promising the borrower's collateral — while the contract may find a
  // candidate its own lookup can still see and settle in the lent
  // asset, possibly only partly. My test for the unread probe missed it
  // because its base case is liquid and non-collapsed, so it landed on
  // the one non-submittable arm.
  //
  // Going further than the minimal fix on purpose. Blocking only the
  // submittable routes would leave `ready-needs-route` and
  // `blocked-no-consent` reachable, and both make definite claims that
  // an existing candidate falsifies — that the collateral must be sold,
  // and that the close-out is refused for everyone. This module's own
  // rule is that an unread fact yields a state which asserts nothing;
  // a carve-out would be a second rule for one input.
  if (input.internalMatchCandidate === undefined) return 'unknown';
  if (input.internalMatchCandidate) return 'ready-internal-match';

  // Which execution path the contract will take. NFT rentals never
  // swap, so they need no liquidity read at all.
  if (input.assetType === undefined) return 'unknown';
  if (input.assetType === 'rental') return 'ready-rental';

  // NFT collateral on an ERC-20 loan: no feed, so no liquidity read is
  // issued for it and none is needed — the contract resolves it
  // Illiquid and takes the in-kind branch, consent gate and all.
  if (input.collateralIsNft === undefined) return 'unknown';
  if (input.collateralIsNft) return inKindIfConsented(input.consentFromBoth);

  // `LibDefaultRoute.erc20Route`, in its own order (#4474). What the
  // loan WAS at opening decides first; no live depth read takes part.
  if (input.liquidAtOpening === undefined) return 'unknown';
  if (!input.liquidAtOpening) return inKindIfConsented(input.consentFromBoth);

  // Liquid at opening: the pair's price now. No usable price on either
  // leg sends the default into the fallback without a sale, and that
  // outranks a distrusted other leg (`LibFallback.tryOracleRate`); a
  // price distrusted even as a close-out's reverts the whole default.
  if (input.pairPrice === undefined) return 'unknown';
  if (input.pairPrice === 'unpriced') return 'ready-unpriced-fallback';
  if (input.pairPrice === 'distrusted') return 'blocked-price-distrusted';

  // A priced pair: a genuine >110% LTV collapse skips the sale and hands
  // over the collateral in kind. Deliberately NOT consent-gated — that
  // arm stands on the collapse alone, and adding a gate the chain does
  // not have would withhold a close-out that would in fact succeed.
  if (input.ltvCollapsed === undefined) return 'value-unread';
  if (input.ltvCollapsed) return 'ready-in-kind';

  return 'ready-needs-route';
}

/**
 * What a close-out lands on if the internal-match candidate is gone by
 * the time the transaction mines.
 *
 * WHY THIS EXISTS (review round 39 P2). `ready-internal-match` is
 * returned BEFORE this module looks at the asset type, the collateral
 * shape or an LTV collapse — correctly, because the contract dispatches
 * a match before reaching any of them. But that means one state hides
 * four different fallbacks, and the card's race sentence promised the
 * one that happens to be commonest: that losing the race merely costs a
 * network fee. It does not. If the collateral is an NFT, is illiquid
 * with consent recorded, or sits past the LTV-collapse threshold, the
 * contract falls through to the in-kind branch and the close-out
 * SUCCEEDS — handing over the borrower's collateral instead of the
 * asset the lender expected to be repaid in. Telling a lender the only
 * downside is a fee, when the transaction can complete and deliver a
 * materially different asset, is exactly the kind of confident-but-wrong
 * claim this card exists to avoid.
 *
 * WHY IT IS DERIVED RATHER THAN RE-STATED. The fallback is, by
 * definition, what this same resolver decides when there is no
 * candidate — so it asks that question instead of re-encoding the
 * contract's ordering a second time. A hand-written copy of the
 * ordering would be correct today and would drift the first time the
 * contract's branch order changes, which is the failure mode the
 * ordering comment above spent three review rounds on.
 *
 * Returns `ready-internal-match` only if the caller passes an input
 * that still resolves to it, which cannot happen through this function.
 */
export function forcedCloseWithoutMatch(
  input: ForcedCloseInput,
): ForcedCloseReadiness {
  return decideForcedClose({ ...input, internalMatchCandidate: false });
}

/** The illiquid in-kind branch, which the contract gates on consent. */
function inKindIfConsented(
  consentFromBoth: boolean | undefined,
): ForcedCloseReadiness {
  if (consentFromBoth === undefined) return 'unknown';
  return consentFromBoth ? 'ready-in-kind' : 'blocked-no-consent';
}

/** Whether this readiness can be submitted with an EMPTY try-list.
 *
 *  `ready-in-kind`, `ready-internal-match`, `ready-rental` and
 *  `ready-unpriced-fallback` (which attempts no sale at all). The
 *  internal match is NOT an in-kind close — the protocol settles against
 *  an opposing position and pays in the lent asset — but it shares the
 *  property that matters here: `triggerDefault(loanId, [])` succeeds
 *  while the match holds, because the match is dispatched before the swap
 *  branch is ever reached. (The confirm still attaches a route behind a
 *  match whose loss would need one — {@link confirmRouteNeed} — but that
 *  route is not what makes the match submittable.) `ready-needs-route` is
 *  not in this set: an empty list there reverts `NoEnabledSwapRoute`.
 *  Whether it can be submitted WITH a route is {@link canSubmitFromApp}'s
 *  question. */
export function canSubmitWithoutRoute(readiness: ForcedCloseReadiness): boolean {
  return (
    readiness === 'ready-in-kind' ||
    readiness === 'ready-internal-match' ||
    readiness === 'ready-rental' ||
    readiness === 'ready-unpriced-fallback'
  );
}

/** Whether the app can ask for a sale price on this chain at all (#2463).
 *
 *  `available` — at least one venue in the Diamond's own adapter list is
 *  one this app can quote. `none` — the list was read and none is.
 *  `unknown` — the list has not been read, or the read failed. Kept
 *  three-valued for the reason every input to {@link decideForcedClose}
 *  is: an unread list is neither a button nor a refusal. */
export type RouteAvailability = 'available' | 'none' | 'unknown';

/** What the confirm does about a sale route (#2463, #2078).
 *
 *  - `required` — `ready-needs-route`: the close-out IS a sale, and an
 *    empty try-list reverts `NoEnabledSwapRoute`. No route, no send.
 *  - `behind-match` — `ready-internal-match` whose own fallback is a sale.
 *    The match is dispatched first and the list is never read while it
 *    holds, but the opposing position is one anyone can act on, so the
 *    match can be gone by the time the transaction runs; the contract
 *    then falls through to the swap branch. The route travels with the
 *    match as the answer to losing it, and the match is still sent
 *    without one when none can be found.
 *  - `none` — every other state: the swap branch is unreachable, so the
 *    list is empty.
 *
 *  Keyed on the derived fallback ({@link forcedCloseWithoutMatch}), not
 *  on a second reading of the contract's branch order. */
export type ConfirmRouteNeed = 'required' | 'behind-match' | 'none';

export function confirmRouteNeed(
  readiness: ForcedCloseReadiness,
  matchFallback: ForcedCloseReadiness,
): ConfirmRouteNeed {
  if (readiness === 'ready-needs-route') return 'required';
  if (readiness === 'ready-internal-match' && matchFallback === 'ready-needs-route') {
    return 'behind-match';
  }
  return 'none';
}

/** Whether the card may offer its submit button.
 *
 *  Every {@link canSubmitWithoutRoute} state, plus `ready-needs-route`
 *  when a route can be asked for. `available` is a statement about
 *  venues, not about prices: the route is quoted fresh at confirm time,
 *  and a confirm that gets no quote sends nothing. */
export function canSubmitFromApp(
  readiness: ForcedCloseReadiness,
  routeAvailability: RouteAvailability = 'unknown',
): boolean {
  if (canSubmitWithoutRoute(readiness)) return true;
  return readiness === 'ready-needs-route' && routeAvailability === 'available';
}

/** Whether the card should render at all.
 *
 *  Everything except `not-applicable`, INCLUDING `unknown` and
 *  `not-yet`. A lender looking at an overdue position needs to see that
 *  this route exists and what it is waiting on; hiding the card until
 *  it happens to be actionable is how the feature stayed invisible in
 *  the first place. */
export function shouldRenderForcedClose(readiness: ForcedCloseReadiness): boolean {
  return readiness !== 'not-applicable';
}

/** The `active` input to {@link decideForcedClose}, reconciled from the
 *  page's three sources of loan status (UX3-001, 2026-10-03 live review).
 *
 *  - The viewer must hold the lender position; anything else is a fact
 *    about the viewer, not the loan, and hides the card.
 *  - A CHAIN status that is known and not Active hides it: a settled loan
 *    has nothing to force.
 *  - An INDEXED status that is terminal hides it too. Terminal statuses
 *    are absorbing, so an indexer that reports one can only be ahead of
 *    the chain reads, never wrong. More to the point, the reads behind
 *    `aggregateActive` are not even enabled for such a loan, so deferring
 *    to them meant waiting on an answer that could never arrive: a repaid
 *    loan painted "still checking whether this loan can be closed out"
 *    indefinitely, on a page that stated two rows above that nothing was
 *    owed.
 *  - Otherwise the aggregate decides, and an unread aggregate stays
 *    `undefined` — UNKNOWN, never not-applicable (round 65 P2). That rule
 *    is intact: it governs reads that are enabled and have not answered,
 *    which is a different state from reads that will never run.
 *
 *  `fallback_pending` is deliberately NOT terminal here. It can cure back
 *  to Active, so an unread chain status on such a loan is a genuine
 *  unknown. */
export function resolveForcedCloseActive(args: {
  isLenderHolder: boolean;
  /** True when the chain status is known and is not Active; false when
   *  it is known to be Active; undefined while unread. */
  chainStatusSettled: boolean | undefined;
  /** True when the page's loan row — the indexed row with any live chain
   *  reading folded in — carries a terminal status (anything other than
   *  `active` or `fallback_pending`). */
  indexedStatusTerminal: boolean;
  /** The aggregate's own `active` reading. */
  aggregateActive: boolean | undefined;
}): boolean | undefined {
  if (!args.isLenderHolder) return false;
  if (args.chainStatusSettled === true) return false;
  if (args.indexedStatusTerminal) return false;
  return args.aggregateActive;
}
