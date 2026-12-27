/**
 * Loan detail — the command center for one position. Basic mode
 * answers the five questions at the top (role, state, what's locked,
 * what you can do now, what happens if you do nothing) and offers ONE
 * primary action for the current state:
 *   borrower + active  → Repay (allowance handled inline)
 *   borrower + repaid  → Claim collateral back
 *   lender  + repaid   → Claim principal + interest
 *   lender  + defaulted→ Claim the collateral
 */
import { PositionTokenShort } from '../components/PositionTokenShort';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Link, useParams } from 'react-router-dom';
import { CircleCheck, LoaderCircle, ShieldMinus, ShieldPlus, ShieldQuestion } from 'lucide-react';
import { usePublicClient, useWalletClient } from 'wagmi';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BaseError, formatUnits } from 'viem';
import { copy } from '../content/copy';
import { useScrollToFragment } from '../lib/useScrollToFragment';
import { isPositiveDecimal, captureTxError } from '../lib/errors';
import { freshData } from '../lib/freshData';
import { useActiveOffers, useLoan } from '../data/hooks';
import {
  instantSellCandidatesOf,
  instantSellVerdict,
} from '../data/instantSellCandidates';
import { FEE_MODE_FULL, FEE_MODE_HOLD_ONLY, tariffWasPaid, useFeeEntitlement } from '../data/tariff';
import { VPFI_DECIMALS } from '../data/vpfi';
import { useLoanRisk, healthDetailText, healthView, liquidationPriceText } from '../data/risk';
import { formatRemaining, useGraceSeconds } from '../data/grace';
import { assertRecipientNotBarredLive, readRecipientBarred, useRecipientBarCheck } from '../data/sanctions';
import {
  assertErc20BalanceLive,
  assertPositionManagedLive,
  assertPositionNftHeldLive,
} from '../contracts/preflights';
import {
  LOAN_STATUS_ACTIVE,
  loanEndTimeOf,
  lateFeeOnPrincipalAt,
  originalLoanEndTimeOf,
  pauseCreditOf,
  readLoanLive,
  readRepaymentDueLive,
} from '../contracts/loanLive';
import { pauseInForceAt, proRataInterestSeconds } from '@vaipakam/lib/loanClock';
import { useActiveChain } from '../chain/useActiveChain';
import { useMode } from '../app/ModeContext';
import { DIAMOND_ABI_VIEM, useDiamondWrite } from '../contracts/diamond';
import { readPositionHolder, readPositionOwner, readPositionRoute } from '../contracts/positionNft';
import { ensureAllowance, useTokenBalance, useTokenMeta } from '../contracts/erc20';
import { type ApprovalFlow, withApprovals } from '../contracts/approvalFlow';
import {
  formatBpsAsPercent,
  formatDate,
  formatDateTime,
  formatDurationDays,
  formatExactSpan,
  formatTokenAmountExact,
  exactUnitsOrNull,
  formatTokenAmountDown,
  parseExactUnits,
  fullTermInterest,
  shortAddress,
} from '../lib/format';
import { flowDisabled } from '../lib/killSwitch';
import { loanStateView, loanStateLabel } from '../lib/loanState';
import { rowDeadline } from '../lib/loanDeadline';
import { AmountPrecisionHint } from '../components/AmountPrecisionHint';
import { EmptyState, UnavailableState } from '../components/EmptyState';
import { type ReceiptData } from '../components/ReviewReceipt';
import { ConfirmReceipt } from '../components/ConfirmReceipt';
import { RefinanceFlow } from '../components/RefinanceFlow';
import { refinancePostRefusal } from '../data/refinancePlan';
import { RefinancePendingCard } from '../components/RefinancePendingCard';
import { EarlyRepayOptionsCard } from '../components/EarlyRepayOptionsCard';
import { earlyRepayChooserRenders } from '../data/earlyRepayChooser';
import { LenderExitOptionsCard } from '../components/LenderExitOptionsCard';
import { ForcedCloseCard } from '../components/ForcedCloseCard';
import {
  decideForcedClose,
  assetWaitedFor,
  resolveForcedCloseActive,
  type ForcedCloseInput,
} from '../data/forcedClose';
import { useForcedCloseReads } from '../data/useForcedClose';
import { probeClaim, useLoanClaim } from '../data/claimables';
import { payoutNotes, receiptPayout, useClaimPayoutText } from '../data/useClaimPayout';
import { positionRight, positionRole, readAccountManager, VIEWER, type PositionRole } from '../data/positionManager';
import { initiatedPrincipal, lockedCollateralLine } from '../lib/positionAmounts';
import {
  classifyMaxWithdrawable,
  ORDER_STEP,
  swapToRepayOrderState,
  withdrawPreflightBlock,
  withdrawCaveats,
  useMaxWithdrawable,
  withdrawAmountProblem,
} from '../data/partialWithdraw';
import { ObligationTransferFlow } from '../components/ObligationTransferFlow';
import { handoverPossible } from '../lib/handoverOffer';
import { OffsetFlow } from '../components/OffsetFlow';
import { OffsetPendingCard } from '../components/OffsetPendingCard';
import { SaleListingHoldCard } from '../components/SaleListingHoldCard';
import { BasketRestHeldCard } from '../components/BasketRestHeldCard';
import { borrowerClaimableStatus, readRestAfterClaim } from '../data/basketRestHeld';
import { claimLeftParts } from '../data/claimParts';
import { WaitingPaymentsCard } from '../components/WaitingPaymentsCard';
import { BasketSlicesCard } from '../components/BasketSlicesCard';
import { loanPageKey } from '../lib/loanPageKey';
import { addSliceOutcome, sliceOutcome, type SlicesDone } from '../data/basketSlices';
import { collateralLine, loanCollateralShape, singleColumnsEmpty, useBasketLegsText, useChainCollateral } from '../data/loanCollateral';
import { healthKnownAfterTopUp } from '../data/collateralAdded';
import {
  probeSaleHoldLive,
  useSaleListingHold,
} from '../data/saleListingHold';
import { LOCK_PRECLOSE_OFFSET, useOffsetPending } from '../data/offsetPending';
import { EarlyExitFlow } from '../components/EarlyExitFlow';
import { loanSaleListingEnabled, LoanSaleFlow } from '../components/LoanSaleFlow';
import { LoanSalePendingCard } from '../components/LoanSalePendingCard';
import { AutoExtendCard } from '../components/AutoExtendCard';
import { LoanChangeCard } from '../components/LoanChangeCard';
import { GraceSaleCard } from '../components/GraceSaleCard';
import { LastSaleCard } from '../components/LastSaleCard';
import { useLastSale } from '../data/lastSale';
import { repaymentTakenNow, takesPart, takesWhole } from '../data/repaymentWindow';
import { SharedTopUpCard } from '../components/SharedTopUpCard';
import { ReserveRefillCard } from '../components/ReserveRefillCard';
import { BasketTopUpCard } from '../components/BasketTopUpCard';
import { amountTokens, assertCollateralTokenLive, sameCollateral, useLoanTokens, withLoanTokens } from '../data/loanTokens';
import { RefinanceCarryCard } from '../components/RefinanceCarryCard';
import { PeriodicInterestCard } from '../components/PeriodicInterestCard';
import { useLoanSalePending } from '../data/loanSalePending';
import { useSaleExitVerdict } from '../data/saleExitVerdict';
import {
  saleToolsAvailability,
  saleToolsMount,
  type SaleToolsMountInput,
} from '../data/saleToolsMount';
import {
  readRefinanceMarker,
  refinanceDiscoveryKey,
  useRefinancePending,
} from '../data/refinancePending';
import { discoverRefinanceRequest } from '../data/refinanceDiscovery';
import {
  planPreclose,
  planRepay,
  refinanceRefusal,
  saleSettlementRefusal,
} from '../data/closeOutPlan';
import {
  liveRefinanceVerdict,
  refinanceInterlock,
  repayRefinanceDecision,
  type RefinanceCheck,
  type RepayNotice,
} from '../data/refinanceInterlock';
import {
  AssetType,
  reconcileIndexedStatus,
  LoanStatus,
  usableLiveData,
} from '../lib/types';
import { tipAware } from '../chain/railHealth';
import { FailedSaleBanner } from '../components/FailedSaleBanner';
import { readFailedSaleNotice } from '../data/failedSale';
import { PositionApprovalNotice } from '../components/PositionApprovalNotice';
import { beginFlow } from '../chainOnly/walletReads';

type Action = 'repay' | 'claim-borrower' | 'claim-lender' | null;
/** The page's inline confirm surfaces — ONE open at a time, so two
 *  review receipts can never invite conflicting signatures at once. */
type ConfirmSurface =
  | 'action'
  | 'collateral'
  | 'withdraw-collateral'
  | 'partial'
  | 'preclose'
  | 'refinance'
  | 'transfer'
  | 'offset'
  | 'early-exit'
  | 'loan-sale'
  | 'sale-teardown'
  | 'basket-slices'
  | 'waiting-payment'
  | 'forced-close';


/** #2406 r3 — what a surface a refinance request would strand shows in
 *  place of its action while the page does not KNOW whether one is open
 *  (`refinanceInterlock`'s check). One component, so every such surface
 *  says the same true thing: still checking, could not check (may answer
 *  on retry), or too many offers to check (a retry will not help). */
function RefinanceCheckNotice({
  check,
}: {
  check: Exclude<RefinanceCheck, 'settled'>;
}) {
  if (check === 'checking') {
    return (
      <p className="muted" style={{ margin: 0 }}>
        {copy.earlyRepay.checkingInterlocks}
      </p>
    );
  }
  return (
    <div className="banner banner-warn" role="alert">
      <span className="banner-body">
        {check === 'capped' ? copy.refinance.cappedBlocks : copy.refinance.uncheckedBlocks}
      </span>
    </div>
  );
}

export function PositionDetails() {
  const { loanId: loanIdParam } = useParams();
  const { readChain, address } = useActiveChain();
  // Remount the page per loan, network and wallet (`loanPageKey`): React
  // Router reuses the same element when only the :loanId param changes, and
  // nothing remounts it on a network or account change. This page's latches
  // (claimed, closedThisSession, doneMessage, what a claim moved, typed
  // inputs) describe ONE wallet's session on ONE loan — leaking them onto the
  // next would hide the repay button on a different, still-open loan. A
  // transaction still in flight then reports to the page it left, not to the
  // new one.
  //
  // #2076 — the retired loan sub-pages land here at a chooser's anchor
  // (`#lender-exit-options`, `#early-repay-options`; refinance lands on
  // the borrower's chooser, which renders in both modes). Those cards
  // mount only after the loan's reads settle, so the browser's own
  // fragment scroll has nothing to find; this waits for the card.
  useScrollToFragment();
  return <PositionDetailsInner key={loanPageKey(readChain.chainId, address, loanIdParam)} loanIdParam={loanIdParam} />;
}

/** #1355 — user-facing word for a stamped `FeeEntitlementMode`. */
function feeModeWord(mode: number): string {
  if (mode === FEE_MODE_FULL) return copy.tariff.modeFull;
  if (mode === FEE_MODE_HOLD_ONLY) return copy.tariff.modeHold;
  return copy.tariff.modeNone;
}

function PositionDetailsInner({ loanIdParam }: { loanIdParam: string | undefined }) {
  const loanId = Number(loanIdParam);
  const loanRead = useLoan(Number.isFinite(loanId) ? loanId : undefined);
  // The loan's tokens come from its own record on chain, and every amount on
  // this page, shown or typed, is in those tokens' units. Until that read
  // answers no token details are asked for, so no amount can be typed.
  const loanTokens = useLoanTokens(loanRead.data ? loanRead.data.loanId : undefined);
  const loanData = useMemo(
    () => withLoanTokens(loanRead.data, loanTokens.data),
    [loanRead.data, loanTokens.data],
  );
  const loan = { ...loanRead, data: loanData };
  // #1355 — the loan's stamped fee-entitlement record (per-party VPFI
  // fee modes + absorbed tariffs). Zero-default for a loan that never
  // touched the tariff path; the display keys off the Full stamps.
  const feeEnt = useFeeEntitlement(
    Number.isFinite(loanId) ? loanId : undefined,
    loanRead.data?.startBlock,
  );
  const { address, walletChain, onSupportedChain } = useActiveChain();
  const { data: walletClient } = useWalletClient();
  const publicClient = usePublicClient({ chainId: walletChain?.chainId });
  const { write } = useDiamondWrite();
  const queryClient = useQueryClient();

  const { isAdvanced, setMode } = useMode();
  // #1037 — which prompt the in-flight action is on (null = idle).
  // One shared phase for the page's actions (they share the busy
  // lock already); a status banner narrates approve → submit.
  const [phase, setPhase] = useState<null | 'pending' | 'approving' | 'submitting'>(null);
  const busy = phase !== null;
  // Child action cards (keeper toggles, sale/refinance flows) still
  // speak boolean busy — adapt onto the phase state so the page-level
  // narration banner covers their prompts too (as plain 'waiting').
  const setBusy = (b: boolean) => setPhase(b ? 'pending' : null);
  const [error, setError] = useState<string | null>(null);
  const [doneMessage, setDoneMessage] = useState<string | null>(null);
  const [collateralInput, setCollateralInput] = useState('');
  const [withdrawInput, setWithdrawInput] = useState('');
  const [partialInput, setPartialInput] = useState('');
  // A successful claim doesn't change the indexer row's status, so
  // without this latch the button would re-enable and invite a
  // second, reverting claim. PER SIDE: one wallet can hold BOTH
  // position NFTs, and claiming one side must not hide the other
  // side's still-unclaimed action after the role flips.
  const [claimed, setClaimed] = useState({ borrower: false, lender: false });
  // Same indexer lag after a full repay or preclose: the row stays
  // "active" until the indexer catches up, so without this latch the
  // repay button and the close-early card would re-appear and invite
  // a second, reverting submit (LoanNotActive).
  const [closedThisSession, setClosedThisSession] = useState(false);
  // #2406 r4/r5 — what the LAST confirm-time live check found that the
  // page's poll had not: 'pending' (an open request) or 'unchecked' (the
  // check could not answer). It only adds to what the review shows; every
  // confirm re-checks live and replaces it (`repayRefinanceDecision`), and
  // it is keyed to the chain, account and loan it was found for, so a
  // switch drops it rather than carrying a stale warning across.
  const [repayRefiLatch, setRepayRefiLatch] = useState<{
    key: string;
    notice: RepayNotice;
  } | null>(null);
  // Lender-side sibling of closedThisSession: after a successful
  // position sale the indexer still shows this wallet as lender for
  // a window — the latch lives on the PAGE so an EarlyExitFlow
  // remount (mode toggle) can't resurrect the stale picker.
  const [soldThisSession, setSoldThisSession] = useState(false);
  // Position writes show the six-row receipt BEFORE any wallet prompt.
  // One slot (not one flag per surface) — opening a surface closes any
  // other, so two receipts never invite conflicting signatures.
  const [confirmingSurface, setConfirmingSurface] =
    useState<ConfirmSurface | null>(null);

  // For rentals the "principal" leg is the NFT contract — no ERC-20
  // metadata to read there.
  const loanIsRental =
    loan.data !== null &&
    loan.data !== undefined &&
    loan.data.assetType !== AssetType.ERC20;
  // NFT collateral (ERC-721/1155) has no ERC-20 metadata to read.
  const collateralIsNft =
    loan.data !== null &&
    loan.data !== undefined &&
    loan.data.collateralAssetType !== AssetType.ERC20;
  const amountToken = amountTokens(loanTokens.data);
  // An amount typed for one collateral token says nothing about another: when
  // the loan's collateral token changes, the typed amounts and an open review
  // of them go with it.
  const [typedFor, setTypedFor] = useState(amountToken.collateral);
  if (amountToken.collateral !== undefined && typedFor !== amountToken.collateral) {
    setTypedFor(amountToken.collateral);
    if (typedFor !== undefined) {
      setCollateralInput('');
      setWithdrawInput('');
      setConfirmingSurface(null);
    }
  }
  const principalDetails = useTokenMeta(amountToken.principal);
  const collateralDetails = useTokenMeta(amountToken.collateral);
  // Unread tokens are unread details: a card that waits for them says so.
  const principalMeta = {
    data: principalDetails.data,
    isError: principalDetails.isError || loanTokens.isError,
  };
  const collateralMeta = {
    data: collateralDetails.data,
    isError: collateralDetails.isError || loanTokens.isError,
  };

  // Claim rights and role permissions travel with the POSITION NFTs,
  // not the original addresses — a wallet that bought/received a
  // lender- or borrower-side NFT must see that side's actions. Read
  // the current owners (Diamond is the ERC-721); fall back to the
  // historical addresses when the reads are unavailable.
  const { readChain } = useActiveChain();
  const readClient = usePublicClient({ chainId: readChain.chainId });
  const nftOwners = useQuery({
    queryKey: ['positionOwners', readChain.chainId, loan.data?.loanId],
    enabled: Boolean(loan.data) && Boolean(readClient),
    refetchInterval: tipAware('positionOwners', 60_000, Boolean(readChain.wsUrl)),
    queryFn: async () => {
      const row = loan.data!;
      // Tri-state per side: an address (live owner), 'burned' (the
      // token positively no longer exists — its claim was made), or a
      // THROW on transport errors so the query lands in error state.
      // Collapsing burned and unreadable into one null previously let
      // the historical party look actionable on burned positions.
      // #3205: a token is retired, not burned, when its position closes;
      // `readPositionHolder` reads a retired or never-minted token as
      // 'gone', which this sentinel carries.
      const ownerOf = async (
        tokenId: string,
      ): Promise<string | 'burned'> => {
        if (!/^[1-9]\d*$/.test(tokenId)) return 'burned';
        const holder = await readPositionHolder(readClient!, readChain.positionNft, BigInt(tokenId));
        return holder === 'gone' ? 'burned' : holder;
      };
      const [lenderOwner, borrowerOwner] = await Promise.all([
        ownerOf(row.lenderTokenId),
        ownerOf(row.borrowerTokenId),
      ]);
      // Who may act is who MANAGES the holder, the question the contracts
      // ask. A failed read leaves the role unverified, like a failed owner.
      const managerOf = (owner: string) =>
        owner === 'burned'
          ? Promise.resolve(undefined)
          : readAccountManager(readClient!, readChain.diamondAddress, owner);
      const [lenderManager, borrowerManager] = await Promise.all([
        managerOf(lenderOwner),
        managerOf(borrowerOwner),
      ]);
      return { lenderOwner, borrowerOwner, lenderManager, borrowerManager };
    },
  });

  // 'checking' while the owner reads are in flight — actions render
  // only once the role is CONFIRMED, so a transferred position never
  // flashes controls at its previous holder. 'unverified' when the
  // owner reads FAILED: the historical addresses are NOT a safe
  // fallback (full repay is permissionless — a stale "borrower" could
  // spend real tokens closing a position that now belongs to someone
  // else), so a failed read stays non-actionable instead.
  const freshOwners = freshData(nftOwners);
  const lenderRight = positionRight(freshOwners?.lenderOwner, freshOwners?.lenderManager, address);
  const borrowerRight = positionRight(freshOwners?.borrowerOwner, freshOwners?.borrowerManager, address);
  /** Whether this wallet currently holds the LENDER position NFT, and still
   *  manages itself (a wallet whose account was moved is refused on it).
   *
   *  NOT `role === 'lender'` (Codex r13 P2). The resolver below tests
   *  the borrower side first and returns immediately, so a wallet
   *  holding BOTH NFTs — which this file explicitly recognises as
   *  possible — is `borrower` and never reaches the lender branch.
   *  Every lender sale surface was gated on that value, so the whole
   *  feature was invisible to a valid current lender.
   *
   *  Declared BEFORE the queries rather than beside the render gates
   *  (Codex r18 P2). My first fix mounted the chooser and tools from
   *  this predicate while `bannerTerms` and `useLoanSalePending` still
   *  keyed on `role` — so for a dual holder those reads never ran, the
   *  maturity stayed unknown, the sale lock stayed checking, and both
   *  rows sat permanently unavailable with no Advanced switch offered.
   *  A card that renders and can never answer is worse than one that
   *  does not render: the first fix turned an invisible feature into a
   *  visibly broken one.
   *
   *  Still scoped to the LENDER SALE path — `role` also drives claims,
   *  NFT links and a dozen copy branches whose dual-holder behaviour is
   *  pre-existing and belongs to its own change. */
  const isLenderHolder =
    // `isError` DISQUALIFIES the cached owner set, it does not merely
    // rank below it (Codex r24 P2). TanStack retains `nftOwners.data`
    // through a failed refetch, so after the lender NFT moved and the
    // next poll failed, this still named the FORMER holder — and the
    // chooser, the lender-only reads and the Advanced sale forms all
    // stayed mounted for a wallet whose every submission the live
    // ownership preflight can only reject.
    //
    // This is the fourth consumer of the same rule (`loanLive`, the
    // fee entitlement and the sale lock came first), and the one place
    // it decides whether a whole surface exists rather than what one
    // row says. Fail-closed is cheap here: the surfaces reappear on the
    // next successful poll.
    lenderRight === 'own';

  /** #2389 r8 — the borrower-side twin of `isLenderHolder`, for the
   *  take-back-collateral surface: a failed refetch DISQUALIFIES the
   *  cached owner set (TanStack keeps it through the error), so a wallet
   *  that just transferred the borrower position is not shown a
   *  withdrawal it can no longer make. Scoped to that surface for the
   *  same reason `isLenderHolder` is scoped to the sale path. */
  const freshBorrowerOwner = freshOwners?.borrowerOwner;
  const isBorrowerHolder = borrowerRight === 'own';

  /** The side this wallet may act on, its own or that of an account it
   *  manages (`positionRole`); nothing until the reads have answered. */
  const { role, actingFor, replacedBy } = useMemo((): Omit<PositionRole, 'role'> & {
    role: PositionRole['role'] | 'checking' | 'unverified';
  } => {
    if (!loan.data || !address) return VIEWER;
    if (!nftOwners.data) return { ...VIEWER, role: nftOwners.isError ? 'unverified' : 'checking' };
    return positionRole(nftOwners.data, address);
  }, [loan.data, address, nftOwners.data, nftOwners.isError]);
  /** A claim pays the vault of the position's holder. */
  const claimPaysText = actingFor
    ? copy.positions.details.acting.claimPays(actingFor)
    : copy.protection.claimPaysVault;
  /** Said again where the wallet signs for another account. */
  const actingNote = actingFor ? (
    <div className="banner banner-info" role="note" style={{ marginBottom: 12 }}>
      <span className="banner-body" style={{ overflowWrap: 'anywhere' }}>
        {copy.positions.details.acting.signing(actingFor)}
      </span>
    </div>
  ) : null;

  // OBS-2 (#988) — the action gate must not trust a stale indexer row.
  // One cheap live status read reconciles a row that still says
  // "active" after the loan settled/liquidated on-chain; without it, a
  // stalled indexer leaves a live "Repay" button on a terminal loan
  // (doomed write). Enabled only while the ROW looks open — a terminal
  // row only gets more terminal, so nothing to reconcile there. This is
  // deliberately separate from `loanLive` below, which is scoped to
  // advanced-mode strategy cards; the status truth matters in Basic
  // mode too. (Declared BEFORE `risk`/`loanLive` so their enablement
  // can follow the RECONCILED status, not the stale row.)
  // HOISTED so the readiness failure flags can read the SAME
  // expression the query is enabled by (Codex #1858 r4). A flag that
  // restates a query's enablement is a second statement of it, and this
  // PR chain is entirely about what those do.
  const liveStatusEnabled =
    Boolean(readClient) &&
    Boolean(loan.data) &&
    (loan.data?.status === 'active' || loan.data?.status === 'fallback_pending');
  const liveStatus = useQuery({
    queryKey: ['loanLiveStatus', readChain.chainId, loan.data?.loanId],
    enabled: liveStatusEnabled,
    staleTime: 15_000,
    refetchInterval: tipAware('loanLiveStatus', 30_000, Boolean(readChain.wsUrl)),
    // Returns the STATUS plus the interest mode: the same single
    // getLoanDetails call answers both, and the early-repay chooser
    // needs the mode in Basic mode too (the loanLive strategy read is
    // advanced-only by design; asserting the full-term default for a
    // pro-rata loan misprices the close-early options — Codex #1500
    // r2). No extra RPC — the read already fetched the whole struct.
    queryFn: async () => {
      const live = await readLoanLive(
        readClient!,
        readChain.diamondAddress,
        loan.data!.loanId,
      );
      return {
        status: live.status,
        useFullTermInterest: live.useFullTermInterest,
        // #1503 PR-H (Codex r1 P2) — the LENDER chooser needs the
        // cadence in Basic mode for exactly the reason the line above
        // needs the interest mode: `loanLive` is advanced-only, so
        // sourcing from it left every Basic-mode lender permanently on
        // "still reading this loan's interest schedule" and never told
        // whether they are paid during the term or only at the end —
        // the card's central disclosure, silently dead in the mode it
        // was built to serve. Same call, same struct, no extra RPC.
        periodicInterestCadence: live.periodicInterestCadence,
        // Third field lifted out of the SAME struct, for the third time
        // and the same reason (Codex r24 P2). `readLoanLive` returns
        // `sellerClaimOnSale === undefined` when the optional interest-
        // ledger call fails softly — on a Diamond without it, say
        // — and neither sale tool can quote a price without it.
        //
        // The advanced-only `loanLive` already carried that verdict
        // into the readiness chain. Basic mode read the identical
        // struct and threw the field away, so a Basic-mode lender was
        // shown both rows as available AND offered the Advanced switch,
        // and only after taking it did the rows turn to "failed". The
        // switch was an invitation to discover a dead end.
        sellerWindowReadable: live.sellerClaimOnSale !== undefined,
        // #2461 r1 (P2) — the two amounts a terminal transition moves,
        // from the same struct: when this read reconciles the status ahead
        // of the indexed row, the row's principal and collateral are just
        // as stale, and pairing them with the live status would state the
        // pre-match collateral as still locked.
        principal: live.principal,
        collateralAmount: live.collateralAmount,
        // The collateral that amount is of: the two are only shown together.
        collateralAsset: live.collateralAsset as string,
        collateralAssetType: live.collateralAssetType,
      };
    },
  });

  // #2470 / #2477 r2 — the ONE usable view of that read. A stopped query's
  // cached snapshot, data kept across a failed refetch, a read waiting on its
  // retry and a paused (offline) read are all `undefined` here, and every
  // status-bearing use below reads THIS rather than `liveStatus.data`. Only
  // the loan's fixed terms (interest mode, cadence, the seller-window
  // readability) still read the raw query: they do not change with status.
  const liveRead = usableLiveData({
    enabled: liveStatusEnabled,
    isError: liveStatus.isError,
    isPaused: liveStatus.isPaused,
    failureCount: liveStatus.failureCount,
    data: liveStatus.data,
  });

  // Effectively OPEN for the live-read enablements: a stale
  // `fallback_pending` row whose live status already CURED back to
  // Active must light up the same live reads an `active` row gets —
  // otherwise the health/strategy cards sit on "Checking…" and the
  // close/refinance/exit actions stay hidden until the indexer
  // catches up (#982 round-5).
  const effectivelyActive =
    loan.data?.status === 'active' ||
    (loan.data?.status === 'fallback_pending' &&
      liveRead?.status === LoanStatus.Active);

  // HF/LTV apply only to active, priced (ERC-20) loans; the hook maps
  // the illiquid-leg revert to `priced: false`.
  //
  // #2531 — the page also asks for the liquidation price, which needs the
  // collateral's decimals to value one whole unit. So the read waits for the
  // collateral's details to settle (an NFT collateral has none to wait for):
  // starting without them and re-keying when they land would blank the
  // health row in between. A details read that FAILED goes ahead without
  // the price, and the row says the token could not be read.
  const riskCollateral =
    !collateralIsNft && collateralMeta.data
      ? {
          asset: collateralMeta.data.address as `0x${string}`,
          decimals: collateralMeta.data.decimals,
        }
      : undefined;
  const risk = useLoanRisk(
    loan.data?.loanId,
    Boolean(
      loan.data &&
        effectivelyActive &&
        !loanIsRental &&
        (collateralIsNft || collateralMeta.data || collateralMeta.isError),
    ),
    { collateral: riskCollateral },
  );

  // UX3-009 — the live ceiling for taking collateral back. Only the
  // current borrower-position holder may withdraw, only from an open
  // loan, and only fungible collateral has an amount to take.
  // #2389 r1 — the live status, when it has answered, outranks the
  // indexed row for the take-back-collateral surface.
  const liveSaysNotActive =
    liveRead !== undefined && liveRead.status !== LoanStatus.Active;
  const maxWithdrawable = useMaxWithdrawable({
    loanId: loan.data ? String(loan.data.loanId) : undefined,
    collateralAsset: loan.data?.collateralAsset,
    holder: address,
    enabled:
      isBorrowerHolder &&
      effectivelyActive &&
      !liveSaysNotActive &&
      !loanIsRental &&
      !collateralIsNft &&
      // A basket has no single collateral amount to take back.
      loan.data !== null &&
      loan.data !== undefined &&
      !singleColumnsEmpty(loan.data),
  });
  const maxWithdrawState = classifyMaxWithdrawable({
    data: maxWithdrawable.data,
    isError: maxWithdrawable.isError,
    // A failed refetch disqualifies a cached Active (#2389 r8): TanStack
    // keeps the old data through the error, and the loan may have closed.
    liveActive: liveRead?.status === LoanStatus.Active,
  });
  // #2389 r7 — the take-back review is ACCOUNT-scoped as well as
  // chain-scoped: a review opened under one wallet must not reappear,
  // one click from sending, after switching to another account (say the
  // new holder of the borrower position). Render-phase adjustment, like
  // the chain reset, so no frame commits carrying the old review.
  const [withdrawAccount, setWithdrawAccount] = useState(address);
  if (withdrawAccount !== address) {
    setWithdrawAccount(address);
    setWithdrawInput('');
    setConfirmingSurface((sfc) => (sfc === 'withdraw-collateral' ? null : sfc));
  }
  // #2389 r3 — parsed EXACTLY: a rounded parse would let the receipt
  // state one amount while the contract moves another.
  const withdrawParsed = useMemo(
    () =>
      collateralMeta.data
        ? parseExactUnits(withdrawInput, collateralMeta.data.decimals)
        : ('invalid' as const),
    [withdrawInput, collateralMeta.data],
  );
  const withdrawInputWei =
    typeof withdrawParsed === 'bigint' && withdrawParsed > 0n ? withdrawParsed : null;
  const withdrawProblem = withdrawAmountProblem({
    parsed: withdrawParsed,
    state: maxWithdrawState,
  });

  // Sanctions: addCollateral and both claim paths screen msg.sender on
  // chain — gate them BEFORE the approval/click so a flagged wallet
  // never pays gas for a doomed tx. Repay/close stays open (Tier-2
  // wind-down is deliberately unscreened).
  const sanctions = useRecipientBarCheck();
  const sanctionsClear = sanctions.ready && !sanctions.barred;

  // Page-owned pending-refinance state — deliberately independent of
  // the strategy cards' mount gates. A live request interlocks the
  // repay-family surfaces (a changed principal or a settled loan
  // strands the frozen-amount request) and keeps its own card below.
  const refi = useRefinancePending(
    loanId,
    loanIsRental || !loan.data
      ? undefined
      : (loan.data.lendingAsset as `0x${string}`),
    // #2391 — the CURRENT borrower-position holder, whose own open offers
    // are searched on chain. A rental has no refinance path ('burned' =
    // nothing to search). The hook also scans the CONNECTED wallet when it
    // is not the holder (#2406 r3), so a request's creator finds it for
    // cleanup after a transfer or once the loan has settled.
    loanIsRental ? 'burned' : freshBorrowerOwner,
    loan.data?.offerId,
  );
  /** #2391 / #2406 r3 — the ONE derivation every refinance-touching
   *  surface reads (`refinanceInterlock`): whether an acceptable request
   *  blocks (an expired one, one past grace, or one whose creator no longer
   *  holds the position cannot be filled, so does not; one still verifying
   *  does — the conservative side), and whether the page knows ('settled')
   *  or must hold back and say why ('checking' / 'unchecked' / 'capped'). */
  const refiLock = refinanceInterlock({
    offerId: refi.offerId,
    fromOwnScan: refi.fromOwnScan,
    state: refi.state,
    holder: loanIsRental ? 'burned' : freshBorrowerOwner,
    holderScan: refi.holderScan,
    holderReadFailed: nftOwners.isError,
  });
  const refinanceBlocking = refiLock.blocking;
  const refiCheck: RefinanceCheck = refiLock.check;
  // #2406 r4/r5 — what the full-repayment review shows about a refinance
  // request: the page's own verdict, plus whatever the last confirm-time
  // live check found for THIS chain, account and loan.
  const repayLatchKey = `${readChain.chainId}:${address?.toLowerCase() ?? ''}:${loanId}`;
  const repayRefiNotice: RepayNotice =
    repayRefiLatch?.key === repayLatchKey ? repayRefiLatch.notice : null;
  const repayShown: RepayNotice =
    refinanceBlocking || repayRefiNotice === 'pending'
      ? 'pending'
      : refiCheck !== 'settled' || repayRefiNotice === 'unchecked'
        ? 'unchecked'
        : null;

  // Lender-side sibling: a live Option-2 sale listing. Existence is
  // the CHAIN's say-so (positionRoute on the lender NFT), so a listing
  // made on another device still shows and interlocks here.
  const sale = useLoanSalePending(
    loanId,
    // A rental is never listed for sale, so it gets no token id and the
    // read never runs, even on a device marker.
    loanIsRental ? undefined : loan.data?.lenderTokenId,
    // Lender-side viewers only (the hook also self-enables on a
    // device marker) — borrowers/spectators must not pay the polling
    // cost for a card that is not theirs.
    // `isLenderHolder`, not `role` — a dual-position holder must get
    // this read or the sale-lock verdict never resolves (Codex r18 P2).
    !loanIsRental && Boolean(loan.data) && isLenderHolder,
  );
  // #1841 — the contract's own verdict on both sale routes for this
  // wallet, which is all the lender chooser's availability reads. Enabled
  // wherever the chooser can mount: the INDEXED row open (the chooser's
  // reconciled gate only ever narrows it), not a rental, and this wallet
  // holding the lender position. Not narrowed to a live Active status: a
  // FallbackPending loan keeps the chooser, and a verdict that never ran
  // would hold it at "checking" forever, where the read itself answers
  // `LoanNotActive`.
  const saleVerdict = useSaleExitVerdict(
    loanId,
    address,
    Number.isFinite(loanId) &&
      !loanIsRental &&
      isLenderHolder &&
      (loan.data?.status === 'active' || loan.data?.status === 'fallback_pending'),
  );
  /** A listing that SUPPRESSES another surface must be verified.
   *
   *  One principle, because the three consumers of `listed` differ in
   *  which direction an error hurts (Codex r15 P2):
   *
   *    - This one HIDES the instant-exit tool. A retained `listed:
   *      true` from a failed refetch therefore removes a working exit
   *      from a lender whose position another device already unlocked,
   *      so it must be health-checked — and is, here.
   *    - The chooser's rows are blocked the same way, and already
   *      fall back to `'checking'`.
   *    - The pending card BELOW only ever adds a surface, and the
   *      surface it adds is the cancel button. Hiding it on a failed
   *      poll would strip the lender's only way to unwind a listing
   *      that may well still be live — and the borrower stays frozen
   *      meanwhile. It stays mounted deliberately.
   *
   *  So: a stale listing may still SHOW something, never SUPPRESS
   *  something. Deriving all three from one boolean would have to pick
   *  one of those, and either choice is wrong for the other case. */
  const salePending = sale.state?.listed === true && !sale.isError;

  // Borrower-side view of the SAME lender-sale listing (#1503 PR-A
  // follow-up): the teardown probe classifies whether a listing holds
  // this loan's preclose/collateral-withdrawal options ('live'), can
  // be freed right now ('clearable'), or isn't there ('none').
  // Borrower viewers only — the lender has their own pending card.
  // Gated to OPEN loans (Codex #1511 r1 P2): on a terminal loan the
  // teardown also succeeds (the seller-hygiene branch), but there are
  // no borrower options left to free and no cooldown is stamped —
  // that cleanup is the SELLER's story (#1506), not this card's.
  // Contract-mirroring sale-eligibility (Codex #1511 r7):
  // createLoanSaleOffer requires ERC-20 principal AND ERC-20
  // collateral (SaleOfferCollateralMustBeERC20) — a loan outside that
  // shape can never carry a listing, so it must not pay the probes or
  // ever fail closed on them.
  const saleEligible = !loanIsRental && !collateralIsNft;
  const saleHold = useSaleListingHold(
    loanId,
    loan.data?.lenderTokenId ?? '',
    // `effectivelyActive`, not the raw indexed status (Codex #1511 r2):
    // a cured fallback_pending row gets its borrower actions back from
    // the live reconciliation before the indexer catches up — the hold
    // notice and cleanup must come back with them. An UNCURED
    // fallback_pending loan stays probed too (Codex #1511 r11): its
    // full-repay CURE surface still renders, and an accepted sale must
    // pause that cure with the explanation up front rather than let
    // the live pre-write gate block it as a surprise.
    // Round 29 P1 — LENDER HOLDERS TOO, and the forced-close
    // interlock is why. `saleCompletionPending` is derived from this
    // probe, and round 28 used it to stop a forced close from
    // terminalizing a loan whose accepted sale still needs its manual
    // `completeLoanSale`. But this read was borrower-only, so on the
    // lender's own page `saleHold.data` was permanently `undefined`
    // and that interlock could never fire — a guard that looked right
    // at its use site and was inert at its source, on exactly the
    // surface it was written to protect.
    //
    // The lender-side `useLoanSalePending` is not a substitute: its
    // `listed` keys on the sale LOCK, which is held for the whole
    // lifecycle, so it cannot tell an accepted sale from a live
    // listing — and blocking a close-out on a live listing nobody has
    // taken would withhold an action that is genuinely due. This probe
    // classifies the two apart, which is precisely what the interlock
    // needs.
    Boolean(loan.data) &&
      saleEligible &&
      (role === 'borrower' || isLenderHolder) &&
      (effectivelyActive || loan.data?.status === 'fallback_pending'),
  );
  // Durable success flag — keeps the card (and its confirmation)
  // mounted after the post-teardown refetch flips the probe to
  // 'none' (Codex #1511 r1 P2). (`saleListingHeld` itself is derived
  // below, after the reconciled `row` exists.)
  const [saleHoldCleared, setSaleHoldCleared] = useState(false);
  // …and un-latched the moment a NEW listing appears (Codex #1511 r2):
  // a lender relist after the cooldown must show the fresh hold, not
  // a stale "freed" confirmation. Reset ONLY on 'live' — a relist
  // always starts live (bounded ≥ 1 h; the registered rails observe it
  // well inside that), whereas 'clearable' also occurs in the moment
  // between our own teardown and its refetch, where resetting would
  // unmount the confirmation it exists to preserve.
  const [saleHoldDrained, setSaleHoldDrained] = useState(false);
  // Render-phase ADJUSTMENT, not an effect (#1520; Codex #1683 r1). The latch
  // is history-dependent — `saleHoldDrained` records that a 'none' probe has
  // been observed SINCE the latch was set, which no function of the current
  // `saleHold.data` can reconstruct — but needing the STATE never justified
  // writing it from an effect. The same transitions run here, with the 'none'
  // branch guarded by `!saleHoldDrained` so it settles instead of looping, and
  // React re-renders before painting rather than committing a frame that still
  // shows the superseded confirmation.
  if (saleHoldCleared) {
    // 'none' marks the old lifecycle fully drained (our teardown's
    // refetch landed). After that, ANY later listing state — 'live',
    // or 'clearable' when a suspended tab slept through the whole
    // live phase (Codex #1511 r6) — is a NEW lifecycle and unlatches
    // the confirmation. Before the drain, 'clearable' is still our
    // own pre-refetch teardown state and must NOT reset.
    if (saleHold.data === 'none') {
      if (!saleHoldDrained) setSaleHoldDrained(true);
    } else if (
      saleHold.data === 'live' ||
      // 'accepted' resets regardless of the drain marker (Codex #1511
      // r10): our own teardown can never produce it, so it always
      // signals a NEW lifecycle — and its warning must outrank the
      // old confirmation.
      saleHold.data === 'accepted' ||
      (saleHold.data === 'clearable' && saleHoldDrained)
    ) {
      setSaleHoldCleared(false);
      setSaleHoldDrained(false);
    }
  } else if (saleHoldDrained) {
    setSaleHoldDrained(false);
  }
  // A chain switch keeps this component mounted (its key is the loan
  // id), so the latch must not carry one chain's success onto another
  // chain's loan N (Codex #1511 r7). The ref lets in-flight async
  // continuations (the onCleared verification below) detect that the
  // chain moved under them and discard their result instead of
  // re-latching the freshly reset state (Codex #1511 r11).
  const saleHoldChainRef = useRef(readChain.chainId);
  // The resets run as a render-phase ADJUSTMENT so no frame is committed
  // carrying the previous chain's confirmation (#1520; Codex #1683 r1).
  const [saleHoldChain, setSaleHoldChain] = useState(readChain.chainId);
  if (saleHoldChain !== readChain.chainId) {
    setSaleHoldChain(readChain.chainId);
    setSaleHoldCleared(false);
    setSaleHoldDrained(false);
    // The open REVIEW is chain-scoped too. Leaving the slot set would
    // let the card remount on the destination chain with its
    // confirmation already open — one click from sending a cleanup the
    // borrower never opened a review for, against a different chain's
    // listing. Only this surface's slot is cleared; other flows own
    // their own reset.
    // Round 28 P1 — the forced-close receipt is chain-scoped for the
    // same reason, and worse in consequence: `triggerDefault` is
    // permissionless, so a receipt carried across a chain switch onto
    // an equally `ready-in-kind` loan N is one click from closing out
    // a position the lender never opened a review for. Listed
    // explicitly rather than clearing the slot unconditionally —
    // other surfaces own their own reset, and this block has no
    // standing to discard theirs.
    // #2389 r3 P1 — the take-back-collateral review is chain-scoped for
    // the same reason: carried across a switch onto the same loan id on
    // another chain, it is one click from withdrawing collateral there.
    // Its typed amount goes with it — the destination token can have
    // different decimals.
    setConfirmingSurface((sfc) =>
      sfc === 'sale-teardown' || sfc === 'forced-close' || sfc === 'withdraw-collateral'
        ? null
        : sfc,
    );
    setWithdrawInput('');
  }
  // The ref advances in a LAYOUT effect, not a passive one (Codex #1683 r1).
  // I had argued the guard and the state it protects must move together, so
  // both had to stay post-commit; a layout effect dissolves that trade. It
  // runs synchronously during the commit, before an outstanding continuation
  // can resume, so the guard is never stale while the reset above is already
  // applied — and a continuation resolving BEFORE the commit restarts the
  // chain-change render, which reapplies the reset. Neither ordering leaves
  // the wrong-chain relatch window open.
  useLayoutEffect(() => {
    saleHoldChainRef.current = readChain.chainId;
  }, [readChain.chainId]);

  // The LIVE re-check every settlement write runs immediately before
  // sending (Codex #1511 r5 P1): the cached state can be a tip
  // interval old, and an acceptance landing inside that window must
  // not slip through. Fail closed on RPC failure.
  //
  // Declared HERE, in the hooks region, and NOT down with the derived
  // flags it reads alongside: everything below the loading/not-found
  // early returns is conditional, so a hook there is skipped on the
  // loading render and called on the next one — "Rendered more hooks
  // than during the previous render", on every page load. It needs
  // nothing from the reconciled row, so it belongs up here.
  const assertSaleSettlementSafe = useCallback(async (
    /** Judge the sale at this block rather than the latest, so a caller
     *  can pair the verdict with its own reads from the same block. */
    atBlock?: bigint,
  ): Promise<string | null> => {
    // A loan that can never be listed (non-ERC-20 principal or
    // collateral) has nothing to probe (Codex #1511 r7).
    if (!saleEligible) return null;
    if (!publicClient || !walletChain || !loan.data) {
      return copy.saleHold.checkFailed;
    }
    // One rule with the batch on Positions (#126).
    return saleSettlementRefusal(
      publicClient,
      walletChain.diamondAddress,
      loan.data,
      address ?? undefined,
      atBlock,
    );
  }, [saleEligible, publicClient, walletChain, loan.data, address]);

  /** #2391 / #2406 r1 — the live refinance check every BORROWER action
   *  that changes or settles the loan runs immediately before sending
   *  (partial repayment, preclose, obligation handover, offset): a request
   *  posted on another device since the last poll is found on chain. A
   *  search that cannot answer blocks too. Deliberately NOT part of the
   *  sale gate above, which lender-side forced close also uses: a borrower
   *  must not be able to block a forced close by posting a request.
   *  What no client check can close is a request posted between this read
   *  and the transaction mining; that remaining race is stated in the
   *  functional spec rather than implied away. */
  const assertNoRefinanceRequestLive = useCallback(async (
    /** What to say when an open request is found — settling the loan and
     *  posting a second request strand it in different ways. */
    blockedMsg: string = copy.refinance.liveBlocksSettlement,
  ): Promise<string | null> => {
    if (loanIsRental) return null;
    if (!publicClient || !walletChain || !loan.data || !address) {
      return copy.refinance.uncheckedBlocks;
    }
    // One rule with the batch on Positions (#126).
    return refinanceRefusal(
      { publicClient, diamond: walletChain.diamondAddress, holder: address },
      loan.data,
      blockedMsg,
    );
  }, [loanIsRental, publicClient, walletChain, loan.data, address]);
  const assertBorrowerSettlementSafe = useCallback(
    async (): Promise<string | null> =>
      (await assertSaleSettlementSafe()) ?? (await assertNoRefinanceRequestLive()),
    [assertSaleSettlementSafe, assertNoRefinanceRequestLive],
  );
  /** #2406 r2 — posting a refinance request: the contract allows several
   *  tagged offers, and accepting one leaves the others unfillable, so a
   *  request already open (from any device) blocks a second. */
  const assertRefinancePostSafe = useCallback(
    async (): Promise<string | null> => {
      const sale = await assertSaleSettlementSafe();
      if (sale) return sale;
      if (loanIsRental) return null;
      if (!publicClient || !walletChain || !loan.data || !address) {
        return copy.refinance.uncheckedBlocks;
      }
      // #2424 r7 — posting uses its own verdict: an uncancelled expired
      // request blocks a new one too, because the protocol refuses the post
      // until it is cancelled. One rule, shared with the batch (#126).
      return refinancePostRefusal(
        { publicClient, diamond: walletChain.diamondAddress, holder: address },
        loan.data,
      );
    },
    [assertSaleSettlementSafe, loanIsRental, publicClient, walletChain, loan.data, address],
  );

  // Live-offset state (preclose Option 3) — chain-authoritative
  // (PrecloseOffset lock on the borrower NFT), page-owned like the
  // refinance marker: a live offset interlocks the repay-family
  // surfaces (a settlement through any other path strands the linked
  // offer) and keeps its own standing card below.
  const offsetPend = useOffsetPending(
    loanId,
    loan.data?.borrowerTokenId,
    loanIsRental || !loan.data
      ? undefined
      : (loan.data.lendingAsset as `0x${string}`),
    // Enabled for the borrower-side holder REGARDLESS of the indexed
    // loan status (Codex #1500 r4 P1). A funded offset offer stays
    // locked and cancellable after the loan settles some other way,
    // and the terminal-row case is exactly when the cancel-to-unwind
    // card matters most — gating on an open row hid it (and never
    // recorded `loanActive` at all) right after a full repay, leaving
    // the escrow stranded with no surface to release it.
    Boolean(loan.data) && !loanIsRental && role === 'borrower',
  );
  // The listing ended off-page (a buyer accepted, or it was cancelled
  // elsewhere) — surface the outcome once via the page banner.
  // Consumed as a render-phase adjustment (#1520; Codex #1683 r1). I had
  // claimed this would mutate an external store during render — wrong:
  // `endedNotice` is `useState` inside a hook called by this component, so it
  // is the same fiber. Clearing it makes the condition false on the immediate
  // re-render while `doneMessage` keeps the banner up, and the hook has
  // already cleared its marker before the notice is observed, so an ordinary
  // refetch cannot recreate it.
  if (sale.endedNotice) {
    setDoneMessage(copy.loanSale.ended);
    sale.clearEndedNotice();
  }

  // Live loan snapshot — interest MODE and the re-stampable accrual
  // clock live only on-chain (the indexer row lacks them). The quoted
  // preclose figure is the contract's OWN settlement math
  // (`calculateRepaymentAmount` routes through the same
  // settlementInterestNet as `computePreclose`: full-term floor,
  // interest already settled by partials, chain time) — never a
  // hand-derived formula that can drift from what is pulled.
  // `chainNow` rides along so time gates never trust the local clock.
  // Only the advanced strategy cards consume this (borrower:
  // close-early/refinance; lender: early exit) — don't burn three
  // RPC reads a minute for viewers or basic mode. Hoisted for the same
  // reason as `liveStatusEnabled` above.
  const loanLiveEnabled =
    Boolean(readClient) &&
    Boolean(loan.data) &&
    effectivelyActive &&
    !loanIsRental &&
    isAdvanced &&
    (role === 'borrower' || role === 'lender');
  const loanLive = useQuery({
    queryKey: ['loanLive', readChain.chainId, loan.data?.loanId],
    enabled: loanLiveEnabled,
    staleTime: 30_000,
    refetchInterval: tipAware('loanLive', 60_000, Boolean(readChain.wsUrl)),
    queryFn: async () => {
      const [live, calcDue, latestBlock] = await Promise.all([
        readLoanLive(readClient!, readChain.diamondAddress, loan.data!.loanId),
        readRepaymentDueLive(
          readClient!,
          readChain.diamondAddress,
          loan.data!.loanId,
        ),
        readClient!.getBlock({ blockTag: 'latest' }),
      ]);
      return { live, calcDue, chainNow: latestBlock.timestamp };
    },
  });

  /** Did the advanced-only strategy read answer during the CURRENT
   *  enabled period?
   *
   *  Round 7 excluded that read from the reversible status question
   *  outright, because enablement here is a user-controlled toggle and
   *  a re-enabled query re-admits its pre-toggle cache. That is right
   *  about the cache and wrong about a reading taken since (Codex
   *  #1858 r11): when both always-on reads have FAILED and the
   *  strategy read has genuinely answered FallbackPending in this
   *  Advanced session, excluding it leaves the page reporting Active
   *  from an indexed row and offering sale forms whose submissions
   *  revert.
   *
   *  So the test is not enablement and not staleness — it is whether
   *  the query has produced a NEW answer since it was switched on. The
   *  baseline is the query's own `dataUpdatedAt` at the moment of the
   *  flip, so the comparison needs no wall clock and cannot be skewed
   *  by one: a re-admitted pre-toggle cache carries the baseline's own
   *  stamp and fails the `>`, while any fetch landing afterwards
   *  advances past it.
   *
   *  Adjusted DURING RENDER rather than in an effect — the pattern
   *  React documents for state derived from a changing input. The
   *  effect form was two bugs at once: `setState` in an effect commits
   *  a throwaway render (which is what the lint rule objects to), and
   *  the `useRef` form before it schedules no re-render at all, so the
   *  "corrects on the next frame" it promised actually waited on the
   *  next 60-second poll. Adjusting here, React re-runs the body
   *  before committing, so the flip render is already correct.
   *
   *  It lives beside the query rather than beside its consumer because
   *  the consumer sits after this component's `!loan.data` early
   *  return, where no hook may be called. */
  const [loanLiveEnablement, setLoanLiveEnablement] = useState(() => ({
    enabled: loanLiveEnabled,
    baselineUpdatedAt: loanLive.dataUpdatedAt,
  }));
  if (loanLiveEnablement.enabled !== loanLiveEnabled) {
    setLoanLiveEnablement({
      enabled: loanLiveEnabled,
      baselineUpdatedAt: loanLive.dataUpdatedAt,
    });
  }
  const loanLiveAnsweredWhileEnabled =
    loanLiveEnabled &&
    loanLiveEnablement.enabled &&
    loanLive.dataUpdatedAt > loanLiveEnablement.baselineUpdatedAt;

  // Balance gates: approve() succeeds regardless of balance, so check
  // the wallet actually holds the typed amount before any approval.
  const collateralBalance = useTokenBalance(
    loanIsRental || collateralIsNft ? undefined : loan.data?.collateralAsset,
  );
  const principalBalance = useTokenBalance(
    loanIsRental ? undefined : loan.data?.lendingAsset,
  );
  // #2390 — parsed EXACTLY: more decimals than the token has is refused
  // (AmountPrecisionHint names it), never rounded into another amount.
  const collateralInputWei = useMemo(() => {
    if (!collateralMeta.data || !isPositiveDecimal(collateralInput)) return null;
    const wei = exactUnitsOrNull(collateralInput, collateralMeta.data.decimals);
    // The contract rejects zero amounts.
    return wei !== null && wei > 0n ? wei : null;
  }, [collateralInput, collateralMeta.data]);
  const partialInputWei = useMemo(() => {
    if (!principalMeta.data || !isPositiveDecimal(partialInput)) return null;
    const wei = exactUnitsOrNull(partialInput, principalMeta.data.decimals);
    return wei !== null && wei > 0n ? wei : null;
  }, [partialInput, principalMeta.data]);
  // Minute tick so a countdown left on screen stays honest.
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const t = setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 60_000);
    return () => clearInterval(t);
  }, []);
  // UX-004 (Codex #1166 r1) — term fields for any TIME GATE must come
  // from the chain, not the indexer row: a keeper extend/transfer
  // re-stamps startTime/durationDays on-chain while the row lags, and
  // a stale row would tell a borrower grace expired while repayment is
  // still valid. `loanLive` above is advanced-mode-only by design (RPC
  // diet), so this is a separate single read enabled exactly when the
  // ROW looks past due — the only state that renders the banner.
  // The candidate gate fires an HOUR before the local-clock due
  // boundary (Codex #1166 r3): the local clock only decides when to
  // START the chain-time read — chain time then decides whether the
  // banner shows. A device clock slow by less than the margin can no
  // longer delay the warning; skews beyond an hour break TLS long
  // before they break us.
  const rowPastDueCandidate = Boolean(
    loan.data &&
      (loan.data.status === 'active' || loan.data.status === 'fallback_pending') &&
      loan.data.assetType === AssetType.ERC20 &&
      // The ORIGINAL due date, deliberately: a pause only ever moves the
      // deadline LATER (#668 / #935), so this can start the chain read
      // early but never late, and the chain decides what shows.
      loan.data.startTime + loan.data.durationDays * 86400 < nowSec + 3600,
  );
  // #1503 PR-H (Codex r2 P2) — a LENDER viewing an active position needs
  // the live terms whether or not the INDEXED row looks close to due,
  // because that row can be wrong in the one direction that matters
  // here. `PrecloseFacet.transferObligationViaOffer` permits a SHORTER
  // replacement maturity and rewrites `durationDays`/`startTime`
  // (PrecloseFacet.sol:753-755, 1164-1166); until the indexer catches
  // up, `rowPastDueCandidate` is computed from the older, later term
  // and stays false. The exit chooser would then read "not past due"
  // from a read that never ran, and advertise two sales the contracts
  // refuse on a position that has actually matured.
  //
  // Scoped to lender viewers of open ERC-20 positions rather than made
  // unconditional: that is exactly the population the chooser serves,
  // and it keeps the extra poll off every other viewer of every other
  // position.
  //
  // KNOWN SIDE EFFECT, stated rather than left to be discovered: every
  // other consumer of `bannerTerms` now has data for these viewers
  // where it previously had none, so for a LENDER (only — borrowers are
  // excluded by the role clause) `termsEndSec`
  // switches from the indexer row to LIVE terms, `bannerNowSec` switches
  // from the raw device clock to the chain-anchored one, and
  // `liveSaysFallbackPending` / `showGraceBanner` become computable
  // instead of constant. Each of those moves in the same direction as
  // this fix — chain truth over indexed truth — so the grace banner
  // gets MORE accurate for lenders, not differently wrong. Flagged
  // because it is a behaviour change on a surface this PR does not
  // otherwise touch.
  const lenderNeedsLiveTerms = Boolean(
    loan.data &&
      // Same reason as the sale-lock read above (Codex r18 P2).
      isLenderHolder &&
      !loanIsRental &&
      (loan.data.status === 'active' ||
        loan.data.status === 'fallback_pending') &&
      loan.data.assetType === AssetType.ERC20,
  );
  // Hoisted for the same reason as `liveStatusEnabled` above.
  const bannerTermsEnabled =
    Boolean(readClient) && (rowPastDueCandidate || lenderNeedsLiveTerms);
  const bannerTerms = useQuery({
    queryKey: ['graceBannerTerms', readChain.chainId, loan.data?.loanId],
    enabled: bannerTermsEnabled,
    staleTime: 30_000,
    refetchInterval: tipAware('graceBannerTerms', 60_000, Boolean(readChain.wsUrl)),
    // chainNow rides along (Codex #1166 r2): the contracts gate on
    // block.timestamp, so the banner must not trust a skewed device
    // clock. fetchedAtLocal lets the countdown advance between
    // refetches without re-introducing the skew.
    queryFn: async () => {
      const [live, latestBlock] = await Promise.all([
        readLoanLive(readClient!, readChain.diamondAddress, loan.data!.loanId),
        readClient!.getBlock({ blockTag: 'latest' }),
      ]);
      return {
        live,
        chainNow: Number(latestBlock.timestamp),
        fetchedAtLocal: Math.floor(Date.now() / 1000),
      };
    },
  });
  /** `bannerTerms`' snapshot, and only while the query is ENABLED (#2808,
   *  Codex #2830 r1). TanStack keeps a disabled query's data, and this one
   *  is disabled exactly when the terms move out from under it: a keeper
   *  extension makes the indexed row no longer past due, which turns
   *  `rowPastDueCandidate` off. Reading that cache would keep the page on
   *  the old term (its due date, grace countdown and sale cutoff) while
   *  the indexer already serves the new one. Same rule as the
   *  disabled-cache note on `loanLive` (Codex #1858 r5), held here once so
   *  no reader of these terms can skip it; each reader keeps its own
   *  `isError` handling. */
  const bannerTermsData = bannerTermsEnabled ? bannerTerms.data : undefined;
  // UX-004 — the grace window, read for DISPLAY (previously read only
  // inside submit handlers, so a past-due borrower could never see how
  // long they had). Rentals resolve their window elsewhere. It is the
  // window of the schedule THIS loan opened with, walked by the LIVE
  // duration whenever ANY live read has it (a keeper extend can land the
  // loan on another row): loanLive is the advanced-mode strategy read and
  // refreshes fastest, bannerTerms is the any-mode past-due read; the
  // indexer row is the last resort (Codex #1256 r3 — the #1235 gates
  // combine live term fields with this window, so a row's stale term could
  // mis-gate them).
  const graceTerms = loanLive.data?.live ?? bannerTermsData?.live;
  const grace = useGraceSeconds(
    loan.data && loan.data.assetType === AssetType.ERC20
      ? {
          loanId: loan.data.loanId,
          durationDays: graceTerms ? Number(graceTerms.durationDays) : loan.data.durationDays,
          graceSchedule: graceTerms?.graceSchedule,
        }
      : undefined,
  );

  // #3640 — whether repayment is still taken after the grace period, and the
  // last sale of a loan whose price source ended. Any viewer of an active
  // ERC-20 loan sees it: anyone may start that sale or buy at it.
  const lastSale = useLastSale(
    loan.data?.loanId ?? 0,
    loan.data?.assetType === AssetType.ERC20 && loan.data.status === 'active' && !closedThisSession,
  );

  const collateralOverBalance =
    collateralInputWei !== null &&
    collateralBalance.data !== undefined &&
    collateralInputWei > collateralBalance.data;
  const partialOverBalance =
    partialInputWei !== null &&
    principalBalance.data !== undefined &&
    partialInputWei > principalBalance.data;

  /** Reads behind the lender's forced close-out card.
   *
   *  Mounted HERE, above the early returns below, because it is a hook
   *  — the decision it feeds is resolved much further down, next to
   *  `resolvedLoanStatus`, where the authoritative status is known.
   *  Splitting them that way is what keeps the hook order stable; the
   *  pure `decideForcedClose` can live anywhere, the queries cannot.
   *
   *  `enabled` is therefore the CHEAP gate rather than the real one:
   *  the indexed status keeps these reads off borrower views and off
   *  settled loans, and `decideForcedClose` still makes the binding
   *  judgement from the reconciled status later. A loan the indexer
   *  believes is active but the chain has since closed simply resolves
   *  to `not-applicable` there and renders nothing. */
  /** UX3-004 — the exact payout of this loan's claim, stated beside the
   *  claim button and in its receipt the same way the Claims page states
   *  it. A LOAN-SCOPED read, one per side because a wallet can hold both
   *  position NFTs (#2373 r1: this page used to start the wallet-wide
   *  claim scan to learn about one loan). Above the early returns: these
   *  are hooks (#1511). */
  // #2373 r4 (P1) — the claim reads carry the RECONCILED status, the same
  // one the page's badge and action gate use below, so a payout is never
  // composed from an indexed status the chain has already moved past (a
  // repaid loan read as "recovered from the default").
  // #2470 — ONE live status for every reconciliation on this page (the
  // claim reads here, the badge and action gate below), from `liveRead`.
  const liveStatusForReconcile = liveRead === undefined ? undefined : Number(liveRead.status);
  const claimLoan = loan.data
    ? {
        ...loan.data,
        status: reconcileIndexedStatus(loan.data.status, liveStatusForReconcile),
      }
    : undefined;
  const lenderClaim = useLoanClaim(claimLoan, 'lender');
  const borrowerClaim = useLoanClaim(claimLoan, 'borrower');
  const lenderClaimText = useClaimPayoutText(lenderClaim.data ?? undefined);
  const borrowerClaimText = useClaimPayoutText(borrowerClaim.data ?? undefined);

  const chainCollateral = useChainCollateral(loan.data);
  const basketLegsText = useBasketLegsText(
    loan.data ? loanCollateralShape(loan.data, chainCollateral) : { kind: 'unread' },
  );
  /** What this session's lender claim did with a basket's shares. */
  const [slicesDone, setSlicesDone] = useState<SlicesDone | null>(null);

  const forcedCloseReads = useForcedCloseReads({
    loanId: Number.isFinite(loanId) ? loanId : undefined,
    // The pair's price reads are ERC-20 questions on both legs (#4474).
    // A rental's principal and an NFT collateral are not, and the
    // decision never asks them there, so leaving either undefined
    // disables reads nothing consults.
    collateralAsset:
      loan.data &&
      loan.data.assetType === AssetType.ERC20 &&
      loan.data.collateralAssetType === AssetType.ERC20
        ? (loan.data.collateralAsset as `0x${string}`)
        : undefined,
    principalAsset:
      loan.data &&
      loan.data.assetType === AssetType.ERC20 &&
      loan.data.collateralAssetType === AssetType.ERC20
        ? (loan.data.lendingAsset as `0x${string}`)
        : undefined,
    // Round 28 P2 — the RECONCILED active predicate, not the raw
    // indexed row. A borrower who cures `FallbackPending` back to
    // Active is Active on chain while the indexer still says
    // otherwise; keying on the row left every read disabled, so a
    // fresh visit showed a card checking forever, while a visit with
    // warm cache could serve a frozen verdict as if it were current.
    enabled: isLenderHolder && effectivelyActive,
  });

  // #1849 — the instant-sale candidates, derived ONCE for both the exit
  // chooser and the sale tool (`EarlyExitFlow`), from the same live read,
  // so the chooser can no longer offer a jump to a tool that already knows
  // the market is empty. The walk shares the one `activeOffers` cache
  // entry, so the tool mounting below adds no second walk.
  //
  // The walk runs exactly while the sale tool is on the page: `true` only
  // when `saleToolsMount` answers `tools` in Advanced (set during render
  // below, where that answer is computed; hooks cannot follow the page's
  // early returns). So a settled, matured or rental position, a Basic
  // visit, or a tool still waiting on a read runs no full active-offers
  // walk and no ghost scan with nothing to show them (Codex #3046 r1), and
  // the gate is the tool's own, never a restatement of it.
  const [instantSellWalkWanted, setInstantSellWalkWanted] = useState(false);
  const instantSellOffers = useActiveOffers({
    enabled: instantSellWalkWanted,
  });
  const instantSellCandidates = useMemo(
    () =>
      loanLive.data && !loanLive.isError && loan.data
        ? instantSellCandidatesOf({
            offers: instantSellOffers.data,
            offersFailed: instantSellOffers.isError,
            address,
            row: loan.data,
            live: loanLive.data.live,
            chainNow: loanLive.data.chainNow,
          })
        : undefined,
    [
      loanLive.data,
      loanLive.isError,
      loan.data,
      instantSellOffers.data,
      instantSellOffers.isError,
      address,
    ],
  );

  if (loan.isLoading) {
    return <EmptyState icon={LoaderCircle} title={copy.positions.details.loadingLoan} />;
  }
  if (!loan.data) {
    return (
      <UnavailableState body={copy.positions.details.notFound} failed={loan.failedRead} />
    );
  }

  // OBS-2 (#988) — reconcile the indexer row against the live chain
  // status ONCE, here, so every consumer below (action gate, state
  // badge, cards, receipts) sees the same truth. Overrides only toward
  // MORE settled — with ONE deliberate exception: a live "active" DOES
  // override a `fallback_pending` row, because that state is
  // REVERSIBLE (a borrower cure returns the loan to Active, after
  // which claimAsLender rejects — the stale row would keep a doomed
  // lender claim button). A live "active" never resurrects actions on
  // a row the indexer already closed (that direction is replica lag,
  // and the claim paths re-check live at submit anyway).
  // Indexed as a plain number map so an unknown FUTURE enum value
  // yields undefined (→ no override) instead of a lying type.
  const reconciledStatus = reconcileIndexedStatus(loan.data.status, liveStatusForReconcile);
  const statusIsReconciled = reconciledStatus !== loan.data.status;
  // #2461 r1/r2 — while the live read runs (the indexed row is still open)
  // the page's principal and collateral come from it, with or without a
  // status change: partial repayment, a top-up or withdrawal, a partial
  // swap-to-repay and a partial match all move them before the indexer
  // catches up, and a reconciled status must never sit beside the indexer's
  // pre-transition amounts. Gated on the query being ENABLED, not on cached
  // data: once the indexed row is terminal the query stops, and its last
  // cached result is the pre-transition snapshot.
  const liveAmounts =
    // #2461 r3 / #2477 r1 — a failed, retrying or paused read keeps its last
    // `data`; folding that in would pin amounts older than the indexed row.
    // The same predicate the status reconciliation uses.
    liveRead
      ? {
          principal: liveRead.principal.toString(),
          // The row's token comes from its own read; an amount read under
          // another token is left out until both reads agree.
          ...(sameCollateral(liveRead, loan.data)
            ? { collateralAmount: liveRead.collateralAmount.toString() }
            : {}),
        }
      : null;
  const row = {
    ...loan.data,
    ...(statusIsReconciled ? { status: reconciledStatus } : {}),
    ...(liveAmounts ?? {}),
  };
  const view = loanStateView(row);
  const isRental = row.assetType !== AssetType.ERC20;
  // #4321 — the loan amount the network fee card states beside the fee
  // (a rental has no token amount, so no share).
  const feeLoanStep = {
    loan: isRental
      ? null
      : { asset: row.lendingAsset as `0x${string}`, amount: BigInt(row.principal) },
  };
  // Judged on the RECONCILED status (live override folded in): a loan
  // the chain already knows is terminal must not show the hold card
  // even while the indexed row lags (Codex #1511 r1 P2).
  // 'clearable' additionally requires a POSITIVE live Active reading
  // (Codex #1511 r9): with the indexed row stale-active and the live
  // status pending/failed, the teardown also succeeds on a TERMINAL
  // loan (the seller-hygiene branch — no borrower options to free, no
  // cooldown stamped), and the borrower cleanup invite must not
  // render on that ambiguity. 'live' needs no such confirmation — the
  // SaleListingLoanStillLive revert itself proves the loan is live
  // on-chain. 'accepted' stays presented on the indexed row alone:
  // its only effect is a protective pause on flows that would revert
  // on a terminal loan anyway.
  const liveActiveConfirmed =
    liveRead?.status === LoanStatus.Active;
  const saleListingHeld =
    row.status === 'active' &&
    (saleHold.data === 'live' ||
      (saleHold.data === 'clearable' && liveActiveConfirmed) ||
      // Accepted-awaiting-completion keeps `loanToSaleOfferId` set, so
      // the withdrawal path stays refused (Codex #1511 r3).
      saleHold.data === 'accepted');
  // Accepted-awaiting-completion additionally pauses the borrower's
  // SETTLEMENT flows (Codex #1511 r4 P1): the buyer's principal has
  // already moved, and completeLoanSale requires the loan still
  // Active — a repay/close here terminalizes it and permanently
  // strands the recovery completion; a partial changes the principal
  // the buyer funded. UI-level protection (the contract's Tier-2
  // repay stays open by design); the contract-side close-out guard
  // for this window belongs to the #1503 PR-E slice.
  // ACTIVE only — deliberately NOT fallback_pending. Round 11 widened
  // this and the pre-merge review caught the deadlock: a sale
  // completion requires an Active loan (_completeLoanSaleImpl reverts
  // LoanNotActive), an accepted listing can be neither cancelled nor
  // torn down, and nothing the borrower can do from a paused UI
  // returns the loan to Active — while claimAsLender stays open to the
  // counterparty throughout. The pause would be permanent, it would
  // protect a completion that is already unreachable, and it would
  // shut the borrower's last settlement door. The window is real only
  // while the loan is Active; there it genuinely is momentary.
  const saleCompletionPending =
    row.status === 'active' && saleHold.data === 'accepted';
  // The same fact, stated instead of enforced: on a fallback_pending
  // loan the borrower still needs to KNOW an accepted sale is linked
  // (it changes what their choice costs), but must not be blocked by
  // it. Renders as a warning inside the repay review, never a gate.
  const saleAcceptedOnFallback =
    row.status === 'fallback_pending' && saleHold.data === 'accepted';
  // Fail CLOSED while the accepted-sale question is unanswered (Codex
  // #1511 r5 P1): the settlement surfaces wait on the probe rather
  // than opening on its undefined initial state. False on the
  // pre-refresh Diamond (no probe exists there — pre-PR behaviour).
  // Mirrors saleCompletionPending's scope: this flag pauses the same
  // surfaces, so widening it to fallback_pending would reintroduce the
  // deadlock above by a slower route (an unanswerable probe holding
  // the cure shut indefinitely).
  const saleHoldResolving =
    row.status === 'active' && saleHold.resolving === true;
  const principal = principalMeta.data;
  // The loan's interest schedule as the page already knows it, from the
  // first of its reads that answered (the lender chooser below reads the
  // same three). `undefined` = not known yet.
  const pageCadence =
    loanLive.data?.live.periodicInterestCadence ??
    liveStatus.data?.periodicInterestCadence ??
    (bannerTerms.isError ? undefined : bannerTermsData?.live.periodicInterestCadence);
  const collateral = collateralMeta.data;
  const interest = fullTermInterest(
    BigInt(row.principal),
    row.interestRateBps,
    row.durationDays,
  );
  // Claimable proper-close group: repaid, or an internal match (which
  // records claim rows for both sides). `settled` is deliberately NOT
  // here — ClaimFacet rejects Settled on BOTH claim paths
  // (InvalidLoanStatus): it means the claims are already consumed, so
  // a settled row gets no action.
  const properClose =
    row.status === 'repaid' || row.status === 'internal_matched';
  // UX-001 — every terminal status: the receipt must stop presenting a
  // live obligation ("Owed") or a live default warning once the loan
  // is over. fallback_pending stays "live" (still being settled).
  const loanOver =
    row.status === 'repaid' ||
    row.status === 'settled' ||
    row.status === 'internal_matched' ||
    row.status === 'defaulted' ||
    row.status === 'liquidated';

  // UX-004 — past-due escalation. Once past due the only signal used
  // to be a small "Past due" badge; now we show the concrete deadline:
  // due date + grace window, counted down live. Term fields prefer the
  // LIVE read (a keeper extend re-stamps them while the row lags); on
  // read failure we fall back to the row rather than hide a warning —
  // the repay submit path re-checks live and is authoritative.
  // Anchor "now" to CHAIN time when the live read has it (Codex #1166
  // r2): the repay/default gates run on block.timestamp, so a skewed
  // device clock must not flip the banner to "no longer accepts
  // repayment" early — or keep a countdown alive late. The local tick
  // only advances the anchor between refetches.
  const bannerNowSec = bannerTermsData
    ? bannerTermsData.chainNow + (nowSec - bannerTermsData.fetchedAtLocal)
    : nowSec;
  // The EFFECTIVE due date on the loan clock (#668 / #935, #2808): the live
  // terms moved by the paused time since the start, as of the anchored
  // clock. The row's fallback is the indexer's loan-clock date; a row that
  // cannot date the loan (a pause in force, or dates it did not send) gives
  // `null` — no due date — rather than the original one standing in.
  const rowDue = rowDeadline(row);
  const termsEndSec: number | null = bannerTermsData
    ? Number(loanEndTimeOf(bannerTermsData.live, BigInt(bannerNowSec)))
    : rowDue.kind === 'known'
      ? rowDue.maturity
      : null;
  const graceDeadline =
    grace.data !== undefined && termsEndSec !== null
      ? termsEndSec + Number(grace.data)
      : null;
  const graceRemaining = graceDeadline !== null ? graceDeadline - bannerNowSec : null;
  // Codex #1166 r4 — the LIVE status can be ahead of both the row and
  // the separate liveStatus query: a loan that already entered
  // FallbackPending on-chain is still fully curable by repayment, so
  // neither the "repayment no longer accepted" copy nor the repay
  // suppression may fire for it — the cure banner takes over instead.
  // ONE resolution of "what is this loan's status right now", shared by
  // every gate that asks. Rounds 8, 9, 10 and 11 each found a different
  // gate with its own ad-hoc precedence over these same three reads,
  // written in a different order each time — `maturity` consulted
  // `loanLive` while the terminal gate did not, `fallbackPending`
  // consulted neither. Fixing them one at a time is what produced four
  // rounds of the same finding, so the precedence lives here once and
  // the gates read it.
  //
  // All three reads hit the same chain, so none is more AUTHORITATIVE
  // than another — disagreement between them is staleness, not
  // conflict. What ranks them is scope: `loanLive` is the richest and
  // is refetched with the strategy surfaces, `liveStatus` is the
  // always-on read built for exactly this question, and `bannerTerms`
  // is the banner's own. `loanLive` is advanced-only, so in Basic mode
  // the order simply starts at `liveStatus`.
  //
  // `isError` DISQUALIFIES a source rather than lowering its rank: a
  // failed refetch leaves TanStack holding the previous result, and
  // that cached answer is exactly the one that predates the change the
  // gate needs to see. Ranking it below a healthy source would still
  // let it win whenever the healthy sources are absent.
  //
  // DO NOT harmonise `maturity` (below) onto this order. It reads the
  // same two queries in the OPPOSITE sequence, deliberately, because it
  // asks a different KIND of question: maturity is a comparison against
  // a clock, and only `bannerTerms` carries an anchored one it can
  // advance between polls (`chainNow + elapsed`) — `loanLive.chainNow`
  // is frozen at fetch. Unifying the two orders would silently put a
  // stopped clock in front of a running one, so the past-due boundary
  // would stop arriving until something else refetched. Status has no
  // clock in it, so freshness is the only axis and this order stands.
  // All three arrive decoded off a contract read, so each is a plain
  // number; `LoanStatus` is a numeric enum and every other comparison
  // in this file already relies on that. Cast once here, at the single
  // point the value is resolved, rather than at each reader.
  // Every healthy live answer, in rank order. Rank decides only when
  // they disagree about a NON-terminal status — see below.
  /** Has this source stopped, for now?
   *
   *  `fetchStatus === 'idle'` ALONE, and the two arms it replaces were
   *  the bug (Codex #1858 r9). TanStack keeps `isSuccess` true through
   *  a background refetch, so `isSuccess || isError` called a source
   *  settled while its own interval poll was in flight — and a cached
   *  Active could publish `ready`/`yes` seconds before that poll
   *  returned FallbackPending and flipped it to `no`.
   *
   *  `idle` covers every genuinely stopped state: a disabled query
   *  (pending + idle, never going to fetch), a settled success, a
   *  settled error. It excludes `fetching` and `paused`, which are the
   *  two states where an answer may still be about to change.
   *
   *  The cost is a brief `pending` on each polling tick, which is
   *  honest: during a refetch the answer genuinely is not settled. */
  const sourceSettled = (q: { fetchStatus: string }) => q.fetchStatus === 'idle';

  /** Each status read, WITH whether its source can still speak.
   *
   *  `fresh` is the query's own `enabled` const, carried beside the
   *  value rather than in a parallel array (Codex #1858 r6) — a
   *  positional contract between two lists is the drift this whole PR
   *  is about, so freshness travels with the reading it describes.
   *
   *  It matters because a disabled query keeps its cache. After
   *  Advanced → Basic the advanced-only read is frozen, and a frozen
   *  FallbackPending can no longer be cured by its own refetch: the
   *  live reads report Active, the stale one keeps saying otherwise,
   *  and every REVERSIBLE consumer stays stuck on it. */
  const statusReads: {
    status: LoanStatus | undefined;
    fresh: boolean;
  }[] = [
    {
      status:
        loanLive.data && !loanLive.isError
          ? (loanLive.data.live.status as LoanStatus)
          : undefined,
      // Admitted to the reversible question ONLY when it answered
      // during the current enabled period (Codex #1858 r7 then r11).
      // Round 6 gated this on `loanLiveEnabled`,
      // which is a user-controlled toggle: flip to Basic, let the
      // borrower cure a cached FallbackPending, flip back, and the
      // pre-cure snapshot is treated as a fresh reading the instant
      // Advanced re-mounts — authoritative within `staleTime`, and
      // still authoritative during the background refetch after it.
      //
      // Gating on `isStale` instead would trade one bug for another:
      // `staleTime` is half the refetch interval, so a genuine
      // FallbackPending would drop out of the answer for half of every
      // polling cycle.
      //
      // The honest fix is that this read does not belong in the
      // question at all. `liveStatus` is the always-on status read,
      // enabled in a superset of this one's cases and polling faster;
      // it answers the reversible question completely. This is the
      // advanced-only STRATEGY read, and all it contributes here is a
      // cache a mode toggle can freeze. It stays in the full candidate
      // list below, where the answers are absorbing and a stale
      // terminal reading is only ever ahead.
      fresh: loanLiveAnsweredWhileEnabled,
    },
    {
      status: liveRead ? (liveRead.status as LoanStatus) : undefined,
      fresh: liveStatusEnabled,
    },
    {
      status:
        bannerTermsData && !bannerTerms.isError
          ? (bannerTermsData.live.status as LoanStatus)
          : undefined,
      fresh: bannerTermsEnabled,
    },
  ];
  /** Every reading, fresh or frozen. Correct for ABSORBING answers: a
   *  terminal status cannot become untrue, so a cached one is only
   *  ahead, never wrong. */
  const liveStatusCandidates: (LoanStatus | undefined)[] = statusReads.map(
    (r) => r.status,
  );
  /** Absorbing: once true it stays true, so a cached reading of one is
   *  only ever AHEAD of the others, never wrong. Stated once because
   *  two consumers judge by it — the status resolution and the sale
   *  gate — and they disagreed about it for a round (Codex #1858 r9). */
  const isTerminalStatus = (st: LoanStatus) =>
    st !== LoanStatus.Active && st !== LoanStatus.FallbackPending;
  /** Only the readings whose source can still change its mind. Correct
   *  for REVERSIBLE answers — Active vs FallbackPending — where a
   *  frozen cache is a claim nothing can retract. */
  const freshStatusCandidates: (LoanStatus | undefined)[] = statusReads.map(
    (r) => (r.fresh ? r.status : undefined),
  );

  /** Whether the optional interest-ledger call inside `readLoanLive`
   *  answered — `false` when a HEALTHY snapshot carries
   *  `sellerClaimOnSale === undefined`, which is how that call fails
   *  softly (a Diamond without the ledger, say). Neither sale tool can
   *  quote a price without it.
   *
   *  **Derived from all three sources in ONE place, deliberately**
   *  (Codex r25 P2). THREE queries call `readLoanLive` and every one of
   *  them carries this verdict; the readiness chain consulted them one
   *  at a time, and each round of review added the next. r19 wired
   *  `loanLive`, which is advanced-only, so Basic mode never saw it.
   *  r24 added `liveStatus`, which is always-on but disabled once the
   *  loan leaves Active/FallbackPending. r25 found `bannerTerms`,
   *  enabled independently of both, healthy, holding the same answer,
   *  and ignored.
   *
   *  Three rounds, three clauses, one question — which is the shape
   *  this whole card exists to prevent, occurring inside it. So this is
   *  the structural form rather than a fourth clause: the question is
   *  asked once, of every source, and a consumer reads the verdict
   *  instead of re-deriving it. A fourth `readLoanLive` caller changes
   *  this array and nothing else.
   *
   *  `isError` disqualifies each snapshot for the usual reason — a
   *  cached `true` is not evidence the window read works now — and any
   *  healthy source reporting the failure is enough, matching how
   *  `saleAttemptable` treats a non-Active status. */
  const sellerWindowReadable: boolean | undefined = (() => {
    const answers = [
      loanLive.data && !loanLive.isError
        ? loanLive.data.live.sellerClaimOnSale !== undefined
        : undefined,
      liveStatus.data && !liveStatus.isError
        ? liveStatus.data.sellerWindowReadable
        : undefined,
      bannerTermsData && !bannerTerms.isError
        ? bannerTermsData.live.sellerClaimOnSale !== undefined
        : undefined,
    ].filter((a): a is boolean => a !== undefined);
    if (answers.length === 0) return undefined;
    // Fail closed on disagreement: one healthy source proving the
    // window cannot be read is enough, because both tools need it and
    // neither retries.
    return answers.every(Boolean);
  })();

  /** The live status, with TERMINAL answers outranking rank itself.
   *
   *  Rank alone was wrong (Codex r13 P2). These queries poll at
   *  different intervals — `liveStatus` every 30s, `loanLive` every
   *  60s — so after a repayment or default the lower-ranked read can
   *  hold the newer answer while the higher-ranked one still serves a
   *  healthy, cached `Active`. Fixed precedence then ignored the
   *  fresher truth for up to a poll, keeping the rows and both sale
   *  tools open on a loan that had already settled.
   *
   *  The fix is not a freshness comparison, which would need
   *  per-query timestamps this page does not track. It is that
   *  terminal statuses are ABSORBING: a loan never returns to Active
   *  from Repaid, Settled, Defaulted or InternalMatched. So a healthy
   *  source reporting one cannot be wrong-because-stale — it can only
   *  be ahead. Any healthy terminal answer therefore wins outright,
   *  and rank decides only among the non-terminal ones, where the
   *  same reasoning does not hold (a FallbackPending CAN cure back). */
  const resolvedLoanStatus: LoanStatus | undefined =
    liveStatusCandidates.find(
      (st) => st !== undefined && isTerminalStatus(st),
      // The non-terminal fallback ranks Active against FallbackPending,
      // and that pair IS reversible — the comment above says so — so it
      // reads only the sources that can still speak (Codex #1858 r6).
      // The terminal find above keeps the full list on purpose.
    ) ?? freshStatusCandidates.find((st) => st !== undefined);

  /** Whether the lender can force this overdue loan closed, and by
   *  which of the contract's two routes.
   *
   *  The reads are mounted only for a lender holding an ACTIVE
   *  position — a terminal loan has nothing to force, and a borrower
   *  viewing their own position should not be paying RPC for a card
   *  they never see.
   *
   *  ROUND 65 P2 — an unread status is passed as `undefined`, not
   *  `false`. It used to be affirmative-only, on the reasoning that the
   *  window is brief and self-correcting; that was wrong twice over. A
   *  persistent RPC failure is not brief, and `not-applicable` does not
   *  merely delay the card, it removes it — so the capability becomes
   *  indistinguishable from one that does not exist, which is the exact
   *  failure the functional spec forbids for this surface. Even the
   *  ordinary first load flickered it.
   *
   *  The old comment's fear — "treating unread as active would flash a
   *  close-out card onto loans that turn out to be repaid" — is answered
   *  by `unknown` rather than by `false`: visible, explicitly waiting on
   *  a check, and non-submittable. Not the lender is still a firm
   *  `false`; that is a fact, not an unread. */
  /** #2148 round 1 P1 — EVERY chain input from the ONE aggregate.
   *
   *  Status, consent and both legs' shape used to come from the page's
   *  own status query and the loan row, with the polled facts from the
   *  readiness hook. The card now publishes the block its decision was
   *  made at, and that is only true if the whole decision was evaluated
   *  there — so the loan struct is read inside the same aggregate and
   *  the decision consumes nothing else about the loan. The status the
   *  page resolves for its other surfaces is unchanged; this decision
   *  simply no longer reads it.
   *
   *  Two page-side inputs remain, and both can only HIDE the card, never
   *  date a state. Holding the lender position is a fact about the
   *  viewer, not the loan. The page's own reconciled status is kept as a
   *  NEGATIVE gate: a loan the page has affirmatively seen leave Active
   *  has nothing to force, and the readiness reads are not mounted for
   *  it — so without this gate a repaid loan would resolve `unknown` and
   *  paint "still checking" over a position that is settled. Where the
   *  page's status is Active or unread, the aggregate's own status
   *  decides, so every state the card actually renders was resolved from
   *  the block it names.
   *
   *  UX3-001 (2026-10-03 live review): the chain-status half of this gate
   *  alone did NOT hold. The status reads behind `resolvedLoanStatus` are
   *  themselves only enabled for an active loan, so on a loan the indexer
   *  already records as repaid every one stayed unread, the gate fell
   *  through to an aggregate that is disabled for the same reason, and the
   *  card said "still checking" for as long as the page was open. The row's
   *  own terminal status now closes it too — see
   *  `resolveForcedCloseActive` for why that is safe. */
  const forcedCloseActive = resolveForcedCloseActive({
    isLenderHolder,
    chainStatusSettled:
      resolvedLoanStatus === undefined
        ? undefined
        : resolvedLoanStatus !== LoanStatus.Active,
    indexedStatusTerminal:
      row.status !== 'active' && row.status !== 'fallback_pending',
    aggregateActive: forcedCloseReads.active,
  });
  const forcedCloseInput: ForcedCloseInput = {
    active: forcedCloseActive,
    defaultable: forcedCloseReads.defaultable,
    sequencerHealthy: forcedCloseReads.sequencerHealthy,
    paused: forcedCloseReads.paused,
    lenderKycAdmitted: forcedCloseReads.lenderKycAdmitted,
    consentFromBoth: forcedCloseReads.consentFromBoth,
    assetType: forcedCloseReads.assetType,
    // The PRINCIPAL leg above and the COLLATERAL leg here are separate
    // axes (round 28 P1). An ERC-20 loan secured by an NFT is neither a
    // rental nor a liquidity question — the liquidity read is never
    // issued for it, so without this the decision waited on an answer
    // that could not arrive.
    collateralIsNft: forcedCloseReads.collateralIsNft,
    collateralIsBasket: forcedCloseReads.collateralIsBasket,
    liquidAtOpening: forcedCloseReads.liquidAtOpening,
    collateralLeft: forcedCloseReads.collateralLeft,
    pairPrice: forcedCloseReads.pairPrice,
    lastSalePhase: forcedCloseReads.lastSalePhase,
    ltvCollapsed: forcedCloseReads.ltvCollapsed,
  };
  const forcedCloseReadiness = decideForcedClose(forcedCloseInput);
  /** The asset a close-out waits for a price of: its symbol, or its address
   *  while the token's details are unread. */
  const waitSide = assetWaitedFor(forcedCloseReads.pairPrice);
  const forcedCloseWaitsFor =
    waitSide === null
      ? null
      : waitSide === 'collateral'
        ? (collateralMeta.data?.symbol ?? row.collateralAsset)
        : (principalMeta.data?.symbol ?? row.lendingAsset);
  /** Can this loan carry a swap-to-repay intent at all?
   *
   *  Round 41 built this from the LIVE collateral-liquidity probe, and
   *  round 42 P2 showed that is the wrong input. `SwapToRepayIntentFacet`
   *  gates on the loan's STORED `principalLiquidity` /
   *  `collateralLiquidity`, fixed when the loan opened — so a loan
   *  created Liquid/Liquid can still hold a pending commit after the
   *  live probe has since turned illiquid, and `triggerDefault`
   *  force-cancels that commit regardless. Predicting from live
   *  liquidity therefore SUPPRESSED a disclosure that was still true.
   *
   *  Neither remedy Codex proposed is taken verbatim, and the reason is
   *  worth stating: the stored liquidity fields are NOT on the loan row
   *  (`IndexedLoanRow` carries `assetType` and `collateralAssetType` and
   *  no liquidity), and reading the commit state directly is a second
   *  new chain read — both are a per-position read added for a P3
   *  wording nuance.
   *
   *  So the wrong input is removed rather than replaced. What remains
   *  are the two exclusions that are certain, immutable for the life of
   *  the loan, and already in hand: a rental fails the principal-leg
   *  ERC-20 test, and NFT collateral fails the collateral-leg one. An
   *  illiquid ERC-20 loan now keeps the note — over-showing, which is
   *  the direction this note is deliberately biased toward, because
   *  hiding a live one means a lender cancels the borrower's pending
   *  order without being told. */
  const forcedCloseSwapToRepayPossible: boolean | undefined =
    forcedCloseInput.assetType === undefined ||
    forcedCloseInput.collateralIsNft === undefined
      ? undefined
      : forcedCloseInput.assetType === 'erc20' &&
        !forcedCloseInput.collateralIsNft;

  /** `loanLive`'s chain clock, ADVANCED by local elapsed time.
   *
   *  `chainNow` freezes at the poll that fetched it, so every gate
   *  comparing against it raw reads a stopped clock between polls
   *  (Codex r20/r22 P2). I fixed that for the chooser's `maturity`
   *  first and left the two siblings on the frozen value — so the
   *  chooser could block while both Advanced forms stayed mounted, and
   *  the final-hour cutoff could miss its boundary when `bannerTerms`
   *  was unavailable.
   *
   *  Hoisted so there is ONE advanced clock rather than three chances
   *  to forget. Chain-anchored still: the device supplies the elapsed
   *  DELTA only, never an absolute time, and `Math.max(0, …)` keeps a
   *  backwards clock from moving the boundary the wrong way. */
  const loanLiveNowSec: bigint | undefined =
    loanLive.data && !loanLive.isError
      ? loanLive.data.chainNow +
        BigInt(
          Math.max(0, Math.floor(nowSec - loanLive.dataUpdatedAt / 1000)),
        )
      : undefined;

  /** Whether the loan is open enough for a SALE to be attempted.
   *
   *  The indexed row and the live reads can disagree in both
   *  directions, and this exists so the chooser's rows and the tools
   *  those rows jump to never resolve that disagreement differently
   *  (Codex r12 P2). They did: admitting `fallback_pending` to the
   *  chooser while the tool block still demanded an indexed `active`
   *  meant a cured-but-unindexed loan showed both sale rows as
   *  available, offered the Basic-mode switch, and mounted no tools —
   *  jump buttons scrolling to anchors that did not exist. A chooser
   *  whose whole purpose is to stop dead ends had become one.
   *
   *  It is deliberately `effectivelyActive` ITSELF rather than a
   *  richer reconciliation, and that is the second half of the same
   *  lesson (Codex r14 P2). My first attempt resolved the status from
   *  the widest set of live reads, which made the chooser MORE willing
   *  than the tools: `loanLive` — the query the whole strategy block
   *  waits on — is enabled from `effectivelyActive`, so a cure that
   *  only `bannerTerms` had seen offered the Advanced switch and then
   *  parked both rows on "checking" forever behind a query that could
   *  never run. A different dead end reached by the opposite door.
   *
   *  The invariant is not "use the best available answer", it is
   *  "rows and tools must answer the same question the same way". So
   *  this shares the tools' own predicate by construction rather than
   *  by agreement, and cannot drift from it. Where that predicate
   *  cannot see a cure, the honest result is a row that says the sale
   *  is unavailable — not one offered against a tool that cannot
   *  load.
   *
   *  Widening it means widening `effectivelyActive`, which is the
   *  right place: `bannerTerms` is declared AFTER `loanLive`, so
   *  feeding it into that enablement is a hook-reorder on a page where
   *  hook order has already caused a crash (#1521). Not worth it for a
   *  case both other live reads failing already covers. */
  const saleAttemptable =
    effectivelyActive &&
    // ...but a live read that AFFIRMATIVELY says otherwise wins
    // (Codex r13 P2). `effectivelyActive` starts from the indexed row
    // and only ever WIDENS it — a `fallback_pending` row cured to
    // Active. It never narrows, so when the row still says `active`
    // and `loanLive` already reports Repaid, Defaulted or
    // FallbackPending, it stayed true and this mounted both sale forms
    // during the indexer's catch-up window.
    //
    // Round 14 made the rows and the tools agree; it did not make them
    // right, and I reported that as closing the class. Agreement is
    // necessary and not sufficient — two surfaces can agree on a stale
    // answer.
    //
    // Affirmative only: an unread or errored status leaves this alone,
    // because failing closed on a missing answer is the permanent
    // dead end this card has met three times.
    // ANY healthy source that affirmatively reports a non-Active
    // status blocks, not just the top-ranked one (Codex r20 P2).
    //
    // The terminal-precedence fix left FallbackPending resolved by
    // rank alone, on the reasoning that it can cure back to Active so
    // an older one must not override a newer Active. That is right
    // about the RESOLVED STATUS and wrong about SALE AVAILABILITY:
    // both entrypoints require exactly `Active`, so a fresher
    // 30-second read seeing the transition is enough to know a
    // submission would be refused right now, whatever the 60-second
    // read still has cached.
    //
    // Fails CLOSED on purpose, and the asymmetry is the argument: a
    // false block is a row that says unavailable and clears on the
    // next poll, while a false offer is a form filled in for a
    // transaction that reverts. Only affirmative answers count — an
    // unread or errored source still says nothing.
    //
    // BOTH LISTS, each for the kind of answer it is sound over
    // (Codex #1858 r9). Round 8 moved this gate wholesale onto the
    // fresh list, on the reasoning that a terminal reading is
    // `!== Active` and so would still block — which is true only if
    // some fresh source has ALSO seen it. Where the strategy read is
    // the one that observed Repaid or Defaulted first, the fresh list
    // holds nothing, the gate stayed open, and both Advanced sale
    // forms remained mounted over a loan whose submissions revert —
    // while `resolvedLoanStatus`, reading the full list, had already
    // removed the chooser above them.
    //
    // So: terminal statuses are ABSORBING and count from any source,
    // stale or not, because a cached terminal is only ever ahead. The
    // reversible Active-vs-FallbackPending judgement counts only from
    // sources that can still change their mind, because a frozen
    // FallbackPending would otherwise fail closed forever.
    !liveStatusCandidates.some((st) => st !== undefined && isTerminalStatus(st)) &&
    !freshStatusCandidates.some((st) => st === LoanStatus.FallbackPending);

  /** The Advanced sale tools' render gates, in one place (#1841, Codex
   *  #3024 r5). The tool block renders from `saleToolsMountState` and the
   *  exit chooser's `saleTools` reads `saleToolsAvailability` over the
   *  same input, so the rows and the tools they jump to cannot answer
   *  differently. See `data/saleToolsMount.ts`. */
  const saleToolsGateInput: SaleToolsMountInput = {
    shown:
      isLenderHolder &&
      !soldThisSession &&
      !isRental &&
      !(sanctions.ready && sanctions.barred),
    saleAttemptable,
    principal: { ready: Boolean(principal), failed: principalMeta.isError },
    sanctionsReady: sanctions.ready,
    loanLive: {
      ready: Boolean(loanLive.data) && !loanLive.isError,
      failed: loanLive.isError,
    },
    salePending,
    // The chain-anchored clock, the same one every other deadline on this
    // page reads (`loanLiveNowSec`); unknown until `loanLive` answers.
    matured:
      loanLive.data && !loanLive.isError && loanLiveNowSec !== undefined
        ? loanLiveNowSec >= loanEndTimeOf(loanLive.data.live, loanLiveNowSec)
        : undefined,
    feeEnt: {
      ready: !feeEnt.isError && feeEnt.data !== undefined,
      failed: feeEnt.isError,
    },
  };
  const saleToolsMountState = saleToolsMount(saleToolsGateInput);
  // The instant-sale walk follows the tool (see `instantSellWalkWanted`).
  // Adjusted during render, so the commit that mounts the tool already
  // has its walk enabled.
  const instantSellWalkWantedNow = isAdvanced && saleToolsMountState.kind === 'tools';
  if (instantSellWalkWantedNow !== instantSellWalkWanted) {
    setInstantSellWalkWanted(instantSellWalkWantedNow);
  }

  // `isError` disqualifies the snapshot here too (Codex r26 P2). This
  // consumer predates the health-check rule and was missed when the
  // rule was applied to `liveStatusCandidates`, then made REACHABLE by
  // widening `bannerTerms` to lender viewers: a cached FallbackPending
  // that the borrower has since cured, plus a failed refetch, left the
  // urgent cure banner up for a dual holder while the healthy
  // `liveStatus` read said Active.
  //
  // The banner is the most alarming thing this page renders, so a
  // stale one is the worst place for the exception.
  const liveSaysFallbackPending =
    !bannerTerms.isError &&
    bannerTermsData?.live.status === LoanStatus.FallbackPending;
  // Past-due is decided by CHAIN-anchored time against (preferably
  // live) terms — not by view.state, whose daysRemaining derives from
  // the device clock (Codex #1166 r3). A failed grace read keeps a
  // generic warning instead of silencing the alert (also r3).
  const showGraceBanner =
    row.status === 'active' &&
    !liveSaysFallbackPending &&
    !loanOver &&
    !isRental &&
    !closedThisSession &&
    (graceRemaining !== null || grace.isError) &&
    // Live terms say the loan is genuinely past due (a keeper extend
    // makes this false and the banner honestly disappears)…
    termsEndSec !== null &&
    termsEndSec < bannerNowSec &&
    // …and never render from row terms while the live read is still
    // in flight for a past-due candidate.
    !(rowPastDueCandidate && bannerTerms.isLoading);
  // Codex #1166 r3 — grace is VERIFIABLY over (live-confirmed terms + a
  // successful grace read). A fact of time only: whether repayment closed
  // with it is `repaymentClosed` below. Boundary follows the
  // contract's own `>` semantics (repay is still accepted AT
  // graceEnd). fallback_pending cures stay exempt — including when
  // only the LIVE read knows the loan is FallbackPending (r4).
  const graceVerifiablyOver =
    bannerTermsData !== undefined &&
    !liveSaysFallbackPending &&
    graceRemaining !== null &&
    graceRemaining < 0;
  /** #3640 — the contract's own answer after the grace period: the whole debt
   *  is still taken until a default lands, and a part only while the loan
   *  waits for a price. A Diamond without the read closes both with the grace
   *  period. While the answer is unread nothing is hidden and nothing is
   *  called closed: the submit asks it again. */
  const repayWindow = lastSale.data;
  const waitsForPrice = repayWindow?.kind === 'ready' && repayWindow.window === 'waits-for-price';
  const repaymentClosed =
    graceVerifiablyOver &&
    (repayWindow?.kind === 'unsupported' ||
      (repayWindow?.kind === 'ready' && !takesWhole(repayWindow.window)));
  const partClosed =
    graceVerifiablyOver &&
    (repayWindow?.kind === 'unsupported' ||
      (repayWindow?.kind === 'ready' && !takesPart(repayWindow.window)));
  // Codex #1166 r4 — the definitive "no longer accepts repayment"
  // wording is allowed ONLY with live-confirmed terms; from row-only
  // terms an expired computation downgrades to the unknown-deadline
  // warning (the exact stale-row case the live read exists to avoid).
  const gracePhase: 'unknown' | 'countdown' | 'over' | 'waits' | 'full-only' =
    graceRemaining === null
      ? 'unknown'
      : graceRemaining >= 0
        ? 'countdown'
        : waitsForPrice
          ? 'waits'
          : repaymentClosed
            ? 'over'
            : partClosed
              ? 'full-only'
              : 'unknown';
  // Codex #1166 r2 — fallback_pending is the OTHER post-grace danger
  // state (a failed default settling), and its loanStateView is
  // "Being settled", so the overdue banner above never fires. The
  // borrower can still cure by full repayment until the lender
  // finalizes — say so where the collateral is most at risk.
  const showFallbackCureBanner =
    (row.status === 'fallback_pending' ||
      (row.status === 'active' && liveSaysFallbackPending)) &&
    !isRental &&
    role === 'borrower' &&
    !closedThisSession;
  // Rendered-length string for the "if nothing happens" gloss on any
  // live loan (not just overdue ones).
  const graceLengthStr =
    grace.data !== undefined ? formatRemaining(Number(grace.data)) : undefined;

  const action: Action = (() => {
    // Side-scoped: a claim on one side must not suppress the other.
    if (role === 'borrower' && claimed.borrower) return null;
    if (role === 'lender' && claimed.lender) return null;
    // fallback_pending is CURABLE: the contracts still accept full
    // repayment (and add-collateral) while a failed liquidation waits
    // for retry — never leave the borrower without the cure action.
    if (
      role === 'borrower' &&
      !closedThisSession &&
      (row.status === 'active' || row.status === 'fallback_pending')
    ) {
      // Repayment verifiably closed on an ACTIVE loan → the contract
      // rejects repay; the banner above explains. The fallback_pending cure is
      // contract-exempt and must keep its action (Codex #1166 r3).
      if (row.status === 'active' && repaymentClosed) return null;
      return 'repay';
    }
    // Claimable proper-close terminals: repaid or internal_matched
    // (ClaimFacet accepts both; the on-chain claimables discovery
    // (#988) surfaces them). For the borrower an internal match may
    // hold only a residual — the submit path preflights
    // getClaimable so a zero-entitlement claim errors gracefully
    // instead of prompting a doomed write.
    // Every part a claim could pay is out, but an earlier payment still waits
    // with its payer: the release below is the action, not a claim that would
    // be refused.
    if (role === 'lender' && lenderClaim.data?.claim.waitingOnly) return null;
    if (role === 'borrower' && properClose) return 'claim-borrower';
    // After a default/liquidation the borrower may still have a
    // residual entitlement (liquidation surplus) — the Claim Center
    // lists these rows, so this page must offer the claim.
    if (
      role === 'borrower' &&
      (row.status === 'defaulted' || row.status === 'liquidated')
    ) {
      return 'claim-borrower';
    }
    if (role === 'lender' && properClose) return 'claim-lender';
    if (role === 'lender' && (row.status === 'defaulted' || row.status === 'liquidated')) {
      // #4537 C4 (Codex #4824 r7) — the claim already ran and only basket
      // collateral a token refused is left: the slices card's retry is the
      // action, never a second `claimAsLender` the contract refuses.
      if (lenderClaim.data?.claim.slicesOnly) return null;
      return 'claim-lender';
    }
    // fallback_pending is claimable for the LENDER too: claimAsLender
    // runs the claim-time fallback resolution (ClaimFacet accepts
    // FallbackPending), so the lender can finalize instead of waiting
    // on a keeper retry. (The borrower's cure path is handled above.)
    if (role === 'lender' && row.status === 'fallback_pending') {
      return 'claim-lender';
    }
    return null;
  })();

  // What the end of a step that approved says and holds (`withApprovals`).
  const approvalUi = { setError, setBusy: (on: boolean) => setPhase(on ? 'pending' : null) };

  async function run(kind: Exclude<Action, null>) {
    await withApprovals(approvalUi, (flow) => runSteps(flow, kind));
  }

  async function runSteps(flow: ApprovalFlow, kind: Exclude<Action, null>) {
    if (!address || !walletChain || !walletClient || !publicClient) return;
    // Accepted-sale completion window (Codex #1511 r4 P1 + r5 P1): a
    // repay here terminalizes the loan and permanently strands the
    // buyer's recovery completion. Cached fast-path, then a LIVE
    // re-check — the cached state can be a tip interval old.
    if (kind === 'repay') {
      if (saleCompletionPending || saleHoldResolving) {
        setError(copy.saleHold.completionPaused);
        return;
      }
      // Hold the page lock ACROSS the live probe (Codex #1511 r6) —
      // the await must not leave Confirm and the sibling surfaces
      // clickable while this handler is in flight.
      setPhase('pending');
      const blocked = await assertSaleSettlementSafe();
      if (blocked) {
        setPhase(null);
        setError(blocked);
        return;
      }
      // #2406 r4/r5 — a request could have been posted from another device
      // since the page's last poll. EVERY confirm checks live; when what the
      // review showed does not cover what that check found, stop so the
      // review can say what repaying does to it — the next confirm repays
      // unless the answer changed again. Repayment is the safety valve: it
      // is never refused, only disclosed first (`repayRefinanceDecision`).
      if (!isRental && loan.data) {
        const verdict = liveRefinanceVerdict(
          await discoverRefinanceRequest({
            client: publicClient,
            diamond: walletChain.diamondAddress,
            loanId: BigInt(loanId),
            sinceOfferId: BigInt(loan.data.offerId),
            // repayLoan is permissionless, so the request that matters is the
            // CURRENT holder's, read fresh; unknown holder = cannot rule out.
            holder:
              freshBorrowerOwner !== undefined && freshBorrowerOwner !== 'burned'
                ? (freshBorrowerOwner as `0x${string}`)
                : address,
          }),
        );
        const decision = repayRefinanceDecision(repayShown, verdict);
        setRepayRefiLatch({ key: repayLatchKey, notice: decision.notice });
        if (!decision.proceed) {
          void queryClient.invalidateQueries({
            queryKey: refinanceDiscoveryKey(readChain.chainId, loanId),
          });
          setPhase(null);
          setError(copy.refinance.repayRecheck);
          return;
        }
      }
    }
    setPhase('pending');
    setError(null);
    try {
      if (kind === 'repay') {
        // The live checks are the shared close-out plan (#126) — the same
        // functions the batch on Positions runs, so the two cannot drift.
        const plan = await planRepay(
          { publicClient, diamond: walletChain.diamondAddress, holder: address },
          row,
        );
        if (plan.kind === 'refused') {
          setError(plan.reason);
          return;
        }
        if (plan.pull) {
          // approve() succeeds no matter the balance — check the wallet
          // holds the PADDED amount before asking for an approval
          // signature: a wallet holding exactly the due figure can still be
          // short when repayLoan recomputes across a boundary, which would
          // burn the approval on a doomed transferFrom.
          await assertErc20BalanceLive({
            publicClient,
            token: plan.pull.token,
            owner: address,
            amount: plan.pull.approve,
            symbol: principalMeta.data?.symbol,
          });
          await ensureAllowance({ flow,
            onPrompt: () => setPhase('approving'),
            publicClient,
            walletClient,
            token: plan.pull.token,
            owner: address,
            spender: walletChain.diamondAddress,
            amount: plan.pull.approve,
          });
        }
        setPhase('submitting');
        // LATE re-gate (Codex #1511 r10 P1): the entry gate ran before
        // the reads/approval steps above — a buyer acceptance can land
        // during them. Re-check immediately before the protocol write;
        // the on-chain close-out guard that fully closes the signing
        // race is the #1503 PR-E slice.
        {
          const blockedLate = await assertSaleSettlementSafe();
          if (blockedLate) {
            setPhase(null);
            setError(blockedLate);
            return;
          }
        }
        await write(flow, 'repayLoan', [BigInt(row.loanId)], { loanStep: feeLoanStep });
        setClosedThisSession(true);
        setDoneMessage(
          isRental
            ? copy.positions.details.done.rentalClosed
            : copy.positions.details.done.repaid,
        );
      } else if (kind === 'claim-borrower') {
        // Claims screen msg.sender on-chain and the page's gate is a
        // CACHED read — re-screen live before the wallet prompt.
        await assertRecipientNotBarredLive(
          publicClient,
          walletChain.diamondAddress,
          address,
        );
        // Entitlement preflight: claimAsBorrower reverts NothingToClaim
        // when every lane is empty — a real case for a fully-covered
        // internal match and a zero-surplus liquidation. Fail with plain
        // copy instead of a doomed wallet prompt.
        // #2373 r3 (P1) — through `probeClaim`, the SAME probe that decides
        // whether the claim is listed and what it pays. A second, narrower
        // copy of the actionability rule here missed the swap-surplus lane
        // and refused a surplus-only claim the contract accepts. A probe
        // that could not confirm falls through to the write (the wallet
        // estimate still guards).
        const probe = await probeClaim(
          publicClient,
          walletChain.diamondAddress,
          address.toLowerCase(),
          { ...row, role: 'borrower' },
        );
        if (probe.kind === 'none') {
          setError(copy.errors.nothingToClaim);
          return;
        }
        setPhase('submitting');
        const { receipt: claimReceipt } = await write(flow, 'claimAsBorrower', [BigInt(row.loanId)]);
        // #4537 — a claim that ran is not a finished side: basket collateral
        // whose token refused the move stays held, and the same claim runs
        // again for it. The side is finished only when none is left; otherwise
        // the claim and the held-collateral card stay on the page.
        const rest = await readRestAfterClaim(
          publicClient,
          walletChain.diamondAddress,
          row.loanId,
          claimReceipt.blockNumber,
          probe.kind === 'claimable' ? probe.loan.claim.heldRest : undefined,
        );
        const partKept = claimLeftParts(claimReceipt.logs, walletChain.diamondAddress, BigInt(row.loanId), false);
        if (rest === 'none' && !partKept) setClaimed((c) => ({ ...c, borrower: true }));
        const head = partKept
          ? copy.claimParts.keptAtClaim
          : rest === 'none'
            ? copy.claims.claimed
            : rest === 'kept'
              ? copy.basketRest.keptAtClaim
              : copy.basketRest.unreadAfterClaim;
        // What the claim was to pay is not repeated beside a part it left.
        setDoneMessage(partKept ? head : `${head} ${claimPaysText}`);
      } else {
        await assertRecipientNotBarredLive(
          publicClient,
          walletChain.diamondAddress,
          address,
        );
        setPhase('submitting');
        const { receipt: claimReceipt } = await write(flow, 'claimAsLender', [BigInt(row.loanId)]);
        // A part a token refused stays recorded, and the same claim runs again
        // for it, so the side is not finished while the receipt names one.
        const partKept = claimLeftParts(claimReceipt.logs, walletChain.diamondAddress, BigInt(row.loanId), true);
        if (!partKept) setClaimed((c) => ({ ...c, lender: true }));
        // #4537 C4 — a basket leg whose token refused the move stays
        // recorded for the lender's side; the claim is not complete while
        // one remains, so the receipt's own record says so.
        const slices = sliceOutcome(claimReceipt.logs, walletChain.diamondAddress, BigInt(row.loanId));
        const lenderDone = partKept ? copy.claimParts.keptAtClaim : `${copy.claims.claimed} ${claimPaysText}`;
        // What arrived, what fell short and what stays, per leg; the claim may
        // retire the position token, so the page keeps it for the shares card.
        if (slices.handedOver.length > 0 || slices.kept.length > 0) setSlicesDone((d) => addSliceOutcome(d, slices));
        setDoneMessage(
          slices.kept.length > 0 ? `${lenderDone} ${copy.basketSlices.keptAtClaim}` : lenderDone,
        );
      }
      setConfirmingSurface(null);
      void queryClient.invalidateQueries({ queryKey: ['loan'] });
      void queryClient.invalidateQueries({ queryKey: ['loanLive'] });
      // #2461 r2 — the page's amounts come from this read while the loan
      // is open; refresh it with the rest after our own write.
      void queryClient.invalidateQueries({ queryKey: ['loanLiveStatus'] });
      void queryClient.invalidateQueries({ queryKey: ['myLoans'] });
      void queryClient.invalidateQueries({ queryKey: ['claimables'] });
      void queryClient.invalidateQueries({ queryKey: ['waitingPayments'] });
    } catch (err) {
      setError(captureTxError(err));
    } finally {
      setPhase(null);
    }
  }

  const principalStr = principal
    ? `${formatTokenAmountExact(row.principal, principal.decimals)} ${principal.symbol}`
    : '…';
  // #2453 — the headline's amount is what the loan was INITIATED with;
  // `principalStr` is the live outstanding amount (zero after a full
  // internal match) and stays for what is owed.
  const initPrincipal = initiatedPrincipal(row);
  const lentStr =
    initPrincipal === null
      ? null
      : principal
        ? `${formatTokenAmountExact(initPrincipal, principal.decimals)} ${principal.symbol}`
        : '…';
  const interestStr = principal
    ? `${formatTokenAmountExact(interest, principal.decimals)} ${principal.symbol}`
    : '…';
  async function runAddCollateral() {
    await withApprovals(approvalUi, runAddCollateralSteps);
  }

  async function runAddCollateralSteps(flow: ApprovalFlow) {
    if (!address || !walletChain || !walletClient || !publicClient || !collateralMeta.data) return;
    // #2390 — the exact amount the receipt showed; never re-parsed here.
    const wei = collateralInputWei;
    if (wei === null) return;
    setPhase('pending');
    setError(null);
    try {
      // addCollateral screens msg.sender — re-screen live before the
      // approval (the page gate is a cached read).
      await assertRecipientNotBarredLive(
        publicClient,
        walletChain.diamondAddress,
        address,
      );
      // Two independent live gates, one round-trip: addCollateral
      // authorizes the CURRENT borrower-position holder
      // (requireBorrowerNftOwner), and approve() ignores balances. The
      // price is not a gate: a loan's own ERC-20 collateral can be added
      // whether or not it can be valued now (#5015).
      await assertCollateralTokenLive({
        client: publicClient,
        diamond: walletChain.diamondAddress,
        loanId: Number(row.loanId),
        expected: row,
        onChanged: () => void queryClient.invalidateQueries({ queryKey: ['loan'] }),
      });
      await Promise.all([
        assertPositionManagedLive({
          publicClient,
          diamondAddress: walletChain.diamondAddress,
          tokenId: row.borrowerTokenId,
          expectedOwner: address,
        }),
        assertErc20BalanceLive({
          publicClient,
          token: row.collateralAsset as `0x${string}`,
          owner: address,
          amount: wei,
          symbol: collateralMeta.data.symbol,
        }),
      ]);
      await ensureAllowance({ flow,
            onPrompt: () => setPhase('approving'),
        publicClient,
        walletClient,
        token: row.collateralAsset as `0x${string}`,
        owner: address,
        spender: walletChain.diamondAddress,
        amount: wei,
      });
      setPhase('submitting');
      const { receipt } = await write(flow, 'addCollateral', [BigInt(row.loanId), wei], {
        loanStep: feeLoanStep,
      });
      setDoneMessage(
        healthKnownAfterTopUp(receipt.logs, walletChain.diamondAddress, BigInt(row.loanId))
          ? copy.positions.details.done.collateralAdded
          : copy.positions.details.done.collateralAddedHealthUnknown,
      );
      setCollateralInput('');
      setConfirmingSurface(null);
      void queryClient.invalidateQueries({ queryKey: ['loan'] });
      void queryClient.invalidateQueries({ queryKey: ['loanRisk'] });
    } catch (err) {
      setError(captureTxError(err));
    } finally {
      setPhase(null);
    }
  }

  /** UX3-009 — take back collateral the loan no longer needs. Every
   *  refusal the contract would make that the app can see beforehand is
   *  checked live here and said in plain words; the rest (a price move
   *  that lowers the ceiling between the read and the signature) the
   *  contract refuses at estimate time, before anything is paid. */
  async function runWithdrawCollateral() {
    const flow = beginFlow();
    if (
      !address ||
      !walletChain ||
      !walletClient ||
      !publicClient ||
      !collateralMeta.data ||
      withdrawInputWei === null
    ) {
      return;
    }
    setPhase('pending');
    setError(null);
    const t = copy.positions.details.withdrawCollateral;
    const wei = withdrawInputWei;
    // PRE-CHECKS (#2389 r3). Nothing here opens the wallet, so a failure
    // is said as a failed check — never as a transaction that "didn't go
    // through". A check's own plain-words message (a moved position, a
    // sanctions retry) is kept; anything else reads "couldn't check".
    // A marker this page did not mount with means a request was posted
    // in another tab after load: block until the page has verified it.
    const liveRefiMarker = readRefinanceMarker(readChain.chainId, Number(row.loanId));
    const newerRefinanceMarker = liveRefiMarker !== null && liveRefiMarker !== refi.offerId;
    let saleState: Awaited<ReturnType<typeof probeSaleHoldLive>> | 'unknown';
    let swapOrder: Awaited<ReturnType<typeof swapToRepayOrderState>>;
    let liveMax: bigint;
    let paused: boolean | 'unknown';
    let liveRefi: Awaited<ReturnType<typeof discoverRefinanceRequest>>;
    try {
      // partialWithdrawCollateral screens msg.sender (Tier-1) and pays
      // the CURRENT borrower-position holder — re-check both live. The
      // sanctions read fails CLOSED here: every pre-check follows one
      // rule, and an unanswered one sends nothing.
      await assertRecipientNotBarredLive(
        publicClient,
        walletChain.diamondAddress,
        address,
        { failClosed: true },
      );
      await assertCollateralTokenLive({
        client: publicClient,
        diamond: walletChain.diamondAddress,
        loanId: Number(row.loanId),
        expected: row,
        onChanged: () => void queryClient.invalidateQueries({ queryKey: ['loan'] }),
      });
      [, saleState, swapOrder, liveMax, paused, liveRefi] = await Promise.all([
        assertPositionNftHeldLive({
          publicClient,
          diamondAddress: walletChain.diamondAddress,
          tokenId: row.borrowerTokenId,
          expectedOwner: address,
        }),
        // A sale listing (live, ended-but-uncleared, or accepted) keeps
        // the loan linked and the contract refuses the withdrawal. A
        // probe that cannot answer stops the flow (#2389 r2) — an
        // unanswered pre-check sends nothing.
        probeSaleHoldLive(
          publicClient,
          walletChain.diamondAddress,
          Number(row.loanId),
          row.lenderTokenId,
          address,
        ).catch(() => 'unknown' as const),
        swapToRepayOrderState({
          publicClient,
          diamondAddress: walletChain.diamondAddress,
          loanId: BigInt(row.loanId),
          step: ORDER_STEP.collateralWithdrawn,
          by: address,
        }),
        publicClient.readContract({
          address: walletChain.diamondAddress,
          abi: DIAMOND_ABI_VIEM,
          functionName: 'calculateMaxWithdrawable',
          args: [BigInt(row.loanId)],
        }) as Promise<bigint>,
        // The withdrawal is refused while the deployment is paused.
        (
          publicClient.readContract({
            address: walletChain.diamondAddress,
            abi: DIAMOND_ABI_VIEM,
            functionName: 'paused',
          }) as Promise<boolean>
        ).catch(() => 'unknown' as const),
        // #2391 — a request made on another device since the page last
        // polled: discover it live, from the holder's own offers (the
        // holder is `address`, asserted just above in the same batch).
        discoverRefinanceRequest({
          client: publicClient,
          diamond: walletChain.diamondAddress,
          loanId: BigInt(row.loanId),
          sinceOfferId: BigInt(row.offerId),
          holder: address,
        }),
      ]);
    } catch (err) {
      setError(
        captureTxError(err, {
          message: err instanceof BaseError ? t.checkFailed : (err as Error)?.message || t.checkFailed,
        }),
      );
      setPhase(null);
      return;
    }
    try {
      // One pure rule for every pre-check (#2389 r2): a blocking answer
      // names its obstacle, and an unanswered one blocks with "couldn't
      // check". Tested in partialWithdraw.test.ts.
      const block = withdrawPreflightBlock({
        // #2389 r6 — the page's verified state, OR a marker another tab
        // on this device wrote after the page mounted (re-read live).
        refinancePending: refinanceBlocking || newerRefinanceMarker,
        refinanceDiscovery: liveRefinanceVerdict(liveRefi),
        paused,
        saleState,
        swapOrder,
        liveMax,
        wei,
      });
      if (block !== null) {
        setError(
          block === 'refinance-pending'
            ? t.refinancePending
            : block === 'refinance-unchecked'
            ? t.refinanceUnchecked
            : block === 'refinance-capped'
            ? copy.refinance.cappedBlocks
            : block === 'paused'
            ? t.paused
            : block === 'pause-unchecked'
              ? t.pauseUnchecked
              : block === 'sale-listed'
            ? t.saleListed
            : block === 'sale-unchecked'
              ? t.saleUnchecked
              : block === 'swap-order'
                ? t.swapOrderPending
                : block === 'swap-unchecked'
                  ? t.swapOrderUnchecked
                  : block === 'over-max'
                    ? t.overMax(
                        `${formatTokenAmountDown(liveMax, collateralMeta.data.decimals)} ${collateralMeta.data.symbol}`,
                      )
                    : t.noneUnknown,
        );
        if (block === 'over-max' || block === 'none-left') {
          void queryClient.invalidateQueries({ queryKey: ['maxWithdrawable'] });
        }
        return;
      }
      setPhase('submitting');
      await write(flow, 'partialWithdrawCollateral', [BigInt(row.loanId), wei], {
        loanStep: feeLoanStep,
      });
      setDoneMessage(copy.positions.details.done.collateralWithdrawn);
      setWithdrawInput('');
      setConfirmingSurface(null);
      void queryClient.invalidateQueries({ queryKey: ['loan'] });
      void queryClient.invalidateQueries({ queryKey: ['loanRisk'] });
      void queryClient.invalidateQueries({ queryKey: ['maxWithdrawable'] });
      void queryClient.invalidateQueries({ queryKey: ['vpfi'] });
    } catch (err) {
      setError(captureTxError(err));
    } finally {
      setPhase(null);
    }
  }

  async function runPartialRepay() {
    await withApprovals(approvalUi, runPartialRepaySteps);
  }

  async function runPartialRepaySteps(flow: ApprovalFlow) {
    if (!address || !walletChain || !walletClient || !publicClient || !principalMeta.data) return;
    // #2390 — the exact amount the receipt showed; never re-parsed here.
    const wei = partialInputWei;
    if (wei === null) return;
    // Accepted-sale completion window (Codex #1511 r4 P1 + r5 P1):
    // the buyer funded the ACCEPTED principal — a partial now changes
    // it under the in-flight purchase. Cached fast-path + LIVE
    // re-check.
    if (saleCompletionPending || saleHoldResolving) {
      setError(copy.saleHold.completionPaused);
      return;
    }
    // Lock held across the live probe (Codex #1511 r6).
    setPhase('pending');
    {
      const blocked = await assertBorrowerSettlementSafe();
      if (blocked) {
        setPhase(null);
        setError(blocked);
        return;
      }
    }
    setError(null);
    try {
      // repayPartial pulls MORE than the typed amount: the accrued
      // interest to now (lender + treasury split) rides along in the
      // same transferFrom set. Approve and balance-check the full pull
      // from the LIVE loan (row.principal / startTime go stale after a
      // prior partial re-stamps the accrual clock).
      const [live, latestBlock, borrowerLock] = await Promise.all([
        readLoanLive(publicClient, walletChain.diamondAddress, row.loanId),
        // The contract accrues by block.timestamp — a slow browser
        // clock must not under-approve past the two-day pad.
        publicClient.getBlock({ blockTag: 'latest' }),
        // (The lender NFT's sale-listing lock is deliberately NOT read
        // here any more — Codex #1511 r1 P1: repayPartial has no
        // listing hold on-chain and the buyer's acceptance re-binds to
        // the shrunk principal, so a listing never blocks a partial.)
        // Codex #1500 r4 P1 — the BORROWER position's lock, read live
        // here rather than trusted from the render-time offsetPending
        // branch. `repayPartial` has NO offset guard on chain, so a
        // partial posted after a cross-device offset went live would
        // succeed and shrink the principal the linked offer is pinned
        // to, stranding its escrow until someone cancels. Fail CLOSED:
        // an unreadable lock blocks the partial (this read THROWS).
        readPositionRoute(publicClient, walletChain.positionNft, BigInt(row.borrowerTokenId)),
      ]);
      // The indexer row said Active — but another tab/device may have
      // settled the loan inside its lag window, and repayPartial
      // reverts InvalidLoanStatus after the approval already mined.
      if (live.status !== LOAN_STATUS_ACTIVE) {
        setError(copy.errors.loanAlreadySettled);
        return;
      }
      // A part is taken for a shorter time than the whole debt: the
      // contract's own answer, before any approval (`repaymentWindow`).
      const taken = await repaymentTakenNow({
        client: publicClient,
        diamond: walletChain.diamondAddress,
        loanId: row.loanId,
        live,
        chainNow: latestBlock.timestamp,
      });
      if (!taken.part) {
        setError(taken.whole ? copy.errors.partialPastGrace : copy.errors.pastGrace);
        return;
      }
      // NOTE deliberately NO sale-listing guard here (Codex #1511 r1
      // P1): repayPartial carries no listing hold on-chain, and the
      // buyer's acceptance binds to the loan's CURRENT principal — a
      // partial repayment during a listing shrinks the claim and the
      // pending buyer simply re-signs. The pre-binding UI block that
      // lived here contradicted both.
      if (borrowerLock === LOCK_PRECLOSE_OFFSET) {
        setError(copy.offset.blockedOtherPaths);
        return;
      }
      // A partial equal to the FULL remaining principal is accepted by
      // the contract but leaves the loan Active at principal 0 —
      // settlement (and collateral release) needs the real repay path.
      if (wei >= live.principal) {
        setError(copy.errors.partialOverPrincipal);
        return;
      }
      // repayPartial authorizes the CURRENT borrower-position holder
      // (stored-anchor auth after consolidation) — re-check live so a
      // stale role fails before the approval.
      await assertPositionManagedLive({
        publicClient,
        diamondAddress: walletChain.diamondAddress,
        tokenId: row.borrowerTokenId,
        expectedOwner: address,
      });
      // repayPartial pays the CURRENT lender-position holder DIRECTLY
      // and reverts if that wallet is sanctioned — screen the resolved
      // holder before the approval (full repay stays open: it defers
      // the lender's proceeds to a screened claim instead).
      const lenderHolder = (await readPositionOwner(
        publicClient,
        walletChain.positionNft,
        BigInt(row.lenderTokenId),
      ).catch(() => null)) as string | null;
      if (lenderHolder) {
        const lenderFlagged = await readRecipientBarred(
          publicClient,
          walletChain.diamondAddress,
          lenderHolder as `0x${string}`,
        ).catch(() => false);
        if (lenderFlagged) {
          setError(copy.errors.lenderBlockedPartial);
          return;
        }
      }
      const accrualStart =
        live.interestAccrualStart !== 0n ? live.interestAccrualStart : live.startTime;
      const nowSec = latestBlock.timestamp;
      const elapsed = nowSec > accrualStart ? nowSec - accrualStart : 0n;
      // Interest counts by the second (#3169); +2 days pad for the time the
      // tx may sit pending — the contract pulls only the recomputed accrued,
      // never the pad.
      const accrued = proRataInterestSeconds(
        live.principal,
        live.interestRateBps,
        elapsed + 2n * 86_400n,
      );
      // After the due date the contract also charges the late fee on the
      // principal this payment retires; read two days ahead like the
      // interest, since the fee only rises with time.
      const lateFee = lateFeeOnPrincipalAt(live, wei, nowSec + 2n * 86_400n);
      const required = wei + accrued + lateFee;
      await assertErc20BalanceLive({
        publicClient,
        token: row.lendingAsset as `0x${string}`,
        owner: address,
        amount: required,
        symbol: principalMeta.data.symbol,
      });
      await ensureAllowance({ flow,
            onPrompt: () => setPhase('approving'),
        publicClient,
        walletClient,
        token: row.lendingAsset as `0x${string}`,
        owner: address,
        spender: walletChain.diamondAddress,
        amount: required,
      });
      setPhase('submitting');
      // LATE re-gate (Codex #1511 r10 P1): the entry gate ran before
      // the reads/approval steps above — a buyer acceptance can land
      // during them. Re-check immediately before the protocol write;
      // the on-chain close-out guard that fully closes the signing
      // race is the #1503 PR-E slice.
      {
        const blockedLate = await assertBorrowerSettlementSafe();
        if (blockedLate) {
          setPhase(null);
          setError(blockedLate);
          return;
        }
      }
      await write(flow, 'repayPartial', [BigInt(row.loanId), wei], { loanStep: feeLoanStep });
      setDoneMessage(copy.positions.details.done.partialRepaid);
      setPartialInput('');
      setConfirmingSurface(null);
      void queryClient.invalidateQueries({ queryKey: ['loan'] });
      // The close-early quote (loanLive.calcDue) changes with every
      // partial — without this it keeps quoting the pre-partial figure.
      void queryClient.invalidateQueries({ queryKey: ['loanLive'] });
      // #2461 r2 — the page's amounts come from this read while the loan
      // is open; refresh it with the rest after our own write.
      void queryClient.invalidateQueries({ queryKey: ['loanLiveStatus'] });
      void queryClient.invalidateQueries({ queryKey: ['loanRisk'] });
      void queryClient.invalidateQueries({ queryKey: ['myLoans'] });
    } catch (err) {
      setError(captureTxError(err));
    } finally {
      setPhase(null);
    }
  }

  async function runPreclose() {
    await withApprovals(approvalUi, runPrecloseSteps);
  }

  async function runPrecloseSteps(flow: ApprovalFlow) {
    if (!address || !walletChain || !walletClient || !publicClient || !principalMeta.data) return;
    // NOTE deliberately NO guard for a LIVE/expired listing here
    // (Codex #1511 r2): `precloseDirect` carries no
    // `loanToSaleOfferId` check on-chain — the listing's hold is on
    // the OFFSET path and collateral withdrawal, never the direct
    // close. The ACCEPTED completion window is different (Codex
    // #1511 r4 P1): a close there terminalizes the loan and strands
    // the buyer's recovery completion.
    if (saleCompletionPending || saleHoldResolving) {
      setError(copy.saleHold.completionPaused);
      return;
    }
    // Lock held across the live probe (Codex #1511 r6).
    setPhase('pending');
    {
      const blocked = await assertBorrowerSettlementSafe();
      if (blocked) {
        setPhase(null);
        setError(blocked);
        return;
      }
    }
    setError(null);
    try {
      // The live checks are the shared close-out plan (#126): the wallet
      // re-screen (a Tier-1 entry point), the position NFT, the grace
      // window on the LIVE term, the live status, and the borrower
      // position's offset lock read live — the card's offset branch is a
      // cached read.
      const plan = await planPreclose(
        { publicClient, diamond: walletChain.diamondAddress, holder: address },
        row,
      );
      if (plan.kind === 'refused') {
        setError(plan.reason);
        return;
      }
      // `pull` is always set for an early close; the guard is for the type.
      if (plan.pull) {
        await assertErc20BalanceLive({
          publicClient,
          token: plan.pull.token,
          owner: address,
          amount: plan.pull.approve,
          symbol: principalMeta.data.symbol,
        });
        await ensureAllowance({ flow,
          onPrompt: () => setPhase('approving'),
          publicClient,
          walletClient,
          token: plan.pull.token,
          owner: address,
          spender: walletChain.diamondAddress,
          amount: plan.pull.approve,
        });
      }
      setPhase('submitting');
      // LATE re-gate (Codex #1511 r10 P1): the entry gate ran before
      // the reads/approval steps above — a buyer acceptance can land
      // during them. Re-check immediately before the protocol write;
      // the on-chain close-out guard that fully closes the signing
      // race is the #1503 PR-E slice.
      {
        const blockedLate = await assertBorrowerSettlementSafe();
        if (blockedLate) {
          setPhase(null);
          setError(blockedLate);
          return;
        }
      }
      await write(flow, 'precloseDirect', [BigInt(row.loanId)], { loanStep: feeLoanStep });
      setClosedThisSession(true);
      setDoneMessage(copy.preclose.done);
      setConfirmingSurface(null);
      void queryClient.invalidateQueries({ queryKey: ['loan'] });
      void queryClient.invalidateQueries({ queryKey: ['loanLive'] });
      // #2461 r2 — the page's amounts come from this read while the loan
      // is open; refresh it with the rest after our own write.
      void queryClient.invalidateQueries({ queryKey: ['loanLiveStatus'] });
      void queryClient.invalidateQueries({ queryKey: ['myLoans'] });
      void queryClient.invalidateQueries({ queryKey: ['claimables'] });
    } catch (err) {
      setError(captureTxError(err));
    } finally {
      setPhase(null);
    }
  }

  // NFT collateral is identified by collateralTokenId/quantity — its
  // fungible `collateralAmount` is normally ZERO, so amount alone must
  // not decide "no collateral" (that would hide a real NFT pledge).
  // `loanCollateralShape` holds that rule and the basket one: a basket's
  // single columns are empty by design, so they never decide it either.
  const collateralShape = loanCollateralShape(row, chainCollateral);
  // What needs ONE collateral asset: the add and take-back cards, the
  // grace-period sale, the refinance carry.
  const singleCollateral = collateralShape.kind === 'single';
  const collateralStr = basketLegsText !== null
    ? basketLegsText
    : row.collateralAssetType !== AssetType.ERC20
      ? `NFT ${shortAddress(row.collateralAsset)} #${row.collateralTokenId}`
      : collateral
        ? `${formatTokenAmountExact(row.collateralAmount, collateral.decimals)} ${collateral.symbol}`
        : '…';
  const nftStr = `NFT ${shortAddress(row.lendingAsset)} #${row.tokenId}`;
  // THE DUE DATE THIS PAGE STATES (#2808) — the loan clock's (#668 /
  // #935): the original one moved by the protocol's paused time since the
  // loan started. A live read is preferred (only a healthy, enabled one, for
  // the reasons the maturity gate below spells out), then the indexer's
  // loan-clock dates. A pause in force is still moving the date, and a page
  // with no source that dates the loan says so; neither shows the original
  // date as if it were current.
  const dueFacts = ((): ReturnType<typeof rowDeadline> => {
    const src =
      loanLiveEnabled && loanLive.data && !loanLive.isError
        ? { live: loanLive.data.live, now: loanLiveNowSec ?? loanLive.data.chainNow }
        : bannerTermsData && !bannerTerms.isError
          ? { live: bannerTermsData.live, now: BigInt(bannerNowSec) }
          : null;
    if (!src) return rowDeadline(row);
    const originalMaturity = Number(originalLoanEndTimeOf(src.live));
    const pauseCredit = Number(pauseCreditOf(src.live, src.now));
    if (pauseInForceAt(src.live.pauseLog, src.now)) {
      return { kind: 'paused', originalMaturity, pauseCredit };
    }
    return {
      kind: 'known',
      maturity: originalMaturity + pauseCredit,
      originalMaturity,
      pauseCredit,
    };
  })();
  // A rental's paid use is NOT extended by a pause (rent is charged per
  // elapsed day), so its "ends" date stays the original one; only its
  // late-fee and default deadlines move, which the repay gates read live.
  const dueDate = isRental
    ? formatDate(row.startTime + row.durationDays * 86_400)
    : dueFacts.kind === 'known'
      ? formatDate(dueFacts.maturity)
      : dueFacts.kind === 'paused'
        ? copy.positions.details.dueDatePaused
        : copy.positions.details.dueDateUnknown;
  const dueMovedBy =
    !isRental && dueFacts.kind !== 'unknown' && dueFacts.pauseCredit > 0
      ? copy.positions.details.dueMovedByPause(
          formatDate(dueFacts.originalMaturity),
          formatExactSpan(dueFacts.pauseCredit),
        )
      : null;
  // #1235/#1236 — the borrower's early-close and refinance windows
  // extend THROUGH the grace period since contract #1189 (both charge
  // the repay-parity late fee there; strictly past grace they revert).
  // Judged by chain time against the LIVE term fields. While the
  // grace bucket is still loading, degrade to the pre-grace boundary
  // (conservative: the surface appears once the bucket lands — it
  // never lingers past the real window).
  const liveEndTime = loanLive.data
    ? loanEndTimeOf(loanLive.data.live, loanLive.data.chainNow)
    : null;
  const livePastDue =
    liveEndTime !== null && loanLive.data!.chainNow > liveEndTime;
  const liveWithinGraceWindow =
    liveEndTime !== null &&
    loanLive.data!.chainNow <= liveEndTime + (grace.data ?? 0n);

  const actionLabel =
    action === 'repay'
      ? isRental
        ? copy.positions.details.actions.closeRental
        : copy.positions.details.actions.repay
      : action === 'claim-borrower'
        ? isRental
          ? copy.positions.details.actions.claimBuffer
          : row.status === 'repaid'
            ? copy.positions.details.actions.claimCollateral
            : // defaulted/liquidated surplus OR internal-match residual —
              // it may be zero, so never promise it.
              copy.positions.details.actions.claimResidual
        : action === 'claim-lender'
          ? isRental
            ? copy.positions.details.actions.claimFeesNft
            : properClose
              ? copy.positions.details.actions.claimFunds
              : copy.positions.details.actions.claimRecovered
          : null;

  const claimPayoutText =
    action === 'claim-lender'
      ? lenderClaimText
      : action === 'claim-borrower'
        ? borrowerClaimText
        : null;
  // #2373 r1 — an unknown payout is STATED, never silently dropped. The
  // claim itself stays available: it pays the on-chain entitlement whatever
  // this read managed, and blocking a payout on an informational read would
  // trap funds behind an RPC hiccup.
  const claimRead =
    action === 'claim-lender'
      ? lenderClaim
      : action === 'claim-borrower'
        ? borrowerClaim
        : null;
  // #2373 r2 — a read that CONFIRMED there is nothing on this side
  // (`data === null`) is not a read that failed. It gets its own state, and
  // the claim button stands down rather than offer a transaction the
  // preflight would refuse.
  const claimPayoutState: 'ready' | 'checking' | 'unconfirmed' | 'none' | null =
    claimRead === null
      ? null
      : claimRead.isError
        ? 'unconfirmed'
        : claimRead.data === null
          ? 'none'
          : claimPayoutText
            ? 'ready'
            : 'checking';

  // #2373 r5 — when the payout is not known, the confirmation says so
  // (checking / could not confirm / nothing waiting) rather than falling back
  // to a generic description that reads like an answer.
  const claimReceiveUnknown =
    claimPayoutState === 'checking'
      ? copy.positions.details.youWillReceiveChecking
      : claimPayoutState === 'unconfirmed'
        ? copy.positions.details.payoutUnconfirmed
        : claimPayoutState === 'none'
          ? copy.positions.details.nothingWaiting
          : null;

  // Six-row receipt for the pending position write — same shape and
  // rows as every create/accept flow (WebsiteReadme intended-behaviour).
  const actionReceipt: ReceiptData | null =
    action === 'repay'
      ? {
          youReceive: isRental
            ? copy.positions.details.receipt.bufferBack
            : collateralLine(collateralShape, {
                known: () => copy.positions.details.collateralBackAfterRepay(collateralStr),
                none: copy.positions.details.receipt.noCollateralBack,
                unread: copy.positions.details.collateralUnread,
              }),
          youLock: copy.positions.details.receipt.nothingNew,
          youMayOwe: isRental
            ? copy.positions.details.receipt.oweRentalPrepaid
            : copy.positions.details.owedPrincipalPlusInterest(principalStr),
          youCanLose: copy.positions.details.receipt.loseNothingBeyondOwed,
          fees: copy.positions.details.receipt.feesRepay,
          whenThisEnds: copy.positions.details.receipt.endsRepay,
        }
      : action === 'claim-borrower'
        ? {
            // #2373 r6 — a known-unknown state wins over retained text: a
            // failed background refetch keeps the old data while the page
            // already says the payout could not be confirmed.
            youReceive: receiptPayout(claimReceiveUnknown, borrowerClaimText) ??
              (isRental
              ? copy.positions.details.receipt.bufferBackShort
              : row.status === 'repaid'
                ? collateralLine(collateralShape, {
                    // A closed basket's legs are what is still recorded, not
                    // this side's share of them.
                    known: () =>
                      collateralShape.kind === 'basket'
                        ? copy.positions.details.basketBackClosed
                        : copy.positions.details.collateralBackPlain(collateralStr),
                    none: copy.positions.details.receipt.owedNoCollateral,
                    unread: copy.positions.details.collateralUnread,
                  })
                : row.status === 'internal_matched'
                  ? copy.positions.details.receipt.internalResidual
                  : copy.positions.details.receipt.liquidationResidual),
            youLock: copy.positions.details.receipt.nothing,
            youMayOwe: copy.positions.details.receipt.nothing,
            youCanLose: claimPayoutText?.canLose ?? copy.positions.details.receipt.nothing,
            fees: copy.positions.details.receipt.feesNone,
            whenThisEnds: `${copy.positions.details.receipt.endsClaim} ${claimPaysText}`,
          }
        : action === 'claim-lender'
          ? {
              youReceive: receiptPayout(claimReceiveUnknown, lenderClaimText) ??
                (isRental
                ? copy.positions.details.receipt.rentalFeesAndNft
                : row.status === 'internal_matched'
                  ? // #2453 — matching pays the recorded proceeds, not
                    // principal plus interest, and the live principal is
                    // zero by now: name no figure here.
                    copy.positions.details.receiveInternalMatchProceeds
                  : properClose
                  ? copy.positions.details.principalPlusInterest(principalStr)
                  : // Liquid-collateral defaults settle by SWAP — the
                    // lender's claim pays proceeds in the loan asset,
                    // not the collateral itself. Only in-kind (illiquid)
                    // paths hand over the raw collateral, so promise
                    // neither specifically.
                    collateralLine(collateralShape, {
                      known: () =>
                        collateralShape.kind === 'basket'
                          ? copy.positions.details.basketRecovered(principal?.symbol ?? copy.positions.details.loanAssetFallback)
                          : copy.positions.details.recoveredSummary(principal?.symbol ?? copy.positions.details.loanAssetFallback, collateralStr),
                      none: copy.positions.details.receipt.recoveredNoCollateral,
                      unread: copy.positions.details.collateralUnread,
                    })),
              youLock: copy.positions.details.receipt.nothing,
              youMayOwe: copy.positions.details.receipt.nothing,
              youCanLose: claimPayoutText?.canLose ?? copy.positions.details.receipt.nothing,
              fees: properClose && !isRental
                ? copy.positions.details.receipt.feesYield
                : isRental
                  ? copy.positions.details.receipt.feesRental
                  : copy.positions.details.receipt.feesNone,
              whenThisEnds: `${copy.positions.details.receipt.endsClaim} ${claimPaysText}`,
            }
          : null;

  // #2406 r1/r3 — the pending card is keyed to the request's CREATOR (the
  // only wallet that can cancel it) once verified; while it loads, to the
  // viewer's own scan (a request found there is theirs) or the current
  // borrower-position holder — never to the loan's original borrower, who
  // may have transferred the position.
  const refiCardVisible =
    refi.offerId !== null &&
    !isRental &&
    address !== undefined &&
    (refi.state
      ? address.toLowerCase() === refi.state.creator.toLowerCase()
      : refi.fromOwnScan ||
        (freshBorrowerOwner !== undefined &&
          freshBorrowerOwner !== 'burned' &&
          address.toLowerCase() === freshBorrowerOwner.toLowerCase()));

  /** #3721 — whether the connected wallet holds a position token now. The
   *  owner comes from `freshData(nftOwners)`: a failed refetch disqualifies
   *  the cached owner (TanStack keeps it through the error), so a former
   *  holder is never shown an approval as theirs. A retired token or an
   *  unread owner is not held. */
  const walletHoldsToken = (owner: string | undefined) =>
    owner !== undefined &&
    owner !== 'burned' &&
    address !== undefined &&
    owner.toLowerCase() === address.toLowerCase();

  // The headline says "you" only for the wallet's own position.
  const titleRole = actingFor ? 'viewer' : role;

  return (
    <div className="stack">
      <div className="spread">
        <div>
          <h1 className="page-title">
            {isRental ? copy.positions.details.titleRental : copy.positions.details.titleLoan} #{row.loanId}
          </h1>
          <p className="muted" style={{ margin: 0 }}>
            {isRental
              ? titleRole === 'borrower'
                ? copy.positions.details.youRent(nftStr)
                : titleRole === 'lender'
                  ? copy.positions.details.nftRentedOut(nftStr)
                  : copy.positions.details.nftRentalBetween(nftStr)
              : titleRole === 'borrower'
                ? lentStr === null
                  ? copy.positions.details.positionBorrowedAmountUnknown
                  : copy.positions.details.positionBorrowed(lentStr)
                : titleRole === 'lender'
                  ? lentStr === null
                    ? copy.positions.details.positionLentAmountUnknown
                    : copy.positions.details.positionLent(lentStr)
                  : lentStr === null
                    ? copy.positions.details.loanBetweenAmountUnknown
                    : copy.positions.details.loanBetween(lentStr)}
          </p>
        </div>
        <span className={`badge badge-${view.badge}`}>{loanStateLabel(view, copy.loanState)}</span>
      </div>

      {actingFor ? (
        <div className="banner banner-info" role="note" data-testid="acting-for">
          <span className="banner-body" style={{ overflowWrap: 'anywhere' }}>
            {copy.positions.details.acting.banner(actingFor)}
          </span>
        </div>
      ) : null}
      {replacedBy ? (
        <div className="banner banner-warn" role="note" data-testid="replaced-by">
          <span className="banner-body" style={{ overflowWrap: 'anywhere' }}>
            {copy.errors.accountManagedElsewhere(replacedBy)}
          </span>
        </div>
      ) : null}

      {/* #3721 — a position token this wallet holds that carries a
          transfer approval: who, what it can do, and its removal. */}
      <PositionApprovalNotice
        tokenId={row.lenderTokenId}
        side="lender"
        held={walletHoldsToken(freshData(nftOwners)?.lenderOwner)}
      />
      <PositionApprovalNotice
        tokenId={row.borrowerTokenId}
        side="borrower"
        held={walletHoldsToken(freshData(nftOwners)?.borrowerOwner)}
      />

      {statusIsReconciled &&
      row.status !== 'active' &&
      row.status !== 'fallback_pending' ? (
        // OBS-2 (#988) — the badge above shows the LIVE on-chain state,
        // which is ahead of the Positions list. Say so, or the mismatch
        // reads as a bug. TERMINAL reconciliations only: the copy says
        // the position "closed on-chain", which is wrong both for the
        // fallback-cure direction (back to active) and for a live
        // FallbackPending (curable — repay/top-up still offered).
        <div className="banner banner-info" role="status">
          <span className="banner-body">{copy.positions.settledAhead}</span>
        </div>
      ) : null}

      {showGraceBanner ? (
        // UX-004 — the past-due countdown. role="alert": this is the
        // one moment on the page where losing collateral is imminent.
        <div className="banner banner-danger" role="alert">
          {/* Role-branched three ways (Codex #1166 r3): a viewer — no
              wallet, neither position, or owner read still checking —
              must never be told to repay a loan they can't repay. */}
          <span className="banner-body">
            {gracePhase === 'unknown'
              ? role === 'lender'
                ? copy.positions.graceUnknownLender
                : role === 'borrower'
                  ? copy.positions.graceUnknownBorrower
                  : copy.positions.graceUnknownViewer
              : gracePhase === 'countdown'
                ? role === 'lender'
                  ? copy.positions.graceCountdownLender(formatRemaining(graceRemaining!))
                  : role === 'borrower'
                    ? copy.positions.graceCountdownBorrower(formatRemaining(graceRemaining!))
                    : copy.positions.graceCountdownViewer(formatRemaining(graceRemaining!))
                : gracePhase === 'waits'
                  ? role === 'borrower'
                    ? copy.positions.graceWaitsBorrower
                    : copy.positions.graceWaitsOther
                : role === 'lender'
                  ? copy.positions.graceOverLender
                  : role === 'borrower'
                    ? gracePhase === 'full-only'
                      ? copy.positions.graceFullOnlyBorrower
                      : copy.positions.graceOverBorrower
                    : copy.positions.graceOverViewer}
          </span>
        </div>
      ) : showFallbackCureBanner ? (
        <div className="banner banner-danger" role="alert">
          <span className="banner-body">{copy.positions.fallbackCureBorrower}</span>
        </div>
      ) : null}

      {/* #3538 — any viewer: a failed sale changes nothing on the loan, so
          nothing else on the page shows it. A rental has no such sale. */}
      {effectivelyActive && !loanIsRental && readClient && loan.data ? (
        <FailedSaleBanner
          queryKey={['failedSaleNotice', readChain.chainId, loan.data.loanId]}
          read={() => readFailedSaleNotice(readClient, readChain.diamondAddress, BigInt(loan.data!.loanId))}
          refetchInterval={tipAware('failedSaleNotice', 60_000, Boolean(readChain.wsUrl))}
        />
      ) : null}

      <section className="card">
        <dl className="receipt" style={{ margin: 0 }}>
          <div className="receipt-row">
            <dt>{copy.positions.details.labels.locked}</dt>
            <dd>
              {isRental
                ? copy.positions.details.nftStaysVault(nftStr, singleCollateral ? copy.positions.details.vaultCollateralSuffix(collateralStr) : '')
                : lockedCollateralLine({
                    held: collateralShape.kind,
                    status: row.status,
                    collateral: collateralStr,
                    labels: copy.positions.details,
                  })}
            </dd>
          </div>
          <div className="receipt-row">
            <dt>{copy.positions.details.labels.owed}</dt>
            <dd>
              {isRental
                ? copy.positions.details.owedRentalPrepaid
                : loanOver
                  ? row.status === 'repaid'
                    ? // #2453 — repaid in full means the whole INITIATED
                      // principal; the live one is only what was left
                      // before the last payment.
                      lentStr === null
                      ? copy.positions.owedRepaidAmountUnknown
                      : copy.positions.owedRepaid(lentStr)
                    : row.status === 'defaulted' || row.status === 'liquidated'
                      ? // What the lender side recovered is not known here, so
                        // the line says only that the loan was settled.
                        copy.positions.owedDefaulted
                      : row.status === 'internal_matched'
                        ? // #2466 — closed by the match, but not settled:
                          // it settles only once its claims are collected.
                          copy.positions.owedInternalMatched
                        : copy.positions.owedClosed
                  : copy.positions.details.owedPrincipalUpToInterest(principalStr, interestStr)}
            </dd>
          </div>
          <div className="receipt-row">
            <dt>{copy.positions.details.labels.terms}</dt>
            <dd data-testid="position-terms">
              {isRental
                ? copy.positions.details.termsRental(
                    formatDurationDays(row.durationDays),
                    dueDate,
                  )
                : copy.positions.details.termsLoan(
                    formatBpsAsPercent(row.interestRateBps),
                    formatDurationDays(row.durationDays),
                    dueDate,
                  )}
            </dd>
          </div>
          {dueMovedBy !== null ? (
            <div className="receipt-row" data-testid="position-due-moved">
              <dt>{copy.positions.details.labels.dueMoved}</dt>
              <dd>{dueMovedBy}</dd>
            </div>
          ) : null}
          {!isRental &&
          feeEnt.data?.stamped &&
          (feeEnt.data.borrowerMode === FEE_MODE_FULL ||
            feeEnt.data.lenderMode === FEE_MODE_FULL ||
            tariffWasPaid(feeEnt.data) !== false) ? (
            // #1355 — per-party VPFI fee-mode stamps + absorbed
            // tariffs. Rendered only when a party paid the Full
            // tariff, or when that could not be read — the default HoldOnly/None stamps carry no
            // information a user acts on here.
            <div className="receipt-row">
              <dt>{copy.tariff.sectionTitle}</dt>
              <dd>
                {copy.tariff.borrowerModeLabel}:{' '}
                {feeModeWord(feeEnt.data.borrowerMode)}
                {feeEnt.data.borrowerTariffPaid > 0n
                  ? ` (${copy.tariff.tariffPaidLine(
                      formatTokenAmountExact(feeEnt.data.borrowerTariffPaid, VPFI_DECIMALS),
                    )})`
                  : ''}
                {' · '}
                {copy.tariff.lenderModeLabel}:{' '}
                {feeModeWord(feeEnt.data.lenderMode)}
                {feeEnt.data.lenderTariffPaid > 0n
                  ? ` (${copy.tariff.tariffPaidLine(
                      formatTokenAmountExact(feeEnt.data.lenderTariffPaid, VPFI_DECIMALS),
                    )})`
                  : feeEnt.data.lenderPaidAtOpen === null
                    ? ` (${copy.tariff.lenderPaidUnread})`
                    : feeEnt.data.lenderPaidAtOpen > 0n
                      ? ` (${copy.tariff.lenderPlanEnded(
                          formatTokenAmountExact(feeEnt.data.lenderPaidAtOpen, VPFI_DECIMALS),
                        )})`
                      : ''}
                {feeEnt.data.lenderMode === FEE_MODE_FULL ? (
                  <>
                    {' '}
                    <span className="muted">{copy.tariff.nftTravelNote}</span>
                  </>
                ) : null}
              </dd>
            </div>
          ) : null}
          {isAdvanced && (role === 'borrower' || role === 'lender') ? (
            // Position control travels with this NFT — the id links
            // to the verifier so its holder can prove (or a buyer can
            // check) exactly what it controls.
            <div className="receipt-row">
              <dt>{copy.positionLookup.positionRowLabel}</dt>
              <dd>
                <Link
                  // #4358 — the network is named in the link: token ids
                  // repeat across networks.
                  to={`/positions/token/${readChain.chainId}/${role === 'lender' ? row.lenderTokenId : row.borrowerTokenId}`}
                >
                  #{role === 'lender' ? row.lenderTokenId : row.borrowerTokenId}
                </Link>{' '}
                <PositionTokenShort
                  tokenId={role === 'lender' ? row.lenderTokenId : row.borrowerTokenId}
                  chainId={readChain.chainId}
                  networkName={readChain.name}
                />{' '}
                <span className="muted">
                  {copy.positionLookup.positionRowNote(role)}
                </span>
              </dd>
            </div>
          ) : null}
          {!isRental && row.status === 'active' && !risk.data ? (
            // A missing risk read must LOOK missing — hiding the row
            // would render a possibly-liquidatable loan as complete.
            <div className="receipt-row">
              <dt>{copy.positions.details.labels.health}</dt>
              <dd>
                {risk.isError
                  ? copy.positions.details.healthReadFailed
                  : copy.positions.details.healthChecking}
              </dd>
            </div>
          ) : null}
          {!isRental && row.status === 'active' && risk.data ? (
            <div className="receipt-row">
              <dt>{copy.positions.details.labels.health}</dt>
              <dd>
                {risk.data.priced ? (
                  <>
                    <span className={`badge badge-${healthView(risk.data).badge}`}>
                      {healthView(risk.data).label}
                    </span>{' '}
                    {copy.risk.explain}
                    {isAdvanced ? (
                      <>
                        {' '}
                        <span className="muted">
                          {healthDetailText(healthView(risk.data))}
                        </span>
                      </>
                    ) : null}
                    {risk.data.onePriceSourceUntil !== undefined ? (
                      <p className="muted" data-testid="position-one-price-source">
                        {copy.risk.onePriceSource(formatDateTime(Number(risk.data.onePriceSourceUntil)))}
                      </p>
                    ) : null}
                  </>
                ) : (
                  copy.risk.notPriced
                )}
              </dd>
            </div>
          ) : null}
          {/* #2531 — next to the health factor, so advanced only, like the
              ratio it is derived from. Shown only from a read whose latest
              refresh succeeded (`useLoanRisk` drops a stale answer); when
              the read failed, the health row above says so and no price is
              stated. */}
          {!isRental && row.status === 'active' && risk.data && isAdvanced ? (
            <div className="receipt-row" data-testid="position-liquidation-price">
              <dt>{copy.positions.details.labels.liquidationPrice}</dt>
              <dd>
                {liquidationPriceText(
                  risk.data,
                  collateralIsNft ? undefined : collateralMeta.data?.symbol,
                )}
              </dd>
            </div>
          ) : null}
          {/* UX3-010 — the risk colour reads as a warning, so it stays on
              the "if nothing happens" consequence and on an adverse outcome
              (default, liquidation), and comes off a loan that closed
              normally: "The borrower repaid" is not a warning. */}
          <div
            className={`receipt-row ${
              loanOver && row.status !== 'defaulted' && row.status !== 'liquidated'
                ? ''
                : 'receipt-risk'
            }`}
          >
            <dt>{loanOver ? copy.positions.details.labels.whatNext : copy.positions.details.labels.ifNothing}</dt>
            <dd>
              {loanOver
                ? isRental
                  ? copy.positions.whatNextRentalEnded
                  : row.status === 'repaid'
                    ? role === 'borrower'
                      ? copy.positions.whatNextRepaidBorrower
                      : role === 'lender'
                        ? copy.positions.whatNextRepaidLender
                        : copy.positions.whatNextRepaidViewer
                    : row.status === 'defaulted' || row.status === 'liquidated'
                      ? role === 'borrower'
                        ? copy.positions.whatNextDefaultedBorrower
                        : role === 'lender'
                          ? copy.positions.whatNextDefaultedLender
                          : copy.positions.whatNextDefaultedViewer
                      : row.status === 'internal_matched'
                        ? role === 'borrower'
                          ? copy.positions.whatNextInternalMatchBorrower
                          : role === 'lender'
                            ? copy.positions.whatNextInternalMatchLender
                            : copy.positions.whatNextInternalMatchViewer
                        : copy.positions.whatNextClosed
                : isRental
                  ? role === 'borrower'
                    ? copy.positions.details.whatIfNothingRentalRenter
                    : role === 'lender'
                      ? copy.positions.details.whatIfNothingRentalOwner
                      : copy.positions.details.whatIfNothingRentalViewer
                  : role === 'borrower'
                    ? copy.positions.whatIfNothingBorrower(
                        collateral?.symbol ?? copy.positions.details.lockedSymbolFallback,
                        graceLengthStr ? `${graceLengthStr} ` : '',
                      )
                    : role === 'lender'
                      ? copy.positions.whatIfNothingLender(graceLengthStr ? `${graceLengthStr} ` : '')
                      : // #1166 live-review follow-up — a wallet holding
                        // neither position is never addressed as a party.
                        copy.positions.whatIfNothingViewer(graceLengthStr ? `${graceLengthStr} ` : '')}
            </dd>
          </div>
        </dl>
      </section>

      {/* #2524 — the current interest period of a loan on a schedule:
          deadline, grace, what is owed, and what can happen once the
          grace is over. Mounted while the page's cadence is unknown too
          (the card reads its own and shows nothing for a loan with no
          schedule), never once a read has said "no schedule". */}
      {row.status === 'active' && !closedThisSession && !isRental ? (
        <PeriodicInterestCard
          loanId={row.loanId}
          role={role === 'borrower' || role === 'lender' ? role : 'viewer'}
          principal={principal}
          enabled={pageCadence !== 0}
          scheduled={pageCadence !== undefined && pageCadence !== 0}
          feeLoanStep={feeLoanStep}
          busy={busy}
          setBusy={setBusy}
        />
      ) : null}

      {/* #1033 — one-line alerts nudge: deadlines happen while the
          site is closed, and the borrower on an active loan is the
          person who most needs to hear about them. */}
      {role === 'borrower' &&
      !actingFor &&
      row.status === 'active' &&
      !closedThisSession &&
      !isRental ? (
        <p className="muted" style={{ margin: 0 }}>
          <Link to="/settings">{copy.alerts.loanNudge}</Link>
        </p>
      ) : null}

      {/* Early-repayment CHOOSER (FunctionalSpecs §8) — every way out
          of an active loan named in one place, in BOTH modes, before
          any flow opens. Hidden while an offset is live (the pending
          card below owns the story then) and once grace is verifiably
          over (every borrower door is shut). */}
      {/* Borrower-side listing-hold notice — rendered on the CHAIN's
          say-so (the teardown probe), so a listing made by the lender
          on any device shows here. Sits above the chooser: it is the
          "why" for the held collateral withdrawal. */}
      {role === 'borrower' &&
      !closedThisSession &&
      !isRental &&
      // The latched confirmation must not outlive the loan (Codex
      // #1511 r7): once the reconciled status is terminal there is no
      // action window to talk about.
      row.status === 'active' &&
      (saleListingHeld || saleHoldCleared) ? (
        <SaleListingHoldCard
          loanId={loanId}
          state={saleHold.data ?? 'unknown'}
          cleared={saleHoldCleared}
          confirmOpen={confirmingSurface === 'sale-teardown'}
          onOpenConfirm={() => setConfirmingSurface('sale-teardown')}
          onCloseConfirm={() =>
            setConfirmingSurface((s) => (s === 'sale-teardown' ? null : s))
          }
          busy={busy}
          setBusy={setBusy}
          onCleared={() => {
            // Latch only if the loan is still LIVE post-mining (Codex
            // #1511 r10): a terminal transition between the render-time
            // read and the receipt means the teardown took the
            // seller-hygiene branch — no cooldown was stamped, so the
            // action-window confirmation would be false. Left
            // unlatched, the card simply unmounts on the refetch.
            //
            // "Live" is Active OR FallbackPending, matching the
            // contract exactly: teardownStaleSaleListing routes both to
            // teardownExpired, which stamps the relist cooldown. An
            // Active-only test would swallow the success confirmation
            // for a loan that slipped into fallback while the review
            // was open — a cleanup that really did run, and really did
            // start the borrower's window.
            // Bind the whole continuation to the chain this card was
            // RENDERED on. Read from the closure, never from the ref:
            // onCleared fires only after the teardown tx has mined, so
            // a switch during that (multi-second) write has ALREADY
            // moved the ref — snapshotting it here would compare the
            // new chain against itself and always pass. The running
            // freeOptions instance still holds this render's callback,
            // so this value is the pre-switch chain, which is exactly
            // what the ref must be compared against.
            const startedOnChainId = readChain.chainId;
            void (async () => {
              try {
                if (!publicClient || !walletChain) return;
                if (saleHoldChainRef.current !== startedOnChainId) return;
                const live = await readLoanLive(
                  publicClient,
                  walletChain.diamondAddress,
                  row.loanId,
                );
                if (saleHoldChainRef.current !== startedOnChainId) return;
                const st = Number(live.status);
                if (
                  st === LOAN_STATUS_ACTIVE ||
                  st === LoanStatus.FallbackPending
                ) {
                  setSaleHoldCleared(true);
                }
              } catch {
                // Unverifiable → stay unlatched (fail closed).
              }
            })();
          }}
        />
      ) : null}
      {/* #4537 C4 round 2 — basket collateral held for the borrower's side
          after a close-out (in kind, or a holder's exit or full swap-to-repay
          that ended the loan Repaid, Codex #4824 r9), on every status the
          borrower claim runs on. Read-only: the borrower's ordinary claim
          on this page is what releases it (there is no separate entry, Codex
          #4824 r4), so the card hides once that claim has finished the side
          this session; while a token refuses its share, card and claim stay.
          It reads the chain's own record and renders nothing when none is
          held. */}
      <BasketRestHeldCard
        loanId={loanId}
        enabled={
          (isBorrowerHolder || borrowerRight === 'managed') &&
          !claimed.borrower &&
          borrowerClaimableStatus(row.status)
        }
        actingFor={borrowerRight === 'managed' ? (freshOwners?.borrowerOwner ?? null) : null}
      />

      {/* #4537 C4 (Codex #4824 r5) — basket collateral still recorded for
          the lender's side because a leg's token refused the move at the
          lender's claim. Read from the chain's own record whatever the
          loan's status (it may already read Settled); renders nothing when
          no slice is recorded. The retry is `claimBasketSlices`. */}
      <BasketSlicesCard
        loanId={loanId}
        enabled={(isLenderHolder || lenderRight === 'managed') && row.status !== 'active'}
        actingFor={lenderRight === 'managed' ? (freshOwners?.lenderOwner ?? null) : null}
        done={slicesDone}
        onCollected={(outcome) => {
          setSlicesDone((d) => addSliceOutcome(d, outcome));
          // The claim's own line may point at shares this one collected.
          setDoneMessage(null);
        }}
        confirmOpen={confirmingSurface === 'basket-slices'}
        onOpenConfirm={() => setConfirmingSurface('basket-slices')}
        onCloseConfirm={() => setConfirmingSurface((s) => (s === 'basket-slices' ? null : s))}
        busy={busy}
        setBusy={setBusy}
      />

      {/* Payments the lending token refused, still in their payer's vault. A
          claim does not bring them, and a sale is refused while one waits.
          Renders nothing when none waits. */}
      <WaitingPaymentsCard
        loanId={loanId}
        borrower={row.borrower}
        enabled={isLenderHolder}
        confirming={confirmingSurface === 'waiting-payment'}
        onOpenConfirm={() => setConfirmingSurface('waiting-payment')}
        onCloseConfirm={() => setConfirmingSurface((s) => (s === 'waiting-payment' ? null : s))}
        busy={busy}
        setBusy={setBusy}
      />

      {/* #1557 — ONE rule, shared with the live review drive's mirror. */}
      {earlyRepayChooserRenders({
        viewerIsBorrower: role === 'borrower' && !actingFor,
        active: row.status === 'active',
        closedThisSession,
        rental: isRental,
        offsetPending: offsetPend.pending,
        graceVerifiablyOver,
      }) ? (
        <EarlyRepayOptionsCard
          isAdvanced={isAdvanced}
          onSwitchToAdvanced={() => setMode('advanced')}
          partialAllowed={row.allowsPartialRepay}
          useFullTermInterest={
            loanLive.data?.live.useFullTermInterest ??
            liveStatus.data?.useFullTermInterest
          }
          // Chain-anchored only (Codex #1500 r2): the device clock or
          // a lagging indexer row must never mark a path expired while
          // the chain-authoritative cards below still permit it. With
          // no live read in hand the hint stays false — the target
          // cards enforce the real gates.
          pastDueHint={
            loanLive.data
              ? loanLive.data.chainNow >
                loanEndTimeOf(loanLive.data.live, loanLive.data.chainNow)
              : bannerTermsData
                ? BigInt(bannerTermsData.chainNow) >
                  loanEndTimeOf(
                    bannerTermsData.live,
                    BigInt(bannerTermsData.chainNow),
                  )
                : false
          }
          handoverPossible={handoverPossible(row.collateralAssetType)}
          refinancePending={refinanceBlocking}
          refinanceCheck={refiCheck}
          refinanceEligible={Boolean(
            address && address.toLowerCase() === row.borrower.toLowerCase(),
          )}
          saleCompletionPending={saleCompletionPending}
          saleHoldChecking={saleHoldResolving}
        />
      ) : null}

      {role === 'borrower' &&
      (row.status === 'active' || row.status === 'fallback_pending') &&
      !closedThisSession &&
      !isRental &&
      singleCollateral &&
      collateral ? (
        <section className="card">
          <div className="card-title">
            <ShieldPlus aria-hidden />
            <h3 style={{ margin: 0 }}>{copy.positions.details.addCollateral.title}</h3>
          </div>
          <p className="muted">
            {copy.positions.details.toppingUp(collateral.symbol)}
          </p>
          <div className="cluster">
            <input
              aria-label={copy.positions.details.addCollateral.amountAria}
              className="input"
              style={{ flex: 1 }}
              inputMode="decimal"
              placeholder="0.0"
              value={collateralInput}
              onChange={(e) => setCollateralInput(e.target.value.trim())}
            />
            <button
              type="button"
              className="btn btn-secondary"
              disabled={
                busy ||
                !onSupportedChain ||
                !walletClient ||
                !publicClient ||
                !sanctionsClear ||
                collateralInputWei === null ||
                // balance still loading → over-balance can't be judged
                // yet, so hold the button rather than let a short
                // wallet through to a doomed approval.
                collateralBalance.data === undefined ||
                collateralOverBalance
              }
              onClick={() => setConfirmingSurface('collateral')}
            >
              {copy.positions.details.addCollateral.button}
            </button>
          </div>
          <AmountPrecisionHint
            value={collateralInput}
            decimals={collateral.decimals}
            symbol={collateral.symbol}
          />
          {collateralOverBalance ? (
            <p className="field-hint" style={{ color: 'var(--danger)', marginTop: 8 }}>
              {collateralInputWei !== null && collateralBalance.data !== undefined
                ? copy.errors.needMoreBy(
                    formatTokenAmountExact(
                      collateralInputWei - collateralBalance.data,
                      collateral.decimals,
                    ),
                    collateral.symbol,
                  )
                : copy.errors.needMore(collateral.symbol)}
            </p>
          ) : null}
          {confirmingSurface === 'collateral' && collateralInputWei !== null ? (
            <div style={{ marginTop: 16 }}>
              <ConfirmReceipt
                busy={busy}
                confirmLabel={copy.positions.details.addCollateral.confirm}
                onBack={() => setConfirmingSurface(null)}
                onConfirm={() => void runAddCollateral()}
                data={{
                  youReceive:
                    row.status === 'fallback_pending'
                      ? copy.positions.details.addCollateral.receiveFallbackCure
                      : risk.data?.priced && !risk.isError
                        ? copy.positions.details.addCollateral.receiveSafer
                        : copy.positions.details.addCollateral.receiveMoreCollateral,
                  youLock: copy.positions.details.addCollateralReceipt(collateralInput, collateral.symbol),
                  youMayOwe: copy.positions.details.addCollateral.oweNothingMore,
                  youCanLose:
                    row.status === 'fallback_pending'
                      ? copy.positions.details.addCollateral.loseFallback
                      : copy.positions.details.addCollateral.loseNormal,
                  fees: copy.positions.details.receipt.feesNone,
                  whenThisEnds: copy.positions.details.addCollateral.endsImmediately,
                }}
              >
                {actingNote}
                {row.status === 'active' && risk.data && !risk.data.priced ? (
                  <p className="muted" style={{ margin: '0 0 12px' }}>
                    {copy.positions.details.addCollateral.healthUnknown}
                  </p>
                ) : null}
                {row.status === 'fallback_pending' ? (
                  // A fallback-pending top-up CURES only if it restores
                  // the loan's required health thresholds — a partial
                  // top-up leaves the lender able to claim AND puts the
                  // added collateral at stake. Never let the generic
                  // "safer now" copy stand alone here.
                  <div className="banner banner-warn" role="alert" style={{ marginBottom: 12 }}>
                    <span className="banner-body">
                      {copy.positions.details.addCollateral.fallbackWarn}
                    </span>
                  </div>
                ) : null}
                {saleAcceptedOnFallback ? (
                  // The OTHER cure needs the same disclosure. A top-up
                  // big enough to cure returns the loan to Active,
                  // which is exactly the condition the stranded sale
                  // was waiting on — so this signature can hand the
                  // lender position to a buyer. The repay review says
                  // so; this one must too, or the consequence lands
                  // only on whichever cure the borrower happens not to
                  // pick.
                  <div className="banner banner-warn" role="alert" style={{ marginBottom: 12 }}>
                    <span className="banner-body">
                      {copy.saleHold.acceptedOnFallback}
                    </span>
                  </div>
                ) : null}
              </ConfirmReceipt>
            </div>
          ) : null}
        </section>
      ) : null}

      {isBorrowerHolder &&
      // #2389 r5 — the RECONCILED active state, as the ceiling query
      // uses: a fallback loan the live read confirms cured to Active
      // is open again, and the indexer must not withhold the action.
      effectivelyActive &&
      // #2389 r1 — the indexed row can lag a repay, default or
      // liquidation made elsewhere; once the live read says the loan is
      // no longer Active the card goes, rather than telling the borrower
      // an open loan needs all its collateral.
      !liveSaysNotActive &&
      !closedThisSession &&
      !isRental &&
      !collateralIsNft &&
      singleCollateral &&
      // #2389 r8 — a token-details failure keeps the card, with that
      // said, rather than making the borrower's action vanish.
      (collateral || collateralMeta.isError) ? (
        // UX3-009 — take back collateral the loan no longer needs. Shown
        // in Basic mode: it is the borrower's own money, and the spec
        // offers it to every borrower, not only to advanced users.
        <section className="card" id="withdraw-collateral-card">
          <div className="card-title">
            <ShieldMinus aria-hidden />
            <h3 style={{ margin: 0 }}>{copy.positions.details.withdrawCollateral.title}</h3>
          </div>
          {!collateral ? (
            <p className="muted" id="withdraw-collateral-state" style={{ margin: 0 }}>
              {copy.positions.details.withdrawCollateral.metaUnavailable}
            </p>
          ) : (
          <>
          <p className="muted">
            {copy.positions.details.withdrawCollateral.blurb(collateral.symbol)}
          </p>
          {saleHoldResolving ? (
            <p className="muted" style={{ margin: 0 }}>
              {copy.earlyRepay.checkingInterlocks}
            </p>
          ) : refiCheck !== 'settled' ? (
            // #2391 — a request could exist unseen; hold back, and say why.
            <RefinanceCheckNotice check={refiCheck} />
          ) : refinanceBlocking ? (
            // #2389 r5 — the same pending-refinance interlock partial
            // repayment and preclose apply: the request is frozen at the
            // current collateral, so a withdrawal strands it.
            <div className="banner banner-warn" role="alert">
              <span className="banner-body">
                {copy.positions.details.withdrawCollateral.refinancePending}
              </span>
            </div>
          ) : saleHold.data === 'live' ||
            saleHold.data === 'clearable' ||
            saleHold.data === 'accepted' ? (
            // The contract refuses a withdrawal while ANY listing is
            // linked to the loan — live, ended-but-uncleared, or
            // accepted. The sale-hold card above explains which.
            <div className="banner banner-warn" role="status">
              <span className="banner-body">
                {copy.positions.details.withdrawCollateral.saleListed}
              </span>
            </div>
          ) : maxWithdrawState.kind === 'loading' ? (
            <p className="muted" id="withdraw-collateral-state" style={{ margin: 0 }}>
              {copy.positions.details.withdrawCollateral.checking}
            </p>
          ) : maxWithdrawState.kind === 'paused' ? (
            <p className="muted" id="withdraw-collateral-state" style={{ margin: 0 }}>
              {copy.positions.details.withdrawCollateral.paused}
            </p>
          ) : maxWithdrawState.kind === 'unconfirmed' ? (
            <p className="muted" id="withdraw-collateral-state" style={{ margin: 0 }}>
              {copy.positions.details.withdrawCollateral.unconfirmed}
            </p>
          ) : maxWithdrawState.kind !== 'some' ? (
            <p className="muted" id="withdraw-collateral-state" style={{ margin: 0 }}>
              {maxWithdrawState.kind === 'none-refused'
                ? copy.positions.details.withdrawCollateral.noneRefused(maxWithdrawState.why)
                : maxWithdrawState.kind === 'none-needed'
                ? copy.positions.details.withdrawCollateral.noneNeeded
                : maxWithdrawState.kind === 'none-unpriced'
                  ? copy.positions.details.withdrawCollateral.noneUnpriced
                  : maxWithdrawState.kind === 'none-status-unconfirmed'
                    ? copy.positions.details.withdrawCollateral.noneStatusUnconfirmed
                    : copy.positions.details.withdrawCollateral.noneUnknown}
            </p>
          ) : (
            <>
              <p id="withdraw-collateral-state" style={{ marginTop: 0 }}>
                {copy.positions.details.withdrawCollateral.available(
                  `${formatTokenAmountDown(maxWithdrawState.max, collateral.decimals)} ${collateral.symbol}`,
                )}
              </p>
              <p className="field-hint" style={{ marginTop: 0 }}>
                {copy.positions.details.withdrawCollateral.availableNote}
              </p>
              {/* #2389 r4 — what the card cannot vouch for is said here,
                  not discovered at submit. */}
              {withdrawCaveats({
                paused: maxWithdrawable.data?.paused,
                saleHold: saleHold.data,
              }).map((c) => (
                <p key={c} className="field-hint" style={{ marginTop: 0 }}>
                  {c === 'pause-unknown'
                    ? copy.positions.details.withdrawCollateral.pauseUnknownNote
                    : copy.positions.details.withdrawCollateral.saleUnknownNote}
                </p>
              ))}
              <div className="cluster">
                <input
                  aria-label={copy.positions.details.withdrawCollateral.amountAria}
                  className="input"
                  style={{ flex: 1 }}
                  inputMode="decimal"
                  placeholder="0.0"
                  value={withdrawInput}
                  // #2389 r5 P1 — frozen while the review is open or a
                  // send is in flight, so the amount on screen is always
                  // the amount the wallet is asked to send.
                  disabled={busy || confirmingSurface === 'withdraw-collateral'}
                  onChange={(e) => setWithdrawInput(e.target.value.trim())}
                />
                <button
                  type="button"
                  className="btn btn-ghost"
                  disabled={busy || confirmingSurface === 'withdraw-collateral'}
                  onClick={() =>
                    setWithdrawInput(formatUnits(maxWithdrawState.max, collateral.decimals))
                  }
                >
                  {copy.positions.details.withdrawCollateral.max}
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={
                    busy ||
                    !onSupportedChain ||
                    !walletClient ||
                    !publicClient ||
                    !sanctionsClear ||
                    withdrawProblem !== null
                  }
                  onClick={() => setConfirmingSurface('withdraw-collateral')}
                >
                  {copy.positions.details.withdrawCollateral.button}
                </button>
              </div>
              <AmountPrecisionHint
                value={withdrawInput}
                decimals={collateral.decimals}
                symbol={collateral.symbol}
              />
              {withdrawProblem === 'over-max' ? (
                <p className="field-hint" style={{ color: 'var(--danger)', marginTop: 8 }}>
                  {copy.positions.details.withdrawCollateral.overMax(
                    `${formatTokenAmountDown(maxWithdrawState.max, collateral.decimals)} ${collateral.symbol}`,
                  )}
                </p>
              ) : null}
              {maxWithdrawable.data?.isVpfi === true ? (
                <p className="field-hint" style={{ marginTop: 8 }}>
                  {copy.positions.details.withdrawCollateral.vpfiNote}
                </p>
              ) : maxWithdrawable.data && maxWithdrawable.data.isVpfi === undefined ? (
                // #2389 r1 — the VPFI check failed; unknown is stated,
                // never shown as "not VPFI".
                <p className="field-hint" style={{ marginTop: 8 }}>
                  {copy.positions.details.withdrawCollateral.vpfiUnknownNote}
                </p>
              ) : null}
              {confirmingSurface === 'withdraw-collateral' && withdrawInputWei !== null ? (
                <div style={{ marginTop: 16 }}>
                  <ConfirmReceipt
                    busy={busy}
                    confirmLabel={copy.positions.details.withdrawCollateral.confirm}
                    onBack={() => setConfirmingSurface(null)}
                    onConfirm={() => void runWithdrawCollateral()}
                    // #2389 r4 — the same write gate as the form's button:
                    // a wallet moved to an unsupported network must land
                    // on a disabled button, not a silent no-op.
                    disabled={
                      !onSupportedChain ||
                      !walletClient ||
                      !publicClient ||
                      !walletChain ||
                      // #2389 r5 — a ceiling that refreshed below the
                      // reviewed amount disables the confirm, beside the
                      // over-limit warning it already shows.
                      withdrawProblem !== null
                    }
                    data={{
                      // The exact amount sent, not the typed text (#2389 r3).
                      youReceive: copy.positions.details.withdrawCollateral.receive(
                        `${formatUnits(withdrawInputWei, collateral.decimals)} ${collateral.symbol}`,
                      ),
                      youLock: copy.positions.details.withdrawCollateral.lockNothing,
                      youMayOwe: copy.positions.details.withdrawCollateral.oweNothingMore,
                      youCanLose: copy.positions.details.withdrawCollateral.lose,
                      fees: copy.positions.details.receipt.feesNone,
                      whenThisEnds: copy.positions.details.withdrawCollateral.ends,
                    }}
                  />
                </div>
              ) : null}
            </>
          )}
          </>
          )}
        </section>
      ) : null}

      {isAdvanced &&
      role === 'borrower' &&
      row.status === 'active' &&
      !closedThisSession &&
      !isRental &&
      row.allowsPartialRepay &&
      principal ? (
        <section className="card" id="partial-repay-card">
          <h3>{copy.positions.details.partial.title}</h3>
          <p className="muted">
            {copy.positions.details.partial.blurb}
          </p>
          {partClosed ? (
            // The contract's own answer: past the grace period, and the loan
            // does not wait for a price.
            <p className="muted" style={{ margin: 0 }}>
              {copy.positions.details.partial.closedAfterGrace}
            </p>
          ) : !offsetPend.pendingKnown || saleHoldResolving ? (
            // Fail CLOSED until the chain has answered whether an
            // offset lock is live (it can exist cross-device): a
            // partial under an unseen offset would drift the linked
            // offer from the loan it settles (Codex #1500 r1).
            <p className="muted" style={{ margin: 0 }}>
              {copy.earlyRepay.checkingInterlocks}
            </p>
          ) : offsetPend.pending ? (
            // A live offset's linked offer escrowed the CURRENT
            // principal — a partial under it would drift the offer
            // from the loan it settles. Cancel the offset first.
            <div className="banner banner-warn" role="alert">
              <span className="banner-body">
                {copy.offset.blockedOtherPaths}
              </span>
            </div>
          ) : saleCompletionPending ? (
            // Accepted-sale completion window (Codex #1511 r4 P1): the
            // buyer funded the ACCEPTED principal — a partial now
            // changes it under the in-flight purchase.
            <div className="banner banner-warn" role="alert">
              <span className="banner-body">
                {copy.saleHold.completionPaused}
              </span>
            </div>
          ) : refiCheck !== 'settled' ? (
            // #2391 — a request could exist unseen; hold back, and say why.
            <RefinanceCheckNotice check={refiCheck} />
          ) : refinanceBlocking ? (
            // A live refinance request is frozen at the CURRENT
            // principal — a partial would strand it unacceptable
            // forever (the contract rejects any accept once amount >
            // live principal). Explain instead of failing later.
            <div className="banner banner-warn" role="alert">
              <span className="banner-body">
                {copy.refinance.partialBlockedByPending}
              </span>
            </div>
          ) : (
          // NOTE deliberately NO sale-listing branch here (Codex #1511
          // r1 P1): a listing never holds partial repayment — the
          // buyer's acceptance binds to the CURRENT principal and
          // re-signs after a paydown, so the pre-binding "would
          // mislead the buyer" freeze that lived here was stale.
          <>
          <div className="cluster">
            <input
              aria-label={copy.positions.details.partial.amountAria}
              className="input"
              style={{ flex: 1 }}
              inputMode="decimal"
              placeholder="0.0"
              value={partialInput}
              onChange={(e) => setPartialInput(e.target.value.trim())}
            />
            <button
              type="button"
              className="btn btn-secondary"
              disabled={
                busy ||
                !onSupportedChain ||
                !walletClient ||
                !publicClient ||
                partialInputWei === null ||
                principalBalance.data === undefined ||
                partialOverBalance
              }
              onClick={() => setConfirmingSurface('partial')}
            >
              {copy.positions.details.partial.button}
            </button>
          </div>
          <AmountPrecisionHint
            value={partialInput}
            decimals={principal.decimals}
            symbol={principal.symbol}
          />
          {partialOverBalance ? (
            <p className="field-hint" style={{ color: 'var(--danger)', marginTop: 8 }}>
              {partialInputWei !== null && principalBalance.data !== undefined
                ? copy.errors.needMoreBy(
                    formatTokenAmountExact(
                      partialInputWei - principalBalance.data,
                      principal.decimals,
                    ),
                    principal.symbol,
                  )
                : copy.errors.needMore(principal.symbol)}
            </p>
          ) : null}
          {confirmingSurface === 'partial' && partialInputWei !== null ? (
            <div style={{ marginTop: 16 }}>
              <ConfirmReceipt
                busy={busy}
                confirmLabel={copy.positions.details.partial.confirm}
                onBack={() => setConfirmingSurface(null)}
                onConfirm={() => void runPartialRepay()}
                data={{
                  youReceive: copy.positions.details.partial.receiveSmallerDebt,
                  youLock: copy.positions.details.receipt.nothing,
                  youMayOwe: copy.positions.details.partialOwe(partialInput, principal.symbol),
                  youCanLose: copy.positions.details.partial.loseNothingBeyondPayment,
                  fees: copy.positions.details.partial.feesAccrued,
                  whenThisEnds: copy.positions.details.partial.endsPrincipalDrops,
                }}
              >
                {actingNote}
              </ConfirmReceipt>
            </div>
          ) : null}
          </>
          )}
        </section>
      ) : null}

      {/* A flagged wallet sees no close-early surface at all rather
          than a dead button — its open path is the Tier-2 repay
          above. Everyone else gets a visible checking/error state
          while the live reads are in flight (never a silently absent
          feature), and the full card only once the live loan has
          landed: the quoted figure and mode note come from it, and
          the grace-window gate is judged by CHAIN time against the
          LIVE term fields (a wrong device clock or a stale indexer
          row must not decide it). */}
      {isAdvanced &&
      role === 'borrower' &&
      !actingFor &&
      row.status === 'active' &&
      !closedThisSession &&
      !isRental &&
      principal &&
      !(sanctions.ready && sanctions.barred) ? (
        !loanLive.data ||
        !sanctions.ready ||
        feeEnt.data === undefined ||
        !offsetPend.pendingKnown ? (
          // Codex #1412 r1 — the fee-entitlement read is part of the
          // preclose disclosure set (a paid Full tariff is NOT
          // refunded on an early close), so the close-early surface
          // holds in the checking/failed state until that read is
          // known, exactly like the live-loan and sanctions reads.
          // Codex #1500 r1 — same fail-closed posture for the offset
          // LOCK read: a cross-device offset could be live, and every
          // settlement tool below would strand its funded linked
          // offer, so nothing renders until the chain has answered.
          <section className="card">
            <h3>{copy.preclose.title}</h3>
            <p className="muted">
              {loanLive.isError || feeEnt.isError || offsetPend.isError
                ? copy.preclose.checkFailed
                : copy.preclose.checking}
            </p>
          </section>
        ) : (
        <>
        {liveWithinGraceWindow ? (
        <section className="card" id="preclose-card">
          <h3>{copy.preclose.title}</h3>
          <p className="muted">
            {copy.preclose.blurb}{' '}
            {loanLive.data.live.useFullTermInterest
              ? copy.preclose.fullTermNote
              : copy.preclose.proRataNote}
          </p>
          {tariffWasPaid(feeEnt.data) !== false ? (
            // #1355 — a paid Full tariff was priced on the whole term
            // at open; an early close refunds none of it. Said HERE,
            // before the confirm surface opens.
            <div className="banner banner-info" role="note">
              <span className="banner-body">
                {tariffWasPaid(feeEnt.data)
                  ? copy.tariff.precloseNoRefundWarn
                  : copy.tariff.precloseMaybePaidWarn}
              </span>
            </div>
          ) : null}
          {livePastDue ? (
            // #1235 — in the grace window the close stays open but the
            // quoted figure now carries the repay-parity late fee, and
            // the door shuts when grace ends. Say both before the
            // confirm surface opens.
            <div className="banner banner-warn" role="alert">
              <span className="banner-body">{copy.preclose.graceNote}</span>
            </div>
          ) : null}
          {saleHoldResolving ? (
            // Fail CLOSED while the accepted-sale probe is unanswered
            // (Codex #1511 r5 P1).
            <p className="muted" style={{ margin: 0 }}>
              {copy.earlyRepay.checkingInterlocks}
            </p>
          ) : saleCompletionPending ? (
            // Accepted-sale completion window (Codex #1511 r4 P1): a
            // close here terminalizes the loan and strands the
            // buyer's recovery completion.
            <div className="banner banner-warn" role="alert">
              <span className="banner-body">
                {copy.saleHold.completionPaused}
              </span>
            </div>
          ) : offsetPend.pending ? (
            // A live offset settles this loan when its offer is
            // accepted — closing another way first strands the
            // linked offer. Cancel the offset instead.
            <div className="banner banner-warn" role="alert">
              <span className="banner-body">
                {copy.offset.blockedOtherPaths}
              </span>
            </div>
          ) : refiCheck !== 'settled' ? (
            // #2391 — a request could exist unseen; hold back, and say why.
            <RefinanceCheckNotice check={refiCheck} />
          ) : refinanceBlocking ? (
            // A live refinance request is frozen against THIS loan —
            // settling it early would strand the request forever.
            <div className="banner banner-warn" role="alert">
              <span className="banner-body">
                {copy.refinance.precloseBlockedByPending}
              </span>
            </div>
          ) : confirmingSurface !== 'preclose' ? (
            <button
              type="button"
              className="btn btn-secondary"
              disabled={busy || !onSupportedChain || !walletClient || !publicClient}
              onClick={() => setConfirmingSurface('preclose')}
            >
              {copy.preclose.action}
            </button>
          ) : (
            <div style={{ marginTop: 8 }}>
              <ConfirmReceipt
                busy={busy}
                confirmLabel={copy.preclose.confirm}
                onBack={() => setConfirmingSurface(null)}
                onConfirm={() => void runPreclose()}
                // The wallet can disconnect or hop chains while this
                // receipt is open — a click must land on a disabled
                // button, not on runPreclose's silent early return.
                disabled={!onSupportedChain || !walletClient || !publicClient}
                data={{
                  youReceive: collateralLine(collateralShape, {
                    known: () => copy.positions.details.collateralBackAfterClose(collateralStr),
                    none: copy.positions.details.receipt.noCollateralBack,
                    unread: copy.positions.details.collateralUnread,
                  }),
                  youLock: copy.positions.details.receipt.nothingNew,
                  youMayOwe: `${copy.positions.details.paidNow(
                    formatTokenAmountExact(loanLive.data.calcDue, principal.decimals),
                    principal.symbol,
                  )} ${
                    loanLive.data.live.useFullTermInterest
                      ? copy.preclose.fullTermNote
                      : copy.preclose.proRataNote
                  }${
                    livePastDue ? ` ${copy.preclose.graceFeeReceiptNote}` : ''
                  } ${copy.positions.details.exactAmountNote}`,
                  youCanLose: copy.positions.details.receipt.loseNothingBeyondPay,
                  fees: copy.positions.details.receipt.feesPreclose,
                  whenThisEnds: copy.positions.details.receipt.endsPreclose,
                }}
              />
            </div>
          )}
        </section>
        ) : // Strictly past the grace window (by live chain time + live
          // term + live grace bucket): every borrower door is shut —
          // preclose and repay both revert past grace; resolution
          // belongs to the default process now (#1189/#1235).
          null}
        {/* Refinance FORM — shares the strategy gates with
            close-early (advanced borrower, live-verified Active,
            sanctions-clear — Tier-1 at accept), PLUS: only the
            ORIGINAL borrower (carry-over binds to the borrower
            stored at init; a transferred position would silently
            re-pledge fresh collateral), and only while NO request is
            already live (the pending surface is the page-owned card
            below, which outlives these gates). Keyed by chain so a
            chain switch re-seeds per-chain state. */}
        {!refinanceBlocking &&
        // #2406 r2 — and only once discovery has answered: an unseen
        // request from another device must not invite a second one. An
        // EXPIRED request does not hold the form (#2406 r3) — it can never
        // be filled, and its own card offers the cleanup.
        refiCheck === 'settled' &&
        !offsetPend.pending &&
        // Accepted-sale completion window (Codex #1511 r4 P1): a
        // carry-over refinance settles this loan and strands the
        // buyer's recovery completion — hidden like the other
        // settlement flows; the chooser row says why.
        !saleCompletionPending &&
        !saleHoldResolving &&
        address &&
        address.toLowerCase() === row.borrower.toLowerCase() ? (
          <div id="refinance-card">
            <RefinanceFlow
              key={readChain.chainId}
              preSubmitBlock={assertRefinancePostSafe}
              row={row}
              live={loanLive.data.live}
              chainNow={loanLive.data.chainNow}
              graceSeconds={grace.data}
              principalMeta={principal}
              confirmOpen={confirmingSurface === 'refinance'}
              onOpenConfirm={() => setConfirmingSurface('refinance')}
              onCloseConfirm={() =>
                setConfirmingSurface((s) => (s === 'refinance' ? null : s))
              }
              onPosted={refi.remember}
              onPermitAttach={refi.reportPermitAttach}
              busy={busy}
              setBusy={setBusy}
            />
          </div>
        ) : null}
        {/* Preclose Option 2 (obligation handover) + Option 3 (offset)
            — pre-maturity only (both need a replacement term that ends
            before the original due date; the contracts enforce the
            same bound seconds-precise), never while another linked
            vehicle (refinance request / offset) is live on this loan. */}
        {!livePastDue &&
        !refinanceBlocking &&
        !offsetPend.pending &&
        // Accepted-sale completion window (Codex #1511 r5 P1): the
        // handover rewrites borrower/collateral/duration/rate under
        // the buyer's funded acceptance — paused (and waited on) like
        // the other settlement flows. The chooser rows say why.
        !saleCompletionPending &&
        !saleHoldResolving &&
        refiCheck !== 'settled' ? (
          // #2406 r1 — the handover rewrites the borrower and the offset
          // settles the loan, so both strand an unseen refinance request:
          // held back, with the reason, while discovery has not answered.
          <RefinanceCheckNotice check={refiCheck} />
        ) : !livePastDue &&
        !refinanceBlocking &&
        !offsetPend.pending &&
        !saleCompletionPending &&
        !saleHoldResolving ? (
          <>
            <ObligationTransferFlow
              preSubmitBlock={assertBorrowerSettlementSafe}
              row={row}
              live={loanLive.data.live}
              chainNow={loanLive.data.chainNow}
              principalMeta={principal}
              collateralMeta={collateralIsNft ? undefined : (collateral ?? undefined)}
              collateralIsNft={collateralIsNft}
              confirmOpen={confirmingSurface === 'transfer'}
              onOpenConfirm={() => setConfirmingSurface('transfer')}
              onCloseConfirm={() =>
                setConfirmingSurface((s) => (s === 'transfer' ? null : s))
              }
              onDone={() => {
                setClosedThisSession(true);
                setDoneMessage(copy.transferOb.done);
              }}
              busy={busy}
              setBusy={setBusy}
            />
            <OffsetFlow
              key={`offset-${readChain.chainId}`}
              preSubmitBlock={assertBorrowerSettlementSafe}
              row={row}
              live={loanLive.data.live}
              chainNow={loanLive.data.chainNow}
              principalMeta={principal}
              collateralMeta={collateralIsNft ? undefined : (collateral ?? undefined)}
              confirmOpen={confirmingSurface === 'offset'}
              onOpenConfirm={() => setConfirmingSurface('offset')}
              onCloseConfirm={() =>
                setConfirmingSurface((s) => (s === 'offset' ? null : s))
              }
              onPosted={offsetPend.remember}
              busy={busy}
              setBusy={setBusy}
            />
          </>
        ) : null}
        </>
        )
      ) : null}

      {/* Lender awareness layer (LenderEarlyWithdrawalUXDesign, Layer 1)
          — deliberately OUTSIDE the `isAdvanced` gate below, which is
          the substance of this card. Until it existed, a lender in
          Basic mode saw nothing at all about their position: not the
          sale paths, and not the fact that waiting is itself a choice
          that costs no sale forfeiture. Same placement rule as the
          borrower's chooser, which also sits above its Advanced tools.

          Flagged wallets still see nothing (Tier-1), and a rental is
          excluded entirely — lender early withdrawal does not cover
          rentals in Phase 1. */}

      {/* The forced close-out, for a borrower who stopped paying.
          `DefaultedFacet.triggerDefault` has been callable the whole
          time and had no surface here, so a lender could watch the
          grace period expire with nothing to press.

          Placed ABOVE the exit chooser deliberately. Once a loan is
          past grace the chooser's rows are the wrong conversation —
          its lead row is "wait for the loan to run its course", which
          on an overdue position is advice to keep waiting for
          something that already failed to happen.

          Unlike the chooser this is NOT rental-excluded: an NFT rental
          is one of the cases the contract closes out in kind, and it
          is the case where the one-click path works best.

          `isLenderHolder`, never `role` — a wallet holding BOTH
          position NFTs resolves to `borrower` and would never see
          this, which is the same bug Codex r13 caught on the sale
          surfaces.

          NO sanctions gate, and that is the deliberate part (round 28
          P1). Every other lender surface on this page is Tier-1 and
          hides for a flagged wallet; this one is Tier-2. `triggerDefault`
          carries no `_assertNotSanctioned` at all — its own comment
          says a time-based default "must not brick" on a sanctioned
          caller and withholds only the matcher bonus
          (`if (isSanctionedAddress(msg.sender)) bonus = 0`). Hiding the
          card would have removed a flagged lender's ONLY self-service
          recovery from an overdue position, for a transaction the
          protocol deliberately keeps open to them. */}
      {isLenderHolder &&
      // Round 28 P1 — an ACCEPTED loan-sale awaiting its manual
      // `completeLoanSale` recovery needs the loan to stay Active. The
      // buyer's principal has already moved; a forced close here
      // terminalizes the loan and strands that completion permanently.
      // Same interlock the borrower's settlement flows already carry a
      // few hundred lines up, applied to the one write on this page
      // that can reach the same terminal state from the lender side.
      //
      // Round 32 P1 — `saleHoldResolving` TOO, and the omission is
      // instructive: round 28 cited this pattern while copying only
      // half of it. Every neighbouring settlement write pairs
      // `saleCompletionPending || saleHoldResolving` at the gate with
      // an `assertSaleSettlementSafe()` immediately before sending,
      // because `saleCompletionPending` is FALSE while the probe is
      // pending or failed — so a gate on it alone leaves the action
      // enabled through exactly the window where the answer is
      // unknown. `triggerDefault` never inspects the sale link, so the
      // simulation succeeds too and nothing downstream catches it.
      // Fail closed on an unanswered probe, as its siblings do.
      //
      // ROUND 40 P2 — failing closed means NOT SUBMITTABLE, not
      // INVISIBLE, and this gate conflated the two. `saleHoldResolving`
      // is true while the probe is pending, has errored, or returned
      // something undecodable, so an RPC failure removed the whole card
      // and the lender saw neither the action nor any explanation —
      // potentially for as long as the failure lasted. That is the
      // opposite of what this card is for: it renders every unresolved
      // check as visible state, saying which check is running, and the
      // functional spec requires exactly that. So only a COMPLETED sale
      // unmounts it now; an unresolved probe maps the readiness to
      // `unknown`, which is already the state meaning "a check has not
      // answered yet" and is already non-submittable. The submit path
      // stays guarded by `assertSaleSettlementSafe()` regardless.
      !saleCompletionPending ? (
        <ForcedCloseCard
          loanId={row.loanId}
          readiness={
            saleHoldResolving ? 'unknown' : forcedCloseReadiness
          }
          // The block the polled facts behind `readiness` came from —
          // withheld on the same condition the readiness is overridden,
          // because an `unknown` the page imposed was not resolved from
          // those facts and must not be dated as if it were.
          resolvedBlock={saleHoldResolving ? undefined : forcedCloseReads.block}
          feeLoanStep={feeLoanStep}
          waitingForPriceOf={forcedCloseWaitsFor}
          swapToRepayPossible={forcedCloseSwapToRepayPossible}
          confirmOpen={confirmingSurface === 'forced-close'}
          onOpenConfirm={() => setConfirmingSurface('forced-close')}
          onCloseConfirm={() => setConfirmingSurface(null)}
          // The whole page mutex (round 28 P2), not just `pending`. A
          // dual-position holder sees the borrower's approve/submit
          // flows beside this card, and `phase === 'pending'` left the
          // confirmation live through `approving` and `submitting` —
          // two wallet prompts racing, which is exactly what the mutex
          // exists to prevent.
          busy={busy}
          setBusy={setBusy}
          onClosedOut={() => {
            void queryClient.invalidateQueries({ queryKey: ['forcedClose'] });
            void loan.refetch?.();
          }}
          // Round 29 P2 — the card's post-submit hold releases on
          // EVIDENCE, not on a timer, so it needs to know when the
          // actionability read last returned.
          // The LIVE re-check every settlement write on this page runs
          // immediately before sending. The gate above is a cached
          // verdict up to a tip interval old; an acceptance landing
          // inside that window must not slip a terminalizing write
          // through (round 32 P1).
          preSubmitBlock={assertSaleSettlementSafe}
        />
      ) : null}

      {isLenderHolder &&
      // Codex r10 P2 — `fallback_pending` belongs here, not only
      // `active`. r9 added copy telling a lender that a loan settling
      // through its fallback path blocks both sales and that waiting
      // still applies; a strict `active` gate made that copy reachable
      // ONLY while the indexer was still behind, and unmounted the
      // whole card the moment the indexer caught up — losing the
      // explanation precisely when it became true. The live-status
      // exclusion below already admits `FallbackPending`; this is the
      // indexed half agreeing with it. Same pairing as
      // `claimables.ts`'s open-loan test and the withdraw block above.
      (row.status === 'active' || row.status === 'fallback_pending') &&
      // Codex r4 P2 — the INDEXED row saying `active` is not enough.
      // Reconciliation (`effectivelyActive`) consults only
      // `liveStatus.data`, so when that read fails or holds an older
      // Active result while `bannerTerms` has already returned a
      // TERMINAL live status, an unclaimed lender kept this card after
      // an early repayment or default — and before the indexed maturity
      // both sale rows showed as available, against contracts that
      // reject the terminal loan with `LoanNotActive`.
      //
      // Blocks only on an AFFIRMATIVE terminal answer, never on a
      // missing one: `bannerTermsData === undefined` leaves the card
      // mounted. Failing closed on an unanswered read is the
      // permanent-dead-end trap this card has already met twice.
      !(
        resolvedLoanStatus !== undefined &&
        resolvedLoanStatus !== LoanStatus.Active &&
        resolvedLoanStatus !== LoanStatus.FallbackPending
      ) &&
      !soldThisSession &&
      !isRental &&
      !(sanctions.ready && sanctions.barred) ? (
        <LenderExitOptionsCard
          isAdvanced={isAdvanced}
          onSwitchToAdvanced={() => setMode('advanced')}
          // Undefined ONLY while a read is genuinely in flight — the
          // card then renders its neutral checking line rather than
          // asserting the at-close shape, which would misstate WHEN a
          // periodically-settling lender is paid.
          //
          // Sourced from `liveStatus` (BOTH modes) rather than
          // `loanLive` (advanced-only). Reading it from the strategy
          // query made "undefined" permanent in Basic mode, so the
          // checking line never resolved — Codex r1 P2. `loanLive`
          // stays as the preferred source when it IS loaded, since it
          // refreshes faster.
          //
          // `bannerTerms` is the THIRD source, and omitting it was the
          // same defect one door along (Codex r17 P2): it is enabled
          // independently of the other two, so when `liveStatus` fails
          // without data this page can be holding a perfectly good
          // cadence in a snapshot it simply was not consulting — and
          // the row then said the schedule could not be read, about a
          // schedule it had just read.
          periodicInterestCadence={
            loanLive.data?.live.periodicInterestCadence ??
            liveStatus.data?.periodicInterestCadence ??
            (bannerTerms.isError
              ? undefined
              : bannerTermsData?.live.periodicInterestCadence)
          }
          // A FAILED read arrives as the same `undefined` a loading one
          // does (Codex r7 P2), and the checking line then promises an
          // answer that is not coming. `liveStatus` is the source that
          // runs in BOTH modes, so its error is the one that decides:
          // in Basic `loanLive` is disabled and never errors, so
          // reading its flag there would keep this false forever.
          // A read that succeeded ANYWHERE outranks a failure
          // elsewhere: the claim is about whether the schedule is
          // known, not about which query answered.
          // A LOADING fallback is not a failed one (Codex r26 P2). The
          // banner clause read `isError || data?.cadence === undefined`,
          // and an in-flight query satisfies the second half — no data
          // yet — so with `liveStatus` errored and `bannerTerms` still
          // on the wire this reported "failed" and told the lender the
          // schedule could not be read, recommending a reload, while a
          // query that can answer was mid-request.
          //
          // The whole point of splitting failed from checking was that
          // a persistent failure must not wear a transient's clothes.
          // This had it the other way round.
          cadenceReadFailed={
            loanLive.data?.live.periodicInterestCadence === undefined &&
            liveStatus.data?.periodicInterestCadence === undefined &&
            (bannerTerms.isError ||
              (bannerTermsData !== undefined &&
                bannerTermsData.live.periodicInterestCadence === undefined) ||
              bannerTerms.fetchStatus === 'idle') &&
            (liveStatus.isError || (isAdvanced && loanLive.isError))
          }
          // Sync env read (`VITE_DISABLED_FLOWS`), no query behind it.
          // The contract's verdict on both sale routes (#1841). Every
          // refusal the chooser shows — pause, status, maturity, the
          // listing window and lock, the collateral kind, admission —
          // comes from here, so none is restated on this page.
          verdict={saleVerdict.verdict}
          verdictSettled={saleVerdict.settled}
          listingFlowDisabled={flowDisabled('post-offer')}
          // EVERY prerequisite the anchored tools are gated on, not
          // just the fee read (Codex r6 P2). The Advanced block takes
          // its stand-in branch — omitting both anchors — on
          // `!loanLive.data || !sanctions.ready` as well, and needs
          // `principal` to mount at all, so keying only on `feeEnt`
          // reported ready while the anchors were absent. That showed
          // immediately on a Basic→Advanced switch and persisted
          // through a `loanLive` error.
          //
          // `loanLive` is required ONLY in Advanced, and that
          // asymmetry is the point rather than an oversight: the query
          // is disabled in Basic, so demanding it there would pin both
          // rows shut behind a read that is not running — the
          // permanent-dead-end trap this card has hit twice. In Basic
          // the mode-independent prerequisites are checkable and the
          // rest becomes knowable on the switch, where the tool block
          // states them itself.
          saleTools={
            // The block's own answer (Codex #3024 r2, r4, r5): the rows
            // open only when the tools they jump to are on the page.
            // `saleToolsAvailability` reads the same `saleToolsMount` the
            // block below renders from, so a render gate cannot be added
            // to one and missed by the other — the status gate, the
            // listing gate and maturity were each missed once while they
            // were restated here by hand. The mode asymmetry, the
            // principal-metadata failure (r8) and the seller window (r19)
            // are stated there.
            saleToolsAvailability({
              ...saleToolsGateInput,
              isAdvanced,
              sellerWindowReadable,
            })
          }
          listingSupportedOnChain={loanSaleListingEnabled(readChain.chainId)}
          // Wait-row timing only: a partial repay pays the lender that
          // share plus its accrued interest DURING the term, so the
          // at-close wording is false for these loans (Codex r4 P2).
          allowsPartialRepay={row.allowsPartialRepay}
          // Mirrors the pending card's cancel gate — BOTH halves of it
          // (`state.offerId && state.isHolder`). The holder half fails
          // on its own: the hook's isolated `ownerOf` returns
          // `isHolder: false` on a read failure while a locally
          // remembered offer id stays verified, so keying on the id
          // alone promised a cancel that failure had already removed
          // (Codex r5 P2 for the id, r7 P2 for the holder).
          // A null `offerId` means two different things and only one
          // of them is "made elsewhere" (Codex r18 P2). When the link
          // read FAILED we could not tell, so telling the lender their
          // listing was created on another device is a fabricated
          // cause — and the same failure would otherwise have wiped the
          // local marker, taking the cancel path with it. Verification
          // failure maps to the unverified line, which says we cannot
          // confirm rather than naming a place.
          // `'unread'` first (Codex #3024 r1): the verdict can report a
          // listing this device's own read has not shown — in flight,
          // failed before it answered, or a poll behind the contract —
          // and then no listing card renders below, so neither "cancel
          // it below" nor "made elsewhere" is something we know.
          saleCancel={
            sale.state?.listed !== true
              ? 'unread'
              : sale.state.offerIdVerifyFailed === true
              ? 'no-unverified'
              : sale.state.offerId == null
                ? 'no-elsewhere'
                : sale.state.isHolder === true
                  ? 'yes'
                  : 'no-unverified'
          }
          // Settled only when EVERY read `saleTools` is derived from has
          // stopped (Codex #1858 r11 for the fee read, #3024 r3 for the
          // rest). Each is derived from retained data and `isError`,
          // both of which survive a background refetch, so a refresh
          // still in flight can turn a published `'ready'` into
          // `'checking'` (a status read reporting FallbackPending, via
          // `saleAttemptable`, or a listing via `salePending`) or
          // `'failed'`. The list is the arms of `saleTools` above, read
          // for read.
          saleToolsSettled={[
            feeEnt,
            loanTokens,
            principalDetails,
            loanLive,
            liveStatus,
            bannerTerms,
            sale,
          ].every(sourceSettled)}
          // Answers "might a buyer still complete", NOT "may I offer
          // the row" — see `listingMayStand`. An affirmative cached
          // listing keeps the COST lines up even when the poll that
          // would reconfirm it has errored, because the held balance
          // and the reward entry stay at risk until something proves
          // otherwise. Falls back to false only when we have never
          // seen a listing at all.
          // ...and not when the listing's own record says no buyer can
          // complete it any more (#1848): expired unsold, or the loan is no
          // longer active. Only an ANSWERED read says so — through a failed
          // poll the cached listing still counts as standing, for the reason
          // above.
          listingMayStand={
            sale.state?.listed === true &&
            (sale.isError || sale.state.completable !== 'no')
          }
          // Free — the sale rows already wait on `feeEnt`, so reading
          // the stamp here adds no query. Defaults to false while the
          // read is absent, which is the safe direction for a COST
          // line: naming a loss that does not apply would be worse
          // than the row's existing silence, and the rows are held
          // unavailable until this read lands anyway.
          // `!isError` as well as `.data` (Codex r14 P2). TanStack
          // RETAINS the last success through a failed refetch, and
          // `repriceFeeEntitlementOnExtension` DOWNGRADES a lender Full
          // stamp to None when a keeper extends the loan in place — so
          // a cached Full record can outlive the plan it describes, and
          // the card would price a sunk original-term tariff as a cost
          // of selling. Falling back to silence is right for a cost
          // line: an unstated loss is a gap, a stated non-loss is a
          // false comparison the lender may act on.
          lenderFeeModeFull={
            feeEnt.data !== undefined &&
            !feeEnt.isError &&
            feeEnt.data.lenderMode === FEE_MODE_FULL
          }
          // #1849 — while the sale tool is on the page, the chooser reads
          // the SAME list it renders (derived once, above). Otherwise no
          // walk runs, so `'unknown'`: it makes no claim, and the row's
          // own tool gate already explains why it is closed.
          instantSellCandidates={
            instantSellWalkWantedNow
              ? instantSellVerdict(instantSellCandidates)
              : 'unknown'
          }
        />
      ) : null}

      {/* Lender strategy — early exit by selling the position into a
          matching open lending offer. Same gate conventions as the
          borrower block: flagged wallets see nothing (Tier-1),
          checking/error states are visible, the full card requires
          the live loan and pre-maturity by chain time. The done
          message goes to the PAGE banner (the role flips to viewer
          as soon as the ownership read refreshes, unmounting this
          block). */}
      {isAdvanced && saleToolsMountState.kind !== 'absent' ? (
        // Rendered from `saleToolsMount`, the one derivation the chooser's
        // rows also read (see `saleToolsGateInput`). `isLenderHolder`, not
        // `role`, and `saleAttemptable`, not the raw indexed row, for the
        // same reasons as the chooser: they must use the same tests or a
        // row is offered with nothing behind it.
        // Errored cached terms are NOT a basis for the full form —
        // same rule as the readiness verdict above (Codex r20 P2).
        saleToolsMountState.kind === 'reading' ? (
          <section className="card">
            <h3>{copy.earlyExit.title}</h3>
            <p className="muted">
              {saleToolsMountState.failed
                ? copy.earlyExit.checkFailed
                : copy.earlyExit.checking}
            </p>
          </section>
        ) : saleToolsMountState.kind === 'listing' ? (
          // A live sale listing owns the lender's exit story — the
          // pending card below explains and offers cancel/restore.
          null
        ) : saleToolsMountState.kind === 'matured' || !loanLive.data || !principal ? (
          // Past the loan's end no sale tool renders. (`loanLive.data` and
          // `principal` are non-null past `reading`/`absent`; the test
          // only narrows them for the forms below.)
          null
        ) : (
          // `isError` too, not just absence (Codex r19 P2). TanStack
          // retains the last success through a failed refetch, so this
          // branch let both FORMS mount on a cached entitlement the
          // chooser above had already classified as failed — and the
          // stale record can misdescribe a Full plan an in-place
          // extension already removed. The chooser saying "cannot
          // start" while its destinations stay actionable is the same
          // rows-versus-tools split as r12 and r13, on a third
          // prerequisite.
          saleToolsMountState.kind === 'disclosure' || !feeEnt.data ? (
            // Codex #1412 r4 (P3) — the travels-with-the-NFT note is
            // part of the sale disclosure set for a Full-stamped
            // position, so the sale CTAs hold until the fee-
            // entitlement read settles (or shows its failed state) —
            // same rule as the borrower preclose disclosure.
            <section className="card">
              <p className="muted" style={{ margin: 0 }}>
                {feeEnt.isError
                  ? copy.tariff.saleDisclosureFailed
                  : copy.tariff.saleDisclosureChecking}
              </p>
            </section>
          ) : (
          <>
          {feeEnt.data.lenderMode === FEE_MODE_FULL ? (
            // #1355 / Codex #1412 r2 — the Full fee mode is loan-scoped
            // and keyed to the position's current holder, so a sale
            // carries it to the buyer. Said BEFORE both sale surfaces
            // (the instant early-exit sale below completes inside its
            // own card, so a note after it would arrive too late).
            <div className="banner banner-info" role="note">
              <span className="banner-body">{copy.tariff.nftTravelNote}</span>
            </div>
          ) : null}
          {/* Anchor for the Layer-1 chooser's "sell now" jump. The flow
              renders its own card, so the id lives on a wrapper rather
              than being threaded through as a prop. */}
          <div id="early-exit-card">
          <EarlyExitFlow
            row={row}
            live={loanLive.data.live}
            candidates={instantSellCandidates}
            principalMeta={principal}
            confirmOpen={confirmingSurface === 'early-exit'}
            onOpenConfirm={() => setConfirmingSurface('early-exit')}
            onCloseConfirm={() =>
              setConfirmingSurface((s) => (s === 'early-exit' ? null : s))
            }
            onSold={() => {
              setSoldThisSession(true);
              setDoneMessage(copy.earlyExit.done);
            }}
            busy={busy}
            setBusy={setBusy}
          />
          </div>
          {/* Anchor for the chooser's "list it" jump. */}
          <section className="card" id="loan-sale-card">
            {/* NFT collateral joins the network gate rather than
                getting a branch of its own (Codex r13 P2). The chooser
                already marks the listing row unavailable for it, but
                this block mounted the full form regardless, and
                `EarlyWithdrawalFacet:275-281` rejects every submission
                with `SaleOfferCollateralMustBeERC20` — the chooser and
                its own destination contradicting each other, which is
                the round-12 dead end with the surfaces swapped. */}
            {loanSaleListingEnabled(readChain.chainId) && !collateralIsNft ? (
              <LoanSaleFlow
                row={row}
                live={loanLive.data.live}
                principalMeta={principal}
                confirmOpen={confirmingSurface === 'loan-sale'}
                onOpenConfirm={() => setConfirmingSurface('loan-sale')}
                onCloseConfirm={() =>
                  setConfirmingSurface((s) => (s === 'loan-sale' ? null : s))
                }
                onListed={(offerId) => {
                  sale.remember(offerId);
                  setDoneMessage(copy.loanSale.done);
                }}
                busy={busy}
                setBusy={setBusy}
              />
            ) : (
              // Issue #951 — the on-chain listing entry point reverts
              // today; an honest note beats a form whose final wallet
              // step can never succeed.
              // NFT collateral gets its own sentence: the network
              // case is temporary and the collateral case is a scope
              // limit, so one message cannot serve both without
              // misdescribing one of them.
              <>
                <h3 style={{ marginBottom: 4 }}>{copy.loanSale.title}</h3>
                <p className="muted" style={{ margin: 0 }}>
                  {collateralIsNft
                    ? copy.lenderExit.options.listUnavailableNft
                    : copy.loanSale.listingUnavailable}
                </p>
              </>
            )}
          </section>
          </>
          )
        )
      ) : null}

      {/* The live sale listing's standing surface — chain-authoritative
          (positionRoute), outside the strategy gates so it survives
          data hiccups, mode switches, and other-device listings. */}
      {sale.state?.listed &&
      !isRental &&
      address &&
      // Bound to the lender-position holder — a non-holder on the
      // listing device must not be offered someone else's cancel.
      // `isLenderHolder` joins the test (Codex r20 P2). The chooser
      // tells a lender their position is already listed and points at
      // THIS card — so if it does not mount, the row names a control
      // that is not there. For a dual-position holder `role` is
      // `borrower`, and the hook's independent `ownerOf` can fail on
      // its own, so both existing halves could be false while the
      // page's own owner read had already confirmed lender ownership.
      (isLenderHolder || (role === 'lender' && !actingFor) || sale.state.isHolder) ? (
        <LoanSalePendingCard
          state={sale.state}
          stale={sale.isError}
          busy={busy}
          setBusy={setBusy}
          onCleared={sale.clear}
          onDone={setDoneMessage}
        />
      ) : null}

      {/* The live request's standing surface — rendered on the MARKER
          alone, outside every strategy gate (mode, loanLive
          readiness, sanctions, loan status, maturity): the banner,
          funding watch, and cancel affordance must survive all of
          those windows, including the loan settling another way. */}
      {/* The live offset's standing surface — rendered on the CHAIN's
          say-so (PrecloseOffset lock), outside every strategy gate,
          same rationale as the refinance pending card below. */}
      {offsetPend.pending && !isRental && role === 'borrower' && !actingFor ? (
        <OffsetPendingCard
          loanId={row.loanId}
          borrowerTokenId={row.borrowerTokenId}
          offerId={offsetPend.offerId}
          state={offsetPend.state}
          principalAsset={row.lendingAsset as `0x${string}`}
          principalMeta={principal ?? undefined}
          busy={busy}
          setBusy={setBusy}
          onCleared={offsetPend.clear}
          onDone={setDoneMessage}
        />
      ) : null}

      {refiCardVisible && refi.offerId ? (
        <RefinancePendingCard
          loanId={row.loanId}
          offerId={refi.offerId}
          state={refi.state}
          attachProgress={
            refi.permitAttach?.offerId === refi.offerId ? refi.permitAttach : null
          }
          onPermitAttach={refi.reportPermitAttach}
          principalAsset={row.lendingAsset as `0x${string}`}
          principalMeta={principal ?? undefined}
          busy={busy}
          setBusy={setBusy}
          onCleared={refi.clear}
          onDone={setDoneMessage}
        />
      ) : refi.ownScanUnresolved !== null && !isRental ? (
        // #2406 r4/r5 — this wallet's own scan failed or was cut short by
        // its page cap: a request it posted while holding the borrower
        // position could exist unseen. Say so, and name the manual cleanup.
        // Keyed on the scan alone, not on the viewer's other roles.
        <div className="banner banner-warn" role="status">
          <span className="banner-body">
            {refi.ownScanUnresolved === 'capped'
              ? copy.refinance.ownScanCapped
              : copy.refinance.ownScanFailed}
          </span>
        </div>
      ) : refi.leftoversUnresolved !== null && !isRental ? (
        // #2429 r2 — the record answered, but the search for an older request
        // it does not name did not: nothing is held back, and the page says
        // it could not check rather than staying silent.
        <div className="banner banner-info" role="status">
          <span className="banner-body">
            {refi.leftoversUnresolved === 'capped'
              ? copy.refinance.leftoversCapped
              : copy.refinance.leftoversFailed}
          </span>
        </div>
      ) : null}

      {/* #2814 — automatic extension: the switch, the window, both sides'
          limits and, for the borrower-position holder, the extension
          reserve. Mounted for any connected wallet once the ownership read
          has settled: a FRESH read says which positions it holds (both, for
          a dual holder, who sets both sides' limits); a failed one leaves
          only the withdrawal of a reserve the wallet left here, which needs
          no position. So a reserve left on an ended loan, or on a position
          since passed on, can always be withdrawn here; the card shows
          nothing when there is nothing to say. */}
      {address && (freshData(nftOwners) !== undefined || nftOwners.isError) ? (
        <AutoExtendCard
          loanId={row.loanId}
          ownershipKnown={freshData(nftOwners) !== undefined}
          holdsBorrower={isBorrowerHolder}
          holdsLender={isLenderHolder}
          // Not `soldThisSession`: a lender sale moves only the lender
          // position, the loan stays active, and the fresh ownership reads
          // already say what the wallet still holds.
          active={row.status === 'active' && !closedThisSession}
          isRental={isRental}
          cadence={pageCadence}
          principalAsset={amountToken.principal}
          tokensUnread={loanTokens.isError}
          busy={busy}
          setBusy={setBusy}
        />
      ) : null}

      {/* #4192 — new terms agreed by the loan's two sides. Only a fresh
          ownership read may offer a side's steps. */}
      {address && freshData(nftOwners) !== undefined ? (
        <LoanChangeCard
          loanId={row.loanId}
          active={row.status === 'active' && !closedThisSession}
          isRental={isRental}
          holdsBorrower={isBorrowerHolder}
          holdsLender={isLenderHolder}
          meta={principalMeta.data}
          busy={busy}
          setBusy={setBusy}
        />
      ) : null}

      {/* #3640 — a loan that waits for a price, and its last sale. */}
      <LastSaleCard
        loanId={row.loanId}
        active={row.status === 'active' && !closedThisSession}
        isRental={isRental}
        busy={busy}
        setBusy={setBusy}
      />

      {/* #3334 — the grace-period sale of ERC-20 collateral: the order now
          open and whether buyers are shown it, the holder's opt-out and own
          order, and the order anyone may post inside the grace period. Shown
          to any viewer of an active ERC-20 loan; holder actions need a fresh
          ownership read. */}
      <GraceSaleCard
        // What was typed is in one token's units: another collateral token
        // starts the form again.
        key={typedFor ?? 'unread'}
        loanId={row.loanId}
        active={row.status === 'active' && !closedThisSession}
        erc20Pair={!isRental && !collateralIsNft && singleCollateral}
        holdsBorrower={isBorrowerHolder}
        ownershipKnown={freshData(nftOwners) !== undefined}
        collateralAmount={BigInt(row.collateralAmount ?? '0')}
        principalMeta={principalMeta.data}
        collateralMeta={collateralMeta.data}
        assertCollateralToken={() =>
          assertCollateralTokenLive({
            client: readClient!,
            diamond: readChain.diamondAddress,
            loanId: Number(row.loanId),
            expected: row,
            onChanged: () => void queryClient.invalidateQueries({ queryKey: ['loan'] }),
          })
        }
        busy={busy}
        setBusy={setBusy}
      />
      {/* #4537 A4 — the standing collateral top-up on a basket loan: name
          the leg a top-up adds to, fund the collateral reserve, set the
          levels. Only once the ownership read is fresh (the card says what
          only the borrower-position holder may do), and the card draws
          nothing for a loan with one collateral asset. */}
      {address && freshData(nftOwners) !== undefined ? (
        <BasketTopUpCard
          loanId={row.loanId}
          holdsBorrower={isBorrowerHolder}
          active={row.status === 'active' && !closedThisSession}
          lendingAsset={row.lendingAsset as `0x${string}`}
          busy={busy}
          setBusy={setBusy}
        />
      ) : null}

      {/* #4534 — the shared top-up: to every viewer (the lender first),
          whether this loan's collateral may move to the borrower's other
          loans and how far its health factor may fall that way; to the
          borrowing's owner, the setting itself. ERC-20 loans only, the only
          loans a borrowing takes. */}
      <SharedTopUpCard
        loanId={row.loanId}
        active={row.status === 'active' && !closedThisSession}
        erc20Pair={!isRental && !collateralIsNft}
        busy={busy}
        setBusy={setBusy}
      />

      {/* #4534 — the refill rule on the borrowing's collateral reserve: the
          owner's own setting, so shown to the borrower-position holder and
          to whoever may set or end it. */}
      <ReserveRefillCard
        loanId={row.loanId}
        holdsBorrower={freshData(nftOwners) !== undefined && isBorrowerHolder}
        active={row.status === 'active' && !closedThisSession}
        erc20Pair={!isRental && !collateralIsNft}
        busy={busy}
        setBusy={setBusy}
      />

      {/* #4068 — on a loan a refinance opened: the earlier loan's borrowing
          and its standing settings, and the one step that makes them act
          here. Only for the confirmed borrower-position holder of an open
          ERC-20 loan, the only loan a borrowing takes. */}
      {address &&
      freshData(nftOwners) !== undefined &&
      isBorrowerHolder &&
      row.status === 'active' &&
      !closedThisSession &&
      !isRental &&
      singleCollateral ? (
        <RefinanceCarryCard
          loanId={row.loanId}
          lendingAsset={row.lendingAsset as `0x${string}`}
          collateralAsset={row.collateralAsset as `0x${string}`}
          busy={busy}
          setBusy={setBusy}
        />
      ) : null}

      {doneMessage ? (
        <div className="banner banner-info" role="status">
          <CircleCheck aria-hidden />
          <span className="banner-body">{doneMessage}</span>
        </div>
      ) : null}
      {busy ? (
        <div className="banner banner-info" role="status">
          <span className="banner-body">
            {phase === 'approving'
              ? copy.positions.details.phase.approving
              : phase === 'submitting'
                ? copy.positions.details.phase.submitting
                : copy.positions.details.phase.waiting}
          </span>
        </div>
      ) : null}
      {error ? (
        <div className="banner banner-danger" role="alert">
          <span className="banner-body">{error}</span>
        </div>
      ) : null}

      {action === 'repay' && (saleCompletionPending || saleHoldResolving) && !isRental ? (
        // Accepted-sale completion window (Codex #1511 r4 P1): repay
        // is normally the never-blocked safety valve, but here it
        // would terminalize the loan under the buyer's committed
        // funds and permanently strand the recovery completion. The
        // window is momentary (post-refresh acceptance auto-completes
        // atomically; this state is the legacy mid-flight shape).
        <div className="banner banner-warn" role="alert">
          <span className="banner-body">
            {saleCompletionPending
              ? copy.saleHold.completionPaused
              : copy.earlyRepay.checkingInterlocks}
          </span>
        </div>
      ) : actionLabel && action && actionReceipt ? (
        confirmingSurface === 'action' ? (
          // Position writes go through the SAME six-row review surface
          // as every other write flow — the wallet prompt is never the
          // first place the user sees what a click will do.
          <section className="card" id="repay-action">
            <ConfirmReceipt
              busy={busy}
              confirmLabel={copy.positions.details.confirmAction(actionLabel)}
              onBack={() => setConfirmingSurface(null)}
              onConfirm={() => void run(action)}
              // wallet/public client hydrate async after connect —
              // without this the first click lands in run()'s early
              // return and silently does nothing.
              disabled={
                !onSupportedChain ||
                !walletClient ||
                !publicClient ||
                (action !== 'repay' && !sanctionsClear) ||
                // #2373 r4 — a confirmation opened while the claim was still
                // being checked must stand down if the read then confirms
                // there is nothing to collect.
                (action !== 'repay' && claimPayoutState === 'none')
              }
              data={actionReceipt}
            >
              {actingNote}
              {action !== 'repay' && claimPayoutState === 'none' ? (
                <div className="banner banner-warn" role="status" style={{ marginBottom: 12 }}>
                  <span className="banner-body">{copy.positions.details.nothingWaiting}</span>
                </div>
              ) : null}
              {action === 'repay' &&
              !isRental &&
              repayShown !== null ? (
                // Repay stays open with a pending refinance request
                // (it's the safety valve — never block it), but the
                // request's fate must be stated before signing. #2406 r3 —
                // so must an UNANSWERED check: a request from another
                // device could exist, and repaying would strand it too. An
                // expired request is not live; its own card covers cleanup.
                <div className="banner banner-warn" role="alert" style={{ marginBottom: 12 }}>
                  <span className="banner-body">
                    {repayShown === 'pending'
                      ? copy.refinance.repayWarnPending
                      : copy.refinance.repayWarnUnchecked}
                  </span>
                </div>
              ) : null}
              {action === 'repay' && saleAcceptedOnFallback && !isRental ? (
                // Stated, not enforced: the linked purchase is already
                // stranded by the fallback state, so this settlement
                // is the borrower's to make — but it decides the
                // purchase's fate, so say so before they sign.
                <div className="banner banner-warn" role="alert" style={{ marginBottom: 12 }}>
                  <span className="banner-body">
                    {copy.saleHold.acceptedOnFallback}
                  </span>
                </div>
              ) : null}
              {action === 'repay' && offsetPend.pending && !isRental ? (
                // Same rule for a live offset: repay stays open (the
                // safety valve), but settling this way strands the
                // linked offset offer — say so before signing.
                <div className="banner banner-warn" role="alert" style={{ marginBottom: 12 }}>
                  <span className="banner-body">
                    {copy.offset.blockedOtherPaths}
                  </span>
                </div>
              ) : null}
              {action !== 'repay' && claimPayoutText?.provisional && claimPayoutText.note ? (
                // #2373 r3 — a payout the claim itself can change (the
                // fallback claim tries an internal match first) is said
                // again at the moment of signing, not only on the page.
                <div className="banner banner-warn" role="status" style={{ marginBottom: 12 }}>
                  <span className="banner-body">{claimPayoutText.note}</span>
                </div>
              ) : null}
            </ConfirmReceipt>
          </section>
        ) : (
          <>
          {claimPayoutState === 'ready' && claimPayoutText ? (
            <p className="claim-payout" id="claim-payout">
              {claimPayoutText.provisional
                ? actingFor
                  ? copy.positions.details.acting.recorded(claimPayoutText.what)
                  : copy.positions.details.recordedForYou(claimPayoutText.what)
                : actingFor
                  ? copy.positions.details.acting.receives(claimPayoutText.what)
                  : copy.positions.details.youWillReceive(claimPayoutText.what)}
              {payoutNotes(claimPayoutText, 'context') ? (
                <span className="claim-payout-note">{payoutNotes(claimPayoutText, 'context')}</span>
              ) : null}
            </p>
          ) : claimPayoutState === 'checking' ? (
            <p className="claim-payout" id="claim-payout">
              {copy.positions.details.youWillReceiveChecking}
            </p>
          ) : claimPayoutState === 'unconfirmed' ? (
            <p className="claim-payout" id="claim-payout">
              {copy.positions.details.payoutUnconfirmed}
            </p>
          ) : claimPayoutState === 'none' ? (
            <p className="claim-payout" id="claim-payout">
              {copy.positions.details.nothingWaiting}
            </p>
          ) : null}
          <button
            type="button"
            id="repay-action"
            className="btn btn-primary btn-block"
            disabled={
              busy ||
              !onSupportedChain ||
              (action !== 'repay' && !sanctionsClear) ||
              claimPayoutState === 'none'
            }
            onClick={() => setConfirmingSurface('action')}
          >
            {actionLabel}
          </button>
          </>
        )
      ) : role === 'unverified' ? (
        <div className="banner banner-warn" role="alert">
          <ShieldQuestion aria-hidden />
          <span className="banner-body">
            {copy.positions.details.roleUnverified}
          </span>
        </div>
      ) : role === 'viewer' && !replacedBy ? (
        <div className="banner banner-info">
          <ShieldQuestion aria-hidden />
          <span className="banner-body">
            {copy.positions.details.connectToAct}
          </span>
        </div>
      ) : role === 'checking' ? (
        // UX-025 — while the on-chain role read is in flight, render a
        // disabled placeholder instead of nothing, so a borrower
        // mid-repay sees the action is coming rather than a receipt with
        // no button beneath it.
        <button type="button" className="btn btn-primary btn-block" disabled>
          {copy.positions.details.confirmingRole}
        </button>
      ) : null}

      <p className="muted">
        <Link to="/positions">{copy.positions.details.backToPositions}</Link>
      </p>
    </div>
  );
}
