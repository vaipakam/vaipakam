/**
 * Guided offer flow — the shared engine behind Borrow and Lend,
 * covering journeys B1/B2 (borrower) and L1/L2 (lender) from
 * docs/TestScopes/BasicUserJourneyMap.md:
 *
 *   Details → Offers → [Your terms, post-only] → Review & sign → Done
 *
 * After the user says what asset and roughly how much, the flow first
 * shows MATCHING OPEN OFFERS (accept path — the loan opens
 * immediately); posting their own offer/request is the explicit
 * fallback. Both paths end at the same six-row review receipt and
 * fixable-items checklist, and the single risk+terms consent.
 *
 * Accept path mechanics (#662): the acceptor signs an EIP-712
 * `AcceptTerms` built from the CANONICAL on-chain offer
 * (contracts/useAcceptTerms.ts), the acceptor-side ERC-20 is approved
 * for the exact canonical amount, then `acceptOffer(id, terms, sig)`.
 * Post path: approve the locked side, then `createOffer(payload)`
 * with the verbatim-copied offerSchema mapping.
 *
 * Deep link: `?offer=<id>` (the Offer Book's "Use this offer") lands
 * directly on Review with that offer selected, when it is still open
 * and on this flow's side of the market.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { offerBasketShape } from '../data/basketLegs';
import { offerAcceptPath } from '../data/offerLinks';
import { Search } from 'lucide-react';
import { usePublicClient, useWalletClient } from 'wagmi';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { encodeFunctionData, type Address } from 'viem';
import { useActiveChain } from '../chain/useActiveChain';
import { getSupportedChain } from '../chain/chains';
import { useMode } from '../app/ModeContext';
import { DIAMOND_ABI_VIEM, useDiamondWrite } from '../contracts/diamond';
import {
  PREVIEW_PROOF,
  creatorVaultAddress,
  offerStake,
  permitCanCarry,
  signOfferPostPermitProof,
  signOfferPostProof,
  type VaultProof,
} from '../contracts/offerPostProof';
import { acceptLoanStep, NetworkFeeCancelledError } from '../data/networkFeeConfirm';
import {
  disablePermit2ForSession,
  usePermit2Signing,
} from '../contracts/usePermit2Signing';
import {
  useAcceptTermsSigning,
  useAcceptorCeilingRecheck,
} from '../contracts/useAcceptTerms';
import { SimulationPreview } from './SimulationPreview';
import { CollateralPrecheck } from './CollateralPrecheck';
import { SelectMenu } from './SelectMenu';
import { AmountPrecisionHint } from './AmountPrecisionHint';
import { useTxSimulation, type TxSimInput } from '../contracts/useTxSimulation';
import { PREVIEW_VALID_UNTIL, readTxValidUntil } from '../contracts/txDeadline';
import {
  ensureAllowance,
  isAddressLike,
  useTokenBalance,
  useTokenMeta,
} from '../contracts/erc20';
import { useActiveOffers, useOffer } from '../data/hooks';
import { useProtocolFees, readLiveProtocolFees } from '../data/fees';
import { formatLifRate, sameLifTerms } from '../lib/initiationFee';
import { useOfferBookFloor, useOpenOfferCount } from '../data/offerFloor';
import { useGraceLabel } from '../data/protocol';
import { assertWalletNotSanctionedLive } from '../data/sanctions';
import {
  assertAcceptPreviewClearLive,
  assertAssetNotPausedLive,
  assertErc20BalanceLive,
  isAssetIlliquidLive,
} from '../contracts/preflights';
import type { IndexedOffer } from '../data/indexer';
import {
  OFFER_DURATION_BUCKETS_DAYS,
  initialOfferTerms,
  openOfferStanding,
  toCreateOfferPayload,
  validateOfferTerms,
  withConsent,
  NO_STAMP_BOUND,
  type OfferTerms,
} from '../lib/offerSchema';
import {
  cadenceAllowed,
  useCadenceAdmission,
  type CadenceTerms,
} from '../data/cadenceAdmission';
import { CadencePicker } from './CadencePicker';
import { AssetType } from '../lib/types';
import {
  loanEndTimeOf,
  readLoanLive,
  saleBuyerRemainingInterest,
  type LoanLive,
} from '../contracts/loanLive';
import { linkedOfferKind } from '../contracts/linkedOfferKind';
import { saleSettlementNow } from '../data/loanSalePending';
import {
  offsetReviewBlock,
  offsetReviewFingerprint,
  readOffsetReviewLive,
  type OffsetReviewBlock,
} from '../data/offsetAcceptReview';
import {
  lenderCollateralLine,
  readRefinanceRequestLive,
  sameRefinanceReview,
} from '../data/refinanceRequestReview';
import {
  exactUnitsOrNull,
  formatBpsAsPercent,
  formatDate,
  formatDurationDays,
  formatTokenAmount,
  formatTokenAmountExact,
  fullTermInterest,
  isTooPrecise,
} from '../lib/format';
import {
  isPlainDecimal,
  isPositiveDecimal,
  isGasEstimationTrap,
  captureTxError,
} from '../lib/errors';
import { copy } from '../content/copy';
import { FlowDoneCard, ReviewFooter } from './FlowFinish';
import { LifecycleTermsList } from './LifecycleTermsList';
import { OpeningStampList } from './OpeningStampList';
import { useOpeningStampReview } from '../contracts/useOpeningStampReview';
import {
  acceptorBindsStamp,
  makerBindsStamp,
  readOpeningStamp,
  stampBoundToSign,
} from '../contracts/openingStamp';
import { rateFieldsOf, type RateSource } from '../contracts/fillRate';
import { useFillRateReview } from '../contracts/useFillRateReview';
import { LinkedRateNote } from './LinkedRateNote';
import { TokenScreenBanner } from './TokenScreenBanner';
import {
  cadenceText,
  lifecycleFromOffer,
  type LifecycleTerms,
  type ReviewedAcceptTerms,
  type ReviewedIlliquidLegs,
} from '../contracts/acceptReview';
import {
  FullTariffOptIn,
  FULL_TARIFF_OFF,
  type FullTariffChoice,
} from './FullTariffOptIn';
import { flowDisabled } from '../lib/killSwitch';
import { useBookTokenSecurity } from '../data/tokenSecurity';
import {
  assertTokenScreenLive,
  screenTargets,
  useTokenScreen,
} from '../contracts/acceptTokenScreen';
import {
  OfferRiskBadge,
  offerScreenableLegs,
  type OfferRiskLevel,
} from './TokenRiskBadge';
import {
  MATCH_SCREEN_MAX,
  MATCH_SCREEN_STEP,
  pickGuidedMatches,
} from './guidedMatches';
import {
  makeStepper,
  plannedApprovePrompts,
  readAllowance,
  useAllowanceForPlan,
  type Stepper,
  type SubmitProgress,
} from '../lib/submitProgress';
import { AssetPicker } from './AssetPicker';
import { MarketFreshnessNote } from './MarketFreshnessNote';
import { Checklist, allChecksPass, type CheckItem } from './Checklist';
import { ReviewReceipt, type ReceiptData } from './ReviewReceipt';
import { EmptyState } from './EmptyState';
import { ConnectButton } from './ConnectButton';
import { StepNav, type StepDef } from './StepNav';
import { consentCheck, useEligibility } from './useEligibility';
import { useReviewConsent } from '../hooks/useReviewConsent';
import { idleAware } from '../lib/idle';
import { readPositionOwnerOn } from '../contracts/positionNft';
import { FailedReadNote } from './ServiceReference';
import { LenderWaitFacts } from './LenderWaitFacts';
import { offerTermNow } from '../lib/dueBy';
import { useOfferTermView } from '../lib/useOfferTermView';
import { beginFlow, type ReadGeneration } from '../chainOnly/walletReads';

/** #4475 — the stamp bound every PREVIEW of a posting carries (the receipt,
 *  the locked amount, the cadence terms, the dry runs). `createOffer` only
 *  stores the bound, so no preview's figures or outcome depend on it. The
 *  send carries the reviewed bound instead (`postStampBound`). */
const PREVIEW_STAMP_BOUND = NO_STAMP_BOUND;
const ZERO_ADDR = '0x0000000000000000000000000000000000000000';

type Side = 'lender' | 'borrower';
type FlowStep = 'details' | 'choose' | 'terms' | 'review' | 'done';
type FlowMode = 'accept' | 'post';

interface SideCopy {
  title: string;
  lede: string;
  amountLabel: string;
  amountHint: string;
  rateLabel: string;
  rateHint: string;
  collateralLabel: string;
  collateralHint: string;
  submitLabel: string;
  doneTitle: string;
  doneBody: string;
  matchTitle: string;
  matchLede: string;
  matchEmpty: string;
  orPost: string;
  acceptSubmitLabel: string;
  acceptDoneBody: string;
}

/** Computed per render (not a module constant): the copy proxy
 *  translates at ACCESS time, so a module-scope read would freeze the
 *  import-time language (Codex #1309 r3). Re-read on every render;
 *  LanguageRemount re-renders this flow on language change. */
const SIDE_COPY = (): Record<Side, SideCopy> => ({
  lender: {
    title: copy.lend.title,
    lede: copy.lend.lede,
    amountLabel: copy.offerFlow.lender.amountLabel,
    amountHint: copy.offerFlow.lender.amountHint,
    rateLabel: copy.offerFlow.lender.rateLabel,
    rateHint: copy.lend.yieldNotGuaranteed,
    collateralLabel: copy.offerFlow.lender.collateralLabel,
    collateralHint: copy.offerFlow.lender.collateralHint,
    submitLabel: copy.lend.postOffer,
    doneTitle: copy.lend.posted,
    doneBody: copy.lend.postedNext,
    matchTitle: copy.match.lendTitle,
    matchLede: copy.match.lendLede,
    matchEmpty: copy.match.emptyLend,
    orPost: copy.match.orPostLend,
    acceptSubmitLabel: copy.offerFlow.lender.acceptSubmitLabel,
    acceptDoneBody: copy.match.lenderNext,
  },
  borrower: {
    title: copy.borrow.title,
    lede: copy.borrow.lede,
    amountLabel: copy.offerFlow.borrower.amountLabel,
    amountHint: copy.offerFlow.borrower.amountHint,
    rateLabel: copy.offerFlow.borrower.rateLabel,
    rateHint: copy.offerFlow.borrower.rateHint,
    collateralLabel: copy.offerFlow.borrower.collateralLabel,
    collateralHint: copy.borrow.lockNow,
    submitLabel: copy.borrow.postRequest,
    doneTitle: copy.borrow.posted,
    doneBody: copy.borrow.postedNext,
    matchTitle: copy.match.borrowTitle,
    matchLede: copy.match.borrowLede,
    matchEmpty: copy.match.emptyBorrow,
    orPost: copy.match.orPostBorrow,
    acceptSubmitLabel: copy.offerFlow.borrower.acceptSubmitLabel,
    acceptDoneBody: copy.match.borrowerNext,
  },
});

/** The headline principal of an offer row, role-correct: a lender
 *  offer's size is `amountMax`; a borrower request's is `amount`
 *  (mirrors `_bindTermsToOffer` for direct accepts). */
function offerPrincipal(offer: IndexedOffer): bigint {
  return BigInt(offer.offerType === 0 ? offer.amountMax : offer.amount);
}

function offerRateBps(offer: IndexedOffer): number {
  return offer.offerType === 0 ? offer.interestRateBps : offer.interestRateBpsMax;
}

/** One source for the interest-mode consent line (accept + post).
 *  The pro-rata phrasing is audience-specific: "repaying early costs
 *  less" is the borrower's frame; the lender's is "early repayment
 *  earns less". */
function interestModeNote(
  useFullTermInterest: boolean,
  audience: 'borrower' | 'lender',
): string {
  if (useFullTermInterest) return copy.match.interestModeFullTerm;
  return audience === 'borrower'
    ? copy.match.interestModeProRata
    : copy.match.interestModeProRataLender;
}

function MatchOfferRow({
  offer,
  side,
  risk,
  checking,
  onChoose,
}: {
  offer: IndexedOffer;
  side: Side;
  risk: OfferRiskLevel | null;
  /** #2535 — the security screen has not answered for every leg yet:
   *  the row is listed in its place but cannot be chosen. */
  checking: boolean;
  onChoose: () => void;
}) {
  const lendingMeta = useTokenMeta(offer.lendingAsset);
  const collateralMeta = useTokenMeta(offer.collateralAsset);
  const principal = offerPrincipal(offer);
  const amountStr = lendingMeta.data
    ? `${formatTokenAmount(principal, lendingMeta.data.decimals)} ${lendingMeta.data.symbol}`
    : '…';
  const collateralStr = collateralMeta.data
    ? `${formatTokenAmount(offer.collateralAmount, collateralMeta.data.decimals)} ${collateralMeta.data.symbol}`
    : '…';

  return (
    <div className="item-row">
      <span className="row-main">
        <span className="row-title">
          {copy.offerFlow.rowMainLine(
            side === 'borrower' ? copy.offerFlow.rowBorrow : copy.offerFlow.rowLend,
            amountStr,
            formatBpsAsPercent(offerRateBps(offer)),
          )}{' '}
          <OfferRiskBadge level={risk} />
          {checking ? (
            <span
              className="badge badge-neutral"
              title={copy.tokenSecurity.badge.checking.title}
            >
              {copy.tokenSecurity.badge.checking.label}
            </span>
          ) : null}
        </span>
        <br />
        <span className="row-sub">
          {formatDurationDays(offerTermNow(offer))} ·{' '}
          {side === 'borrower'
            ? copy.offerFlow.receipts.youLockCollateral(collateralStr)
            : copy.offerFlow.receipts.theyLockCollateral(collateralStr)}{' '}
          · {copy.offerFlow.offerNumber(offer.offerId)}
          {/* #2421 — a refinance request is named in the list too, only on a
              positive tag (an unread tag is unknown, never "not one"); the
              review reads it live before anything can be signed. */}
          {(offer.refinanceTargetLoanId ?? 0) > 0
            ? ` · ${copy.offers.refinanceRequestTag(String(offer.refinanceTargetLoanId))}`
            : null}
        </span>
      </span>
      <button
        type="button"
        className="btn btn-primary btn-sm"
        disabled={checking}
        title={checking ? copy.tokenSecurity.badge.checking.title : undefined}
        onClick={onChoose}
      >
        {copy.match.choose}
      </button>
    </div>
  );
}

export function OfferFlow({ side, initialMarket, createOnly = false }: {
  side: Side;
  /** Seeds only a newly mounted flow; parent must key it by chain/wallet/pair. */
  initialMarket?: Pick<OfferTerms, 'lendingAsset' | 'collateralAsset' | 'durationDays'>;
  /** Marketplace has already shown the book; proceed directly to own terms. */
  createOnly?: boolean;
}) {
  const text = SIDE_COPY()[side];
  const { isAdvanced } = useMode();
  const { address, walletChain, readChain, isConnected } = useActiveChain();
  const { data: walletClient } = useWalletClient();
  const publicClient = usePublicClient({ chainId: walletChain?.chainId });
  const { write } = useDiamondWrite();
  const permit2 = usePermit2Signing();
  const { sign: signAcceptTerms } = useAcceptTermsSigning();
  // Re-check the acceptor's tariff ceiling immediately before EVERY final
  // write (Codex #1700 r7): the approval / Permit2 step runs after the accept
  // signature, so the quote can cross in between and the transaction would be
  // sent only to revert `FeeEntitlementTariffAboveAuth`, burning the gas.
  const recheckCeiling = useAcceptorCeilingRecheck();
  const fees = useProtocolFees();
  const queryClient = useQueryClient();
  // Codex #2675 r1 — the submit-time recheck of a live review (refinance,
  // sale, offset) IS a refetch of that review's own query. A fresh answer
  // replaces the cached one, so the review re-renders it and the consent
  // fingerprint voids an earlier tick; a failed read puts the review into
  // its unread state (check-failed banner, retry, not signable) instead of
  // leaving the earlier clear answer on screen after the app has just
  // failed to substantiate it.
  const recheckReview = <T,>(queryKey: readonly unknown[], read: () => Promise<T>) =>
    queryClient.fetchQuery({ queryKey, queryFn: read, staleTime: 0 });
  const [searchParams, setSearchParams] = useSearchParams();

  const [step, setStep] = useState<FlowStep>('details');
  const [mode, setMode] = useState<FlowMode>('post');
  const [selected, setSelected] = useState<IndexedOffer | null>(null);
  // #1355 — the acceptor's own Full VPFI tariff opt-in for THIS accept.
  // Deliberately OUTSIDE `form` (the post/accept shared struct): it is
  // scoped to the selected offer and must reset with it.
  const [fullTariff, setFullTariff] = useState<FullTariffChoice>(FULL_TARIFF_OFF);
  const selectedOfferId = selected?.offerId;
  // #4734 (Codex #4884 r2) — the selected offer's term as this review shows
  // it, re-resolved when a dated request's next whole day passes. The
  // receipt, the tariff card and the signature's reviewed terms all read
  // this one value; nothing on the accept path resolves the term again.
  const reviewTerm = useOfferTermView(selected);
  // Reset as a render-phase ADJUSTMENT rather than in an effect (#1520).
  // The effect version committed one frame in which the PREVIOUS offer's
  // tariff choice was live against the newly selected offer — and this choice
  // is fee-bearing, so that frame mispriced the receipt the user was looking
  // at. React re-runs the render before painting, so the stale choice is
  // never displayed. An initializer alone cannot do this: it would freeze the
  // first offer's choice, which is what the effect was there for.
  const [fullTariffFor, setFullTariffFor] = useState(selectedOfferId);
  if (fullTariffFor !== selectedOfferId) {
    setFullTariffFor(selectedOfferId);
    setFullTariff(FULL_TARIFF_OFF);
  }
  // The terms only: the risk-and-terms consent lives with the review
  // (`useReviewConsent` below, #1696) and joins them at payload time.
  const [form, setForm] = useState<OfferTerms>({
    ...initialOfferTerms,
    ...initialMarket,
    offerType: side,
  });
  // #1037 — null while idle; {kind, current, total} during the
  // multi-prompt submission so the button can say WHERE the user is
  // ("Approving… (2 of 3)") instead of one flat waiting state.
  const [progress, setProgress] = useState<SubmitProgress | null>(null);
  const submitting = progress !== null;
  // Synchronous re-entrancy lock for submit() — see the comment there.
  const submitLockRef = useRef(false);
  // Set true the instant submitPost/submitAccept reaches the FINAL
  // create/accept write (after every approval/permit step). The pre-sign dry
  // run describes only that final tx, so its reason may substitute the live
  // error ONLY when the failure happened at/after this point — never for an
  // earlier approval failure (#1094 Codex).
  const reachedFinalSendRef = useRef(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [deepLinkNotice, setDeepLinkNotice] = useState<string | null>(null);
  const [txHash, setTxHash] = useState<string | null>(null);
  // Set at submit time — after success the offer is consumed and the
  // cached linkage queries reset, so the done screen can't re-derive
  // what KIND of accept just completed.
  const [doneWasSaleBuy, setDoneWasSaleBuy] = useState<string | null>(null);

  // ANY form edit is potentially disclosure-driving. The consent is keyed
  // on the whole form (see `useReviewConsent` below), so every edit voids
  // it without a call site having to remember to.
  const set = (patch: Partial<OfferTerms>) =>
    setForm((f) => ({ ...f, ...patch }));

  // ---- Deep link (?offer=<id>) from the Offer Book -------------------
  // Validates the SAME rules as the browse path (side, open, ERC-20
  // both legs, not my own offer) and turns every dead link into a
  // plain-language notice instead of a silent hang.
  const offerParam = createOnly ? null : searchParams.get('offer');
  const offerParamValid =
    offerParam !== null && /^\d+$/.test(offerParam.trim()) && offerParam.trim() !== '';
  const deepLinkId = offerParamValid ? Number(offerParam) : undefined;
  const deepLinkQuery = useOffer(deepLinkId);
  const navigate = useNavigate();
  useEffect(() => {
    if (offerParam === null || selected || step !== 'details') return;
    const clear = (notice: string) => {
      setDeepLinkNotice(notice);
      setSearchParams({}, { replace: true });
    };
    if (!offerParamValid) {
      clear(copy.match.offerNotFound);
      return;
    }
    // Offer ids repeat across chains — a link minted on one network
    // must never resolve against another. Old links without the param
    // pass through (they predate multi-chain deep links).
    const chainParam = searchParams.get('chain');
    if (chainParam !== null && Number(chainParam) !== readChain.chainId) {
      const target = getSupportedChain(Number(chainParam));
      clear(
        copy.match.wrongChainLink(
          target ? target.name : copy.common.networkFallback(chainParam),
        ),
      );
      return;
    }
    if (deepLinkQuery.isLoading) return; // genuinely still loading
    const row = deepLinkQuery.data;
    if (row === null || row === undefined) {
      // 404 / pruned / indexer down — getJson collapses them to null.
      clear(copy.match.offerNotFound);
      return;
    }
    // #4537 part F — a basket offer is taken only on the basket screen
    // (every other accept route is refused on chain), whichever side posted
    // it, so an old or hand-made link lands there instead of a dead end.
    if (offerBasketShape(row).kind === 'basket') {
      navigate(offerAcceptPath(row), { replace: true });
      return;
    }
    const wantedType = side === 'borrower' ? 0 : 1;
    if (row.offerType !== wantedType) {
      clear(copy.match.wrongSide);
      return;
    }
    if (
      row.assetType !== AssetType.ERC20 ||
      row.collateralAssetType !== AssetType.ERC20
    ) {
      clear(copy.match.wrongKind);
      return;
    }
    if (address && row.creator.toLowerCase() === address.toLowerCase()) {
      clear(copy.match.ownOffer);
      return;
    }
    if (row.status !== 'active') {
      clear(copy.match.offerGone);
      return;
    }
    // #3205 — tied to a loan position that moved since it was posted: it can
    // never complete, so the review is never opened for it.
    if (row.positionFlow?.movedSinceOpened === true) {
      clear(copy.match.offerPositionMoved);
      return;
    }
    // Deliberately an effect (#1520): this is a DEEP-LINK arrival, not a
    // derived value. The row does not exist until the indexer query resolves,
    // and what happens on arrival is a multi-step flow transition — select the
    // offer, switch to accept mode, jump to the review step. There is no
    // render-phase expression of "when this async row lands, move the flow",
    // and the guards above (wrong side, wrong kind, own offer, gone) all read
    // the resolved row.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setForm((f) => ({ ...f, lendingAsset: row.lendingAsset }));
    setSelected(row);
    setMode('accept');
    setStep('review');
  }, [
    offerParam,
    offerParamValid,
    deepLinkQuery.isLoading,
    deepLinkQuery.data,
    navigate,
    selected,
    step,
    side,
    address,
    searchParams,
    readChain.chainId,
    setSearchParams,
  ]);

  // ---- Token facts ----------------------------------------------------
  const lendingMeta = useTokenMeta(form.lendingAsset || undefined);
  const collateralMeta = useTokenMeta(form.collateralAsset || undefined);
  // #3242 — the offer-book floor the lender's smallest fill must meet.
  const bookFloor = useOfferBookFloor(form.lendingAsset || undefined);
  // #3242 — the wallet's open offers against the per-wallet cap. Only a
  // posted offer counts; accepting one adds nothing to the creator's book.
  const openOfferCount = useOpenOfferCount(mode === 'post' ? address : undefined);
  const offerCapStanding = openOfferStanding(
    openOfferCount,
    form.refinanceTargetLoanId !== '' && form.refinanceTargetLoanId !== '0',
  );
  // Accept mode: the selected offer's collateral leg (borrower side pays it).
  const selectedCollateralMeta = useTokenMeta(selected?.collateralAsset);

  // What the connected wallet must PAY/LOCK for the current path:
  //   post+lender    → principal            (form.lendingAsset)
  //   post+borrower  → collateral           (form.collateralAsset)
  //   accept+borrower→ offer's collateral   (selected.collateralAsset)
  //   accept+lender  → offer's principal    (selected.lendingAsset)
  const lockedAssetAddress =
    mode === 'accept' && selected
      ? side === 'borrower'
        ? selected.collateralAsset
        : selected.lendingAsset
      : side === 'lender'
        ? form.lendingAsset
        : form.collateralAsset;
  const lockedMeta =
    mode === 'accept' && selected
      ? side === 'borrower'
        ? selectedCollateralMeta
        : lendingMeta
      : side === 'lender'
        ? lendingMeta
        : collateralMeta;
  const lockedBalance = useTokenBalance(lockedAssetAddress || undefined);

  const readClient = usePublicClient({ chainId: readChain.chainId });

  // A Borrower-type offer can be a LOAN-SALE VEHICLE (lender Option-2
  // listing): accepting it buys a RUNNING loan position — principal
  // goes to the exiting lender, the acceptor steps in as lender of a
  // part-elapsed loan whose collateral lives on the linked loan. The
  // indexer has no column for this, so the review reads the link
  // live and must DISCLOSE it before signing (the signed AcceptTerms
  // binds linkedLoanId either way).
  const linkedLoan = useQuery({
    queryKey: ['offerLinkedLoan', readChain.chainId, selected?.offerId],
    enabled: mode === 'accept' && Boolean(readClient) && Boolean(selected),
    staleTime: 60_000,
    queryFn: async () => {
      const linked = (await readClient!.readContract({
        address: readChain.diamondAddress,
        abi: DIAMOND_ABI_VIEM,
        functionName: 'getOfferLinkedLoanId',
        args: [BigInt(selected!.offerId)],
      })) as bigint;
      return linked.toString();
    },
  });
  const linkedLoanKnown = mode !== 'accept' || linkedLoan.data !== undefined;
  const acceptIsLinked =
    mode === 'accept' && linkedLoan.data !== undefined && linkedLoan.data !== '0';
  // Which kind of link, from the offer's own side of the book (#2523) — the
  // one rule the terms signer reads too (`linkedOfferKind`). A sale vehicle
  // is a BORROWER-type offer (the taker buys the lender side); an offset
  // vehicle is a LENDER-type offer (the taker borrows, and the same
  // transaction closes the poster's earlier loan). Each review then
  // confirms its own shape from the chain and blocks anything else.
  const linkedKind =
    acceptIsLinked && selected ? linkedOfferKind(selected.offerType) : null;
  const acceptIsLoanSale = linkedKind === 'sale';
  const acceptIsOffset = linkedKind === 'offset';

  // #2421 — a borrow request tagged with a running loan is a REFINANCE:
  // the accept also pays off and closes that loan, and its collateral is
  // either carried over from it or a fresh pledge (the offer's recorded
  // decision). The indexer row has the tag but not that decision, so the
  // lender's review reads both live, and signing waits for the answer —
  // the fresh-borrow wording would misdescribe the deal.
  const refinanceKey = ['offerRefinanceRequest', readChain.chainId, selected?.offerId];
  const refinanceRequest = useQuery({
    queryKey: refinanceKey,
    enabled:
      mode === 'accept' && side === 'lender' && Boolean(readClient) && Boolean(selected),
    // Codex #2668 r2 — the target loan can close or change while the review
    // stays open, so a refinance request's standing is re-read on the sale
    // review's cadence; submit re-reads it once more before anything is
    // signed. An ordinary offer's answer cannot become a refinance (the tag
    // is fixed at posting), so it is not polled.
    staleTime: 30_000,
    refetchInterval: (query) =>
      query.state.data?.kind === 'refinance' ? idleAware(60_000)() : false,
    queryFn: () =>
      readRefinanceRequestLive(
        readClient!,
        readChain.diamondAddress,
        BigInt(selected!.offerId),
      ),
  });
  // Codex #2668 r3 — a failed refresh keeps the previous answer in `data`
  // while the query is in error; that answer is no longer substantiated, so
  // the review treats it as unknown (check-failed banner, retry, no
  // receipt, not signable) until a refresh succeeds.
  const refinanceSettled =
    refinanceRequest.data !== undefined && !refinanceRequest.isError;
  const refinanceKnown = mode !== 'accept' || side !== 'lender' || refinanceSettled;
  const refinanceRead =
    mode === 'accept' && side === 'lender' && refinanceSettled
      ? refinanceRequest.data
      : undefined;
  const refinanceInfo = refinanceRead?.kind === 'refinance' ? refinanceRead.info : null;
  // Codex #2668 r5 — the offer itself no longer exists (a cancel deletes
  // it). Said as such, never read as an ordinary request.
  const offerGoneLive = refinanceRead?.kind === 'gone';
  // Codex #2668 r1 — the target loan moves after the request is posted: a
  // repayment or enforcement closes it, added collateral breaks a carry-over
  // match. When the contract's own acceptance check says no, or the offer
  // is gone, the review says so and offers nothing to sign.
  const refinanceBlocked =
    offerGoneLive || refinanceInfo?.standing.kind === 'blocked';

  // #986 P3 — the honest buy-a-running-loan review. A sale-vehicle
  // offer's stored fields misdescribe the deal (zero collateral, a
  // term that already partly elapsed), so the review reads the LINKED
  // LOAN live and describes the position actually being bought. It
  // runs only for a sale link (`linkedOfferKind`) and confirms the
  // listing's shape (created by the loan's lender); anything else keeps
  // the #951 block. Also checks that the
  // seller's settlement fits inside the buyer's payment: the completion
  // deducts it from that payment (net settlement, #1659) and refuses the
  // whole acceptance when it is larger — a doomed buy must be blocked
  // here with a plain reason instead.
  const saleReviewKey = [
    'offerSaleReview',
    readChain.chainId,
    selected?.offerId,
    linkedLoan.data,
    address?.toLowerCase(),
  ];
  const saleReview = useQuery({
    queryKey: saleReviewKey,
    enabled:
      acceptIsLoanSale && Boolean(readClient) && Boolean(selected),
    staleTime: 30_000,
    refetchInterval: idleAware(60_000),
    queryFn: () =>
      readSaleReviewLive(
        readClient!,
        readChain.diamondAddress,
        selected!,
        linkedLoan.data!,
        address,
      ),
  });
  // A failed refresh keeps the previous answer in `data`; it no longer
  // describes the chain, so it counts as unread (the same rule as the offset
  // and refinance reviews — Codex #2675 r1).
  const saleData = saleReview.isError ? undefined : saleReview.data;
  const saleLoanLive: LoanLive | null =
    saleData?.kind === 'sale' ? saleData.live : null;
  // The sale review is signable only when every gate is POSITIVELY
  // clear: it is a sale link, the loan is Active and unmatured, and
  // the seller's settlement fits inside the buyer's payment right now.
  const saleReviewReady =
    saleData?.kind === 'sale' &&
    saleLoanLive !== null &&
    saleLoanLive.status === 0 &&
    !saleData.matured &&
    saleData.settlementFits &&
    !saleData.selfBuyBlocked;
  // Re-consent when the review-material sale numbers MOVE (first
  // arrival included): a borrower partial-repay or collateral change
  // between refetches rewrites what the receipt shows, and a tick
  // given against the old numbers must not carry over. The decaying
  // remaining-interest estimate is deliberately NOT in the
  // fingerprint — it shrinks every refetch by time passing alone
  // (the receipt says "up to ~"), and resetting consent each minute
  // would make the checkbox effectively untickable.
  const saleFingerprint =
    saleData?.kind === 'sale'
      ? [
          saleData.live.principal,
          saleData.live.collateralAmount,
          saleData.dueAtSec,
          saleData.live.status,
          saleData.matured,
          saleData.settlementFits,
          saleData.selfBuyBlocked,
        ].join(':')
      : null;

  // #2523 — the offset review. The taker's loan is an ordinary one on the
  // offer's own terms (the receipt describes it as such); what the review
  // adds is that the same transaction closes the poster's earlier loan, and
  // every condition that close-out needs, read live. Signable only when all
  // of them are positively clear (`offsetReviewBlock`).
  const offsetReviewKey = [
    'offerOffsetReview',
    readChain.chainId,
    selected?.offerId,
    linkedLoan.data,
  ];
  const offsetReview = useQuery({
    queryKey: offsetReviewKey,
    enabled: acceptIsOffset && Boolean(readClient) && Boolean(selected),
    staleTime: 30_000,
    refetchInterval: idleAware(60_000),
    queryFn: () =>
      readOffsetReviewLive(
        readClient!,
        readChain.diamondAddress,
        selected!.offerId,
        linkedLoan.data!,
      ),
  });
  // A failed refresh keeps the previous answer in `data`; it no longer
  // describes the chain, so it counts as unread.
  const offsetData = offsetReview.isError ? undefined : offsetReview.data;
  const offsetBlock: OffsetReviewBlock | null | undefined =
    offsetData === undefined ? undefined : offsetReviewBlock(offsetData);
  const offsetReviewReady = acceptIsOffset && offsetBlock === null;

  // #2725 — the lifecycle terms the accept signature binds (interest mode,
  // schedule, partial repay, prepay listing, parallel sale, a live listing,
  // a refinance target, the linked loan), read LIVE from the offer — the
  // indexer row carries only some of them. The review lists every one
  // (`LifecycleTermsList`) and the signer compares each against what it is
  // about to sign, so the user never signs a lifecycle term they were not
  // shown. A failed refresh counts as unread, like the other live reviews.
  const offerLifecycleKey = [
    'offerLifecycle',
    readChain.chainId,
    selected?.offerId,
    linkedLoan.data,
  ];
  const offerLifecycle = useQuery({
    queryKey: offerLifecycleKey,
    enabled:
      mode === 'accept' &&
      Boolean(readClient) &&
      Boolean(selected) &&
      linkedLoan.data !== undefined,
    staleTime: 30_000,
    refetchInterval: idleAware(60_000),
    queryFn: async () => {
      const o = (await readClient!.readContract({
        address: readChain.diamondAddress,
        abi: DIAMOND_ABI_VIEM,
        functionName: 'getOffer',
        args: [BigInt(selected!.offerId)],
      })) as Record<string, unknown>;
      return {
        terms: lifecycleFromOffer(o, BigInt(linkedLoan.data!)),
        rate: rateFieldsOf(o as unknown as RateSource),
      };
    },
  });
  const lifecycle: LifecycleTerms | undefined = offerLifecycle.isError
    ? undefined
    : offerLifecycle.data?.terms;
  // The rate the loan would open at. A rate-linked offer's typed rate is only
  // its maker's limit, so the review shows the live rate and the acceptor
  // signs that one (`fillRate.ts`); the indexer row does not carry the link.
  const fillRate = useFillRateReview(
    offerLifecycle.isError ? null : (offerLifecycle.data?.rate ?? null),
    reviewTerm?.termDays,
  );
  const reviewRateBps: number | undefined = !selected
    ? undefined
    : fillRate.linked
      ? fillRate.rateBps === undefined
        ? undefined
        : Number(fillRate.rateBps)
      : offerRateBps(selected);
  const lifecycleKnown = mode !== 'accept' || lifecycle !== undefined;

  const lockedAmount = useMemo(() => {
    if (mode === 'accept' && selected) {
      if (side === 'borrower') return BigInt(selected.collateralAmount);
      // #986 P3 — a sale buy pays the LINKED LOAN's live principal
      // (what the canonical terms bind and the approval pulls), not
      // the listing row's stored amount: after a borrower partial
      // repay the row overstates the price and would block a buyer
      // who can actually afford the purchase.
      return saleData?.kind === 'sale'
        ? saleData.live.principal
        : BigInt(selected.amount);
    }
    const meta = lockedMeta.data;
    const raw = side === 'lender' ? form.amount : form.collateralAmount;
    if (!meta || !raw || Number(raw) <= 0) return undefined;
    try {
      const payload = toCreateOfferPayload(withConsent(form, false), {
        lending: lendingMeta.data?.decimals,
        collateral: collateralMeta.data?.decimals,
      }, bookFloor, PREVIEW_STAMP_BOUND);
      return side === 'lender' ? payload.amountMax : payload.collateralAmount;
    } catch {
      return undefined;
    }
  }, [mode, selected, form, side, lockedMeta.data, lendingMeta.data, collateralMeta.data, saleData, bookFloor]);

  // The leg the user does NOT pay still gates the receipt — surface
  // it as a fixable item instead of an eternal "Preparing your review…".
  const counterMeta =
    mode === 'accept' && selected
      ? side === 'borrower'
        ? lendingMeta
        : selectedCollateralMeta
      : side === 'lender'
        ? collateralMeta
        : lendingMeta;
  const counterAssetAddress =
    mode === 'accept' && selected
      ? side === 'borrower'
        ? selected.lendingAsset
        : selected.collateralAsset
      : side === 'lender'
        ? form.collateralAsset
        : form.lendingAsset;

  const baseChecks = useEligibility({
    asset: lockedAssetAddress
      ? {
          meta: lockedMeta.data,
          metaError: lockedMeta.isError,
          balance: lockedBalance.data,
          required: lockedAmount,
        }
      : undefined,
    counterAsset: counterAssetAddress
      ? {
          label:
            side === 'borrower'
              ? copy.offerFlow.counterAssetBorrowed
              : copy.offerFlow.counterAssetCollateral,
          meta: counterMeta.data,
          metaError: counterMeta.isError,
        }
      : undefined,
    // The consent item joins these where the consent is read, after the
    // review it is keyed on is known (`checks`, below).
  });

  // ---- Matching offers -------------------------------------------------
  const activeOffers = useActiveOffers();
  const desiredWei = useMemo(() => {
    if (!lendingMeta.data || !form.amount || Number(form.amount) <= 0) return null;
    // #2390 — exact: excess precision is refused, never rounded.
    return exactUnitsOrNull(form.amount, lendingMeta.data.decimals);
  }, [form.amount, lendingMeta.data]);

  const matchCandidates = useMemo(() => {
    const rows = activeOffers.data;
    if (!Array.isArray(rows) || !isAddressLike(form.lendingAsset)) return rows === null ? null : [];
    const wantedType = side === 'borrower' ? 0 : 1;
    const abs = (v: bigint) => (v < 0n ? -v : v);
    return rows
      .filter(
        (o) =>
          o.offerType === wantedType &&
          o.assetType === AssetType.ERC20 &&
          o.collateralAssetType === AssetType.ERC20 &&
          o.lendingAsset.toLowerCase() === form.lendingAsset.toLowerCase() &&
          // Partially-filled offers are matcher-only: acceptOffer reverts
          // OfferPartiallyFilled, so never surface them as pickable.
          BigInt(o.amountFilled || '0') === 0n &&
          (!address || o.creator.toLowerCase() !== address.toLowerCase()),
      )
      .sort((a, b) => {
        if (desiredWei !== null) {
          const da = abs(offerPrincipal(a) - desiredWei);
          const db = abs(offerPrincipal(b) - desiredWei);
          if (da !== db) return da < db ? -1 : 1;
        }
        // Better rate breaks ties: borrowers want low, lenders want high.
        return side === 'borrower'
          ? offerRateBps(a) - offerRateBps(b)
          : offerRateBps(b) - offerRateBps(a);
      });
  }, [activeOffers.data, form.lendingAsset, side, address, desiredWei]);

  // #1036 badges slice / #2535 — guided matching is a RECOMMENDATION
  // surface: it offers only screened offers, leaves flagged ones out
  // with a stated count, and holds an offer whose screen has not
  // answered as "checking" (shown, not choosable). The rule lives in
  // guidedMatches.ts. The screened head starts at MATCH_SCREEN_STEP and
  // grows, bounded, when flagged offers leave it short. The grown depth
  // belongs to ONE candidate list — a new search, a different amount that
  // reorders it, or a book refresh starts again from the first step
  // (Codex #2663 r1). It is stored with the list it was grown for and read
  // through that key, so a changed list reads as MATCH_SCREEN_STEP in the
  // same render and nothing below can act on the old list's depth (r2: a
  // reset queued beside a deepen could be overwritten by it). Re-deepening
  // over offers already screened costs no network: their verdicts are
  // cached per token.
  const screenKey = `${readChain.chainId}|${side}|${(matchCandidates ?? [])
    .map((o) => o.offerId)
    .join(',')}`;
  const [grownDepth, setGrownDepth] = useState({ key: screenKey, depth: MATCH_SCREEN_STEP });
  const screenDepth = grownDepth.key === screenKey ? grownDepth.depth : MATCH_SCREEN_STEP;
  const matchLegs = useMemo(
    () => (matchCandidates ?? []).slice(0, screenDepth).flatMap(offerScreenableLegs),
    [matchCandidates, screenDepth],
  );
  const matchVerdicts = useBookTokenSecurity(matchLegs);
  const matchPick = useMemo(
    () =>
      matchCandidates === null
        ? null
        : pickGuidedMatches(matchCandidates, matchVerdicts, screenDepth),
    [matchCandidates, matchVerdicts, screenDepth],
  );
  // Render-phase adjustment: once the screened head has answered and come
  // up short, screen the next step of THIS list. Terminates — the depth
  // only grows, and the pick stops asking at MATCH_SCREEN_MAX.
  if (matchPick?.deepen) {
    setGrownDepth({
      key: screenKey,
      depth: Math.min(screenDepth + MATCH_SCREEN_STEP, MATCH_SCREEN_MAX),
    });
  }

  // ---- Step plumbing ----------------------------------------------------
  // The steps this mode walks, each with its label. `terms` is post-only:
  // an accept goes from the chosen offer straight to its review.
  const flowSteps: readonly StepDef<FlowStep>[] =
    mode === 'post'
      ? [
          { id: 'details', label: copy.offerFlow.steps.details },
          { id: 'choose', label: copy.offerFlow.steps.offers },
          { id: 'terms', label: copy.offerFlow.steps.terms },
          { id: 'review', label: copy.offerFlow.steps.review },
          { id: 'done', label: copy.offerFlow.steps.done },
        ]
      : [
          { id: 'details', label: copy.offerFlow.steps.details },
          { id: 'choose', label: copy.offerFlow.steps.offers },
          { id: 'review', label: copy.offerFlow.steps.review },
          { id: 'done', label: copy.offerFlow.steps.done },
        ];

  // Strict decimal gating — Number('1e18') > 0 and Number('abc') < 0
  // checks let inputs through that the exact parse / BigInt later refuse.
  // Rate is additionally capped at 100% APR: the contract rejects
  // anything above MAX_INTEREST_BPS (10,000), and without the client
  // cap the approval tx would mine before createOffer reverts.
  const MAX_RATE_PERCENT = 100;
  const rateValid =
    isPlainDecimal(form.interestRate) &&
    Number(form.interestRate) <= MAX_RATE_PERCENT;
  // Governance can lower the duration cap below the client buckets
  // (createOffer reverts OfferDurationExceedsCap above it) — filter
  // the picker and re-validate the selected value against the LIVE
  // cap so the approval tx can't mine ahead of a doomed createOffer.
  const durationOptions = OFFER_DURATION_BUCKETS_DAYS.filter(
    (d) => d <= fees.maxOfferDurationDays,
  );
  const durationValid = Number(form.durationDays) <= fees.maxOfferDurationDays;
  // #2390 — an amount finer than its token can carry is refused (and
  // named under the field), never rounded into a different figure.
  const amountTooPrecise =
    lendingMeta.data !== undefined && isTooPrecise(form.amount, lendingMeta.data.decimals);
  const collateralTooPrecise =
    collateralMeta.data !== undefined &&
    isTooPrecise(form.collateralAmount, collateralMeta.data.decimals);
  // #3242 — an ERC-20 principal worth less than the offer-book floor is
  // refused by the protocol; named under the field, and the flow stops
  // here rather than at a failed post.
  const typedAmount =
    lendingMeta.data !== undefined && form.assetType === 'erc20'
      ? exactUnitsOrNull(form.amount, lendingMeta.data.decimals)
      : null;
  const amountBelowFloor =
    typedAmount !== null &&
    typedAmount > 0n &&
    bookFloor.minAmount !== undefined &&
    typedAmount < bookFloor.minAmount;
  const detailsComplete =
    isAddressLike(form.lendingAsset) &&
    isPositiveDecimal(form.amount) &&
    !amountTooPrecise &&
    durationValid;
  // The terms alone: the consent is the review's (`consent`, below), and
  // signing is gated on it there.
  const formError = validateOfferTerms(form, {
    decimals: {
      lending: lendingMeta.data?.decimals,
      collateral: collateralMeta.data?.decimals,
    },
  });
  // createOffer rejects lendingAsset == collateralAsset
  // (SelfCollateralizedOffer) — catch it before any approval can mine.
  const selfCollateral =
    isAddressLike(form.lendingAsset) &&
    isAddressLike(form.collateralAsset) &&
    form.lendingAsset.toLowerCase() === form.collateralAsset.toLowerCase();
  // #3242 — the offer-book bounds gate POSTING only: finding and taking an
  // existing offer adds nothing to this wallet's book, so match discovery
  // stays open at the cap and for an amount under the floor.
  const postDetailsComplete =
    detailsComplete &&
    !amountBelowFloor &&
    offerCapStanding !== 'full' &&
    isAddressLike(form.collateralAsset) &&
    isPositiveDecimal(form.collateralAmount) &&
    !collateralTooPrecise &&
    !selfCollateral &&
    rateValid;

  // #2524 — the interest schedule. Which cadences are open is the
  // protocol's own rule, read from the figures `createOffer` will send (the
  // payload's `amount` is a lender offer's smallest fill, which is what the
  // threshold values), so nothing here restates it.
  const cadenceTerms = useMemo<CadenceTerms | null>(() => {
    if (mode !== 'post') return null;
    const lending = lendingMeta.data;
    const collateral = collateralMeta.data;
    if (!lending || !collateral || !detailsComplete) return null;
    if (!isAddressLike(form.collateralAsset) || selfCollateral) return null;
    try {
      const p = toCreateOfferPayload(withConsent(form, false), {
        lending: lending.decimals,
        collateral: collateral.decimals,
      }, bookFloor, PREVIEW_STAMP_BOUND);
      return {
        lendingAsset: p.lendingAsset as Address,
        amount: p.amount,
        assetType: p.assetType,
        collateralAsset: p.collateralAsset as Address,
        collateralAssetType: p.collateralAssetType,
        durationDays: p.durationDays,
      };
    } catch {
      return null;
    }
  }, [mode, lendingMeta.data, collateralMeta.data, detailsComplete, selfCollateral, form, bookFloor]);
  const cadenceRead = useCadenceAdmission(cadenceTerms);
  const cadenceOk = cadenceAllowed(cadenceRead.admission, form.periodicInterestCadence);

  // ---- Review receipt ----------------------------------------------------
  // One side of the deal being unpriced (illiquid) changes the default
  // outcome to a direct in-kind transfer — the receipt must say so.
  // The warning is the UNION of the indexer row's flags (accept mode)
  // and a LIVE checkLiquidity read of the deal's legs in BOTH modes:
  // live because the indexer can lag an on-chain flip (without the
  // live read, the signer's pre-sign re-check would abort to a
  // re-review that still shows no warning — an inescapable loop), and
  // indexer-united because a live blip must not hide a warning the
  // row already carries.
  const indexerLendingIlliquid =
    mode === 'accept' && selected !== null && selected.principalLiquidity === 1;
  const indexerCollateralIlliquid =
    mode === 'accept' && selected !== null && selected.collateralLiquidity === 1;
  const liqLegA = mode === 'post' ? form.lendingAsset : (selected?.lendingAsset ?? '');
  const liqLegB =
    mode === 'post' ? form.collateralAsset : (selected?.collateralAsset ?? '');
  const legLiquidity = useQuery({
    queryKey: [
      'legLiquidity',
      readChain.chainId,
      liqLegA.toLowerCase(),
      liqLegB.toLowerCase(),
    ],
    enabled:
      Boolean(readClient) && isAddressLike(liqLegA) && isAddressLike(liqLegB),
    staleTime: 60_000,
    // #4475 — polled like the opening stamp it gates: a collateral that
    // turns liquid while the review is open must show the figures its
    // signature now binds (Codex #4486 r4).
    refetchInterval: idleAware(60_000),
    queryFn: async () => {
      // failClosed: an unreadable liquidity status must land the query
      // in error/retry — silently rendering "no warning" would let the
      // user consent without the in-kind-default disclosure.
      const [lending, collateral] = await Promise.all([
        isAssetIlliquidLive({
          publicClient: readClient!,
          diamondAddress: readChain.diamondAddress,
          asset: liqLegA,
          failClosed: true,
        }),
        isAssetIlliquidLive({
          publicClient: readClient!,
          diamondAddress: readChain.diamondAddress,
          asset: liqLegB,
          failClosed: true,
        }),
      ]);
      // Per leg (#2728): the signer acknowledges exactly the legs the
      // review showed as illiquid, so the review must know which.
      return { lending, collateral };
    },
  });
  // The liquidity answer gates a DISCLOSURE — signing waits until it
  // is known (in accept mode the indexer flags alone don't count:
  // they can lag the chain in BOTH directions).
  const liquidityKnown = legLiquidity.data !== undefined;
  const reviewIlliquidLegs: ReviewedIlliquidLegs = {
    lending: indexerLendingIlliquid || legLiquidity.data?.lending === true,
    collateral: indexerCollateralIlliquid || legLiquidity.data?.collateral === true,
  };
  const reviewIsIlliquid = reviewIlliquidLegs.lending || reviewIlliquidLegs.collateral;
  // #4475 — the liquidation line and discount the loan would record when it
  // opens, shown to the borrower and signed as their bound: a borrower
  // accepting a lender's offer, or posting a borrower offer. Waits for the
  // liquidity answer: an illiquid collateral records neither.
  const postStampBinds =
    mode === 'post' &&
    makerBindsStamp({
      offerType: side === 'lender' ? 0 : 1,
      collateralAssetType: form.collateralAssetType === 'erc20' ? 0 : 1,
      collateralAsset: isAddressLike(form.collateralAsset) ? form.collateralAsset : ZERO_ADDR,
    });
  const openingStamp = useOpeningStampReview(
    !liquidityKnown
      ? null
      : mode === 'accept'
        ? selected
          ? {
              binds: acceptorBindsStamp({
                offerType: selected.offerType,
                collateralAssetType: selected.collateralAssetType,
                collateralAsset: selected.collateralAsset,
              }),
              collateralAsset: selected.collateralAsset,
            }
          : null
        : { binds: postStampBinds, collateralAsset: form.collateralAsset },
    // The LIVE answer decides whether a stamp is recorded, as it does in
    // the signers: the indexer's stored flag stays in the disclosure's
    // union above, but an offer posted against collateral that is liquid
    // now must still show (and bind) the figures (Codex #4486 r1).
    legLiquidity.data?.collateral === true,
  );

  // The liquidity query resolves asynchronously — if the illiquid
  // warning appears AFTER the user already ticked consent, that
  // consent predates the disclosure and must be re-given.


  // Receipts must show the grace window repayment is actually judged
  // against — governance buckets can override the default schedule.
  // While the LIVE bucket read is in flight the label is the default
  // schedule's wording, which is wrong on a retuned chain — display
  // may proceed, signing gates on `ready` (like the liquidity check).
  // For a SALE review the bucket keys off the LINKED LOAN's original
  // term (LibVaipakam.gracePeriod(loan.durationDays)) — the offer row
  // may carry a shorter remaining-term duration in a different bucket.
  const activeDurationDays =
    mode === 'accept'
      ? saleData?.kind === 'sale'
        ? Number(saleData.live.durationDays)
        : (reviewTerm?.termDays ?? 0)
      : Number(form.durationDays) || 0;
  // If the label MOVES after the user already ticked consent (the live
  // bucket read resolving to a non-default window), that consent predates
  // the corrected term: the label is part of what the consent is keyed on.
  const grace = useGraceLabel(activeDurationDays);

  // #3649 — the initiation fee's rate depends on the agreed term, so it is
  // the rate for THIS offer's term, from the live terms; '…' until they are
  // read (the receipt is not signable before then, `fees.ready`).
  const lifPct = fees.lifTerms ? formatLifRate(fees.lifTerms, activeDurationDays) : '…';
  const yieldPct = formatBpsAsPercent(fees.treasuryFeeBps);

  // #1028 item 2 — advisory pre-sign dry run of the EXACT calldata
  // the submit will send. Post mode only: the accept path's calldata
  // carries an EIP-712 AcceptTerms signed at submit time, and
  // fabricating placeholder terms here would duplicate the canonical
  // submit-time builder just to preview a signature-artefact revert.
  // Its VERDICT never feeds canSign — advisory by design. Its SETTLEMENT
  // does, in post mode only (#1679 r3, and this line said otherwise until
  // r5 P3 caught it): signing waits for the status to be terminal, so the
  // dry run has answered before consent is acted on. Every terminal status
  // opens that gate, a revert included — the revert is disclosed in the
  // footer and fingerprinted into `reviewAssertions`, never a block.
  const simTx = useMemo((): TxSimInput | null => {
    // Consent gate (round 1): createOffer reverts
    // RiskAndTermsConsentRequired while the checkbox is unticked —
    // previewing that would cry wolf on every valid offer.
    // No longer gated on consent (#1679 r1 F5). While it was, the dry run
    // could only reveal a revert AFTER the box was ticked — so the warning
    // it produces was, by construction, always a disclosure that postdated
    // consent. Forcing consent in the payload (as the receipt path below
    // already does) lets the preview run first, so a revert is disclosed
    // BEFORE consent is collected rather than invalidating it afterwards.
    // That ordering is also what keeps the fix out of a clear-and-disappear
    // loop: the gate never has to react to a warning it caused.
    // Scoped to the REVIEW step (#1679 r2 N4). Dropping the consent
    // condition also made this non-null on the terms step, where the
    // borrower flow already mounts CollateralPrecheck with the same
    // forced-consent createOffer calldata — two debounced eth_calls per
    // settled edit — and on paths that render no preview at all.
    if (mode !== 'post' || step !== 'review' || !walletChain) return null;
    try {
      const payload = toCreateOfferPayload(withConsent(form, true), {
        lending: lendingMeta.data?.decimals,
        collateral: collateralMeta.data?.decimals,
      }, bookFloor, PREVIEW_STAMP_BOUND);
      return {
        to: walletChain.diamondAddress,
        data: encodeFunctionData({
          abi: DIAMOND_ABI_VIEM,
          functionName: 'createOffer',
          // Advisory dry run, never sent: the send carries the deadline
          // read from chain time at submit (#3412), and the creator's
          // real vault proof, signed at submit (#3379 B3 part 2c).
          args: [payload, PREVIEW_VALID_UNTIL, PREVIEW_PROOF],
        }),
        value: 0n,
        // The placeholder proof is answered by a stand-in signer at the
        // creator's address, so the dry run reaches every check after it.
        standInCreatorSignature: true,
        // The submit path grants the deposit-leg allowance first, so
        // the zero-allowance revert at preview time is expected.
        allowAllowanceRevert: true,
      };
    } catch {
      return null; // form not buildable yet — footer stays hidden
    }
  }, [mode, step, walletChain, form, lendingMeta.data, collateralMeta.data, bookFloor]);

  // #1112 — early under-collateral precheck for the borrow TERMS step. Same
  // `createOffer` eth_call the review-step SimulationPreview runs, but with
  // consent FORCED true in the preview payload (read-only, never signed) so the
  // RiskAndTermsConsentRequired gate — which is only ticked at review — doesn't
  // mask the collateral/LTV revert the borrower needs to see WHILE still editing
  // amounts. Scoped to the borrower post path + the terms step so it neither
  // duplicates the review simulation nor previews a half-built form. The
  // CollateralPrecheck component warns ONLY on under-collateral reverts.
  const collateralPreviewTx = useMemo((): TxSimInput | null => {
    // Gate on `postDetailsComplete` — the SAME completeness+validity flag the
    // "Continue" button uses (it requires a POSITIVE collateral amount) — so an
    // empty/zero collateral field doesn't coerce to 0 and prematurely warn
    // before the borrower has finished entering terms (#1117 P3a). And require
    // BOTH tokens' real decimals to have loaded: `toCreateOfferPayload` defaults
    // to 18, so a mixed-decimal pair (e.g. a 6-dec stablecoin) would otherwise
    // simulate a materially different borrow and warn/suppress wrongly (#1117
    // P3b) — unlike the review preview, this banner has no metadata-backed
    // receipt gating it.
    if (
      mode !== 'post' ||
      side !== 'borrower' ||
      step !== 'terms' ||
      !walletChain ||
      !postDetailsComplete ||
      lendingMeta.data?.decimals == null ||
      collateralMeta.data?.decimals == null
    ) {
      return null;
    }
    try {
      const payload = toCreateOfferPayload(
        withConsent(form, true),
        { lending: lendingMeta.data.decimals, collateral: collateralMeta.data.decimals },
        bookFloor,
        PREVIEW_STAMP_BOUND,
      );
      return {
        to: walletChain.diamondAddress,
        data: encodeFunctionData({
          abi: DIAMOND_ABI_VIEM,
          functionName: 'createOffer',
          // Advisory dry run, never sent: the send carries the deadline
          // read from chain time at submit (#3412), and the creator's
          // real vault proof, signed at submit (#3379 B3 part 2c).
          args: [payload, PREVIEW_VALID_UNTIL, PREVIEW_PROOF],
        }),
        value: 0n,
        // The placeholder proof is answered by a stand-in signer at the
        // creator's address, so the dry run reaches every check after it.
        standInCreatorSignature: true,
        allowAllowanceRevert: true,
      };
    } catch {
      return null; // form not buildable yet — precheck stays hidden
    }
  }, [
    mode,
    bookFloor,
    side,
    step,
    walletChain,
    postDetailsComplete,
    form,
    lendingMeta.data,
    collateralMeta.data,
  ]);

  // Lift the pre-sign dry run here (SimulationPreview consumes the same
  // verdict via its `result` prop, so no duplicate eth_call) so the submit
  // handler can PREFER the concrete revert reason it already decoded over a
  // generic "oversized gas limit" message. When `eth_estimateGas` strips the
  // revert selector (#780), `submitErrorText` can only surface the misleading
  // gas-trap copy; the advisory dry run still knows the real cause.
  const preSign = useTxSimulation(simTx);

  const receipt = useMemo((): ReceiptData | null => {
    // #2537 — every amount in the receipt is the EXACT figure the
    // transaction carries (formatTokenAmountExact), never a rounded one:
    // the consent box is ticked against these numbers.
    // The conversions below throw on inputs the completeness gates
    // can't fully exclude — never let that take down the page.
    try {
      if (mode === 'accept' && selected && reviewTerm) {
        const lending = lendingMeta.data;
        const collateral = selectedCollateralMeta.data;
        if (!lending || !collateral) return null;

        // #986 P3 — sale-vehicle receipt: every number comes from the
        // LINKED LOAN live, never the offer row (which shows zero
        // collateral and a term that already partly elapsed). Renders
        // only when the sale review is fully clear; any other linked
        // state stays receipt-less (and blocked below).
        if (acceptIsLoanSale) {
          if (
            side !== 'lender' ||
            !saleReviewReady ||
            saleData?.kind !== 'sale' ||
            saleData.live.collateralAsset.toLowerCase() !==
              selected.collateralAsset.toLowerCase()
          ) {
            return null;
          }
          const live = saleData.live;
          const principalStr = `${formatTokenAmountExact(live.principal, lending.decimals)} ${lending.symbol}`;
          const interestStr = `${formatTokenAmountExact(saleData.buyerInterest, lending.decimals)} ${lending.symbol}`;
          const collateralStr = `${formatTokenAmountExact(live.collateralAmount, collateral.decimals)} ${collateral.symbol}`;
          const dueStr = formatDate(saleData.dueAtSec);
          const illiquidSuffix = reviewIsIlliquid
            ? ` ${copy.match.illiquidWarning}`
            : '';
          return {
            youReceive: copy.offerFlow.receipts.buyYouReceive(saleData.loanId, interestStr, principalStr),
            youLock: copy.offerFlow.receipts.buyYouLock(principalStr),
            youMayOwe: copy.offerFlow.receiptOweNothing,
            youCanLose: `${copy.lend.defaultOutcome} ${copy.offerFlow.receipts.buyCollateralLocked(collateralStr)}${illiquidSuffix}`,
            fees: copy.fees.lenderYieldFee(yieldPct),
            whenThisEnds: copy.offerFlow.receipts.buyWhenEnds(dueStr, grace.label),
          };
        }
        // No figures until the rate the loan would open at is known.
        if (reviewRateBps === undefined) return null;
        const principal = offerPrincipal(selected);
        const interest = fullTermInterest(
          principal,
          reviewRateBps,
          reviewTerm.termDays,
        );
        const principalStr = `${formatTokenAmountExact(principal, lending.decimals)} ${lending.symbol}`;
        const interestStr = `${formatTokenAmountExact(interest, lending.decimals)} ${lending.symbol}`;
        const collateralStr = `${formatTokenAmountExact(selected.collateralAmount, collateral.decimals)} ${collateral.symbol}`;
        const durationStr = formatDurationDays(reviewTerm.termDays);
        const graceStr = grace.label;
        const illiquidSuffix = reviewIsIlliquid
          ? ` ${copy.match.illiquidWarning}`
          : '';
        // The offer's interest MODE changes what early repayment costs
        // — state it in the consent text (ProjectDetailsREADME).
        // #2725 — from the LIVE offer, the same value the lifecycle list
        // shows and the signer binds; no receipt until it is read.
        if (!lifecycle) return null;
        const acceptModeNote = interestModeNote(lifecycle.useFullTermInterest, side);

        if (side === 'borrower') {
          // #2523 — an offset offer's terms ARE the taker's loan, so the
          // ordinary receipt describes it; it is withheld until the offset
          // review is clear, and then also states the close-out it carries,
          // so consent covers it.
          if (acceptIsOffset && !offsetReviewReady) return null;
          const offsetNote =
            acceptIsOffset && linkedLoan.data
              ? ` ${copy.match.offsetReceiptNote(linkedLoan.data)}`
              : '';
          return {
            youReceive: copy.offerFlow.receipts.borrowerYouReceiveNow(principalStr, lifPct),
            youLock: copy.offerFlow.receipts.borrowerYouLockNow(collateralStr),
            youMayOwe: `${copy.offerFlow.receipts.borrowerYouMayOwe(principalStr, interestStr)} ${acceptModeNote}`,
            youCanLose: `${copy.offerFlow.receipts.borrowerYouCanLose(collateralStr)} ${copy.borrow.collateralWarning}${illiquidSuffix}`,
            fees: copy.fees.borrowerLIF(lifPct),
            whenThisEnds: `${copy.offerFlow.receipts.borrowerWhenEndsAccept(durationStr, graceStr)}${offsetNote}`,
          };
        }
        // #2421 — no lender receipt until it is known whether this is a
        // refinance request: the collateral line differs. Nor for a request
        // the acceptance check refuses (Codex #2668 r1): there is no deal to
        // describe, and the banner says why.
        if (!refinanceKnown || refinanceBlocked) return null;
        return {
          youReceive: `${copy.offerFlow.receipts.lenderYouReceive(interestStr, principalStr)} ${acceptModeNote}`,
          youLock: copy.offerFlow.receipts.lenderYouLockAccept(principalStr),
          youMayOwe: copy.offerFlow.receiptOweNothing,
          youCanLose: `${copy.lend.defaultOutcome} ${lenderCollateralLine(refinanceInfo, collateralStr)}${illiquidSuffix}`,
          fees: copy.fees.lenderYieldFee(yieldPct),
          whenThisEnds: copy.offerFlow.receipts.lenderWhenEndsAccept(durationStr, graceStr),
        };
      }

      // Post mode — receipt from the user's own terms.
      const lending = lendingMeta.data;
      const collateral = collateralMeta.data;
      if (!lending || !collateral || !postDetailsComplete) return null;
      const payload = toCreateOfferPayload(withConsent(form, false), {
        lending: lending.decimals,
        collateral: collateral.decimals,
      }, bookFloor, PREVIEW_STAMP_BOUND);
      const principal = payload.amountMax;
      const rateBps = side === 'lender' ? payload.interestRateBps : payload.interestRateBpsMax;
      const interest = fullTermInterest(principal, rateBps, payload.durationDays);
      const principalStr = `${formatTokenAmountExact(principal, lending.decimals)} ${lending.symbol}`;
      const interestStr = `${formatTokenAmountExact(interest, lending.decimals)} ${lending.symbol}`;
      const collateralStr = `${formatTokenAmountExact(payload.collateralAmount, collateral.decimals)} ${collateral.symbol}`;
      const durationStr = formatDurationDays(payload.durationDays);
      const graceStr = grace.label;
      // The interest MODE changes what an early repayment costs — the
      // consent text must state it explicitly (ProjectDetailsREADME).
      // #2524 — the schedule the offer carries is a term of the loan, so
      // the consent text states it, at its default too.
      const modeNote = `${interestModeNote(form.useFullTermInterest, side)} ${copy.offerFlow.cadence.receipt(
        cadenceText(form.periodicInterestCadence),
      )}`;
      const postIlliquidSuffix = reviewIsIlliquid
        ? ` ${copy.match.illiquidWarning}`
        : '';

      if (side === 'lender') {
        return {
          youReceive: `${copy.offerFlow.receipts.lenderYouReceive(interestStr, principalStr)} ${modeNote}`,
          youLock: copy.offerFlow.receipts.lenderYouLockPost(principalStr),
          youMayOwe: copy.offerFlow.receiptOweNothing,
          youCanLose: `${copy.lend.defaultOutcome} ${copy.offerFlow.receipts.lenderCollateralMustLock(collateralStr)}${postIlliquidSuffix}`,
          fees: copy.fees.lenderYieldFee(yieldPct),
          whenThisEnds: copy.offerFlow.receipts.lenderWhenEndsPost(durationStr, graceStr),
        };
      }
      return {
        youReceive: copy.offerFlow.receipts.borrowerYouReceiveOnAccept(principalStr),
        youLock: copy.offerFlow.receipts.borrowerYouLockStarting(collateralStr),
        youMayOwe: `${copy.offerFlow.receipts.borrowerYouMayOwe(principalStr, interestStr)} ${modeNote}`,
        youCanLose: `${copy.offerFlow.receipts.borrowerYouCanLose(collateralStr)} ${copy.borrow.collateralWarning}${postIlliquidSuffix}`,
        fees: copy.fees.borrowerLIF(lifPct),
        whenThisEnds: copy.offerFlow.receipts.borrowerWhenEndsPost(durationStr, graceStr),
      };
    } catch {
      return null;
    }
  }, [
    mode,
    bookFloor,
    selected,
    reviewIsIlliquid,
    grace.label,
    side,
    form,
    postDetailsComplete,
    lifPct,
    yieldPct,
    lendingMeta.data,
    collateralMeta.data,
    selectedCollateralMeta.data,
    acceptIsLoanSale,
    saleData,
    saleReviewReady,
    acceptIsOffset,
    offsetReviewReady,
    linkedLoan.data,
    refinanceKnown,
    refinanceBlocked,
    refinanceInfo,
    lifecycle,
    reviewTerm,
    reviewRateBps,
  ]);

  const isOwnSelectedOffer =
    mode === 'accept' &&
    selected !== null &&
    Boolean(address) &&
    selected.creator.toLowerCase() === address!.toLowerCase();

  // #1036 — GoPlus screening of BOTH legs, in BOTH modes. The accept
  // side is the primary defense (a malicious offer is created straight
  // against the contract, so only the acceptor's screen can catch a
  // honeypot leg), but the POST side gates too: createOffer pulls the
  // creator's own ERC-20 into their vault, and the vault records the
  // REQUESTED amount — a fee-on-transfer or otherwise-blocked token
  // locks an underfunded position for the creator themselves. Curated
  // tokens skip (hook self-disables); testnets resolve to
  // 'unsupported' (allowed, noticed); 'block' and 'unknown' (couldn't
  // verify) hold the sign button — fail closed, with copy telling the
  // user why.
  // #2726 — the legs come from the shared screen (`acceptTokenScreen`),
  // the same one the accept signers enforce at sign time.
  const screenTargetsNow = useMemo(
    () =>
      mode === 'accept'
        ? selected
          ? screenTargets(selected)
          : []
        : screenTargets({
            assetType: form.assetType === 'erc20' ? AssetType.ERC20 : AssetType.ERC721,
            lendingAsset: form.lendingAsset,
            collateralAssetType:
              form.collateralAssetType === 'erc20' ? AssetType.ERC20 : AssetType.ERC721,
            collateralAsset: form.collateralAsset,
            prepayAsset: '',
          }),
    [mode, selected, form.assetType, form.lendingAsset, form.collateralAssetType, form.collateralAsset],
  );
  const tokenScreen = useTokenScreen(readChain.chainId, screenTargetsNow);
  const { unsupported: securityUnsupported, ok: securityGateOk } = tokenScreen;
  // #1028 — operator kill switch. Position-opening flows only; the
  // banner explains, and close-out paths are structurally unkillable
  // (see lib/killSwitch.ts).
  const killed = flowDisabled(mode === 'accept' ? 'accept-offer' : 'post-offer');
  // Late-disclosure rule (same as illiquid/sale banners): a warning
  // or block that ARRIVES after the consent box was ticked voids the
  // consent — it was given against a review without the disclosure.
  // The fingerprint includes the REASON text, not just the verdict
  // kind: consent given against "10% sell tax" must not survive the
  // warning changing to "the owner can pause all transfers".
  const securityFingerprint = tokenScreen.fingerprint;
  /**
   * EVERYTHING disclosed on the review screen that consent is given
   * against — not just the security verdicts (#1678).
   *
   * The four late-disclosure rules in this file each clear consent from an
   * effect, and an effect can never be the guard for a property that has to
   * hold in the SAME render: it runs after the commit, so the frame where a
   * freshly-arrived disclosure meets not-yet-cleared consent is already on
   * screen. The security case was given a derived gate for exactly that
   * reason; the illiquid, loan-sale and sale-terms disclosures were gated
   * only on their answer being KNOWN (`liquidityKnown`, `linkedLoanKnown`,
   * `saleReviewReady`), which stops a signature while an answer is pending
   * but not on the render where it ARRIVES.
   *
   * One combined fingerprint rather than four parallel refs, so a
   * disclosure added later cannot be forgotten here — it only has to be
   * folded into this string to be covered by the gate.
   */
  const reviewAssertions = [
    `sec:${securityFingerprint}`,
    // #1679 r1 F2 — an unscreened-token notice (`gateUnsupported`) is a
    // disclosure as much as a warning is; counting only `securityWarned`
    // let a tick placed before the screening resolved survive it.
    `unsupported:${securityUnsupported.map((l) => l.key).join(',')}`,
    `illiquid:${reviewIsIlliquid ? '1' : '0'}`,
    `loanSale:${acceptIsLoanSale ? '1' : '0'}`,
    // #2523 — the offset disclosure and every input to its verdict.
    `offset:${acceptIsOffset ? offsetReviewFingerprint(offsetData) : '0'}`,
    // #2421 — the refinance disclosure and its collateral wording.
    `refi:${
      refinanceInfo
        ? `${refinanceInfo.targetLoanId}:${refinanceInfo.carryOver ? '1' : '0'}:${refinanceInfo.standing.kind}`
        : offerGoneLive
          ? 'gone'
          : refinanceKnown
          ? '0'
          : '?'
    }`,
    `sale:${saleFingerprint ?? ''}`,
    // #2725 — the lifecycle terms the review lists and the signature binds.
    `life:${
      lifecycle
        ? [
            lifecycle.useFullTermInterest,
            lifecycle.allowsPartialRepay,
            lifecycle.allowsPrepayListing,
            lifecycle.allowsParallelSale,
            lifecycle.periodicInterestCadence,
            lifecycle.refinanceTargetLoanId,
            lifecycle.linkedLoanId,
            lifecycle.parallelSaleOrderHash,
          ].join(':')
        : mode === 'accept'
          ? 'pending'
          : '0'
    }`,
    // #1679 r1 F1 — these settle ASYNCHRONOUSLY. While they are pending the
    // receipt shows fallback numbers and `fees.ready`/`grace.ready` hold the
    // button closed; when the live values land, the receipt and the gate
    // become ready in the same render. Consent is given against the terms in
    // the receipt, so the terms themselves belong here, not just the warnings.
    // The ONE DISPLAYED percentage only — narrowed twice, for the same
    // reason each time: an assertion the receipt does not render is churn,
    // and churn makes a user re-acknowledge terms that did not change.
    // #1679 r2 N5 dropped `maxOfferDurationDays` (neither shown in the
    // receipt nor part of an accepted offer's signed terms — `submitAccept`
    // rechecks only the fees; post mode handles an invalidated duration via
    // `durationValid`, and editing the duration clears consent by itself).
    // #1679 r6 then dropped the OPPOSITE SIDE's fee: every receipt branch
    // renders exactly one of the two — `lifPct` on both borrower branches,
    // `yieldPct` on both lender branches, the loan-sale branch included,
    // which hard-requires `side === 'lender'` and returns no receipt
    // otherwise. So a governance retune of the side the user is not on
    // advanced the epoch against an unchanged screen.
    // Keyed on `side`, which is the same discriminant the receipt branches
    // on, so the asserted fee and the displayed fee stay identical by
    // construction rather than by coincidence — the condition that makes
    // narrowing safe here, exactly as with the r3 metadata scoping.
    `fee:${
      fees.ready
        ? side === 'lender'
          ? `y${fees.treasuryFeeBps}`
          : `l${lifPct}`
        : 'pending'
    }`,
    `grace:${grace.ready ? grace.label : 'pending'}`,
    // #1679 r2 N1 — the receipt's own READINESS, and the token metadata it is
    // built from. A tick can land while the receipt still says "Preparing
    // your review"; if the remaining gates then settle without changing their
    // encoded values (liquidity pending → liquid and linked-loan pending → 0
    // both encode as `false`), the finished receipt would appear against an
    // acknowledgement of a screen that showed no terms at all.
    `receipt:${receipt ? 'ready' : 'pending'}`,
    // Scoped to the ACTIVE receipt (#1679 r3): accept mode reads collateral
    // metadata only from `selectedCollateralMeta`, while `collateralMeta`
    // still belongs to the post form. Fingerprinting both let a late response
    // for an abandoned post-form address churn the epoch during an accept,
    // clearing consent though no visible term changed.
    `meta:${lendingMeta.data?.decimals ?? ''}/${lendingMeta.data?.symbol ?? ''}` +
      (mode === 'accept'
        ? `/${selectedCollateralMeta.data?.decimals ?? ''}/${selectedCollateralMeta.data?.symbol ?? ''}`
        : `/${collateralMeta.data?.decimals ?? ''}/${collateralMeta.data?.symbol ?? ''}`),
    // The WALLET this consent was given by (#1679 r4). The receipt describes
    // what a specific account is about to sign; an account or chain switch
    // mid-review replaces the party to the transaction, so the previous
    // account's acknowledgement cannot carry over. `useTxSimulation` now
    // binds its verdict to the same context, but that only covers reviews
    // with a live preview — this makes the rule hold for every review.
    `who:${address ?? ''}/${walletChain?.chainId ?? ''}`,
    // #1679 r1 F5 — the dry run's verdict is a disclosure too. It is safe to
    // include now that the preview no longer waits for consent (see `simTx`).
    `sim:${preSign.result.status}:${
      preSign.result.status === 'revert' ? (preSign.result.revertReason ?? '') : ''
    }`,
  ].join('||');

  /**
   * The risk-and-terms consent, keyed on everything the review shows: the
   * form's terms, the deal chosen, the SIGNED fields of the tariff election
   * (its `blocked` mark is not signed — the signer refuses while it is set —
   * so a background quote refresh flipping it does not wipe consent), the
   * grace label and every disclosure folded into `reviewAssertions` (#1696,
   * the one rule every signing review follows).
   *
   * Any change withdraws a given consent in the SAME render it lands in —
   * the box shows the withdrawal and signing closes together, never a frame
   * apart (#1678, #1679 r2 N3). And a review that changes and changes back
   * (illiquid → liquid → illiquid, warn A → clean → warn A) does not get the
   * consent back, because it was withdrawn on the first change (#1679 r1
   * F4): the question is "has anything changed since you consented", not
   * "does it look the same as when you consented".
   */
  const consent = useReviewConsent([
    form,
    mode,
    selected?.offerId,
    fullTariff.full,
    fullTariff.maxCStar,
    fullTariff.allowDowngrade,
    grace.label,
    // #4734 — a dated request's term shortening by a day withdraws a
    // consent given against the longer term.
    reviewTerm?.termDays,
    // A rate-linked offer's rate moving withdraws a consent given at the old one.
    reviewRateBps,
    reviewAssertions,
    // #4475 — new figures withdraw a consent given against the old ones.
    openingStamp.stamp?.liquidationLtvBps,
    openingStamp.stamp?.liqDiscountBps,
  ]);
  // The receipt's fee row must quote the GOVERNED values — hold the
  // sign button until the live config read lands rather than letting
  // users sign against compile-time defaults.
  const checks = useMemo(
    (): CheckItem[] => [
      ...baseChecks,
      consentCheck(consent.given),
      {
        id: 'live-fees',
        label: fees.ready
          ? copy.offerFlow.liveFeesLoaded
          : copy.offerFlow.liveFeesLoading,
        state: fees.ready ? 'pass' : 'pending',
      },
    ],
    [baseChecks, consent.given, fees.ready],
  );

  const canSign =
    allChecksPass(checks) &&
    receipt !== null &&
    !isOwnSelectedOffer &&
    liquidityKnown &&
    // The reviewed grace window must be the LIVE one — the fallback
    // label can be wrong on a chain with retuned buckets.
    grace.ready &&
    // The linked-loan answer gates a BLOCK, not just a disclosure: a
    // linked offer settles/transfers a running loan and the fresh-loan
    // receipt does not describe those terms — signing waits until the
    // answer is known. A SALE link may sign once its own review is
    // fully clear (#986 P3: loan-derived receipt, loan Active +
    // unmatured, seller settlement funding covered); an OFFSET link once
    // its own review is (#2523, below); any other link never signs here.
    linkedLoanKnown &&
    // #2725 — every lifecycle term the signature binds has been read and shown.
    lifecycleKnown &&
    (mode !== 'accept' || reviewRateBps !== undefined) &&
    // #4475 — the opening stamp a borrower's signature binds has been read
    // and shown (or none is bound).
    openingStamp.known &&
    (!acceptIsLoanSale || saleReviewReady) &&
    // #2523 — an OFFSET link signs once its own review is positively clear
    // (earlier loan active, term fits, no swap order, poster funded). A
    // linked offer of neither recognised shape never signs here.
    (!acceptIsOffset || offsetReviewReady) &&
    (!acceptIsLinked || acceptIsLoanSale || acceptIsOffset) &&
    // #2421 — a refinance request changes what accepting does; the review
    // must know before it can be signed, and one the acceptance check
    // refuses is never signable (Codex #2668 r1).
    refinanceKnown &&
    !refinanceBlocked &&
    securityGateOk &&
    // ANY disclosure on screen requires consent granted AGAINST the current
    // set of disclosures — not merely consent that is still true from before
    // one of them appeared (#1678: this used to cover security warnings
    // only, so the illiquid / loan-sale / sale-terms disclosures could be
    // signed against consent that predated them for the one frame before
    // their clearing effect ran).
    // Unconditional, not "only when something is disclosed": consent is
    // given against the whole receipt, and #1679 r1 F1 showed the terms can
    // change without any warning being present.
    //
    // `useReviewConsent` withdraws it in the render the change lands in.
    consent.given &&
    // The forced preview must have SETTLED, not merely been started
    // (#1679 r3). Comparing epochs alone left signing enabled through the
    // debounce and the eth_call, so a user could start submitting before a
    // revert warning arrived — and once the submit closure is running, a
    // later epoch advance cannot stop it. Making the preview precede consent
    // is only meaningful if its verdict is in hand before signing opens.
    // Safe against the deadlock fixed in r2 N2: ticking consent no longer
    // restarts an identical simulation, so this cannot un-settle itself.
    (mode !== 'post' ||
      (preSign.result.status !== 'idle' && preSign.result.status !== 'loading')) &&
    (mode === 'accept'
      ? selected !== null
      : formError === null && durationValid && !selfCollateral) &&
    // The wallet client hydrates asynchronously after `isConnected`
    // flips true — without this gate a click in that window would
    // no-op silently.
    Boolean(walletClient) &&
    Boolean(publicClient) &&
    !killed &&
    !submitting;

  // ---- Prompt-count pre-disclosure (#1037) --------------------------
  // The review screen states how many wallet prompts this submission
  // takes BEFORE the first one fires. The count needs the live
  // allowance of the leg this wallet pays: covered → the approve
  // prompt drops out; non-zero-but-short → the zero-first reset makes
  // it two. The same numbers drive the runtime plan in submit().
  const planLeg = useMemo(() => {
    if (mode === 'accept') {
      if (!selected) return null;
      const paysCollateral = side === 'borrower';
      const erc20Leg = paysCollateral
        ? selected.collateralAssetType === AssetType.ERC20
        : selected.assetType === AssetType.ERC20;
      if (!erc20Leg) return { token: undefined, amount: 0n, needsSign: true };
      return {
        token: (paysCollateral
          ? selected.collateralAsset
          : selected.lendingAsset) as `0x${string}`,
        amount: paysCollateral
          ? BigInt(selected.collateralAmount)
          : acceptIsLoanSale && saleData?.kind === 'sale'
            ? saleData.live.principal
            : offerPrincipal(selected),
        needsSign: true,
      };
    }
    try {
      const payload = toCreateOfferPayload(withConsent(form, false), {
        lending: lendingMeta.data?.decimals,
        collateral: collateralMeta.data?.decimals,
      }, bookFloor, PREVIEW_STAMP_BOUND);
      // What the post sets aside is what the approval must cover, and
      // the post is signed: the creator's commitment, proven to its vault
      // (#3379 B3 part 2c; the Permit2 route's one signature does both).
      const stake = offerStake(payload, { carryOver: false });
      return {
        token: stake.asset,
        amount: stake.amount,
        needsSign: true,
      };
    } catch {
      return null; // form not yet convertible — no roadmap to show
    }
  }, [
    mode,
    bookFloor,
    selected,
    side,
    form,
    lendingMeta.data,
    collateralMeta.data,
    acceptIsLoanSale,
    saleData,
  ]);
  const planAllowance = useAllowanceForPlan({
    chainId: walletChain?.chainId,
    token: step === 'review' ? planLeg?.token : undefined,
    owner: address as `0x${string}` | undefined,
    spender: walletChain?.diamondAddress,
  });
  const planApprove = planLeg?.token
    ? plannedApprovePrompts(planAllowance.data, planLeg.amount)
    : 0;
  // Allowance still loading / failed → the count is a CEILING (the
  // approve leg planned at 2) and the roadmap must say "up to", not
  // state a number that a zero-first reset would exceed.
  const planKnown = !planLeg?.token || planAllowance.data !== undefined;
  const planTotal =
    planLeg === null ? null : (planLeg.needsSign ? 1 : 0) + planApprove + 1;

  // ---- Submission ----------------------------------------------------
  // Inner helpers THROW on missing prerequisites and return the tx
  // hash — the success screen only ever renders behind a real
  // transaction.
  async function submitPost(stepper: Stepper, flow: ReadGeneration): Promise<`0x${string}`> {
    if (!receipt || !address || !walletChain || !walletClient || !publicClient) {
      throw new Error(copy.wallet.connectFirst);
    }
    // The checklist's sanctions item is a CACHED read — re-screen the
    // wallet live before any approval can mine.
    await assertWalletNotSanctionedLive(
      publicClient,
      walletChain.diamondAddress,
      address,
    );
    // Liquidity can flip between review and submit (and a stale cached
    // "liquid" can survive a failed refetch) — re-read live, fail
    // closed, and force a re-review if the in-kind-default warning
    // was never shown for what is now an unpriced pair.
    const [postLendingIlliquid, postCollateralIlliquid] = await Promise.all([
      isAssetIlliquidLive({
        publicClient,
        diamondAddress: walletChain.diamondAddress,
        asset: form.lendingAsset,
        failClosed: true,
      }),
      isAssetIlliquidLive({
        publicClient,
        diamondAddress: walletChain.diamondAddress,
        asset: form.collateralAsset,
        failClosed: true,
      }),
    ]);
    if ((postLendingIlliquid || postCollateralIlliquid) && !reviewIsIlliquid) {
      void queryClient.invalidateQueries({ queryKey: ['legLiquidity'] });
      throw new Error(copy.match.termsChanged);
    }
    // The receipt quoted the CACHED fee config (5-min staleTime) — a
    // governance retune inside that window would have the user approve
    // against a stale receipt, or mine an approval ahead of an
    // OfferDurationExceedsCap revert. Re-read live and force a
    // re-review when anything the receipt/validation used moved.
    const liveFees = await readLiveProtocolFees(
      publicClient,
      walletChain.diamondAddress,
    );
    if (
      liveFees.treasuryFeeBps !== fees.treasuryFeeBps ||
      !sameLifTerms(liveFees.lifTerms, fees.lifTerms) ||
      liveFees.maxOfferDurationDays !== fees.maxOfferDurationDays
    ) {
      void queryClient.invalidateQueries({ queryKey: ['protocolFees'] });
      throw new Error(copy.match.termsChanged);
    }
    // #4475 — a borrower offer carries the stamp bound its review showed,
    // re-read live first: figures that moved against the borrower force a
    // re-review rather than posting a bound no loan could meet now. A
    // lender's offer, or a collateral that stamps nothing, carries none.
    const postStampBound = await stampBoundToSign({
      binds: postStampBinds,
      reviewed: openingStamp.stamp ?? null,
      collateralIlliquidNow: postCollateralIlliquid,
      readLive: () =>
        readOpeningStamp(
          publicClient,
          walletChain.diamondAddress,
          form.collateralAsset as Address,
        ),
    }).catch((err: unknown) => {
      // Shown again with the current liquidity and figures.
      void queryClient.invalidateQueries({ queryKey: ['legLiquidity'] });
      void queryClient.invalidateQueries({ queryKey: ['openingStamp'] });
      throw err;
    });
    // What is SENT: the consent as the review holds it now (canSign required it).
    const payload = toCreateOfferPayload(withConsent(form, consent.given), {
      lending: lendingMeta.data?.decimals,
      collateral: collateralMeta.data?.decimals,
    }, bookFloor, postStampBound);
    // What the post sets aside in the creator's vault — the asset and
    // amount its commitment names, and what the approval or Permit2
    // signature must cover (#3379 B3 part 2c; `LibOfferCreate.creatorStake`).
    const stake = offerStake(payload, { carryOver: false });
    const token = stake.asset;
    const amount = stake.amount;
    // Paused legs make createOffer revert (requireAssetNotPaused), and
    // the checklist's balance item is a CACHED read — re-check all
    // three live, in ONE round-trip (they're independent), before the
    // approval can mine.
    await Promise.all([
      assertAssetNotPausedLive({
        publicClient,
        diamondAddress: walletChain.diamondAddress,
        asset: payload.lendingAsset as `0x${string}`,
      }),
      assertAssetNotPausedLive({
        publicClient,
        diamondAddress: walletChain.diamondAddress,
        asset: payload.collateralAsset as `0x${string}`,
      }),
      assertErc20BalanceLive({
        publicClient,
        token,
        owner: address,
        amount,
        symbol:
          side === 'lender' ? lendingMeta.data?.symbol : collateralMeta.data?.symbol,
      }),
    ]);
    // #1036 — re-verify both legs at SUBMIT time, post mode too: the
    // creator's own ERC-20 goes into vault custody at the requested
    // amount, so a blocked/unverified token must abort before the
    // approval can mine. Same disclosure rules as the accept path —
    // a live verdict differing from the reviewed one is pushed into
    // the query cache so the re-review renders it and voids consent.
    try {
      await assertTokenScreenLive({
        chainId: walletChain.chainId,
        targets: screenTargetsNow,
        reviewed: tokenScreen.reviewed,
        queryClient,
      });
    } catch (err) {
      // Untick at once as well: the new verdict voids consent when it
      // renders, and this keeps the box from showing a stale tick until then.
      consent.clear();
      throw err;
    }
    // The commitment is signed in the creator's vault domain. A wallet
    // without a vault signs against the address the post itself creates it
    // at (the same transaction), so there is no separate vault step.
    const vault = await creatorVaultAddress(publicClient, walletChain.diamondAddress, address);
    // Permit2 first (#1038): one gasless signature replaces the
    // approval TRANSACTION (and leaves no standing Diamond allowance
    // behind). Two preconditions, read live in one round-trip:
    //  - the Diamond allowance is exactly zero (or unreadable). Zero
    //    means classic would need a fresh approval — the case permit
    //    beats. A covering allowance means classic is the commitment
    //    signature and the transaction, no more prompts than the
    //    permit route (the #1037 roadmap counted it); a non-zero-but-SHORT
    //    allowance routes classic too, so its zero-first reset still
    //    clears the stale approval instead of leaving it standing;
    //  - the wallet holds a standing token→Permit2 approval covering
    //    the amount. SignatureTransfer executes the transferFrom AS
    //    the Permit2 contract, so without that approval every
    //    Permit2-proven post categorically reverts — engaging permit
    //    there would burn a doomed transaction. Wallets that have
    //    used any Permit2 app (Uniswap et al) hold the near-universal
    //    max approval; everyone else keeps the classic path with zero
    //    degradation.
    if (permit2.canSign && permitCanCarry(stake)) {
      const [cur, permit2Cur] = await Promise.all([
        readAllowance({
          publicClient,
          token,
          owner: address,
          spender: walletChain.diamondAddress,
        }),
        readAllowance({
          publicClient,
          token,
          owner: address,
          spender: permit2.permit2Address,
        }),
      ]);
      const freshApprovalNeeded = cur === undefined || cur === 0n;
      const permit2Funded = permit2Cur !== undefined && permit2Cur >= amount;
      if (freshApprovalNeeded && permit2Funded) {
        // Phase 1 — the signature: a Permit2 witness transfer with the
        // creator's VAULT as spender and the post's commitment as the
        // witness (#3379 B3 part 2c), so this one signature proves the
        // commitment AND lets the vault pull the stake. ANY failure here
        // is pre-transaction by construction (nothing was broadcast), so a
        // wallet that declines or can't do EIP-712 falls to classic
        // unconditionally — Permit2 is an upgrade, never a gate. The
        // consumed step is added back to the plan so the classic
        // sequence's prompts keep an honest "x of y" (#1037).
        //
        // The transaction deadline (#3412) is read first: it is also the
        // commitment's deadline, so the two cannot disagree. A failed read
        // is not a Permit2 failure and must not trip the breaker.
        const validUntil = await readTxValidUntil(publicClient);
        stepper.next('permit');
        let proof: VaultProof | null = null;
        try {
          proof = await signOfferPostPermitProof({
            flow,
            walletClient,
            owner: address,
            chainId: walletChain.chainId,
            vault,
            params: payload,
            stake,
            deadline: validUntil,
          });
        } catch {
          proof = null;
          stepper.grow(1);
        }
        if (proof) {
          // The plan counted an approval AND a commitment signature; the
          // permit was both, so one planned prompt never fires.
          stepper.grow(-1);
          // Phase 2 — the transaction. NO classic fallback from here:
          // an ambiguous broadcast/receipt error may ride on top of a
          // transaction that still mines (double execution), and a
          // definitive revert is protocol state that would doom the
          // classic retry too — after minting a fresh approval for
          // nothing. Errors surface — but trip the session breaker
          // first, so the user's MANUAL retry routes classic instead
          // of re-entering a permit path that may be structurally
          // broken (locked-out wallets were Codex round-2's P2).
          stepper.next('send');
          reachedFinalSendRef.current = true;
          try {
            const { hash } = await write(flow, 'createOffer', [payload, validUntil, proof]);
            return hash;
          } catch (permitErr) {
            disablePermit2ForSession();
            throw permitErr;
          }
        }
      }
    }
    await ensureAllowance({ flow,
      publicClient,
      walletClient,
      token,
      owner: address,
      spender: walletChain.diamondAddress,
      amount,
      onPrompt: () => stepper.next('approve'),
    });
    // The transaction deadline (#3412), read from chain time after any
    // approval mined, immediately before the signature: it is also the
    // commitment's deadline.
    const validUntil = await readTxValidUntil(publicClient);
    // The creator's commitment, signed in its vault's domain (#3379 B3
    // part 2c). The vault refuses a post that differs from it by a field.
    stepper.next('sign');
    const proof = await signOfferPostProof({
      flow,
      walletClient,
      owner: address,
      chainId: walletChain.chainId,
      vault,
      params: payload,
      stake,
      deadline: validUntil,
    });
    stepper.next('send');
    reachedFinalSendRef.current = true;
    const { hash } = await write(flow, 'createOffer', [payload, validUntil, proof]);
    return hash;
  }

  async function submitAccept(stepper: Stepper, flow: ReadGeneration): Promise<`0x${string}`> {
    if (!selected || !address || !walletChain || !walletClient || !publicClient) {
      throw new Error(copy.wallet.connectFirst);
    }
    // The reviewed row was fetched from the READ chain — the signature
    // and transaction execute on the WALLET chain. Same offerId on a
    // different chain is a different offer; never cross that silently.
    if (selected.chainId !== walletChain.chainId) {
      throw new Error(copy.match.termsChanged);
    }
    // Re-check ownership at SUBMIT time: the wallet may have connected
    // (or changed) after the offer was selected while disconnected.
    if (selected.creator.toLowerCase() === address.toLowerCase()) {
      throw new Error(copy.match.ownOffer);
    }
    // Re-screen the CONNECTED wallet live — the checklist's sanctions
    // item is a cached read and a flag can land inside its window.
    await assertWalletNotSanctionedLive(
      publicClient,
      walletChain.diamondAddress,
      address,
    );
    // The contract screens the offer CREATOR too — if they were
    // flagged after posting, the accept is doomed; fail before any
    // signature or approval (fail-open on read errors).
    const creatorFlagged = await publicClient
      .readContract({
        address: walletChain.diamondAddress,
        abi: DIAMOND_ABI_VIEM,
        functionName: 'isSanctionedAddress',
        args: [selected.creator as `0x${string}`],
      })
      .catch(() => false);
    if (creatorFlagged) {
      throw new Error(copy.match.counterpartyBlocked);
    }
    // The reviewed receipt quoted fee percentages from the CACHED
    // config — refuse to sign against a stale fee quote.
    const liveFees = await readLiveProtocolFees(
      publicClient,
      walletChain.diamondAddress,
    );
    if (
      liveFees.treasuryFeeBps !== fees.treasuryFeeBps ||
      !sameLifTerms(liveFees.lifTerms, fees.lifTerms)
    ) {
      void queryClient.invalidateQueries({ queryKey: ['protocolFees'] });
      throw new Error(copy.match.termsChanged);
    }
    // Codex #2668 r2 — the refinance disclosure and its signability were
    // read when the review opened (and polled since); the target loan can
    // have closed or changed in between. Re-read it on the wallet chain and
    // refuse to sign against a review that no longer matches, putting the
    // fresh answer in place so the review shows why.
    if (refinanceRead) {
      const liveRefinance = await recheckReview(refinanceKey, () =>
        readRefinanceRequestLive(
          publicClient,
          walletChain.diamondAddress,
          BigInt(selected.offerId),
        ),
      );
      if (!sameRefinanceReview(refinanceRead, liveRefinance)) {
        throw new Error(
          liveRefinance.kind === 'gone' ? copy.match.offerGone : copy.match.termsChanged,
        );
      }
    }
    // Sign canonical terms; approval amounts come from the SIGNED
    // terms (canonical), not the indexer row. The REVIEWED terms are
    // passed in so the hook compares canonical-vs-reviewed BEFORE the
    // wallet is asked to sign — the user never signs terms they didn't
    // review, even in the abort path.
    let signed: Awaited<ReturnType<typeof signAcceptTerms>>;
    try {
      // #986 P3 — for a sale-vehicle accept the REVIEW showed the
      // linked loan's live numbers (that is what the receipt promised),
      // and the canonical terms are loan-derived too — so the
      // reviewed-vs-canonical guard must compare against those same
      // values. A move between review and sign (partial repay changing
      // principal, collateral change) still aborts, exactly as wanted.
      const saleReviewed =
        acceptIsLoanSale && saleReviewReady && saleData?.kind === 'sale'
          ? saleData.live
          : null;
      if (acceptIsLoanSale && !saleReviewed) {
        throw new Error(copy.match.termsChanged);
      }
      // #2725 — the lifecycle terms the review listed; without them there is
      // nothing reviewed to compare the signature against.
      if (!lifecycle || !reviewTerm || reviewRateBps === undefined) {
        throw new Error(copy.match.termsChanged);
      }
      const reviewedAcceptTerms: ReviewedAcceptTerms = {
        offerCreator: selected.creator as Address,
        offerType: selected.offerType,
        lendingAsset: selected.lendingAsset as Address,
        collateralAsset: selected.collateralAsset as Address,
        amount: saleReviewed ? saleReviewed.principal : offerPrincipal(selected),
        collateralAmount: saleReviewed
          ? saleReviewed.collateralAmount
          : BigInt(selected.collateralAmount),
        interestRateBps: BigInt(reviewRateBps),
        // #4734 (Codex #4884 r2) — the term the receipt SHOWED, captured with
        // it, never resolved again here: the signer compares it with the
        // term at the chain's clock and refuses before the wallet prompt
        // when a whole day passed during the review.
        durationDays: saleReviewed
          ? BigInt(saleReviewed.durationDays)
          : BigInt(reviewTerm.termDays),
        tokenId: BigInt(selected.tokenId),
        collateralTokenId: BigInt(selected.collateralTokenId),
        quantity: BigInt(selected.quantity),
        collateralQuantity: BigInt(selected.collateralQuantity),
        assetType: selected.assetType,
        collateralAssetType: selected.collateralAssetType,
        prepayAsset: selected.prepayAsset as Address,
        ...lifecycle,
        illiquidLegs: reviewIlliquidLegs,
        // #4475 — the stamp the review showed; the signer refuses one it
        // binds but the review did not show.
        openingStamp: openingStamp.stamp ?? null,
      };
      if (saleReviewed) {
        // The review's settlement/maturity/status gates ran on a CACHED
        // read — the loan can move inside the refetch window, and the
        // completion that runs DURING this accept refuses a settlement
        // larger than the buyer's payment. Re-run the same reader fresh so
        // a doomed buy fails here, before any signature or buyer approval
        // can mine.
        const fresh = await recheckReview(saleReviewKey, () =>
          readSaleReviewLive(
            publicClient,
            walletChain.diamondAddress,
            selected,
            linkedLoan.data!,
            address,
          ),
        );
        if (fresh.kind !== 'sale' || fresh.live.status !== 0) {
          throw new Error(copy.match.saleLoanNotActive);
        }
        if (fresh.matured) {
          throw new Error(copy.match.saleMaturityPassed);
        }
        if (fresh.selfBuyBlocked) {
          throw new Error(copy.match.saleSelfBuy);
        }
        if (!fresh.settlementFits) {
          throw new Error(copy.match.saleSettlementExceedsPayment);
        }
      }
      // #2523 — the offset review's gates also ran on a cached read, and the
      // close-out pulls from the POSTER's wallet during this accept. Re-read
      // them fresh so a doomed acceptance stops here, before any signature or
      // collateral approval. The reviewed verdict must still be clear, and
      // still the one consented to.
      if (acceptIsOffset) {
        if (!offsetReviewReady || offsetData === undefined) {
          throw new Error(copy.match.termsChanged);
        }
        const fresh = await recheckReview(offsetReviewKey, () =>
          readOffsetReviewLive(
            publicClient,
            walletChain.diamondAddress,
            selected.offerId,
            linkedLoan.data!,
          ),
        );
        const block = offsetReviewBlock(fresh);
        if (
          block !== null ||
          offsetReviewFingerprint(fresh) !== offsetReviewFingerprint(offsetData)
        ) {
          throw new Error(
            block !== null ? offsetBlockMessage(block, linkedLoan.data!) : copy.match.termsChanged,
          );
        }
      }
      // #1036 / #2726 — the token screen is re-run at SIGN time by the
      // accept signer itself (`assertTokenScreenLive`), on the legs of the
      // canonical terms, against what this review showed (`screen` below).
      // #1645 — ask the contract whether it would accept this at all,
      // BEFORE the wallet prompt. `previewAccept` classifies every
      // blocker `_acceptOffer` reverts on, in the accept's own order,
      // so the reason it names is the one the transaction would hit
      // first. Placed here rather than after the signature for the
      // reason the KYC preflight gives: re-reading is free, a wasted
      // signature and approval is not.
      //
      // It is deliberately the LAST gate before signing. The checks
      // above are ones this app enforces itself (reviewed consent, the
      // token-security fingerprint); this one is the chain's own
      // verdict, so anything it reports has already survived them.
      await assertAcceptPreviewClearLive({
        publicClient,
        diamondAddress: walletChain.diamondAddress,
        offerId: BigInt(selected.offerId),
        acceptor: address,
      });
      stepper.next('sign');
      signed = await signAcceptTerms(flow, {
        offerId: BigInt(selected.offerId),
        consent: consent.given,
        // #1355 — the review screen's Full tariff opt-in. Undefined
        // (⇒ non-Full) unless the user engaged the control.
        fullTariff: fullTariff.full ? fullTariff : undefined,
        // #2725 — EVERY term the signature binds, as this review showed it.
        // The signer compares each against the canonical terms before the
        // wallet prompt; #2728 — and acknowledges only the legs shown here
        // as illiquid.
        expected: reviewedAcceptTerms,
        // #2726 — the token-security verdicts this review showed; the signer
        // re-screens live and refuses anything the review did not show.
        screen: tokenScreen.reviewed,
      });
    } catch (err) {
      if (err instanceof Error && err.message === copy.match.termsChanged) {
        void queryClient.invalidateQueries({ queryKey: ['activeOffers'] });
        void queryClient.invalidateQueries({ queryKey: ['offer'] });
        // A sale-linked abort usually means the LINKED LOAN moved
        // (partial repay, collateral change) — the loan-derived
        // receipt and consent fingerprint must re-read immediately,
        // not on the next interval, or a retry repeats the same abort
        // against the same stale review.
        void queryClient.invalidateQueries({ queryKey: ['offerSaleReview'] });
        void queryClient.invalidateQueries({ queryKey: ['offerLinkedLoan'] });
        void queryClient.invalidateQueries({ queryKey: ['offerLifecycle'] });
        void queryClient.invalidateQueries({ queryKey: ['fillRate'] });
        // #4475 — a stamp refusal: re-read the liquidity and the figures.
        void queryClient.invalidateQueries({ queryKey: ['legLiquidity'] });
        void queryClient.invalidateQueries({ queryKey: ['openingStamp'] });
      }
      throw err;
    }
    const { terms, signature } = signed;
    const acceptorPaysCollateral = side === 'borrower';
    const paysErc20 = acceptorPaysCollateral
      ? terms.collateralAssetType === AssetType.ERC20
      : terms.assetType === AssetType.ERC20;
    if (paysErc20) {
      const payToken = acceptorPaysCollateral
        ? terms.collateralAsset
        : terms.lendingAsset;
      const payAmount = acceptorPaysCollateral
        ? terms.collateralAmount
        : terms.amount;
      // acceptOffer enforces requireAssetNotPaused on both legs, and
      // approve() succeeds regardless of balance — re-check all three
      // live, in ONE round-trip, before the approval can mine.
      await Promise.all([
        assertAssetNotPausedLive({
          publicClient,
          diamondAddress: walletChain.diamondAddress,
          asset: terms.lendingAsset,
        }),
        assertAssetNotPausedLive({
          publicClient,
          diamondAddress: walletChain.diamondAddress,
          asset: terms.collateralAsset,
        }),
        assertErc20BalanceLive({
          publicClient,
          token: payToken,
          owner: address,
          amount: payAmount,
          symbol: acceptorPaysCollateral
            ? selectedCollateralMeta.data?.symbol
            : lendingMeta.data?.symbol,
        }),
      ]);
      // Permit2 first (#1038) — same rules as submitPost (approval
      // actually needed + a standing token→Permit2 approval covering
      // the amount), plus offer-shape eligibility the facet enforces:
      // acceptOfferWithPermit only serves accepting a LENDER offer
      // (the acceptor's ERC-20 collateral pull). A borrower-offer
      // accept has no acceptor pull — the principal moves
      // vault-internal — and the facet reverts InvalidAssetType.
      // Sale-vehicle accepts settle via completeLoanSale (the pull
      // shape is the seller's, not the acceptor's) — not a Permit2
      // target either; both keep the classic sequence. The
      // AcceptTerms signature already collected above rides along
      // unchanged — acceptOfferWithPermit takes BOTH signatures.
      if (permit2.canSign && selected.offerType === 0 && !acceptIsLoanSale) {
        const [cur, permit2Cur] = await Promise.all([
          readAllowance({
            publicClient,
            token: payToken,
            owner: address,
            spender: walletChain.diamondAddress,
          }),
          readAllowance({
            publicClient,
            token: payToken,
            owner: address,
            spender: permit2.permit2Address,
          }),
        ]);
        // Zero-only (not merely short): a non-zero-but-short allowance
        // routes classic so its zero-first reset clears the stale
        // approval instead of leaving it standing.
        const freshApprovalNeeded = cur === undefined || cur === 0n;
        const permit2Funded =
          permit2Cur !== undefined && permit2Cur >= payAmount;
        if (freshApprovalNeeded && permit2Funded) {
          // Phase 1 — the permit signature: any failure is
          // pre-transaction, fall to classic unconditionally; the
          // consumed step is added back to the plan (#1037 honesty).
          stepper.next('permit');
          // Before the SECOND wallet prompt, not only before the write (Codex
          // #1701 r3 / #1703 r2): a Permit2 signature is a prompt the user has
          // to action, and collecting it for an acceptance the final-send check
          // is about to refuse wastes exactly what these checks exist to spare
          // them. The spec says a fresh read happens at every signature point;
          // this is what makes that true rather than something to narrow.
          await recheckCeiling({
            lendingAsset: selected.lendingAsset as `0x${string}`,
            amount: offerPrincipal(selected),
            durationDays: terms.durationDays,
            fullTariff,
          });
          let permitSigned: Awaited<ReturnType<typeof permit2.sign>> | null =
            null;
          try {
            permitSigned = await permit2.sign(flow, {
              token: payToken,
              amount: payAmount,
              spender: walletChain.diamondAddress,
            });
          } catch {
            permitSigned = null;
            stepper.grow(1);
          }
          if (permitSigned) {
            // Phase 2 — the transaction: NO classic fallback from
            // here — ambiguous errors may ride a tx that still mines
            // (double execution), and definitive reverts would doom
            // the classic retry too, after minting a fresh approval
            // for nothing. Errors surface after tripping the session
            // breaker, so a manual retry routes classic.
            stepper.next('send');
          reachedFinalSendRef.current = true;
            await recheckCeiling({
              lendingAsset: selected.lendingAsset as `0x${string}`,
              amount: offerPrincipal(selected),
              durationDays: terms.durationDays,
              fullTariff,
            });
            try {
              const { hash } = await write(
                flow, 'acceptOfferWithPermit',
                [
                  BigInt(selected.offerId),
                  terms,
                  signature,
                  permitSigned.permit,
                  permitSigned.signature,
                ],
                { loanStep: acceptLoanStep(terms) },
              );
              return hash;
            } catch (permitErr) {
              // #4321 — a cancel on the network fee card sent nothing, so
              // it says nothing about Permit2.
              if (!(permitErr instanceof NetworkFeeCancelledError)) disablePermit2ForSession();
              throw permitErr;
            }
          }
        }
      }
      await ensureAllowance({ flow,
        publicClient,
        walletClient,
        token: payToken,
        owner: address,
        spender: walletChain.diamondAddress,
        amount: payAmount,
        onPrompt: () => stepper.next('approve'),
        // Before EVERY approve prompt, not once before the helper (Codex
        // #1703 r3): the zero-first reset path prompts twice, and the gap
        // between them is a user-held wallet confirmation plus a mined
        // transaction — easily long enough for the quote to cross. Passing
        // the gate in covers both, where my earlier standalone call covered
        // only the first.
        beforeEachApprove: () =>
          recheckCeiling({
            lendingAsset: selected.lendingAsset as `0x${string}`,
            amount: offerPrincipal(selected),
            durationDays: terms.durationDays,
            fullTariff,
          }),
      });
    }
    stepper.next('send');
    reachedFinalSendRef.current = true;
    await recheckCeiling({
      lendingAsset: selected.lendingAsset as `0x${string}`,
      amount: offerPrincipal(selected),
      durationDays: terms.durationDays,
      fullTariff,
    });
    const { hash } = await write(flow, 'acceptOffer', [BigInt(selected.offerId), terms, signature], {
      loanStep: acceptLoanStep(terms),
    });
    return hash;
  }

  async function submit() {
    // The step starts on this click (#4431): every send below carries it.
    const flow = beginFlow();
    // #1028 — kill switch backstop: canSign already holds the button,
    // but the switch must also stop a submission entered through any
    // other path.
    if (killed) {
      setSubmitError(copy.killSwitch.disabled);
      return;
    }
    // Re-entrancy lock BEFORE any await: `submitting` derives from
    // state, and state set inside this call isn't visible to a second
    // click landing in the same tick — while the ref is. Without it, a
    // slow allowance read leaves a window where a double-click starts
    // two concurrent submissions (two create-offer transactions with a
    // pre-existing allowance).
    if (submitLockRef.current) return;
    submitLockRef.current = true;
    // Fresh attempt — no final send reached yet. Reset the guard that scopes
    // the dry-run substitution to a final create/accept failure (#1094 Codex).
    reachedFinalSendRef.current = false;
    // Busy immediately (total not yet known — current 0 renders the
    // plain waiting label); the real plan replaces this below.
    setProgress({
      kind: mode === 'accept' ? 'sign' : 'approve',
      current: 0,
      total: 0,
    });
    setSubmitError(null);
    // Runtime plan mirrors the review roadmap: read the allowance NOW
    // (it may have changed since the roadmap rendered) so the step
    // numbers the user watches match the prompts that actually fire.
    let total = 1; // the final transaction
    if (mode === 'accept') total += 1; // the terms signature
    // A post is signed too (the creator's commitment, #3379 B3 part 2c).
    if (mode === 'post') total += 1;
    if (planLeg?.token && publicClient && address && walletChain) {
      const cur = await readAllowance({
        publicClient,
        token: planLeg.token,
        owner: address,
        spender: walletChain.diamondAddress,
      });
      total += plannedApprovePrompts(cur, planLeg.amount);
    }
    const stepper = makeStepper(total, setProgress);
    setProgress({ kind: mode === 'accept' ? 'sign' : 'approve', current: 0, total });
    // (progress already non-null from the immediate set above — this
    // just fills in the now-known total for the phase labels.)
    try {
      const wasSale =
        mode === 'accept' && acceptIsLoanSale && saleData?.kind === 'sale'
          ? saleData.loanId
          : null;
      const hash =
        mode === 'accept' ? await submitAccept(stepper, flow) : await submitPost(stepper, flow);
      setTxHash(hash);
      setDoneWasSaleBuy(wasSale);
      setStep('done');
      void queryClient.invalidateQueries({ queryKey: ['myOffers'] });
      void queryClient.invalidateQueries({ queryKey: ['activeOffers'] });
      void queryClient.invalidateQueries({ queryKey: ['myLoans'] });
    } catch (err) {
      // Prefer the pre-sign dry run's concrete revert reason ONLY for the
      // #780 gas-cap trap on the FINAL create/accept tx: when `eth_estimateGas`
      // strips the selector, `submitErrorText` can only return the generic
      // gas-trap copy while the advisory sim already decoded the real cause
      // (e.g. "Your collateral is too low…"). For every OTHER failure — a
      // wallet rejection, an approval-step failure BEFORE the final send, a
      // concrete decoded revert — the live submit error is the truth and must
      // NOT be masked by the advisory sim, which only ever simulated the final
      // tx (#1094 Codex). The sim's revertName only tags the recorded entry
      // when we actually use the sim's reason; tagging a live rejection with a
      // stale sim name would mislabel it.
      const dryRunReason =
        preSign.result.status === 'revert' ? preSign.result.revertReason : undefined;
      const useDryRun =
        reachedFinalSendRef.current &&
        dryRunReason != null &&
        isGasEstimationTrap(err);
      // captureTxError records the failure in the diagnostics sink (support
      // report) AND returns the banner message, so a tx error is surfaced
      // there, not just render-crash errors.
      const message = captureTxError(err, {
        message: useDryRun ? dryRunReason : undefined,
        revertName: useDryRun ? preSign.result.revertName : undefined,
      });
      setSubmitError(message);
      // The approval may have MINED before the final prompt was
      // rejected — the review re-renders with the allowance changed,
      // so the roadmap must re-read it or it keeps promising an
      // approve step the runtime plan will skip.
      void planAllowance.refetch();
    } finally {
      submitLockRef.current = false;
      setProgress(null);
    }
  }

  // ---- Render ----------------------------------------------------
  // A sale buy did NOT open a fresh loan — the generic accept success
  // ("Loan opened" / funds-lent wording) would misstate what happened.
  const doneTitle =
    mode === 'accept'
      ? doneWasSaleBuy !== null
        ? copy.match.saleBought
        : copy.match.loanOpened
      : text.doneTitle;
  const doneBody =
    mode === 'accept'
      ? doneWasSaleBuy !== null
        ? copy.match.saleBuyerNext(doneWasSaleBuy)
        : text.acceptDoneBody
      : text.doneBody;

  return (
    <div>
      <h1 className="page-title">{text.title}</h1>
      <p className="page-lede">{text.lede}</p>
      <StepNav steps={createOnly ? flowSteps.filter((item) => item.id !== 'choose') : flowSteps} current={step} />

      {deepLinkNotice && step === 'details' ? (
        <div className="banner banner-warn" role="alert">
          <span className="banner-body">{deepLinkNotice}</span>
        </div>
      ) : null}

      {/* #3242 — the per-wallet open-offer cap, said before any signing: at
          the cap the flow stops here (the protocol would refuse the post);
          near it, the count is named so the limit is no surprise. */}
      {mode === 'post' && step === 'details' && openOfferCount && offerCapStanding !== 'room' ? (
        <div
          className={`banner ${offerCapStanding === 'full' ? 'banner-danger' : 'banner-warn'}`}
          role={offerCapStanding === 'full' ? 'alert' : 'status'}
          data-testid="open-offer-cap"
        >
          <span className="banner-body">
            {offerCapStanding === 'full'
              ? copy.offerFlow.openOfferCapFull(String(openOfferCount.cap))
              : copy.offerFlow.openOfferCapNear(
                  String(openOfferCount.open),
                  String(openOfferCount.cap),
                )}{' '}
            <Link to="/positions">{copy.offerFlow.openOfferCapManage}</Link>
          </span>
        </div>
      ) : null}

      {step === 'details' ? (
        <div className="card">
          <AssetPicker
            id="lending-asset"
            label={
              side === 'lender'
                ? copy.offerFlow.lender.assetLabel
                : copy.offerFlow.borrower.assetLabel
            }
            value={form.lendingAsset}
            onChange={(v) => set({ lendingAsset: v })}
          />
          <div className="field">
            <label htmlFor="amount">{text.amountLabel}</label>
            <input
              id="amount"
              className="input"
              inputMode="decimal"
              placeholder="0.0"
              value={form.amount}
              onChange={(e) => set({ amount: e.target.value.trim() })}
            />
            <span className="field-hint">{text.amountHint}</span>
            {lendingMeta.data ? (
              <AmountPrecisionHint
                value={form.amount}
                decimals={lendingMeta.data.decimals}
                symbol={lendingMeta.data.symbol}
              />
            ) : null}
            {amountBelowFloor && lendingMeta.data && bookFloor.minAmount !== undefined ? (
              <span
                className="field-hint"
                role="alert"
                data-testid="amount-below-offer-floor"
                style={{ display: 'block', color: 'var(--danger)', marginTop: 4 }}
              >
                {copy.common.amountBelowOfferFloor(
                  formatTokenAmountExact(bookFloor.minAmount, lendingMeta.data.decimals),
                  lendingMeta.data.symbol,
                )}
              </span>
            ) : null}
          </div>
          <div className="field">
            <label htmlFor="duration">{copy.offerFlow.durationLabel}</label>
            <SelectMenu
              id="duration"
              value={form.durationDays}
              onChange={(next) => set({ durationDays: next })}
              options={durationOptions.map((d) => ({
                value: String(d),
                label: formatDurationDays(d),
              }))}
            />
            {!durationValid ? (
              <span className="field-hint">
                {copy.offerFlow.durationCap(formatDurationDays(fees.maxOfferDurationDays))}
              </span>
            ) : null}
          </div>
          {/* UX-014 — surface the wallet requirement on the FIRST step,
              not only in the final review checklist: a disconnected user
              shouldn't fill the whole flow before learning they can't
              sign. Non-blocking — they can still browse matches. */}
          {!isConnected ? (
            <div
              className="banner banner-info"
              role="note"
              style={{ marginBottom: 12, display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}
            >
              <span className="banner-body" style={{ flex: 1, minWidth: 180 }}>
                {copy.checks.connectEarly}
              </span>
              <ConnectButton />
            </div>
          ) : null}
          <button
            type="button"
            className="btn btn-primary btn-block"
            disabled={!detailsComplete}
            onClick={() => {
              setSelected(null);
              setStep(createOnly ? 'terms' : 'choose');
            }}
          >
            {createOnly ? copy.offerFlow.steps.terms : copy.offerFlow.seeMatches}
          </button>
        </div>
      ) : null}

      {step === 'choose' ? (
        <div className="stack">
          <div className="card">
            <div className="card-title">
              <Search aria-hidden />
              <h2 style={{ margin: 0 }}>{text.matchTitle}</h2>
            </div>
            <p className="muted">{text.matchLede}</p>
            {activeOffers.isLoading ? (
              <p className="muted">{copy.offerFlow.lookingForMatches}</p>
            ) : matchPick === null ? (
              <>
                <p className="muted">{copy.match.unavailable}</p>
                <FailedReadNote failed={activeOffers.failedRead} />
              </>
            ) : matchPick.matches.length === 0 && matchPick.screening ? (
              // #2535 — an empty list while the screen is still answering
              // is not "no matches".
              <p className="muted">{copy.offerFlow.lookingForMatches}</p>
            ) : (
              <>
                {/* Rendered for EMPTY and NON-EMPTY lists alike (it
                    self-gates on cursor staleness): a stale snapshot
                    with a few old matches is just as misleading as a
                    stale empty one — better offers may be missing. */}
                <MarketFreshnessNote />
                {matchPick.matches.length === 0 ? (
                  // UX-040 — the shared EmptyState (icon + heading), not
                  // bespoke muted paragraphs, so this matches every other
                  // empty surface. The withheld-flagged note rides as the
                  // body so "no matches" never omits what the safety
                  // screen hid — nor that unscreened offers remain.
                  <EmptyState
                    icon={Search}
                    title={text.matchEmpty}
                    body={
                      [
                        matchPick.hiddenFlagged > 0
                          ? copy.tokenSecurity.matchesHidden(matchPick.hiddenFlagged)
                          : null,
                        matchPick.unscreenedTail
                          ? copy.tokenSecurity.matchesUnscreenedTail
                          : null,
                      ]
                        .filter((t): t is string => t !== null)
                        .join(' ') || undefined
                    }
                    action={
                      matchPick.unscreenedTail ? (
                        <Link to="/offers" className="btn btn-secondary">
                          {copy.tokenSecurity.matchesOfferBookLink}
                        </Link>
                      ) : undefined
                    }
                  />
                ) : (
                  <>
                    <div className="row-list">
                      {matchPick.matches.map(({ offer: o, risk, checking }) => (
                        <MatchOfferRow
                          key={o.offerId}
                          offer={o}
                          side={side}
                          risk={risk}
                          checking={checking}
                          onChoose={() => {
                            setSelected(o);
                            setMode('accept');
                            // A DIFFERENT deal needs a fresh acknowledgement
                            // — never carry consent across selections.
                            consent.clear();
                            setStep('review');
                          }}
                        />
                      ))}
                    </div>
                    {matchPick.hiddenFlagged > 0 ? (
                      <p className="muted" style={{ marginTop: 8 }}>
                        {copy.tokenSecurity.matchesHidden(matchPick.hiddenFlagged)}
                      </p>
                    ) : null}
                    {matchPick.unscreenedTail ? (
                      // The Offer Book is not in Basic mode's navigation, so
                      // the note carries its own way there (Codex #2663 r1).
                      <p className="muted" style={{ marginTop: 8 }}>
                        {copy.tokenSecurity.matchesUnscreenedTail}{' '}
                        <Link to="/offers">{copy.tokenSecurity.matchesOfferBookLink}</Link>
                      </p>
                    ) : null}
                    <p className="muted" style={{ marginTop: 8 }}>
                      {copy.match.wholeOfferNote}
                    </p>
                  </>
                )}
              </>
            )}
          </div>
          <div className="cluster">
            <button type="button" className="btn btn-secondary" onClick={() => setStep('details')}>
              {copy.offerFlow.back}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              style={{ flex: 1 }}
              onClick={() => {
                setSelected(null);
                setMode('post');
                setStep('terms');
              }}
            >
              {text.orPost}
            </button>
          </div>
        </div>
      ) : null}

      {step === 'terms' ? (
        <div className="card">
          <div className="field">
            <label htmlFor="rate">{text.rateLabel}</label>
            <input
              id="rate"
              className={`input ${form.interestRate !== '' && !rateValid ? 'input-invalid' : ''}`}
              inputMode="decimal"
              placeholder="5"
              value={form.interestRate}
              onChange={(e) => set({ interestRate: e.target.value.trim() })}
            />
            <span className="field-hint">
              {form.interestRate !== '' && !rateValid
                ? copy.offerFlow.receipts.rateOutOfRange(MAX_RATE_PERCENT)
                : text.rateHint}
            </span>
          </div>
          <AssetPicker
            id="collateral-asset"
            label={text.collateralLabel}
            hint={text.collateralHint}
            value={form.collateralAsset}
            onChange={(v) => set({ collateralAsset: v })}
          />
          {selfCollateral ? (
            <p className="field-hint" style={{ color: 'var(--danger)', marginTop: -8 }}>
              {copy.offerFlow.selfCollateralError}
            </p>
          ) : null}
          {/* #4145 — past facts on how lender offers on this pair fared. */}
          {mode === 'post' && side === 'lender' && form.assetType === 'erc20' ? (
            <LenderWaitFacts
              chainId={readChain.chainId}
              lendingAsset={form.lendingAsset}
              collateralAsset={form.collateralAsset}
            />
          ) : null}
          <div className="field">
            <label htmlFor="collateral-amount">{copy.offerFlow.collateralAmountLabel}</label>
            <input
              id="collateral-amount"
              className="input"
              inputMode="decimal"
              placeholder="0.0"
              value={form.collateralAmount}
              onChange={(e) => set({ collateralAmount: e.target.value.trim() })}
            />
            {collateralMeta.data ? (
              <AmountPrecisionHint
                value={form.collateralAmount}
                decimals={collateralMeta.data.decimals}
                symbol={collateralMeta.data.symbol}
              />
            ) : null}
          </div>

          <CadencePicker
            admission={cadenceRead.admission}
            value={form.periodicInterestCadence}
            onChange={(c) => set({ periodicInterestCadence: c })}
            onRetry={cadenceRead.retry}
            isAdvanced={isAdvanced}
          />

          {isAdvanced ? (
            <fieldset
              style={{ border: 'none', margin: '0 0 16px', padding: 0 }}
              className="stack"
            >
              <legend className="muted" style={{ paddingBottom: 8 }}>
                {copy.offerFlow.advancedOptions}
              </legend>
              <label className="cluster" style={{ fontSize: '0.9rem' }}>
                <input
                  type="checkbox"
                  checked={form.allowsPartialRepay}
                  onChange={(e) =>
                    // Disclosure-driving term — changing it voids any
                    // consent already given (ProjectDetailsREADME §consent).
                    set({ allowsPartialRepay: e.target.checked })
                  }
                />
                {copy.offerFlow.allowPartialRepay}
              </label>
              <label className="cluster" style={{ fontSize: '0.9rem' }}>
                <input
                  type="checkbox"
                  checked={!form.useFullTermInterest}
                  onChange={(e) =>
                    set({ useFullTermInterest: !e.target.checked })
                  }
                />
                {copy.offerFlow.proRataInterest}
              </label>
              {/* #2741 — a rental's rent is counted in whole days on every
                  close (repay and obligation handover alike): a part day is
                  a full day and at least one day is charged. Stated here
                  because it changes what the borrower pays. */}
              {form.assetType !== 'erc20' ? (
                <p className="muted" style={{ fontSize: '0.85rem', margin: 0 }}>
                  {copy.offerFlow.rentalWholeDaysNote}
                </p>
              ) : null}
            </fieldset>
          ) : null}

          {/* #1112 — advisory: warns here if the borrow is under-collateralised,
              before the user clicks through to review. Never gates Continue. */}
          <CollateralPrecheck tx={collateralPreviewTx} />

          <div className="cluster">
            <button type="button" className="btn btn-secondary" onClick={() => setStep(createOnly ? 'details' : 'choose')}>
              {copy.offerFlow.back}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              style={{ flex: 1 }}
              disabled={!postDetailsComplete || !cadenceOk}
              onClick={() => setStep('review')}
            >
              {copy.offerFlow.continueToReview}
            </button>
          </div>
        </div>
      ) : null}

      {step === 'review' ? (
        <div className="stack">
          {mode === 'accept' && selected ? (
            <div className="banner banner-info">
              <span className="banner-body">
                {side === 'borrower'
                  ? copy.offerFlow.acceptingLendingOffer(selected.offerId)
                  : copy.offerFlow.fundingBorrowRequest(selected.offerId)}{' '}
                {copy.match.wholeOfferNote}
              </span>
            </div>
          ) : null}
          {reviewIsIlliquid ? (
            <div className="banner banner-warn" role="alert">
              <span className="banner-body">{copy.match.illiquidWarning}</span>
            </div>
          ) : null}
          {acceptIsLoanSale ? (
            // #986 P3 — a SALE link renders the buy-a-running-loan
            // review; each blocked state names itself (a dead Sign
            // button with no reason reads as broken). Offset/unknown
            // links keep the #951 block.
            saleReviewReady ? (
              <div className="banner banner-info">
                <span className="banner-body">
                  {copy.match.saleVehicleBanner(linkedLoan.data ?? '')}
                </span>
              </div>
            ) : saleReview.isError ? (
              <div className="banner banner-warn" role="alert">
                <span className="banner-body">{copy.match.saleLoanCheckFailed}</span>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => void saleReview.refetch()}
                >
                  {copy.offerFlow.retry}
                </button>
              </div>
            ) : saleData === undefined ? (
              <div className="banner banner-info">
                <span className="banner-body">{copy.match.saleLoanChecking}</span>
              </div>
            ) : saleData.kind !== 'sale' ? (
              <div className="banner banner-warn" role="alert">
                <span className="banner-body">
                  {copy.match.linkedLoanAcceptBlocked(linkedLoan.data ?? '')}
                </span>
              </div>
            ) : saleData.live.status !== 0 ? (
              <div className="banner banner-warn" role="alert">
                <span className="banner-body">{copy.match.saleLoanNotActive}</span>
              </div>
            ) : saleData.matured ? (
              <div className="banner banner-warn" role="alert">
                <span className="banner-body">{copy.match.saleMaturityPassed}</span>
              </div>
            ) : saleData.selfBuyBlocked ? (
              <div className="banner banner-warn" role="alert">
                <span className="banner-body">{copy.match.saleSelfBuy}</span>
              </div>
            ) : (
              <div className="banner banner-warn" role="alert">
                <span className="banner-body">{copy.match.saleSettlementExceedsPayment}</span>
              </div>
            )
          ) : null}
          {acceptIsOffset ? (
            // #2523 — the offset review: what accepting also does, or the
            // one reason it cannot be signed. Never a silent dead button.
            offsetReview.isError ? (
              <div className="banner banner-warn" role="alert">
                <span className="banner-body">{copy.match.offsetLoanCheckFailed}</span>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => void offsetReview.refetch()}
                >
                  {copy.offerFlow.retry}
                </button>
              </div>
            ) : offsetBlock === undefined ? (
              <div className="banner banner-info">
                <span className="banner-body">{copy.match.offsetLoanChecking}</span>
              </div>
            ) : offsetBlock === null ? (
              <div className="banner banner-info" data-testid="offset-offer-banner">
                <span className="banner-body">
                  {copy.match.offsetVehicleBanner(linkedLoan.data ?? '')}
                </span>
              </div>
            ) : (
              <div className="banner banner-warn" role="alert" data-testid="offset-offer-blocked">
                <span className="banner-body">
                  {offsetBlockMessage(offsetBlock, linkedLoan.data ?? '')}
                </span>
              </div>
            )
          ) : null}
          {offerGoneLive ? (
            <div className="banner banner-warn" role="alert" data-testid="offer-gone">
              <span className="banner-body">{copy.match.offerGone}</span>
            </div>
          ) : refinanceInfo?.standing.kind === 'blocked' ? (
            <div
              className="banner banner-warn"
              role="alert"
              data-testid="refinance-request-blocked"
            >
              <span className="banner-body">
                {copy.match.refinanceRequestUnavailable(
                  refinanceInfo.targetLoanId.toString(),
                  refinanceInfo.standing.reason,
                )}
              </span>
            </div>
          ) : refinanceInfo ? (
            <div className="banner banner-info" data-testid="refinance-request-banner">
              <span className="banner-body">
                {copy.match.refinanceRequestBanner(refinanceInfo.targetLoanId.toString())}
                {refinanceInfo.standing.kind === 'unchecked'
                  ? ` ${copy.match.refinanceRequestUnchecked}`
                  : null}
              </span>
            </div>
          ) : !refinanceKnown ? (
            refinanceRequest.isError ? (
              <div className="banner banner-warn" role="alert">
                <span className="banner-body">{copy.match.refinanceRequestCheckFailed}</span>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => void refinanceRequest.refetch()}
                >
                  {copy.offerFlow.retry}
                </button>
              </div>
            ) : (
              <div className="banner banner-info">
                <span className="banner-body">{copy.match.refinanceRequestChecking}</span>
              </div>
            )
          ) : null}
          {mode === 'accept' && !linkedLoanKnown && linkedLoan.isError ? (
            // Same dead-Sign-button rule as the liquidity gate: a
            // blocked check must name itself and offer the retry.
            <div className="banner banner-warn" role="alert">
              <span className="banner-body">
                {copy.match.linkedLoanCheckFailed}
              </span>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => void linkedLoan.refetch()}
              >
                {copy.offerFlow.retry}
              </button>
            </div>
          ) : null}
          {!liquidityKnown ? (
            legLiquidity.isError ? (
              // A dead Sign button with no reason reads as broken —
              // name the blocked check and offer the retry.
              <div className="banner banner-warn" role="alert">
                <span className="banner-body">
                  {copy.match.liquidityCheckFailed}
                </span>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => void legLiquidity.refetch()}
                >
                  {copy.offerFlow.retry}
                </button>
              </div>
            ) : (
              <p className="muted" style={{ margin: 0 }}>
                {copy.match.liquidityChecking}
              </p>
            )
          ) : null}
          {!grace.ready ? (
            grace.isError ? (
              // Same dead-Sign-button rule: the blocked check names
              // itself and offers the retry.
              <div className="banner banner-warn" role="alert">
                <span className="banner-body">
                  {copy.match.graceCheckFailed}
                </span>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => grace.refetch()}
                >
                  {copy.offerFlow.retry}
                </button>
              </div>
            ) : (
              <p className="muted" style={{ margin: 0 }}>
                {copy.match.graceChecking}
              </p>
            )
          ) : null}
          <div className="card">
            <h3>{copy.offerFlow.beforeYouSign}</h3>
            <Checklist items={checks} />
          </div>
          <div className="card">
            {receipt ? <ReviewReceipt data={receipt} /> : <p className="muted">{copy.offerFlow.preparingReview}</p>}
            {mode === 'accept' ? (
              lifecycle ? (
                <LifecycleTermsList terms={lifecycle} />
              ) : offerLifecycle.isError ? (
                // Same dead-Sign-button rule as the other live checks: name
                // the blocked check and offer the retry.
                <div className="banner banner-warn" role="alert">
                  <span className="banner-body">{copy.acceptTerms.checkFailed}</span>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => void offerLifecycle.refetch()}
                  >
                    {copy.offerFlow.retry}
                  </button>
                </div>
              ) : (
                <p className="muted" style={{ margin: 0 }}>
                  {copy.acceptTerms.checking}
                </p>
              )
            ) : null}
            {mode === 'accept' ? <LinkedRateNote review={fillRate} /> : null}
            <OpeningStampList review={openingStamp} />
            {receipt ? (
              <SimulationPreview tx={simTx} result={preSign.result} />
            ) : null}
            <TokenScreenBanner screen={tokenScreen} style={{ marginTop: 16 }} />
            {killed ? (
              <div className="banner banner-warn" role="alert" style={{ marginTop: 16 }}>
                <span className="banner-body">{copy.killSwitch.disabled}</span>
              </div>
            ) : null}
            {planTotal !== null ? (
              // #1037 — the roadmap: every wallet prompt named before
              // the first one fires, so a second or third prompt never
              // reads as something going wrong.
              <div className="banner banner-info" role="note" style={{ marginTop: 16 }}>
                <span className="banner-body">
                  {planKnown
                    ? copy.signing.intro(planTotal)
                    : copy.signing.introUpTo(planTotal)}
                  <ol style={{ margin: '6px 0 0 18px', padding: 0 }}>
                    {mode === 'accept' && planLeg?.needsSign ? <li>{copy.signing.sign}</li> : null}
                    {!planKnown ? (
                      <li>{copy.signing.approveUnknown}</li>
                    ) : planApprove === 2 ? (
                      <li>{copy.signing.approveReset}</li>
                    ) : planApprove === 1 ? (
                      <li>{copy.signing.approve}</li>
                    ) : null}
                    {mode === 'post' && planLeg?.needsSign ? (
                      <li>{copy.signing.signPost}</li>
                    ) : null}
                    <li>{mode === 'accept' ? copy.signing.accept : copy.signing.post}</li>
                  </ol>
                </span>
              </div>
            ) : null}
            {mode === 'accept' &&
            selected &&
            reviewTerm &&
            selected.assetType === AssetType.ERC20 &&
            !acceptIsLoanSale ? (
              // #1355 — the acceptor's Full VPFI tariff opt-in. Only on
              // ERC-20 loan accepts: rentals bear no tariff, and a
              // sale-vehicle accept's loan already paid its fees at the
              // original origination (the contract skips both).
              <FullTariffOptIn
                lendingAsset={selected.lendingAsset as `0x${string}`}
                principal={offerPrincipal(selected)}
                durationDays={reviewTerm.termDays}
                value={fullTariff}
                onChange={(v) => {
                  setFullTariff(v);
                  // Any tariff edit also clears a STALE submit error (Codex
                  // #1700 r3): a ceiling-blocked submit leaves this banner up,
                  // and the prescribed recovery — raise the ceiling, or untick
                  // Full — would otherwise clear the card's own notice while
                  // the banner kept saying the quote exceeds a ceiling that is
                  // no longer exceeded. The two surfaces must not disagree.
                  //
                  // ONLY the tariff messages (Codex #1700 r8): this onChange
                  // ALSO fires from FullTariffOptIn's layout effect when a
                  // BACKGROUND refresh flips the blocked mark, with no user
                  // edit at all — so an unconditional clear would erase a
                  // wallet rejection, a balance failure or a changed-terms
                  // error the instant the quote crossed or recovered, leaving
                  // the user no trace of why their attempt failed.
                  setSubmitError((prev) =>
                    prev === copy.tariff.ceilingOvertakenSubmit ||
                    prev === copy.tariff.fullUnavailableNow
                      ? null
                      : prev,
                  );
                  // Codex #1412 r1 — a tariff edit changes the terms the
                  // accept signature will carry, so an already-given consent
                  // no longer covers them: the election is part of what the
                  // consent is keyed on, so it is withdrawn on its own.
                }}
              />
            ) : null}
            <ReviewFooter
              consent={consent}
              error={submitError}
              backLabel={copy.offerFlow.back}
              onBack={() => setStep(mode === 'post' ? 'terms' : 'choose')}
              busy={submitting}
              canSign={canSign}
              onSubmit={() => void submit()}
              progress={progress}
              submitLabel={
                mode === 'accept' ? text.acceptSubmitLabel : text.submitLabel
              }
              waitingLabel={copy.offerFlow.waitingForWallet}
            />
          </div>
        </div>
      ) : null}

      {step === 'done' ? (
        <FlowDoneCard
          title={doneTitle}
          body={doneBody}
          tx={
            txHash && walletChain
              ? {
                  href: `${walletChain.blockExplorer}/tx/${txHash}`,
                  label: copy.offerFlow.viewTransaction,
                }
              : null
          }
        >
          <div
            className="cluster"
            style={{ justifyContent: 'center', marginTop: 4 }}
          >
            <Link to="/positions" className="btn btn-primary">
              {copy.offerFlow.viewPositions}
            </Link>
            {/* UX-041 — a POST flow can go straight into another offer
                without leaving for /positions and back. Resets the flow
                to its first step with a clean form; accept flows are
                per-offer, so they keep only the positions link. */}
            {mode === 'post' ? (
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  // Clear a lingering `?offer=` deep link + its notice
                  // FIRST (Codex #1175 r1/r2): a user who arrived via a
                  // valid deep link, switched to "post my own instead",
                  // then posts again would otherwise have the deep-link
                  // effect re-select that stale offer on returning to
                  // 'details' (selected cleared, offerParam still set) —
                  // jumping to accept-review instead of the promised
                  // clean form — and a stale deepLinkNotice could sit
                  // above it.
                  setSearchParams({}, { replace: true });
                  setDeepLinkNotice(null);
                  setSelected(null);
                  setForm({ ...initialOfferTerms, offerType: side });
                  setTxHash(null);
                  setDoneWasSaleBuy(null);
                  setSubmitError(null);
                  setStep('details');
                }}
              >
                {copy.offerFlow.postAnother}
              </button>
            ) : null}
          </div>
        </FlowDoneCard>
      ) : null}
    </div>
  );
}

// ---- #986 P3: sale-review reader --------------------------------------
// ONE definition for everything the buy-a-running-loan review depends
// on — the review query AND the submit-time recheck call this, so the
// blocked-state reasons and the pre-signature guard can never drift.
// Reads the linked loan live, confirms the sale shape (the listing is
// created by the loan's lender; which vehicle it is was already decided by
// `linkedOfferKind`), and checks the
// seller's settlement against the buyer's payment: the completion in the
// buyer's transaction deducts it from that payment (net settlement, #1659)
// and refuses with `RateShortfallTooHigh` — surfaced as an opaque
// `OfferAcceptFailed` — when it is larger. Nothing is drawn from the
// seller's wallet, so the seller's allowance and balance are not read.
type SaleReview =
  | { kind: 'other' }
  | {
      kind: 'sale';
      loanId: string;
      live: LoanLive;
      dueAtSec: number;
      matured: boolean;
      /** The settlement a completion would deduct right now is no larger
       *  than the buyer's payment (the loan's live principal). */
      settlementFits: boolean;
      /** The connected wallet is the loan's CURRENT borrower —
       *  `LoanFacet.initiateLoan` rejects a self-buy (`acceptor ==
       *  ownerOf(borrowerTokenId)`), so signing must be blocked with a
       *  plain reason instead of letting a doomed accept mine. */
      selfBuyBlocked: boolean;
      buyerInterest: bigint;
    };

/** The plain reason an offset acceptance cannot be signed (#2523). */
function offsetBlockMessage(block: OffsetReviewBlock, loanId: string): string {
  switch (block) {
    case 'not-offset':
      return copy.match.linkedLoanAcceptBlocked(loanId);
    case 'loan-not-active':
      return copy.match.offsetLoanNotActive(loanId);
    case 'term-passed':
      return copy.match.offsetTermPassed(loanId);
    case 'swap-order':
      return copy.match.offsetSwapOrder(loanId);
    case 'swap-order-unknown':
      return copy.match.offsetSwapOrderUnknown(loanId);
    case 'poster-not-covered':
      return copy.match.offsetPosterNotCovered(loanId);
  }
}

async function readSaleReviewLive(
  client: NonNullable<ReturnType<typeof usePublicClient>>,
  diamondAddress: `0x${string}`,
  offer: IndexedOffer,
  loanId: string,
  buyer: `0x${string}` | undefined,
): Promise<SaleReview> {
  const [live, block] = await Promise.all([
    readLoanLive(client, diamondAddress, BigInt(loanId)),
    client.getBlock({ blockTag: 'latest' }),
  ]);
  if (live.lender.toLowerCase() !== offer.creator.toLowerCase()) {
    return { kind: 'other' };
  }
  const saleRateBps = BigInt(offerRateBps(offer));
  // The EFFECTIVE due date (#668 / #935): the sale refuses at it.
  const dueAtSec = Number(loanEndTimeOf(live, block.timestamp));
  const matured = block.timestamp >= BigInt(dueAtSec);
  // The same figure the seller's listing review shows
  // (`saleSettlementNow`): the larger of the interest the seller gives up
  // and the rate top-up owed to the buyer.
  const settlementNow = saleSettlementNow(live, saleRateBps);
  // The CURRENT borrower — the self-buy guard on-chain keys on the
  // borrower-NFT holder, not the stored origination borrower. FAIL
  // CLOSED on a read failure: a stored-borrower fallback would
  // under-block a transferred position's current borrower, letting
  // a doomed self-buy reach signing. A throw here surfaces as the
  // review's named check-failed state with a retry (query path) or
  // aborts before any signature/approval (submit path).
  const currentBorrower = (await readPositionOwnerOn(client, diamondAddress, live.borrowerTokenId)) as `0x${string}`;
  return {
    kind: 'sale',
    loanId,
    live,
    dueAtSec,
    matured,
    // The buyer pays the live principal into escrow and the completion
    // takes the settlement out of it, so the escrow must cover it.
    settlementFits: settlementNow <= live.principal,
    selfBuyBlocked:
      buyer !== undefined &&
      currentBorrower.toLowerCase() === buyer.toLowerCase(),
    buyerInterest: saleBuyerRemainingInterest(live, saleRateBps, block.timestamp),
  };
}
