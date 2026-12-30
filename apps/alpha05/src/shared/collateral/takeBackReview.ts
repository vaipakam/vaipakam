/**
 * LN-32 — what taking back collateral stands on, read in one go through the
 * wallet's connection: the loan as stored, who holds the borrower position
 * and its lock, the protocol pause, whether a refinance request stands,
 * whether the protocol prices the collateral now, the protocol's own most
 * that can be taken back now (`calculateMaxWithdrawable`, which moves with
 * prices), the loan's health factor and loan-to-value now, and the
 * protocol's dry run of this very withdrawal, which names a hold no view
 * exposes (a lender's linked sale listing, #3308).
 *
 * Nothing leaves the wallet and no approval is asked: the protocol releases
 * the collateral in the borrower's vault from the loan, as the holder's own
 * free balance (#3710, "all to the vault, one Withdraw"). Taking it to the
 * wallet is the vault's own Withdraw, where protected account mode applies;
 * the review reads the mode only to say so.
 */
import type { Abi, PublicClient } from 'viem';
import { AdminFacetABI, LoanFacetABI, PartialWithdrawalFacetABI, RefinanceFacetABI, RiskFacetABI } from '@vaipakam/contracts/abis';
import { ORDER_STEP, readBorrowerRoute, readLiveHolderOrNull } from '../positions/positionNft';
import type { OwnStateClient } from '../../chain/ownRail';
import type { CopyAccess } from '../copy/useCopy';
import { refusalFromError } from '../eligibility/refusal';
import { checkTakeBack, takeBackVerdict, type TakeBackCheck } from '../eligibility/takeBack';
import type { Refusal, Verdict } from '../eligibility/types';
import type { LoanDetails } from '../positions/loanView';
import { readProtection, type PayoutRoute, type Protection } from '../protection/payout';
import { readLiquidNow } from '../offers/assets';
import { readVault } from '../offers/reads';
import { readTakeBackHold } from './takeBackHold';

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
import { routeChanged } from '../protection/payoutCopy';
import { askThrough } from '../tx/simulate';
import { answerOrNull } from '../reads/answer';

type Hex = `0x${string}`;

const LOAN = LoanFacetABI as Abi;
const ADMIN = AdminFacetABI as Abi;
const RISK = RiskFacetABI as Abi;
const REFINANCE = RefinanceFacetABI as Abi;
export const WITHDRAW = PartialWithdrawalFacetABI as Abi;
/** `LibVaipakam.LiquidityStatus.Liquid`. */

export interface TakeBackReview {
  identity: string;
  loanId: bigint;
  amount: bigint;
  loan: LoanDetails;
  borrowerHolder: Hex | null;
  borrowerLock: number | null;
  /** #4245 — whether the pending swap-to-repay order can no longer fill;
   *  null when none is pending or unread. */
  swapOrderDead: boolean | null;
  /** Whether the pending order comes down for this step (true) or refuses it
   *  (false); null when none is pending or it was not read. */
  orderGivesWay: boolean | null;
  paused: boolean | null;
  refinanceLive: boolean | null;
  collateralLiquid: boolean | null;
  maxWithdrawable: bigint | null;
  /** Why that most is zero, when it is not the loan needing it all. */
  hold: Refusal | null;
  healthFactor: bigint | null;
  ltvBps: bigint | null;
  /** The wallet's protected account mode, or null when it could not be
   *  read. */
  protection: Protection | null;
  /** Where the collateral lands: always the holder's own vault, as free
   *  balance (`credit`); the wallet is reached by the vault's own Withdraw,
   *  the one place protected account mode applies. */
  route: PayoutRoute;
  /** The holder's vault, where the withdrawal's credit is measured; null
   *  when it could not be read. */
  vault: Hex | null;
  amountCheck: TakeBackCheck;
  /** The protocol's dry run of this withdrawal now: null when it passes,
   *  its refusal when it refuses, 'unread' when it could not be run. Asked
   *  only when the app's own rule is open and the amount fits. */
  dryRun: Refusal | null | 'unread';
  verdict: Verdict;
  readAt: number;
}

export async function readTakeBackReview(
  own: OwnStateClient,
  diamond: Hex,
  loanId: bigint,
  amount: bigint,
  identity: string,
  copy: Pick<CopyAccess, 'text'>,
): Promise<TakeBackReview> {
  const account = own.account;
  const facts = await own
    .read(async (c: PublicClient) => {
      const loan = (await c.readContract({ address: diamond, abi: LOAN, functionName: 'getLoanDetails', args: [loanId] })) as LoanDetails;
      const read = <T>(abi: Abi, functionName: string, args: readonly unknown[] = []) => answerOrNull(c.readContract({ address: diamond, abi, functionName, args }) as Promise<T>);
      const [borrowerHolder, borrowerRoute, paused, refinance, liquidity, maxWithdrawable, healthFactor, ltvBps, protectedAccount, vault] = await Promise.all([
        // #3205: through the position-NFT door (the PositionNFT); a retired
        // token has no holder.
        readLiveHolderOrNull(c, diamond, loan.borrowerTokenId),
        readBorrowerRoute(c, diamond, loan.borrowerTokenId, { loanId, step: ORDER_STEP.CollateralWithdrawn, by: account }),
        read<boolean>(ADMIN, 'paused'),
        read<readonly [bigint, boolean]>(REFINANCE, 'getRefinanceRequest', [loanId]),
        answerOrNull(readLiquidNow(c, diamond, loan.collateralAsset as Hex)),
        read<bigint>(WITHDRAW, 'calculateMaxWithdrawable', [loanId]),
        read<bigint>(RISK, 'calculateHealthFactor', [loanId]),
        read<bigint>(RISK, 'calculateLTV', [loanId]),
        readProtection(c, diamond, account),
        answerOrNull(readVault(c, diamond, account)).then((v) => (v === null || v.toLowerCase() === ZERO_ADDRESS ? null : v)),
      ]);
      const hold = maxWithdrawable === 0n && borrowerHolder !== null ? await readTakeBackHold(c, diamond, loanId, borrowerHolder, undefined) : null;
      return {
        loan,
        hold,
        borrowerHolder,
        borrowerLock: borrowerRoute.lock,
        swapOrderDead: borrowerRoute.swapOrderDead,
        orderGivesWay: borrowerRoute.orderGivesWay,
        paused,
        refinanceLive: refinance ? refinance[1] : null,
        collateralLiquid: liquidity,
        maxWithdrawable,
        healthFactor,
        ltvBps,
        protection: protectedAccount,
        vault,
      };
    })
    .then((x) => x.value);
  const readAt = Date.now();
  const verdict = takeBackVerdict(
    {
      status: facts.loan.status,
      assetType: facts.loan.assetType,
      paused: facts.paused,
      borrowerHolder: facts.borrowerHolder,
      borrowerLock: facts.borrowerLock,
      swapOrderDead: facts.swapOrderDead,
      orderGivesWay: facts.orderGivesWay,
      refinanceLive: facts.refinanceLive,
      collateralAsset: facts.loan.collateralAsset,
      collateralLiquid: facts.collateralLiquid,
      maxWithdrawable: facts.maxWithdrawable,
      hold: facts.hold,
    },
    account,
    copy,
    readAt,
  );
  const amountCheck = checkTakeBack(amount, facts.maxWithdrawable);
  let dryRun: TakeBackReview['dryRun'] = null;
  if (verdict.state === 'open' && amountCheck.ok) {
    const dry = await askThrough(own, (c) => c.simulateContract({ address: diamond, abi: WITHDRAW, functionName: 'partialWithdrawCollateral', args: [loanId, amount], account }));
    dryRun = dry.kind === 'answered' ? null : dry.kind === 'reverted' ? refusalFromError(dry.error) : 'unread';
  }
  // The withdrawal first moves a bought borrower position's collateral into
  // the holder's own vault (`LibConsolidation.consolidateToHolder`), so the
  // collateral always leaves the asking holder's vault. Consolidation skips
  // only a loan in fallback, a rental, an illiquid NFT collateral's sale
  // listing, a live swap-to-repay order or a sanctioned holder, each of which
  // the rule above or the dry run already refuses.
  // #3710 (owner decision 2026-11-19, "all to the vault, one Withdraw"):
  // the released collateral becomes free balance in the holder's own vault,
  // whatever the account's protected mode; only the later Withdraw reaches
  // the wallet.
  const route: PayoutRoute = 'credit';
  return { identity, loanId, amount, ...facts, route, amountCheck, dryRun, verdict, readAt };
}

/** Every loan field the receipt states: a change to any reopens the review. */
export const TAKE_BACK_STATED_LOAN_FIELDS = [
  'status',
  'assetType',
  'collateralAsset',
  'collateralAmount',
  'principal',
  'principalAsset',
  'borrowerTokenId',
] as const satisfies readonly (keyof LoanDetails)[];

/** What a re-read found changed, in words, or null. The limit, the health
 *  factor and the loan-to-value move with prices: they are restated, and a
 *  limit that falls below the amount blocks the review through the amount
 *  check rather than reopening it. */
export function takeBackChanged(a: TakeBackReview, b: TakeBackReview, copy: Pick<CopyAccess, 'text'>): string | null {
  const { text } = copy;
  if (TAKE_BACK_STATED_LOAN_FIELDS.some((k) => a.loan[k] !== b.loan[k])) return text('repay.changedLoan');
  if (a.borrowerHolder !== b.borrowerHolder || a.borrowerLock !== b.borrowerLock || a.swapOrderDead !== b.swapOrderDead || a.orderGivesWay !== b.orderGivesWay || a.paused !== b.paused || a.refinanceLive !== b.refinanceLive)
    return text('repay.changedHolders');
  if (routeChanged(a, b)) return text('payout.changed');
  if (a.verdict.state !== b.verdict.state || a.verdict.refusals[0]?.code !== b.verdict.refusals[0]?.code) return text('repay.changedVerdict');
  return null;
}

/** What stops the review here, in words (empty when nothing does): the
 *  app's own rule, an amount above the limit now, or the protocol's dry
 *  run. */
export function takeBackBlockers(r: TakeBackReview, copy: Pick<CopyAccess, 'text' | 'format'>, amountText: (v: bigint) => string): string[] {
  if (r.verdict.state !== 'open') return [r.verdict.refusals[0]?.reason ?? ''];
  if (!r.amountCheck.ok)
    return [r.amountCheck.why === 'over-limit' ? copy.format('takeBack.overLimit', { max: amountText(r.maxWithdrawable ?? 0n) }) : copy.text('takeBack.amountZero')];
  if (r.dryRun === 'unread') return [copy.text('takeBack.dryRunUnread')];
  if (r.dryRun !== null) return [copy.format('repay.dryRunRefused', { reason: r.dryRun.reason })];
  return [];
}
