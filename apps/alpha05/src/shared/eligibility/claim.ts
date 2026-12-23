/**
 * RB-ELIG for collecting a loan's claim (LN-48 lender, LN-49 borrower): the
 * one rule that decides whether this wallet may run one side's claim now,
 * used by the loan page, the Claims page and the review alike. It reads the
 * inputs `claimAsLender` / `claimAsBorrower` check, in the order they check
 * them, and the dry run stays the protocol's last word (it also screens the
 * wallet against the sanctions list and a frozen claim's recorded party,
 * which no plain read answers the same way).
 *
 * What it holds, and why:
 * - the protocol pause: claims stop under it (RB-SWITCH class 2);
 * - a wallet the sanctions screen flags, or flagged before while the screen
 *   cannot be read: every claim screens its caller first, so what is held for
 *   it stays frozen until it is de-listed (RB-FROZEN; the screen's outage
 *   alone never blocks anyone else's claim, and a side frozen for a recorded
 *   party is the dry run's to refuse);
 * - a loan state the side cannot claim in: a running loan, a settled one,
 *   and for the borrower a loan in fallback (the lender's claim, or a cure,
 *   resolves it first);
 * - a side already claimed, except a lender side whose basket shares a token
 *   refused at its claim are still recorded (#4537 C4): their retry,
 *   `claimBasketSlices`, is open to the holder, also once the loan settled;
 * - any wallet but the one that manages that side's position holder: the
 *   holder itself, or, once a replacement retired it, the wallet that
 *   replaced it (the claim pays the holder's own vault either way, never the
 *   caller's or the party recorded at the start);
 * - nothing left to pay.
 */
import type { CopyAccess } from '../copy/useCopy';
import { actingFor } from '../protection/manager';
import { sideClaimableStatus, sideOpen, slicesOnly, type ClaimSide, type SideClaim } from '../claims/loanClaim';
import { callerBar, frozenRefusal, type FrozenState } from '../sanctions/posture';
import { closed, OPEN, unknownVerdict, type Refusal, type Verdict } from './types';

type Hex = `0x${string}`;

/** `LibVaipakam.LoanStatus.Active` / `.Settled`. */
const STATUS_ACTIVE = 0;
const STATUS_SETTLED = 3;

export interface ClaimInputs {
  side: ClaimSide;
  status: number;
  loanAssetType: number;
  /** The protocol pause; null when unread. */
  paused: boolean | null;
  /** That side's position holder now; null when unread (or the position
   *  was burned by an earlier claim, which `claim.claimed` then says). */
  holder: Hex | null;
  /** The wallet that manages that holder now (`readManagerOf`); null when
   *  unread, which withholds the claim. */
  manager: Hex | null;
  /** The side's claim; null when unread. */
  claim: SideClaim | null;
  /** The caller's standing with the sanctions screen (RB-FROZEN); undefined
   *  or unknown never blocks: the dry run screens the caller too. */
  frozen?: FrozenState;
}

export function claimVerdict(i: ClaimInputs, caller: Hex, copy: Pick<CopyAccess, 'text'>, readAt: number): Verdict {
  const { text } = copy;
  const refuse = (code: string, reason: string, switchClass: '2' | null = null): Verdict =>
    closed([{ code, reason, reopensAt: null, remedy: null } satisfies Refusal], switchClass, readAt, 'own');
  if (i.paused === null) return unknownVerdict(text('loanClaim.unread'));
  if (i.paused) return refuse('EnforcedPause', text('loanClaim.paused'), '2');
  const bar = callerBar(i.frozen);
  if (bar !== null) return closed([frozenRefusal(bar, copy)], null, readAt, 'own');
  // The basket retry asks no loan state of its own: a settled loan may still
  // record lender shares a token refused.
  const retry = i.claim !== null && slicesOnly(i.side, i.claim);
  if (!sideClaimableStatus(i.side, i.status) && !(retry && i.status === STATUS_SETTLED)) {
    if (i.status === STATUS_ACTIVE) return refuse('InvalidLoanStatus', text('loanClaim.running'));
    if (i.status === STATUS_SETTLED) return refuse('InvalidLoanStatus', text('loanClaim.settled'));
    return refuse('InvalidLoanStatus', text('loanClaim.fallbackWaits'));
  }
  if (i.claim === null) return unknownVerdict(text('loanClaim.unread'));
  // The lender's claim refuses a claimed row first, the borrower's an empty
  // side; each then checks the holder.
  const empty = (): Verdict => refuse(i.claim!.claimed ? 'AlreadyClaimed' : 'NothingToClaim', text(i.claim!.claimed ? 'loanClaim.already' : 'loanClaim.nothing'));
  if (i.side === 'lender' && i.claim.claimed && !retry) return empty();
  if (i.side === 'borrower' && !sideOpen('borrower', i.claim, i.loanAssetType)) return empty();
  if (i.holder === null) return unknownVerdict(text('loanClaim.unread'));
  const acting = actingFor(i.holder, i.manager, caller);
  if (acting === 'unread') return unknownVerdict(text('loanClaim.unread'));
  if (acting === 'other') {
    const replaced = i.holder.toLowerCase() === caller.toLowerCase();
    return refuse('NotNFTOwner', text(replaced ? 'loanClaim.replaced' : i.side === 'lender' ? 'loanClaim.notLender' : 'loanClaim.notBorrower'));
  }
  if (!sideOpen(i.side, i.claim, i.loanAssetType)) return empty();
  return { ...OPEN, readAt, rail: 'own' };
}
