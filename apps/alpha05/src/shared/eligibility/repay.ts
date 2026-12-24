/**
 * RB-ELIG for a full repayment (LN-21, LN-30): the one rule that decides
 * whether this wallet may repay a loan in full now, used by the loan page's
 * action and by the review alike. It reads the same inputs the protocol
 * checks in `repayLoan`, and the dry run before signing stays the
 * protocol's own last word (a refusal this rule does not name still stops
 * the repayment, stated as the protocol gives it).
 *
 * What it holds, and why:
 * - a loan that is not running (or in fallback) has nothing to repay;
 * - a running loan past the end of its grace period: the protocol refuses
 *   a repayment then, and the loan goes to default instead (a loan in
 *   fallback is the exception: a full repayment cures it);
 * - the lender's own wallet, recorded or holding the lender position: the
 *   protocol refuses a lender repaying their own loan;
 * - a pending order the holder placed on the borrower position: its
 *   collateral is promised to an order that may still fill. An order anyone
 *   posted in the grace period does not hold: the repayment takes it down;
 * - a rental: it is never repaid from a wallet; its renter closes it from
 *   the rent and buffer prepaid into their own vault (eligibility/closeRental).
 * Deliberately NOT held (the canonical spec): a lender's sale listing, a
 * standing refinance request, the protocol pause (repayment stays open so a
 * borrower can always lower their risk), the Terms gate and the sanctions
 * screen on the payer side (repayment is a close-out). A listed sale that a
 * buyer accepts completes inside the buyer's own transaction, so there is no
 * moment in which an accepted sale is still completing on a running loan.
 */
import type { CopyAccess } from '../copy/useCopy';
import { formatUtc } from '../ui/format';
import { closed, OPEN, unknownVerdict, type Refusal, type Verdict } from './types';

type Hex = `0x${string}`;

/** `LibVaipakam.LoanStatus`. */
export const STATUS_ACTIVE = 0;
export const STATUS_FALLBACK_PENDING = 4;
/** `LibVaipakam.AssetType.ERC20`. */
const ASSET_ERC20 = 0;
/** `LibERC721.LockReason.SwapToRepayIntent`. */
export const LOCK_SWAP_INTENT = 4;

/** #4245 — which copy states a pending swap-to-repay order, for the screens
 *  whose copy group is `group`: the chain's verdict that it can no longer
 *  fill (`true`), its failure to answer (`null`: unknown, never live), or
 *  the plain hold (`false`, or no verdict asked for). */
export function swapOrderKey<G extends 'repay' | 'addColl' | 'takeBack'>(
  group: G,
  dead: boolean | null | undefined,
): `${G}.swapOrder` | `${G}.swapOrderDead` | `${G}.swapOrderUnread` {
  return dead === true ? `${group}.swapOrderDead` : dead === null ? `${group}.swapOrderUnread` : `${group}.swapOrder`;
}

/** What a pending order on the borrower position means for a step that pays
 *  or secures the loan, one rule for all three (repaying, paying part,
 *  adding collateral), as `LibGraceSale` applies it: the holder's own order
 *  holds the step, one anyone posted in the grace period is taken down by it.
 *  `unread` when an order is pending and whose it is could not be read. */
export function orderHold(i: { borrowerLock: number | null; orderByAnyone?: boolean | null }): 'none' | 'holder' | 'taken-down' | 'unread' {
  if (i.borrowerLock !== LOCK_SWAP_INTENT) return 'none';
  if (i.orderByAnyone === null) return 'unread';
  return i.orderByAnyone ? 'taken-down' : 'holder';
}

/** Whether the protocol takes a full repayment at `now`, by the loan's status
 *  and dates alone: a running loan to the end of its grace period, a loan in
 *  fallback with no date. Null when a running loan's date is unread. */
export function repayWindowOpen(status: number, graceEnd: bigint | null, now: bigint): boolean | null {
  if (status === STATUS_FALLBACK_PENDING) return true;
  if (status !== STATUS_ACTIVE) return false;
  return graceEnd === null ? null : now <= graceEnd;
}

export interface RepayInputs {
  status: number;
  assetType: number;
  /** The recorded lender, and who holds the lender position now (null when
   *  unread). */
  recordedLender: Hex;
  lenderHolder: Hex | null;
  /** The end of the grace period (effective, from the loan clock); null
   *  when unread. */
  graceEnd: bigint | null;
  /** The latest block's time. */
  chainNow: bigint;
  /** The borrower position's lock (`positionRoute`); null when unread. */
  borrowerLock: number | null;
  /** #4245 — whether the pending swap-to-repay order can no longer fill
   *  (the position moved after it was placed); absent or null when no
   *  order is pending or it was not read. */
  swapOrderDead?: boolean | null;
  /** Whether the pending order was posted by anyone in the grace period;
   *  null when none is pending or it was not read. */
  orderByAnyone?: boolean | null;
}

export function repayVerdict(i: RepayInputs, payer: Hex, copy: Pick<CopyAccess, 'text' | 'format'>, readAt: number): Verdict {
  const { text, format } = copy;
  const refuse = (code: string, reason: string, reopensAt: number | null = null): Verdict =>
    closed([{ code, reason, reopensAt, remedy: null } satisfies Refusal], null, readAt, 'own');
  if (i.status !== STATUS_ACTIVE && i.status !== STATUS_FALLBACK_PENDING) return refuse('InvalidLoanStatus', text('repay.notRunning'));
  if (i.assetType !== ASSET_ERC20) return refuse('RentalNotHere', text('repay.rentalLater'));
  const me = payer.toLowerCase();
  if (i.recordedLender.toLowerCase() === me || i.lenderHolder?.toLowerCase() === me) return refuse('LenderCannotRepayOwnLoan', text('repay.ownLoan'));
  const inTime = repayWindowOpen(i.status, i.graceEnd, i.chainNow);
  if (i.lenderHolder === null || i.borrowerLock === null || inTime === null) return unknownVerdict(text('repay.unread'));
  if (!inTime) return refuse('RepaymentPastGracePeriod', format('repay.pastGrace', { time: formatUtc(Number(i.graceEnd)) }));
  const hold = orderHold(i);
  if (hold === 'unread') return unknownVerdict(text('repay.unread'));
  if (hold === 'holder') return refuse('LiveIntentCommit', text(swapOrderKey('repay', i.swapOrderDead)));
  return { ...OPEN, readAt, rail: 'own' };
}
