/**
 * The per-loan refinance-request plan (#126 slice 3) — ONE copy of the
 * live checks a borrower's refinance request runs before anything is
 * signed, shared by the loan page's refinance form and the "Refinance
 * all" batch on Positions.
 *
 * Before this module the checks lived inline in `RefinanceFlow.submit`. A
 * batch that restated them would be a second copy of the rule, and the
 * copies would drift — the reason the close-out and listing checks moved
 * into `closeOutPlan.ts` and `saleListingPlan.ts`.
 *
 * What a plan is: the request to post (its `createOffer` payload with a
 * hard expiry), the guardrail write it needs first when the loan's
 * auto-refinance caps do not already cover it, and the figures the
 * borrower reviews — today's payoff, what the wallet must hold spare at
 * acceptance, and the most the acceptance can pull (`bound`): on the
 * permit route the wallet's share of the payoff at the request's LAST
 * fillable moment, which the payoff permit is signed for (#1236, #1558,
 * #3042: the new loan's net principal pays the rest inside the Diamond);
 * on the approval bridge the whole payoff at that moment.
 * Or the reason the loan cannot take a request now.
 *
 * The payoff figures come from the contract (`getRefinancePayoff`). On a
 * Diamond deployed before #1558 the payoff is paid from a standing
 * approval instead, sized by the app-side mirror; `route` says which, and
 * that branch goes with the fresh deploy (#3074).
 *
 * What a plan is NOT: the guardrail write, a balance check, an approval
 * or a signature. A batch checks the wallet against the SUM of its loans'
 * spare amounts and approves the sum of their bounds once, so all of that
 * stays with the caller.
 *
 * Read failures THROW, as the inline checks did; a caller that plans many
 * loans turns a throw into that loan's refusal (`planRefinanceForBatch`).
 */
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { offerStake, type OfferStake, type VaultProof } from '@vaipakam/lib/offerPostCommitment';
import { copy } from '../content/copy';
import { captureTxError } from '../lib/errors';
import { formatDate } from '../lib/format';
import { AssetType, LoanStatus } from '../lib/types';
import {
  NO_STAMP_BOUND,
  toRefinanceOfferPayload,
  type CreateOfferPayload,
} from '../lib/offerSchema';
import {
  boundFromStamp,
  makerBindsStamp,
  openingStampSummary,
  readOpeningStamp,
  stampMovedAgainst,
  type OpeningStamp,
} from '../contracts/openingStamp';
import {
  LOAN_STATUS_ACTIVE,
  graceEndOf,
  loanEndTimeOf,
  readLoanLive,
  type LoanLive,
} from '../contracts/loanLive';
import {
  readPayoffQuote,
  readPayoffRoute,
  type PayoffRoute,
} from '../contracts/refinancePayoffPermit';
import {
  assertAssetNotPausedLive,
  assertPositionNftHeldLive,
  isAssetIlliquidLive,
  readGraceSecondsLive,
} from '../contracts/preflights';
import { assertWalletNotSanctionedLive } from './sanctions';
import { readLiveProtocolFees, type ProtocolFees } from './fees';
import { sameLifTerms, type LifTerms } from '../lib/initiationFee';
import { discoverRefinanceRequest } from './refinanceDiscovery';
import { postRefinanceVerdict } from './refinanceInterlock';
import {
  offsetLockRefusal,
  saleSettlementRefusal,
  type CloseOutCtx,
  type CloseOutLoan,
} from './closeOutPlan';

/** The request's on-chain lifetime (its `expiresAt`), and the extra
 *  headroom the caps' end-date window carries past the new-loan duration.
 *  Disclosed in the review; enforced by the OFFER's own expiry (accept
 *  refuses an expired offer), so it holds even when looser caps
 *  pre-exist. */
export const REQUEST_WINDOW_DAYS = 30n;

/**
 * How long a review stays sendable, in CHAIN seconds (#3311): 10 minutes.
 *
 * The review fixes the request's expiry (review-time chain clock + the
 * window) and the payoff bound at that request's last fillable moment, and
 * the request is posted with exactly that expiry, so what the receipt
 * disclosed is what the chain records. A fixed expiry only gets closer:
 * past this age the request would live a noticeably shorter window than
 * the one the borrower read, so the send refuses and asks for a fresh
 * review instead. Judged against the live block's timestamp, never the
 * device clock (a backgrounded or skewed device must not decide it).
 * Ten minutes covers reading the receipt, ticking consent and the wallet
 * prompts of a single request; a longer pause is not the review the
 * borrower consented to.
 */
export const REFINANCE_REVIEW_MAX_AGE_SECONDS = 10n * 60n;

/** What a review fixed, passed back to the send so the checks run at the
 *  SAME request the receipt described (#3311). */
export interface ReviewedRequest {
  /** The request expiry the review was quoted at. */
  requestExpiry: bigint;
  /** #4475 — the opening stamp the review showed (null: none shown). The
   *  request carries exactly these figures as the borrower's bound. */
  openingStamp: OpeningStamp | null;
}

/** The loan fields a plan reads — a subset of the indexer row. */
export interface RefinanceLoan extends CloseOutLoan {
  collateralAsset: string;
}

export type RefinanceCtx = CloseOutCtx;

/** What the borrower chose: the same for every loan in a batch. */
export interface RefinanceTerms {
  /** The highest yearly rate the replacement may carry, in basis points. */
  rateBps: number;
  durationDays: number;
}

/** The fee config the review quoted. The initiation fee is the term rule
 *  read live (#3649), never a default: a review cannot open without it. */
export type ReviewedFees = Pick<ProtocolFees, 'treasuryFeeBps' | 'maxOfferDurationDays'> & {
  lifTerms: LifTerms;
};

export interface RefinanceRequestReady {
  kind: 'ready';
  loanId: number;
  liveLoan: LoanLive;
  /** Chain time of the block the plan was judged at. */
  chainNow: bigint;
  /** How this Diamond pays the payoff: the request's permit, or (before
   *  #1558) a standing approval of the Diamond. */
  route: PayoffRoute;
  /** Today's payoff to the old lender. */
  payoff: bigint;
  /** What the wallet must hold spare at acceptance, and what the accept
   *  pulls from it: the payoff less the new loan's net principal, which
   *  pays the old lender inside the Diamond (#3042) — the interest share
   *  plus the new loan's initiation fee. Judged at today's payoff. */
  topUp: bigint;
  /** The most the acceptance can pull from the wallet. On the permit
   *  route: the wallet's share of the payoff at the request's last
   *  fillable moment, at the live fee rate with no discount (an upper
   *  bound; a discount only lowers the pull) — the permit is signed for
   *  exactly this. On the approval bridge: the whole payoff at that
   *  moment, the approval's size. */
  bound: bigint;
  /** The request's last fillable moment: the permit's deadline, so the
   *  permit lapses with the request. */
  permitDeadline: bigint;
  /** How much the payoff can still grow before the request's last
   *  fillable moment (late fee and interest); 0 when it cannot. */
  headroom: bigint;
  /** The request's own expiry, and whether the chain will clamp it to
   *  the grace end (the honest reviewed lifetime is then the grace end). */
  requestExpiry: bigint;
  graceEnd: bigint;
  expiryGraceClamped: boolean;
  /** Past the due date, inside grace: the payoff carries the late fee. */
  pastDue: boolean;
  /** The guardrail write the request needs first, or null when the
   *  loan's caps already cover it. */
  caps: { rateBps: number; maxNewExpiry: bigint } | null;
  /** #4475 — the liquidation line and discount the replacement loan would
   *  record, which the request carries as the borrower's bound; null when
   *  the collateral stamps nothing (not an ERC-20, or not liquid). At a
   *  send it is the reviewed stamp, kept only while the live one has not
   *  moved against it. */
  openingStamp: OpeningStamp | null;
  /** The request itself, consent given. */
  payload: CreateOfferPayload;
}

export interface RefinanceRefusal {
  kind: 'refused';
  loanId: number;
  reason: string;
  /** The live fee config no longer matches the one reviewed. */
  feesMoved: boolean;
}

const refusal = (loanId: number, reason: string, feesMoved = false): RefinanceRefusal => ({
  kind: 'refused',
  loanId,
  reason,
  feesMoved,
});

/**
 * The checks a refinance request runs immediately before it is signed.
 * A refusal the preflights raise (sanctions, the position NFT not held, a
 * paused asset) and every failed read THROW.
 *
 * Without `reviewed` this IS the review: the request expiry is the live
 * block's time plus the window. With `reviewed` it is the send (#3311):
 * the expiry is the reviewed one, so the bound, the permit deadline, the
 * caps window and the posted request are all judged at the request the
 * receipt described, and a figure moves only when something real moved —
 * not because the chain clock advanced between review and send. A review
 * older than `REFINANCE_REVIEW_MAX_AGE_SECONDS` of chain time is refused.
 */
export async function checkRefinanceRequest(
  ctx: RefinanceCtx,
  loan: RefinanceLoan,
  terms: RefinanceTerms,
  reviewedFees: ReviewedFees,
  reviewed?: ReviewedRequest,
): Promise<RefinanceRequestReady | RefinanceRefusal> {
  const { publicClient, diamond, holder } = ctx;
  // createOffer + the accept-time refinance are Tier-1 — live re-screen
  // before anything can mine.
  await assertWalletNotSanctionedLive(publicClient, diamond, holder);
  // Live state, one round-trip: current holdership (refinance authority
  // follows the borrower NFT), the loan itself (the payload copies its
  // collateral identity VERBATIM — stale values would break carry-over),
  // chain time, the existing guardrails, live fees (the review quoted a
  // cached config), and both legs' pause state.
  const [, liveLoan, latestBlock, caps, liveFees, route] = await Promise.all([
    assertPositionNftHeldLive({
      publicClient,
      diamondAddress: diamond,
      tokenId: loan.borrowerTokenId,
      expectedOwner: holder,
    }),
    readLoanLive(publicClient, diamond, loan.loanId),
    publicClient.getBlock({ blockTag: 'latest' }),
    publicClient.readContract({
      address: diamond,
      abi: DIAMOND_ABI_VIEM,
      functionName: 'getAutoRefinanceCaps',
      args: [BigInt(loan.loanId)],
    }) as Promise<{ enabled: boolean; maxRateBps: number; maxNewExpiry: bigint }>,
    readLiveProtocolFees(publicClient, diamond),
    readPayoffRoute(publicClient, diamond),
    assertAssetNotPausedLive({
      publicClient,
      diamondAddress: diamond,
      asset: loan.lendingAsset as `0x${string}`,
    }),
    assertAssetNotPausedLive({
      publicClient,
      diamondAddress: diamond,
      asset: loan.collateralAsset as `0x${string}`,
    }),
  ]);
  if (liveLoan.status !== LOAN_STATUS_ACTIVE) {
    // A loan in its fallback period is not settled; saying so would send
    // the borrower looking for a close that never happened.
    return refusal(
      loan.loanId,
      Number(liveLoan.status) === LoanStatus.FallbackPending
        ? copy.refinance.inFallback
        : copy.errors.loanAlreadySettled,
    );
  }
  // Carry-over binds to the ORIGINAL borrower: the contract compares the
  // offer creator to the borrower stored at loan init, not the current
  // position holder, so for a transferred position the same offer would
  // become a fresh collateral pledge from the poster's wallet.
  if (liveLoan.borrower.toLowerCase() !== holder.toLowerCase()) {
    return refusal(loan.loanId, copy.errors.refinanceNotOriginalBorrower);
  }
  // #1189/#1236 — the admission gate blocks only STRICTLY past the grace
  // window (an in-grace request is valid; its accept charges the late
  // fee). Judged on the LIVE term and grace bucket, mirroring
  // LibAutoRefinanceCheck, against the EFFECTIVE due date (#668 / #935).
  const graceSeconds = await readGraceSecondsLive({
    publicClient,
    diamondAddress: diamond,
    durationDays: Number(liveLoan.durationDays),
  });
  const chainNow = latestBlock.timestamp;
  const endTime = loanEndTimeOf(liveLoan, chainNow);
  if (chainNow > graceEndOf(liveLoan, graceSeconds, chainNow)) {
    return refusal(loan.loanId, copy.errors.refinancePastGrace);
  }
  // The review quoted a fee config — a governance retune inside its
  // window must force a re-review, not a silent drift between the quoted
  // fees and the enforced ones.
  if (
    liveFees.treasuryFeeBps !== reviewedFees.treasuryFeeBps ||
    !sameLifTerms(liveFees.lifTerms, reviewedFees.lifTerms) ||
    liveFees.maxOfferDurationDays !== reviewedFees.maxOfferDurationDays
  ) {
    return refusal(loan.loanId, copy.match.termsChanged, true);
  }
  // The request this plan is for: the reviewed one at a send, a fresh one
  // at a review. A review whose chain time is too far behind the live
  // block is refused rather than posted with a window it no longer has.
  // (A review slightly AHEAD of this block — an RPC node behind the one
  // the page read — is not stale; the request then lives a few seconds
  // longer than the window, never shorter.)
  const windowSeconds = REQUEST_WINDOW_DAYS * 86_400n;
  if (
    reviewed &&
    chainNow > reviewed.requestExpiry - windowSeconds + REFINANCE_REVIEW_MAX_AGE_SECONDS
  ) {
    return refusal(
      loan.loanId,
      copy.refinance.reviewStale(Number(REFINANCE_REVIEW_MAX_AGE_SECONDS / 60n)),
    );
  }
  const requestExpiry = reviewed ? reviewed.requestExpiry : chainNow + windowSeconds;
  // Guardrails: rate ceiling = the reviewed rate; end-date window =
  // accept-time + duration must fit inside it. Written only when the
  // existing caps don't already cover the reviewed terms — the OFFER's
  // own rate ceiling and expiry are what bind the accept, so looser
  // pre-existing caps are harmless.
  const neededExpiry = requestExpiry + BigInt(terms.durationDays) * 86_400n;
  const capsCover =
    caps.enabled && Number(caps.maxRateBps) >= terms.rateBps && caps.maxNewExpiry >= neededExpiry;
  // The bound is sized at the request's LAST fillable moment (its own
  // expiry or the grace end, whichever first): since #1189 the pull
  // GROWS past maturity by the grace-window late fee. On the permit route
  // it is the wallet's share — the payoff less the new loan's net
  // principal (#3042); the request asks for the old principal
  // (`toRefinanceOfferPayload`), with the live fee rule at the request's
  // term as the bound.
  const quote = await readPayoffQuote({
    publicClient,
    diamond,
    live: liveLoan,
    loanId: BigInt(loan.loanId),
    offerId: 0n,
    chainNow,
    expiresAt: requestExpiry,
    graceSeconds,
    route,
    requestAmount: liveLoan.principal,
    lifTerms: liveFees.lifTerms,
    termDays: terms.durationDays,
  });
  const { payoff, bound } = quote;
  // #4475 — the replacement loan's opening stamp, which the request carries
  // as the borrower's bound. At a review it is the live figures; at a send,
  // the reviewed ones, refused when the live figures moved against them or
  // when the review showed none for a collateral that now stamps. Reads
  // fail closed.
  const openingStamp = await refinanceOpeningStamp(publicClient, diamond, liveLoan, reviewed);
  if (openingStamp === 'moved') return refusal(loan.loanId, copy.match.termsChanged);
  // OfferCreateFacet clamps a refinance request's expiry to the grace
  // boundary (graceEnd + 1); when that binds, the request lives until
  // the grace end, not for the full window.
  const graceEnd = graceEndOf(liveLoan, graceSeconds, chainNow);
  return {
    kind: 'ready',
    loanId: loan.loanId,
    liveLoan,
    chainNow,
    route,
    payoff,
    topUp: quote.topUp,
    bound,
    permitDeadline: quote.lastFillable,
    headroom: quote.growth,
    requestExpiry,
    graceEnd,
    expiryGraceClamped: graceEnd + 1n < requestExpiry,
    pastDue: chainNow > endTime,
    caps: capsCover ? null : { rateBps: terms.rateBps, maxNewExpiry: neededExpiry },
    openingStamp,
    payload: toRefinanceOfferPayload(liveLoan, loan.loanId, {
      rateBpsMax: terms.rateBps,
      durationDays: terms.durationDays,
      consent: true,
      // The request's own hard expiry — what makes the reviewed lifetime
      // true even when looser caps pre-exist, and the moment the bound
      // was computed for.
      expiresAt: requestExpiry,
      stampBound: openingStamp ? boundFromStamp(openingStamp) : NO_STAMP_BOUND,
    }),
  };
}

/** #4475 — the stamp a refinance request carries (see
 *  {@link RefinanceRequestReady.openingStamp}), or `'moved'` when a send
 *  must refuse: the live figures moved against the reviewed ones, or the
 *  review showed none for a collateral that stamps now. */
async function refinanceOpeningStamp(
  publicClient: RefinanceCtx['publicClient'],
  diamond: `0x${string}`,
  liveLoan: LoanLive,
  reviewed: ReviewedRequest | undefined,
): Promise<OpeningStamp | null | 'moved'> {
  const binds = makerBindsStamp({
    offerType: 1,
    collateralAssetType: liveLoan.collateralAssetType,
    collateralAsset: liveLoan.collateralAsset,
  });
  if (!binds) return null;
  const illiquid = await isAssetIlliquidLive({
    publicClient,
    diamondAddress: diamond,
    asset: liveLoan.collateralAsset,
    failClosed: true,
  });
  // Illiquid collateral stamps nothing and meets any bound. A send keeps
  // the bound its review showed (Codex #4486 r2): dropping it would let a
  // loan opened after the collateral turns liquid again fall outside the
  // limits the borrower was shown.
  if (illiquid) return reviewed ? reviewed.openingStamp : null;
  const live = await readOpeningStamp(publicClient, diamond, liveLoan.collateralAsset);
  if (!reviewed) return live;
  if (reviewed.openingStamp === null || stampMovedAgainst(reviewed.openingStamp, live)) {
    return 'moved';
  }
  return reviewed.openingStamp;
}

/**
 * Whether a send must refuse what its review showed (#3311 / Codex #1256
 * r3): the Diamond now pays the payoff by another route, or the bound —
 * the most the acceptance can pull, which the permit or approval is sized
 * on — GREW. Both plans must be for the same request (the send passes the
 * reviewed expiry to `checkRefinanceRequest`), so a growth here is a real
 * change (a late fee, a changed loan, the fee rate), never the clock.
 * A bound that shrank is fine: the pull only gets smaller.
 */
export function reviewedBoundMoved(
  plan: Pick<RefinanceRequestReady, 'route' | 'bound'>,
  reviewed: Pick<RefinanceRequestReady, 'route' | 'bound'>,
): boolean {
  return plan.route !== reviewed.route || plan.bound > reviewed.bound;
}

/**
 * What a ready request sets aside in the holder's vault (#3379 B3 part 2c):
 * nothing new. The request carries the loan's own collateral over, which
 * the protocol decides at creation (`LibAutoRefinanceCheck.isCarryOver`):
 * the poster is the loan's borrower, the collateral is single-value and
 * identical to the loan's, and the loan's collateral lien is live. The plan
 * refuses a poster who is not the borrower and copies the collateral
 * verbatim from the live loan, and an Active loan's collateral is under its
 * lien, so a ready request always carries over. Were that ever wrong the
 * vault would refuse the post (its commitment would name a different
 * stake); it can never set aside something the holder did not sign for.
 */
export function refinanceRequestStake(plan: Pick<RefinanceRequestReady, 'payload'>): OfferStake {
  return offerStake(plan.payload, { carryOver: true });
}

/** The Diamond calls a ready request makes, in order: the guardrail
 *  write when needed, then the request. The request's own validation
 *  refuses caps that do not cover it, so it can never post without the
 *  guardrails it needs. `validUntil` is the request's transaction deadline
 *  (#3412), read from chain time at the send (`contracts/txDeadline.ts`). */
export function refinanceCalls(
  plan: RefinanceRequestReady,
  validUntil: bigint,
  /** The holder's proof of the request's commitment (#3379 B3 part 2c),
   *  signed for exactly this payload with `validUntil` as its deadline. */
  proof: VaultProof,
): { functionName: string; args: readonly unknown[] }[] {
  const calls: { functionName: string; args: readonly unknown[] }[] = [];
  if (plan.caps) {
    calls.push({
      functionName: 'setAutoRefinanceCaps',
      args: [BigInt(plan.loanId), true, plan.caps.rateBps, plan.caps.maxNewExpiry],
    });
  }
  calls.push({ functionName: 'createOffer', args: [plan.payload, validUntil, proof] });
  return calls;
}

/**
 * A request the protocol would refuse because the loan already has one
 * on record — open, or expired and never cancelled (#2424 r7) — found
 * live, or a search that could not answer. ONE rule for the loan page's
 * form and the batch; `openMsg` lets the batch point at the loan's own
 * page instead of the form's wording.
 */
export async function refinancePostRefusal(
  ctx: RefinanceCtx,
  loan: CloseOutLoan,
  openMsg: string = copy.refinance.alreadyOpen,
): Promise<string | null> {
  const verdict = postRefinanceVerdict(
    await discoverRefinanceRequest({
      client: ctx.publicClient,
      diamond: ctx.diamond,
      loanId: BigInt(loan.loanId),
      sinceOfferId: BigInt(loan.offerId),
      holder: ctx.holder,
    }),
  );
  if (verdict === 'open') return openMsg;
  if (verdict === 'expired') return copy.refinance.expiredBlocksNew;
  if (verdict === 'capped') return copy.refinance.cappedBlocks;
  if (verdict === 'unchecked') return copy.refinance.uncheckedBlocks;
  return null;
}

/**
 * The statements a refinance request makes that depend on the loan. ONE
 * source for the loan page's form and the batch review, so a statement
 * the form makes cannot go missing from the batch.
 */
export interface RefinanceStatements {
  /** Past the due date: the payoff carries the growing late fee. */
  pastDue: string | null;
  /** Periodic interest on THIS loan: while the request is open, an
   *  overdue period makes a lender's acceptance fail until it is settled. */
  keepPeriodsCurrent: string | null;
  /** Periodic interest: scheduled interest ends with this loan, and the
   *  replacement runs on its own terms. */
  cadenceChange: string | null;
  /** When the request ends. */
  whenEnds: string;
}

export function refinanceStatements(loan: {
  pastDue: boolean;
  periodic: boolean;
  expiryGraceClamped: boolean;
  graceEnd: bigint;
}): RefinanceStatements {
  return {
    pastDue: loan.pastDue ? copy.refinance.graceNote : null,
    keepPeriodsCurrent: loan.periodic ? copy.refinance.periodicWarning : null,
    cadenceChange: loan.periodic ? copy.refinance.cadenceChangeNote : null,
    whenEnds: copy.refinance.whenEndsComposed(
      loan.expiryGraceClamped
        ? copy.refinance.expiresAtGraceEnd(formatDate(Number(loan.graceEnd)))
        : copy.refinance.expiresAfterDays(Number(REQUEST_WINDOW_DAYS)),
    ),
  };
}

/** Every statement for one loan, in the order the loan page makes them,
 *  as one list for the batch review. */
export function refinanceNotes(plan: RefinanceRequestReady): string[] {
  const s = refinanceStatements({
    pastDue: plan.pastDue,
    periodic: plan.liveLoan.periodicInterestCadence !== 0,
    expiryGraceClamped: plan.expiryGraceClamped,
    graceEnd: plan.graceEnd,
  });
  return [
    s.pastDue,
    s.keepPeriodsCurrent,
    s.cadenceChange,
    s.whenEnds,
    plan.openingStamp ? openingStampSummary(plan.openingStamp) : null,
  ].filter((n): n is string => n !== null);
}

export type RefinanceBatchPlan = (RefinanceRequestReady & { notes: string[] }) | RefinanceRefusal;

/**
 * The plan for one loan in a batch. A batch carries only loans with
 * NOTHING else to disclose: where the loan page holds its refinance form
 * (a rental, an accepted sale waiting to complete, a request already on
 * record, an open offset), the batch leaves the loan out and says why.
 * Every read failure is that loan's refusal, never the batch's.
 *
 * With a `reviewed` plan it is the late re-check before a send: a loan
 * whose bound or spare amount grew past the one reviewed, whose payoff
 * route changed (the Diamond was upgraded), or
 * whose statements changed (it went past due, its request would now end
 * at the grace end), is left out rather than posted on terms the
 * borrower did not see. The reviewed figures are what the balance check
 * and the approval of the Diamond or of Permit2 were sized on, so a loan is sent only while its
 * figures are at most those: in grace the spare amount grows with each
 * day's late fee while the bound stays fixed at the grace end, and a
 * request sent on a grown spare amount could be posted already unfunded.
 * A figure that shrank is fine: the pull only gets smaller. The re-check
 * runs at the reviewed request's own expiry (#3311), so the bound is
 * compared at the deadline it was reviewed at, and a review older than
 * `REFINANCE_REVIEW_MAX_AGE_SECONDS` of chain time leaves the loan out —
 * which a long batch can reach for its last loans.
 */
export async function planRefinanceForBatch(
  ctx: RefinanceCtx,
  loan: RefinanceLoan,
  terms: RefinanceTerms,
  reviewedFees: ReviewedFees,
  reviewed?: Extract<RefinanceBatchPlan, { kind: 'ready' }>,
): Promise<RefinanceBatchPlan> {
  try {
    if (loan.assetType !== AssetType.ERC20) {
      return refusal(loan.loanId, copy.batchRefinance.ownPageRental);
    }
    const blocked =
      (await saleSettlementRefusal(ctx.publicClient, ctx.diamond, loan, ctx.holder)) ??
      (await refinancePostRefusal(ctx, loan, copy.batchRefinance.ownPageOpenRequest)) ??
      (await offsetLockRefusal(ctx, loan));
    if (blocked) return refusal(loan.loanId, blocked);
    // The late re-check runs at the REVIEWED request (#3311): its expiry,
    // so the bound below is compared at the same deadline it was reviewed
    // at, and the request posts with the expiry the review described.
    const plan = await checkRefinanceRequest(
      ctx,
      loan,
      terms,
      reviewedFees,
      reviewed
        ? { requestExpiry: reviewed.requestExpiry, openingStamp: reviewed.openingStamp }
        : undefined,
    );
    if (plan.kind === 'refused') return plan;
    const notes = refinanceNotes(plan);
    if (
      reviewed &&
      (notes.join('\n') !== reviewed.notes.join('\n') ||
        reviewedBoundMoved(plan, reviewed) ||
        plan.topUp > reviewed.topUp)
    ) {
      return refusal(loan.loanId, copy.batchRefinance.changedSinceReview);
    }
    return { ...plan, notes };
  } catch (err) {
    return refusal(loan.loanId, captureTxError(err));
  }
}
