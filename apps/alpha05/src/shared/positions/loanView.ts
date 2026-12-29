/**
 * One loan, read for its own page (LN-04, LN-07, LN-08, LN-09, LN-10, LN-11,
 * LN-12, LN-13): the stored record, who holds each position now, the dates it
 * answers to, its health, and where its collateral is held. OWN state, read
 * through the own rail, because the reader's role follows the position NFT
 * they hold.
 *
 * Every figure is read on its own, and one that could not be read is `null`
 * ("unknown" on the page), never a made-up figure and never zero: a failed
 * health read is not a health factor of 0, an unread date is not computed
 * from the start time and the term (the protocol's loan clock credits paused
 * time; `getLoanDeadlines` is the one source).
 */
import { readLiquidNow } from '../offers/assets';
import { readPriceWait, type PriceWait } from './lastSale';
import { type Abi, type PublicClient } from 'viem';
import {
  AdminFacetABI,
  DefaultedFacetABI,
  LoanClockFacetABI,
  LoanFacetABI,
  MetricsFacetABI,
  NumeraireConfigFacetABI,
  OracleFacetABI,
  PartialWithdrawalFacetABI,
  RefinanceFacetABI,
  RepayPeriodicFacetABI,
} from '@vaipakam/contracts/abis';
import { sideClaimableStatus, type SideClaim } from '../claims/loanClaim';
import { readSideClaim } from '../claims/loanClaimReview';
import { isLiveStatus, LOAN_STATUS_ACTIVE, type Deadlines, type LoanSummary } from './model';
import { LOCK_SWAP_INTENT, type RepayWindow } from '../eligibility/repay';
import { readRepayWindow } from '../repay/window';
import { positionRouteCallFor, readLiveHolderOrNull, readOrderAnswers, readTokenApprovalOrNull } from './positionNft';
import type { Refusal } from '../eligibility/types';
import { readTakeBackHold } from '../collateral/takeBackHold';
import { POSITION_ROUTE } from '@vaipakam/lib/positionNft';
import { answerOrNull } from '../reads/answer';
import { NO_HEALTH, readLoanHealth, type LoanHealth } from '../reads/closeOut';

type Hex = `0x${string}`;

const LOAN = LoanFacetABI as Abi;
const LOAN_CLOCK = LoanClockFacetABI as Abi;
const METRICS = MetricsFacetABI as Abi;
const DEFAULTED = DefaultedFacetABI as Abi;
const PERIODIC = RepayPeriodicFacetABI as Abi;
const NUMERAIRE = NumeraireConfigFacetABI as Abi;
const ADMIN = AdminFacetABI as Abi;
const ORACLE = OracleFacetABI as Abi;
const PARTIAL_WITHDRAWAL = PartialWithdrawalFacetABI as Abi;
const REFINANCE = RefinanceFacetABI as Abi;

/** `LibVaipakam.LiquidityStatus.Illiquid`. */
export const ILLIQUID = 1;

/** The stored loan record, as `getLoanDetails` returns it (the fields the
 *  page states). Rates and the liquidation threshold are the loan's own
 *  snapshots, fixed when it opened, never today's configuration. */
/** Whether the loan's collateral is up for sale on the marketplace: a listing
 *  posted on the loan, or one that came with the offer it opened from. */
export const collateralListed = (borrowerLock: number | null): boolean =>
  borrowerLock === POSITION_ROUTE.PrepayCollateralListing || borrowerLock === POSITION_ROUTE.OfferSaleListing;

/** The initiation fee's row. The loan keeps the rate it was charged in whole
 *  basis points, rounded down, so a 0 is a fee below one basis point (a loan
 *  of a day) or none at all. */
export function initFeeKey(l: Pick<LoanDetails, 'loanInitiationFeeBpsAtInit'>): 'position.initFee' | 'position.initFeeTiny' {
  return l.loanInitiationFeeBpsAtInit === 0 ? 'position.initFeeTiny' : 'position.initFee';
}

export interface LoanDetails extends LoanSummary {
  lender: Hex;
  borrower: Hex;
  principalLiquidity: number;
  collateralLiquidity: number;
  useFullTermInterest: boolean;
  allowsPartialRepay: boolean;
  allowsPrepayListing: boolean;
  periodicInterestCadence: number;
  /** Where the current interest period starts on the record, before any
   *  pause credit: it moves only when a period is settled, so it tells two
   *  periods apart. 0 with no schedule. */
  lastPeriodicInterestSettledAt: bigint;
  liquidationLtvBpsAtInit: number;
  /** The opening limit the loan was admitted under; 0 when none was
   *  recorded. */
  initLtvCapBpsAtInit?: number;
  /** The health-factor floor the loan was admitted under, 1e18-scaled; 0 when
   *  none was recorded. */
  minHealthFactorAtInit?: bigint;
  treasuryFeeBps: number;
  loanInitiationFeeBpsAtInit: number;
  collateralQuantity: bigint;
  quantity: bigint;
  prepayAsset: Hex;
  prepayAmount: bigint;
  /** A rental's buffer, prepaid beside the rent; it funds the late fee only. */
  bufferAmount: bigint;
  /** A rental's settled-through moment: it moves on one day per daily
   *  settlement, so the days already paid are counted from it. */
  lastDeductTime: bigint;
}

/** The protocol's collateral lien (`getLoanCollateralLien`): what the
 *  borrower's vault holds for this loan, and whether it was released. */
export interface CollateralLien {
  user: Hex;
  asset: Hex;
  tokenId: bigint;
  amount: bigint;
  assetType: number;
  released: boolean;
}

/** Who holds each position now (`ownerOf`); `null` when it could not be read
 *  (or the token no longer exists). */
export interface Holders {
  lender: Hex | null;
  borrower: Hex | null;
}

/** The gate that refuses a default the timing already allows. */
export type DefaultRefusal = 'paused' | 'sequencer' | 'admission' | 'price' | 'lastSale';

/** The one default verdict (see `LoanView.defaultable`), from the gates in
 *  the order `triggerDefault` applies them after the timing. */
export function defaultVerdict(g: { timing: boolean | null; paused: boolean | null; sequencerHealthy: boolean | null; admitted: boolean | null; price: PriceWait | 'unread' }): {
  defaultable: boolean | null;
  refusal: DefaultRefusal | null;
} {
  if (g.timing === false) return { defaultable: false, refusal: null };
  if (g.timing === null) return { defaultable: null, refusal: null };
  if (g.paused === true) return { defaultable: false, refusal: 'paused' };
  if (g.sequencerHealthy === false) return { defaultable: false, refusal: 'sequencer' };
  if (g.admitted === false) return { defaultable: false, refusal: 'admission' };
  if (g.price === 'price' || g.price === 'lastSale') return { defaultable: false, refusal: g.price };
  if (g.paused === null || g.sequencerHealthy === null || g.admitted === null || g.price === 'unread') return { defaultable: null, refusal: null };
  return { defaultable: true, refusal: null };
}

/** Whether a loan's collateral is a basket: its assets are recorded one by
 *  one, and the single collateral asset names none. A rental has no
 *  collateral leg at all, which is another thing. */
export const isBasketLoan = (l: Pick<LoanDetails, 'assetType' | 'collateralAsset'>): boolean => l.assetType === 0 && /^0x0{40}$/.test(l.collateralAsset);

export interface LoanView {
  loan: LoanDetails;
  holders: Holders;
  /** #3721 — each position token's single-token approval, read from the
   *  token at the same block: the address it is approved for transfer to,
   *  `'none'`, or `null` when unread (or the side has no live holder). */
  approved: { lender: Hex | 'none' | null; borrower: Hex | 'none' | null };
  /** Live loans only; `null` when unread (or the loan has ended). */
  deadlines: Deadlines | null;
  /** The original due date before any pause credit; `null` when unread. */
  originalMaturity: bigint | null;
  /** Whether a default may be started now: true only when every gate
   *  `triggerDefault` applies that a read can answer passes: the timing
   *  verdict (`isLoanDefaultable`), the global pause (`paused`), the
   *  sequencer (`sequencerHealthy`) and the lender admission
   *  (`defaultKycAdmission`, which refuses only where the network turns
   *  that check on). `null` when a needed read failed. One verdict, so no
   *  surface can say "may now start" on part of the rule. */
  defaultable: boolean | null;
  /** When the timing allows a default but another gate refuses it, which
   *  one, so the page says why it cannot start yet. */
  defaultRefusal: DefaultRefusal | null;
  /** 1e18-scaled, as the protocol computes it (0 is a real reading: the
   *  collateral's risk-adjusted value rounds to nothing). `null` when the
   *  read failed, which is also how the protocol answers for a loan with an
   *  illiquid leg (it refuses the read); the page tells the two apart by
   *  the loan's liquidity classes. */
  healthFactor: bigint | null;
  /** In basis points; `null` when it could not be read (the protocol also
   *  refuses it for a loan with an illiquid leg). */
  ltvBps: bigint | null;
  /** Whether those figures rest on the first price source alone, and until
   *  when; `null` when unread. */
  priceBasis: LoanHealth['priceBasis'];
  lien: CollateralLien | null;
  /** A loan opened to carry a lender's sale (no fee, no rental). */
  saleVehicle: boolean | null;
  /** How many venues the network's sales of collateral can use now
   *  (`swapVenuesOn`). With none on, no liquidation or default can sell this
   *  loan's collateral until one is on again. Running ERC-20 loans only;
   *  `null` when unread or not asked, never zero. */
  saleVenuesOn: bigint | null;
  /** The borrower position's lock (`positionRoute`); null when unread. */
  borrowerLock: number | null;
  /** Whether the pending order on the borrower position comes down when its
   *  holder repays in full, pays a part or adds collateral, or takes
   *  collateral back; each null when none is pending or it was not read. */
  orderGivesWay: { full: boolean | null; part: boolean | null; back: boolean | null };
  /** The latest block's time, which the actions' rules compare dates with
   *  (never the device clock); null when unread. */
  chainNow: bigint | null;
  /** The current interest period of a running loan with a schedule
   *  (`previewPeriodicSettle`); null when it has none, has ended, or the
   *  read failed (`scheduleUnread` tells the last two apart). */
  schedule: PeriodSchedule | null;
  /** Whether the period read was attempted and failed. */
  scheduleUnread: boolean;
  /** Whether periodic settlement is switched on here
   *  (`getPeriodicInterestEnabled`); null when unread or not asked. */
  periodicOn: boolean | null;
  /** Whether the protocol is paused (`paused`), asked for every loan: the
   *  pause stops settlement, a default and every claim alike; null when
   *  unread. */
  paused: boolean | null;
  /** Each side's claim as the protocol records it (LN-48, LN-49), asked
   *  only in a state that side may claim in; null when not asked or unread
   *  (the claim's rule reads the loan's state first, so the two never
   *  meet). */
  claims: { lender: SideClaim | null; borrower: SideClaim | null };
  /** Whether a refinance request is live for a running loan
   *  (`getRefinanceRequest`), which holds a partial repayment; null when
   *  unread or the loan has ended. */
  refinanceLive: boolean | null;
  /** For a running ERC-20 loan, whether the protocol prices its collateral
   *  token now (`liquidityAnswer`), which decides a withdrawal; null when
   *  unread or not asked. Read live: the loan's recorded liquidity class is
   *  its class at opening. */
  collateralLiquidNow: boolean | null;
  /** For a running ERC-20 loan, the most collateral the protocol lets the
   *  borrower take back now (`calculateMaxWithdrawable`, rounded down, 0
   *  when nothing can be); it moves with prices. Null when unread or not
   *  asked. */
  maxWithdrawable: bigint | null;
  /** Why that most is zero, when it is not the loan needing it all. */
  takeBackHold: Refusal | null;
  /** For a running loan, what the protocol holds for the lender position
   *  out of payments the loan already made (`getClaimable(loanId, true)`'s
   *  `heldForLender`): reserved in the stored lender's vault until the
   *  lender's claim pays it, such as a payment parked while the holder was
   *  flagged by the sanctions screen (LN-53, RB-FROZEN). Null when unread
   *  or the loan is not running. */
  heldForLender: bigint | null;
  /** Whether the protocol takes a repayment now, by its own answer; null
   *  when unread or the loan is no running ERC-20 loan. */
  repayWindow: RepayWindow | null;
}

/** One interest period, as the protocol previews its settlement. */
export interface PeriodSchedule {
  cadence: number;
  /** The period's end, pause credit included. */
  periodEndAt: bigint;
  /** When the period may be settled: its end plus its grace. */
  graceEndsAt: bigint;
  /** The interest for the whole period at the principal and rate as they
   *  stand now. */
  expected: bigint;
  /** Interest the borrower's payments have credited to this period. */
  paid: bigint;
  /** `expected - paid`, never below zero. */
  shortfall: bigint;
  /** The protocol's own "settlement callable now": the grace is over and
   *  the loan is Active. It does not account for the switch or the pause,
   *  which are read beside it. */
  canSettleNow: boolean;
}

/** The reader's role on this loan: the positions their wallet HOLDS now,
 *  never the parties recorded when it opened. `null` while either holder is
 *  unread: the role is being confirmed. */
export interface Role {
  lender: boolean;
  borrower: boolean;
}

export function roleOf(holders: Holders, account: Hex): Role | null {
  const a = account.toLowerCase();
  const lender = holders.lender?.toLowerCase() === a;
  const borrower = holders.borrower?.toLowerCase() === a;
  // Both reads are needed for any role: with one unread, a wallet holding
  // the side that was read may hold the other too.
  if (holders.lender === null || holders.borrower === null) return null;
  return { lender, borrower };
}

/** Whether the reader holds at least one side that was read. Unlike
 *  `roleOf`, one side is enough: after one party collects, its position
 *  token is burned and reads as unread, while the other side may still hold
 *  a payout. Anything said about the reader's own standing (the sanctions
 *  posture) keys on this, never on the combined role. */
export function holdsASide(holders: Holders, account: Hex): boolean {
  const a = account.toLowerCase();
  return holders.lender?.toLowerCase() === a || holders.borrower?.toLowerCase() === a;
}

/** One loan's read: `view` is `null` when no loan has this id (the stored
 *  record is empty), which is an answer, never "still reading". */
export interface LoanRead {
  view: LoanView | null;
}

/** Reads one loan. */
export async function readLoanView(client: PublicClient, diamond: Hex, loanId: bigint): Promise<LoanRead> {
  // Every read is pinned to one block, the block whose time the page states:
  // the loan's status, the settlement preview and the chain time then
  // describe the same moment, so no answer is placed against another's
  // state. A block that cannot be read is a failed source (thrown, so the
  // own rail tries the next one), never a reason to read unpinned.
  const block = await client.getBlock({ blockTag: 'latest' });
  const at = { blockNumber: block.number };
  const read = <T>(abi: Abi, functionName: string, args: readonly unknown[] = []) => client.readContract({ address: diamond, abi, functionName, args, ...at }) as Promise<T>;
  // #3205: position-NFT reads go to the chain's position-NFT surface; a
  // holder read carries the retired rule (a closed position has none).
  const readCall = async <T>(call: () => ReturnType<typeof positionRouteCallFor>) => (await client.readContract({ ...call(), ...at })) as T;
  const holder = (tokenId: bigint) => readLiveHolderOrNull(client, diamond, tokenId, block.number);
  const loan = await read<LoanDetails>(LOAN, 'getLoanDetails', [loanId]);
  if (loan.id === 0n) return { view: null };
  const live = isLiveStatus(loan.status);
  const cadence = loan.periodicInterestCadence;

  const scheduled = live && cadence !== 0;
  /** A running ERC-20 loan: one a top-up could apply to. */
  const liveErc20 = live && loan.assetType === 0;
  const [
    lender,
    borrower,
    dates,
    periodic,
    periodicOn,
    timingDefaultable,
    admission,
    paused,
    sequencerHealthy,
    health,
    lien,
    saleVehicle,
    saleVenues,
    borrowerLock,
    refinance,
    collateralLiquidity,
    maxWithdrawable,
    lenderClaim,
    borrowerClaim,
    runningLenderRow,
  ] = await Promise.all([
    holder(loan.lenderTokenId),
    holder(loan.borrowerTokenId),
    live ? answerOrNull(read<readonly [bigint, bigint, bigint, bigint]>(LOAN_CLOCK, 'getLoanDeadlines', [loanId])) : null,
    scheduled ? answerOrNull(read<readonly [number, bigint, bigint, bigint, bigint, bigint, boolean]>(PERIODIC, 'previewPeriodicSettle', [loanId])) : null,
    scheduled ? answerOrNull(read<boolean>(NUMERAIRE, 'getPeriodicInterestEnabled')) : null,
    live ? answerOrNull(read<boolean>(DEFAULTED, 'isLoanDefaultable', [loanId])) : null,
    live ? answerOrNull(read<readonly [boolean, Hex]>(DEFAULTED, 'defaultKycAdmission', [loanId])) : null,
    answerOrNull(read<boolean>(ADMIN, 'paused')),
    live ? answerOrNull(read<boolean>(ORACLE, 'sequencerHealthy')) : null,
    // What a close-out would read: the figures the loan's health card states.
    live ? readLoanHealth(client, diamond, loanId, block.number) : NO_HEALTH,
    answerOrNull(read<CollateralLien>(METRICS, 'getLoanCollateralLien', [loanId])),
    answerOrNull(read<boolean>(METRICS, 'isSaleVehicleLoan', [loanId])),
    liveErc20 ? answerOrNull(read<readonly [bigint, bigint]>(ADMIN, 'swapVenuesOn')) : null,
    live ? answerOrNull(readCall<number>(() => positionRouteCallFor(diamond, loan.borrowerTokenId)).then(Number)) : null,
    live ? answerOrNull(read<readonly [bigint, boolean]>(REFINANCE, 'getRefinanceRequest', [loanId])) : null,
    liveErc20 ? answerOrNull(readLiquidNow(client, diamond, loan.collateralAsset as Hex, at)) : null,
    liveErc20 ? answerOrNull(read<bigint>(PARTIAL_WITHDRAWAL, 'calculateMaxWithdrawable', [loanId])) : null,
    sideClaimableStatus('lender', Number(loan.status)) ? readSideClaim(client, diamond, loanId, 'lender', at, loan.lenderTokenId) : null,
    sideClaimableStatus('borrower', Number(loan.status)) ? readSideClaim(client, diamond, loanId, 'borrower', at, loan.lenderTokenId) : null,
    loan.status === LOAN_STATUS_ACTIVE ? readSideClaim(client, diamond, loanId, 'lender', at) : null,
  ]);

  // #3721 — a live token's approval, at the same block; a token with no live
  // holder has nothing to approve.
  const [lenderApproved, borrowerApproved, orderGivesWay, repayWindow, takeBackHold] = await Promise.all([
    lender === null ? null : readTokenApprovalOrNull(client, diamond, loan.lenderTokenId, block.number),
    borrower === null ? null : readTokenApprovalOrNull(client, diamond, loan.borrowerTokenId, block.number),
    borrowerLock === LOCK_SWAP_INTENT && borrower !== null ? readOrderAnswers(client, diamond, loanId, borrower, block.number) : { full: null, part: null, back: null },
    liveErc20 ? readRepayWindow(client, diamond, loanId, block.number) : null,
    maxWithdrawable === 0n && borrower !== null && !isBasketLoan(loan) ? readTakeBackHold(client, diamond, loanId, borrower, block.number) : null,
  ]);

  // A loan with a cadence answers to its checkpoint too: with the checkpoint
  // or the switch unread, its deadlines are unknown rather than half-known.
  let deadlines: Deadlines | null = null;
  if (dates) {
    const [, pauseCredit, maturity, graceEnd] = dates;
    if (cadence === 0) deadlines = { maturity, graceEnd, pauseCredit, periodic: null };
    else if (periodic && periodicOn !== null) {
      const [, periodEndAt, graceEndsAt, , , shortfall] = periodic;
      deadlines = { maturity, graceEnd, pauseCredit, periodic: { periodEndAt, graceEndsAt, shortfall, enforced: periodicOn } };
    }
  }

  // #3640 — a loan priced at opening is closed out only at a vouched price:
  // whether one is missing, or the collateral is on its last sale, is asked
  // of the default's own plan once the timing allows a default.
  const basket = isBasketLoan(loan);
  const priced = loan.assetType === 0 && (basket || (loan.principalLiquidity !== ILLIQUID && loan.collateralLiquidity !== ILLIQUID));
  const price = timingDefaultable === true && priced ? await readPriceWait(client, diamond, loanId, basket, block.number) : null;
  const verdict = defaultVerdict({ timing: timingDefaultable, paused, sequencerHealthy, admitted: admission ? admission[0] : null, price });

  const view: LoanView = {
    loan,
    holders: { lender, borrower },
    approved: { lender: lenderApproved, borrower: borrowerApproved },
    deadlines,
    originalMaturity: dates ? dates[0] : null,
    defaultable: verdict.defaultable,
    defaultRefusal: verdict.refusal,
    ...health,
    lien,
    saleVehicle,
    saleVenuesOn: saleVenues ? saleVenues[0] : null,
    borrowerLock,
    orderGivesWay,
    chainNow: live ? block.timestamp : null,
    schedule: periodic
      ? {
          cadence: Number(periodic[0]),
          periodEndAt: periodic[1],
          graceEndsAt: periodic[2],
          expected: periodic[3],
          paid: periodic[4],
          shortfall: periodic[5],
          canSettleNow: periodic[6],
        }
      : null,
    scheduleUnread: scheduled && periodic === null,
    periodicOn,
    paused,
    refinanceLive: refinance ? refinance[1] : null,
    collateralLiquidNow: collateralLiquidity,
    maxWithdrawable,
    takeBackHold,
    claims: { lender: lenderClaim, borrower: borrowerClaim },
    heldForLender: runningLenderRow ? runningLenderRow.heldForLender : null,
    repayWindow,
  };
  return { view };
}
