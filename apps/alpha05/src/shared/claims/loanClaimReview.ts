/**
 * LN-48 / LN-49 — what collecting one side of a loan's claim stands on, read
 * in one go through the wallet's connection: the loan as stored, who holds
 * that side's position, the protocol pause, the side's claim as the protocol
 * records it (the lender's net of what past sellers are owed, with the
 * sellers' share read beside it; the borrower's with its held surplus and any
 * collateral still under the loan's lien in another token), the wallet's
 * protected account mode (which decides where the payment lands), the wallet
 * that manages the position's holder (the holder, or the wallet that replaced
 * it: only that one may collect, and the payout is the holder's either way),
 * and the protocol's own dry run of this very claim, which also screens the wallet
 * against the sanctions list and a frozen claim's recorded party.
 *
 * A claim moves nothing out of the wallet and asks no approval: the protocol
 * pays from the recorded party's vault to the position's holder.
 */
import { readLiveHolderOrNull } from '../positions/positionNft';
import type { Abi, Log, PublicClient } from 'viem';
import {
  AdminFacetABI,
  BasketFacetABI,
  BasketInKindFacetABI,
  ClaimFacetABI,
  ClaimViewFacetABI,
  LoanFacetABI,
  MetricsFacetABI,
  SellerClaimFacetABI,
} from '@vaipakam/contracts/abis';
import type { OwnStateClient } from '../../chain/ownRail';
import type { CopyAccess } from '../copy/useCopy';
import { claimVerdict } from '../eligibility/claim';
import { refusalFromError } from '../eligibility/refusal';
import type { Refusal, Verdict } from '../eligibility/types';
import type { LoanDetails } from '../positions/loanView';
import { managedBy, readManagerOf } from '../protection/manager';
import { readProtection, type PayoutRoute, type Protection } from '../protection/payout';
import { routeChanged } from '../protection/payoutCopy';
import { frozenState, isFrozenRefusal, readSanctionsPosture, recordedRefusal, type FrozenState } from '../sanctions/posture';
import { askThrough } from '../tx/simulate';
import { matchIncentives } from './claimLog';
import type { PaidIncentive } from './claimOutcome';
import {
  claimCall,
  claimLanes,
  extraLiened,
  mayCarryBasketRecord,
  sideReadStatus,
  slicesFromLegs,
  type BasketAmount,
  type BasketClaim,
  type ClaimCall,
  type ClaimLane,
  type ClaimSide,
  type SideClaim,
} from './loanClaim';
import { answerOrNull } from '../reads/answer';

type Hex = `0x${string}`;

const LOAN = LoanFacetABI as Abi;
const ADMIN = AdminFacetABI as Abi;
const METRICS = MetricsFacetABI as Abi;
const SELLER = SellerClaimFacetABI as Abi;
export const CLAIM = ClaimFacetABI as Abi;
/** The claim reads live on ClaimViewFacet, split off ClaimFacet. */
const CLAIM_VIEW = ClaimViewFacetABI as Abi;
const BASKET = BasketFacetABI as Abi;
/** #4537 C4 — the basket close-out's reads and the lender's retry. */
export const BASKET_IN_KIND = BasketInKindFacetABI as Abi;

/** The ABI a claim call is on. */
export const claimAbi = (call: ClaimCall): Abi => (call === 'claimBasketSlices' ? BASKET_IN_KIND : CLAIM);

export interface LoanClaimReview {
  identity: string;
  loanId: bigint;
  side: ClaimSide;
  loan: LoanDetails;
  holder: Hex | null;
  /** The wallet that manages that holder now; null when unread. */
  manager: Hex | null;
  /** The holder, when the reader collects for it as its manager; null when
   *  the reader collects for themselves. */
  managed: Hex | null;
  paused: boolean | null;
  claim: SideClaim | null;
  /** The call this claim runs: the side's claim, or, once the lender's claim
   *  has run with basket shares a token refused, the retry
   *  (`claimBasketSlices`). */
  call: ClaimCall;
  /** The payouts the claim makes now, in order. */
  lanes: ClaimLane[];
  /** Lender side: what past sellers of the position take from the claim
   *  before the holder (already left out of the row); null when unread or
   *  the borrower side. */
  sellersShare: bigint | null;
  /** The protected mode of the account the payout belongs to. */
  protection: Protection | null;
  /** Where the payment lands, from the wallet's mode and the paying vault. */
  route: PayoutRoute;
  /** The wallet's standing with the sanctions screen at the review's block
   *  (RB-FROZEN). */
  frozen: FrozenState;
  /** The protocol's dry run of this claim now: null when it passes, its
   *  refusal when it refuses, 'unread' when it could not be run. Asked only
   *  when the app's own rule is open. */
  dryRun: Refusal | null | 'unread';
  verdict: Verdict;
  readAt: number;
}

type ClaimableTuple = readonly [Hex, bigint, boolean, number, bigint, bigint, bigint, boolean];

type Read = <T>(abi: Abi, functionName: string, args: readonly unknown[]) => Promise<T | null>;

/**
 * #4537 C4 — a basket close-out in kind's record for one side, or null when
 * the loan carries none (both reads answer empty for a loan that is not a
 * basket). A record the chain refused to answer is `'unread'`, never "none":
 * the side's claim is then unread as a whole. Shares recorded whose amounts
 * could not be read keep the record, with their amounts `'unread'`, never
 * zero. A failed source throws, so the rail tries the next one.
 */
async function readBasketClaim(read: Read, loanId: bigint, side: ClaimSide): Promise<BasketClaim | null | 'unread'> {
  const restRead = await read<readonly [readonly Hex[], readonly bigint[]]>(BASKET_IN_KIND, 'getBasketRestHeld', [loanId]);
  const rest: BasketAmount[] = restRead === null ? [] : restRead[0].map((asset, i) => ({ asset, amount: restRead[1][i] ?? 0n }));
  if (side === 'borrower') {
    if (restRead === null) return 'unread';
    const heldRest = rest.filter((r) => r.amount > 0n);
    return heldRest.length === 0 ? null : { slicesRecorded: false, slices: [], heldRest };
  }
  const recorded = await read<boolean>(BASKET_IN_KIND, 'basketSlicesRecorded', [loanId]);
  if (recorded === null) return 'unread';
  if (!recorded) return null;
  const collateral = await read<readonly [number, readonly { asset: Hex; amount: bigint }[]]>(BASKET, 'getLoanCollateral', [loanId]);
  const slices = collateral === null || restRead === null ? 'unread' : slicesFromLegs(collateral[1], rest);
  return { slicesRecorded: true, slices, heldRest: [] };
}

/** One side's claim as the protocol records it, or null when a read failed.
 *  Given the loan's status and asset type, a basket close-out in kind is
 *  read with it (`basket`); without them it is left unread (null). */
export async function readSideClaim(
  c: PublicClient,
  diamond: Hex,
  loanId: bigint,
  side: ClaimSide,
  at: { blockNumber?: bigint } = {},
  loan?: { status: number; assetType: number },
): Promise<SideClaim | null> {
  const read: Read = <T>(abi: Abi, functionName: string, args: readonly unknown[]) =>
    answerOrNull(c.readContract({ address: diamond, abi, functionName, args, ...at }) as Promise<T>);
  const lender = side === 'lender';
  const [row, surplus, lien, basket] = await Promise.all([
    read<ClaimableTuple>(CLAIM_VIEW, 'getClaimable', [loanId, lender]),
    lender ? null : read<readonly [Hex, bigint, boolean]>(CLAIM_VIEW, 'getBorrowerSurplusClaim', [loanId]),
    lender ? null : read<{ asset: Hex; amount: bigint; released: boolean }>(METRICS, 'getLoanCollateralLien', [loanId]),
    loan && mayCarryBasketRecord(side, loan) ? readBasketClaim(read, loanId, side) : null,
  ]);
  if (row === null || basket === 'unread' || (!lender && (surplus === null || lien === null))) return null;
  const [asset, amount, claimed, assetType, tokenId, quantity, heldForLender, hasRentalNftReturn] = row;
  return {
    asset,
    amount,
    claimed,
    assetType: Number(assetType),
    tokenId,
    quantity,
    heldForLender,
    hasRentalNftReturn,
    surplus: surplus && !surplus[2] && surplus[1] > 0n ? { asset: surplus[0], amount: surplus[1] } : null,
    liened: lender ? null : extraLiened(lien, asset),
    basket,
  };
}

export async function readLoanClaimReview(
  own: OwnStateClient,
  diamond: Hex,
  loanId: bigint,
  side: ClaimSide,
  identity: string,
  copy: Pick<CopyAccess, 'text'>,
): Promise<LoanClaimReview> {
  const account = own.account;
  const facts = await own
    .read(async (c: PublicClient) => {
      // One block for everything the review states: the claim row and the
      // sellers' share of it move together when the claim runs.
      const at = { blockNumber: await c.getBlockNumber({ cacheTime: 0 }) };
      const loan = (await c.readContract({ address: diamond, abi: LOAN, functionName: 'getLoanDetails', args: [loanId], ...at })) as LoanDetails;
      const read = <T>(abi: Abi, functionName: string, args: readonly unknown[] = []) =>
        answerOrNull(c.readContract({ address: diamond, abi, functionName, args, ...at }) as Promise<T>);
      const asked = sideReadStatus(side, Number(loan.status));
      // #3205: the side's LIVE holder through the position-NFT door; a
      // retired (or burned) token has none.
      const holder = await readLiveHolderOrNull(c, diamond, side === 'lender' ? loan.lenderTokenId : loan.borrowerTokenId, at.blockNumber);
      const manager = holder === null ? null : await readManagerOf(c, diamond, holder, at.blockNumber);
      const managed = managedBy(holder, manager, account);
      const [paused, claim, sellersShare, protection, posture] = await Promise.all([
        read<boolean>(ADMIN, 'paused'),
        asked ? readSideClaim(c, diamond, loanId, side, at, { status: Number(loan.status), assetType: Number(loan.assetType) }) : null,
        side === 'lender' && asked ? read<bigint>(SELLER, 'getSellersShareOfLenderClaim', [loanId]) : null,
        readProtection(c, diamond, managed ?? account, at.blockNumber),
        // The protocol screens the wallet that collects.
        readSanctionsPosture(c, diamond, account, at.blockNumber),
      ]);
      return { loan, holder, manager, managed, paused, claim, sellersShare, protection, frozen: frozenState(posture) };
    })
    .then((x) => x.value);
  const readAt = Date.now();
  const { loan } = facts;
  const verdict = claimVerdict(
    { side, status: Number(loan.status), loanAssetType: Number(loan.assetType), paused: facts.paused, holder: facts.holder, manager: facts.manager, claim: facts.claim, frozen: facts.frozen },
    account,
    copy,
    readAt,
  );
  const lanes = facts.claim
    ? claimLanes(side, facts.claim, {
        assetType: Number(loan.assetType),
        principalAsset: loan.principalAsset,
        prepayAsset: loan.prepayAsset,
        tokenId: loan.tokenId,
        quantity: loan.quantity,
      })
    : [];
  const call = claimCall(side, facts.claim);
  let dryRun: LoanClaimReview['dryRun'] = null;
  if (verdict.state === 'open') {
    const dry = await askThrough(own, (c) => c.simulateContract({ address: diamond, abi: claimAbi(call), functionName: call, args: [loanId], account }));
    dryRun = dry.kind === 'reverted' ? refusalFromError(dry.error) : dry.kind === 'unreadable' ? 'unread' : null;
  }
  return {
    identity,
    loanId,
    side,
    loan,
    holder: facts.holder,
    manager: facts.manager,
    managed: facts.managed,
    paused: facts.paused,
    claim: facts.claim,
    call,
    lanes,
    sellersShare: facts.sellersShare,
    protection: facts.protection,
    // A claim pays the current holder's vault, credited as its own funds,
    // whatever its protected mode (the mode delays only the withdrawal).
    route: 'credit',
    frozen: facts.frozen,
    dryRun,
    verdict,
    readAt,
  };
}

/** Every loan field the receipt states or the claim's route depends on: a
 *  change to any reopens the review. */
export const CLAIM_STATED_LOAN_FIELDS = [
  'status',
  'assetType',
  'principalAsset',
  'collateralAsset',
  'lender',
  'borrower',
  'lenderTokenId',
  'borrowerTokenId',
] as const satisfies readonly (keyof LoanDetails)[];

const laneKey = (l: ClaimLane) => `${l.kind}:${l.asset.toLowerCase()}:${l.assetType}:${l.tokenId}:${l.amount}`;

/** What a re-read found changed, in words, or null when nothing the review
 *  states moved. A claim's figures do not move with prices: any change to a
 *  payout reopens the review. */
export function loanClaimChanged(a: LoanClaimReview, b: LoanClaimReview, copy: Pick<CopyAccess, 'text'>): string | null {
  const { text } = copy;
  if (CLAIM_STATED_LOAN_FIELDS.some((k) => a.loan[k] !== b.loan[k])) return text('repay.changedLoan');
  if (a.holder !== b.holder || a.manager !== b.manager || a.paused !== b.paused) return text('repay.changedHolders');
  if (a.call !== b.call) return text('loanClaim.changedPayout');
  if (a.frozen !== b.frozen) return text('repay.changedVerdict');
  if (a.lanes.map(laneKey).join('|') !== b.lanes.map(laneKey).join('|') || a.sellersShare !== b.sellersShare) return text('loanClaim.changedPayout');
  if (routeChanged(a, b)) return text('payout.changed');
  if (a.verdict.state !== b.verdict.state || a.verdict.refusals[0]?.code !== b.verdict.refusals[0]?.code) return text('repay.changedVerdict');
  return null;
}

/** What stops the review here, in words (empty when nothing does). */
export function loanClaimBlockers(r: LoanClaimReview, copy: Pick<CopyAccess, 'text' | 'format'>): string[] {
  if (r.verdict.state !== 'open') return [r.verdict.refusals[0]?.reason ?? ''];
  if (r.dryRun === 'unread') return [copy.text('loanClaim.dryRunUnread')];
  // A sanctions refusal from the dry run is a party the protocol recorded on
  // this side (the app's own rule already refused a barred caller), or a
  // fail-closed release waiting for the screen; said in the frozen-proceeds
  // words (RB-FROZEN).
  if (r.dryRun !== null && isFrozenRefusal(r.dryRun)) return [recordedRefusal(r.dryRun, copy).reason];
  if (r.dryRun !== null) return [copy.format('repay.dryRunRefused', { reason: r.dryRun.reason })];
  return [];
}

/** The matching rewards a claim's transaction paid the claimant (a lender
 *  claim on a loan in fallback runs the protocol's match first, with the
 *  claimant as its matcher), each with its token: the principal token of the
 *  leg's loan, read from the protocol's record of that loan. A token that
 *  could not be read stays null, and the finish card says so. */
export async function readPaidIncentives(own: OwnStateClient, diamond: Hex, r: Pick<LoanClaimReview, 'loanId' | 'loan'>, logs: readonly Log[]): Promise<PaidIncentive[]> {
  const paid = matchIncentives(logs, diamond, r.loanId, own.account);
  if (paid.length === 0) return [];
  const others = [...new Set(paid.filter((p) => p.loanId !== r.loanId).map((p) => p.loanId))];
  const assets = new Map<bigint, Hex | null>([[r.loanId, r.loan.principalAsset]]);
  if (others.length > 0) {
    // Inside the rail a failed source is thrown so the next one is tried;
    // once every source has failed, the tokens stay unread (null) and only
    // those rewards are stated as unknown: the claim's own outcome, already
    // measured from the receipt, is never discarded for them.
    const read = await own
      .read((c: PublicClient) =>
        Promise.all(others.map((id) => answerOrNull(c.readContract({ address: diamond, abi: LOAN, functionName: 'getLoanDetails', args: [id] }) as Promise<LoanDetails>))),
      )
      .then((x) => x.value)
      .catch(() => null);
    others.forEach((id, i) => assets.set(id, read?.[i]?.principalAsset ?? null));
  }
  return paid.map((p) => ({ loanId: p.loanId, amount: p.amount, asset: assets.get(p.loanId) ?? null }));
}
