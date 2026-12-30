/**
 * LN-48 / LN-49 — what collecting one side of a loan's claim stands on, read
 * in one go through the wallet's connection: the loan as stored, who holds
 * that side's position, the protocol pause, the side's claim as the protocol
 * records it (every payout still recorded, the lender's net of what past
 * sellers are owed, with the sellers' share read beside it), the wallet's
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
  ClaimFacetABI,
  ClaimPartsFacetABI,
  ClaimViewFacetABI,
  LenderRecoveryFacetABI,
  LoanFacetABI,
  PositionWorthFacetABI,
  SettlementLegFacetABI,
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
import { claimCall, partKind, sideClaimableStatus, type ClaimCall, type ClaimLane, type ClaimSide, type ClaimWait, type SideClaim } from './loanClaim';
import { answerOrNull } from '../reads/answer';

type Hex = `0x${string}`;

const ZERO: Hex = '0x0000000000000000000000000000000000000000';

const LOAN = LoanFacetABI as Abi;
const ADMIN = AdminFacetABI as Abi;
const PARTS = ClaimPartsFacetABI as Abi;
const SETTLEMENT = SettlementLegFacetABI as Abi;
const WORTH = PositionWorthFacetABI as Abi;
const RECOVERY = LenderRecoveryFacetABI as Abi;
export const CLAIM = ClaimFacetABI as Abi;
/** The claim reads live on ClaimViewFacet, split off ClaimFacet. */
const CLAIM_VIEW = ClaimViewFacetABI as Abi;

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
  /** The call this claim runs. */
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

interface PartRow {
  part: number;
  kind: number;
  asset: Hex;
  tokenId: bigint;
  amount: bigint;
}

/** The lender side's payments that still wait in a payer's vault, null when
 *  there are none, `'unread'` when that could not be read. Whether the final
 *  payment is shared when it arrives is asked only while it waits, and is
 *  taken as shared when unread: its figure is then said to be unknown. */
async function readWaits(read: Read, loanId: bigint, lenderTokenId: bigint | null): Promise<ClaimWait | null | 'unread'> {
  const [final, open] = await Promise.all([
    read<{ payer: Hex }>(SETTLEMENT, 'getParkedLenderLeg', [loanId]),
    read<readonly [unknown, bigint]>(SETTLEMENT, 'getParkedHeldLeg', [loanId, ZERO]),
  ]);
  if (final === null || open === null) return 'unread';
  const finalPayment = final.payer.toLowerCase() !== ZERO;
  if (!finalPayment && open[1] === 0n) return null;
  const worth = finalPayment && lenderTokenId !== null ? await read<{ claimKnown: boolean }>(WORTH, 'positionWorth', [lenderTokenId]) : null;
  return { finalPayment, toBeShared: finalPayment && worth?.claimKnown !== true, openPayments: open[1] };
}

/** One side's claim as the protocol records it, or null when any read of it
 *  failed: what is left is never stated short. */
export async function readSideClaim(
  c: PublicClient,
  diamond: Hex,
  loanId: bigint,
  side: ClaimSide,
  at: { blockNumber?: bigint } = {},
  lenderTokenId: bigint | null = null,
): Promise<SideClaim | null> {
  const read: Read = <T>(abi: Abi, functionName: string, args: readonly unknown[]) =>
    answerOrNull(c.readContract({ address: diamond, abi, functionName, args, ...at }) as Promise<T>);
  const lender = side === 'lender';
  const [row, rows, waits] = await Promise.all([
    read<ClaimableTuple>(CLAIM_VIEW, 'getClaimable', [loanId, lender]),
    read<readonly PartRow[]>(PARTS, 'getClaimParts', [loanId, lender]),
    lender ? readWaits(read, loanId, lenderTokenId) : null,
  ]);
  if (row === null || rows === null || waits === 'unread') return null;
  const parts: ClaimLane[] = [];
  for (const p of rows) {
    const kind = partKind(Number(p.part));
    if (kind === null) return null;
    parts.push({ kind, asset: p.asset, assetType: Number(p.kind), tokenId: p.tokenId, amount: p.amount });
  }
  const [asset, amount, claimed, assetType, tokenId, quantity, heldForLender, hasRentalNftReturn] = row;
  return { asset, amount, claimed, assetType: Number(assetType), tokenId, quantity, heldForLender, hasRentalNftReturn, parts, waits };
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
      const asked = sideClaimableStatus(side, Number(loan.status));
      // #3205: the side's LIVE holder through the position-NFT door; a
      // retired (or burned) token has none.
      const holder = await readLiveHolderOrNull(c, diamond, side === 'lender' ? loan.lenderTokenId : loan.borrowerTokenId, at.blockNumber);
      const manager = holder === null ? null : await readManagerOf(c, diamond, holder, at.blockNumber);
      const managed = managedBy(holder, manager, account);
      const [paused, claim, sellersShare, protection, posture] = await Promise.all([
        read<boolean>(ADMIN, 'paused'),
        asked ? readSideClaim(c, diamond, loanId, side, at, loan.lenderTokenId) : null,
        side === 'lender' && asked ? read<bigint>(RECOVERY, 'getSellersShareOfLenderClaim', [loanId]) : null,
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
    { side, status: Number(loan.status), paused: facts.paused, holder: facts.holder, manager: facts.manager, claim: facts.claim, frozen: facts.frozen },
    account,
    copy,
    readAt,
  );
  const lanes = facts.claim?.parts ?? [];
  const call = claimCall(side);
  let dryRun: LoanClaimReview['dryRun'] = null;
  if (verdict.state === 'open') {
    const dry = await askThrough(own, (c) => c.simulateContract({ address: diamond, abi: CLAIM, functionName: call, args: [loanId], account }));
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

const waitKey = ({ claim }: LoanClaimReview) => (claim?.waits ? `${claim.waits.finalPayment}:${claim.waits.toBeShared}:${claim.waits.openPayments}` : '');

/** What a re-read found changed, in words, or null when nothing the review
 *  states moved. A claim's figures do not move with prices: any change to a
 *  payout reopens the review. */
export function loanClaimChanged(a: LoanClaimReview, b: LoanClaimReview, copy: Pick<CopyAccess, 'text'>): string | null {
  const { text } = copy;
  if (CLAIM_STATED_LOAN_FIELDS.some((k) => a.loan[k] !== b.loan[k])) return text('repay.changedLoan');
  if (a.holder !== b.holder || a.manager !== b.manager || a.paused !== b.paused) return text('repay.changedHolders');
  if (a.frozen !== b.frozen) return text('repay.changedVerdict');
  if (a.lanes.map(laneKey).join('|') !== b.lanes.map(laneKey).join('|') || a.sellersShare !== b.sellersShare || waitKey(a) !== waitKey(b)) return text('loanClaim.changedPayout');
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
