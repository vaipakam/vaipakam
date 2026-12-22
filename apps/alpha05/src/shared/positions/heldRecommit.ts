/**
 * #3631 — "lend this again" for payments a running Auto-lend loan already
 * made. What such a loan pays its lender side while it runs (a partial
 * repayment, a rental day, a periodic sale's proceeds) is held in the lender's
 * vault for the position's claim. When the loan came from the owner's own
 * Auto-lend slot, `recommitHeldToIntent` takes everything held at that moment
 * and sets the principal in it aside in the owner's lending balance in that
 * token, which all their Auto-lend slots lending it share, so it can be lent
 * again while the loan runs. The owner's vault divides the amount: interest is
 * set aside too only where the owner's signed renewal terms say so, and stays
 * free in the vault otherwise. How much of a held amount is interest is not
 * readable before the step, so the review states the rule and the outcome
 * states both measured amounts.
 *
 * The app cannot read which slot a loan came from: the protocol keeps that
 * record private. So the step is offered only when the protocol's own dry run
 * of it passes, and a refusal is said in the protocol's words, except the one
 * that means "not an Auto-lend loan of yours", which shows nothing new (the
 * held amount is already stated on the page).
 */
import { parseEventLogs, type Abi, type Log, type PublicClient } from 'viem';
import { LenderIntentFacetABI } from '@vaipakam/contracts/abis';
import type { OwnStateClient } from '../../chain/ownRail';
import type { CopyAccess } from '../copy/useCopy';
import { readSideClaim } from '../claims/loanClaimReview';
import { refusalFromError } from '../eligibility/refusal';
import type { Refusal } from '../eligibility/types';
import type { Receipt } from '../receipt/types';
import { askThrough } from '../tx/simulate';
import type { LegOutcome } from '../tx/outcome';

type Hex = `0x${string}`;
type Copy = Pick<CopyAccess, 'text' | 'format'>;

const INTENT = LenderIntentFacetABI as Abi;

/** The refusal that means the loan is not one this step applies to (not from
 *  an Auto-lend slot, not running, or carrying a seller's claim). It is not
 *  said as a reason, because most loans are not Auto-lend loans. */
export const NOT_ROLLABLE = 'LenderIntentLoanNotRollable';

export function recommitCall(loanId: bigint) {
  return { abi: INTENT, functionName: 'recommitHeldToIntent' as const, args: [loanId] as const };
}

/** What the step stands on: the held amount at one block, and the protocol's
 *  dry run of the step from the reader's own wallet. */
export interface RecommitReview {
  identity: string;
  loanId: bigint;
  /** What the loan holds for the lender side now, or null when unread. */
  held: bigint | null;
  /** null when the dry run passes, its refusal when it refuses, 'unread'
   *  when it could not be run. */
  dryRun: Refusal | null | 'unread';
  readAt: number;
}

export async function readRecommitReview(own: OwnStateClient, diamond: Hex, loanId: bigint, identity: string): Promise<RecommitReview> {
  const row = await own
    .read(async (c: PublicClient) => readSideClaim(c, diamond, loanId, 'lender', { blockNumber: await c.getBlockNumber({ cacheTime: 0 }) }))
    .then((x) => x.value);
  const held = row === null ? null : row.heldForLender;
  let dryRun: RecommitReview['dryRun'] = null;
  if (held !== null && held > 0n) {
    const dry = await askThrough(own, (c) => c.simulateContract({ address: diamond, ...recommitCall(loanId), account: own.account }));
    dryRun = dry.kind === 'reverted' ? refusalFromError(dry.error) : dry.kind === 'unreadable' ? 'unread' : null;
  }
  return { identity, loanId, held, dryRun, readAt: Date.now() };
}

/** How the page treats the step for this loan now. */
export type RecommitState =
  /** Nothing held, or the loan is not one the step applies to: no card. */
  | { kind: 'none' }
  /** The dry run passes: the step is offered. */
  | { kind: 'open'; held: bigint }
  /** The protocol refuses it for a stated reason. */
  | { kind: 'refused'; held: bigint; refusal: Refusal }
  /** Something it stands on could not be read. */
  | { kind: 'unread' };

export function recommitState(r: RecommitReview): RecommitState {
  if (r.held === null) return { kind: 'unread' };
  if (r.held === 0n) return { kind: 'none' };
  if (r.dryRun === 'unread') return { kind: 'unread' };
  if (r.dryRun === null) return { kind: 'open', held: r.held };
  if (r.dryRun.code === NOT_ROLLABLE) return { kind: 'none' };
  return { kind: 'refused', held: r.held, refusal: r.dryRun };
}

/** What a re-read found changed, in words, or null. */
export function recommitChanged(a: RecommitReview, b: RecommitReview, copy: Pick<CopyAccess, 'text'>): string | null {
  if (a.held !== b.held) return copy.text('heldRecommit.changedAmount');
  if ((a.dryRun === null) !== (b.dryRun === null)) return copy.text('heldRecommit.changedAllowed');
  return null;
}

/** What stops the step here, in words (empty when nothing does). */
export function recommitBlockers(r: RecommitReview, copy: Copy): string[] {
  const state = recommitState(r);
  if (state.kind === 'open') return [];
  if (state.kind === 'unread') return [copy.text('heldRecommit.unread')];
  if (state.kind === 'none') return [copy.text('heldRecommit.notNow')];
  return [copy.format('repay.dryRunRefused', { reason: state.refusal.reason })];
}

export function recommitReceipt(r: RecommitReview, amount: (v: bigint) => string, copy: Copy): Receipt {
  const { text, format } = copy;
  return {
    title: format('heldRecommit.title', { id: r.loanId.toString() }),
    rows: [
      { label: text('heldRecommit.rowAmount'), value: { kind: 'text', text: r.held === null ? text('receipt.unknown') : amount(r.held) }, binding: false },
      { label: text('heldRecommit.rowWhere'), value: { kind: 'text', text: text('heldRecommit.whereValue') }, binding: false },
      { label: text('heldRecommit.rowInterest'), value: { kind: 'text', text: text('heldRecommit.interestValue') }, binding: false },
    ],
    consequences: [text('heldRecommit.amountAtRun'), text('heldRecommit.staysInVault'), text('heldRecommit.slotTerms'), text('heldRecommit.noClaim'), text('heldRecommit.loanUnchanged')],
    prompts: 1,
    readAt: r.readAt,
  };
}

/** The step's record, from the Diamond's own log. */
export interface Recommitted {
  /** What was set aside in the lending balance. */
  amount: bigint;
  /** Interest the owner's terms left out: free in their vault. */
  leftFree: bigint;
  slot: number;
  /** The slot owner's lending balance in that asset after the step. */
  newBalance: bigint;
}

type Parsed = { args: Record<string, unknown> };

export function recommitted(logs: readonly Log[], diamond: Hex, loanId: bigint): Recommitted | null {
  const own = logs.filter((l) => l.address.toLowerCase() === diamond.toLowerCase());
  const events = parseEventLogs({ abi: INTENT, logs: own, eventName: 'HeldRecommittedToIntent', strict: false }) as unknown as Parsed[];
  const hit = events.find((e) => BigInt(e.args.loanId as bigint) === loanId);
  if (!hit) return null;
  return { amount: BigInt(hit.args.amount as bigint), leftFree: BigInt(hit.args.leftFree as bigint), slot: Number(hit.args.slot), newBalance: BigInt(hit.args.newBalance as bigint) };
}

/** RB-CONFIDENCE — the outcome: what the transaction's own record says was
 *  set aside in the lending balance and what stayed free in the vault, never
 *  the reviewed figure. */
export function measureRecommit(r: RecommitReview, logs: readonly Log[], diamond: Hex, amount: (v: bigint) => string, copy: Copy): LegOutcome[] {
  const { text, format } = copy;
  const done = recommitted(logs, diamond, r.loanId);
  if (done === null) return [{ status: 'not-done', label: format('heldRecommit.title', { id: r.loanId.toString() }), reason: text('heldRecommit.notDone') }];
  return [
    { status: 'done', label: format('heldRecommit.legDone', { amount: amount(done.amount), slot: String(done.slot + 1) }) },
    { status: 'done', label: format(done.leftFree === 0n ? 'heldRecommit.legFreeNone' : 'heldRecommit.legFree', { amount: amount(done.leftFree) }) },
    { status: 'done', label: format('heldRecommit.legBalance', { amount: amount(done.newBalance) }) },
  ];
}
