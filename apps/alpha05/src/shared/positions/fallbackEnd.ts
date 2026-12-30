/**
 * #3865 — the dated end of a loan left in the fallback state.
 *
 * Every entry into fallback records when it began and the wait in force
 * then. Once that date has passed, anyone may finish the loan in kind
 * (`FallbackCustodyFacet.finishFallbackInKind`): the split recorded at entry
 * is applied as it stands, the loan becomes Defaulted, and each side's part
 * waits for its own claim. Nothing is sold or priced, and the caller and no
 * wallet is paid.
 *
 * The date is the protocol's, read from `getFallbackEnd`, never worked out
 * here: it is counted on the loan clock, so it moves later by any time the
 * platform spends paused, and past a network outage window it falls in. The
 * page therefore states it as "as it stands now", with what moves it.
 */
import { parseEventLogs, type Abi, type Log, type PublicClient } from 'viem';
import { FallbackCustodyFacetABI, SettlementLegFacetABI, TreasuryParkFacetABI } from '@vaipakam/contracts/abis';
import type { OwnStateClient } from '../../chain/ownRail';
import type { CopyAccess } from '../copy/useCopy';
import { refusalFromError } from '../eligibility/refusal';
import type { Refusal } from '../eligibility/types';
import type { Receipt, ReceiptRow } from '../receipt/types';
import { askThrough } from '../tx/simulate';
import { missing, type LegOutcome } from '../tx/outcome';

type Hex = `0x${string}`;
type Copy = Pick<CopyAccess, 'text' | 'format'>;

export const FALLBACK_CUSTODY = FallbackCustodyFacetABI as Abi;
export const SETTLEMENT_LEG = SettlementLegFacetABI as Abi;
/** The treasury park's host (split off SettlementLegFacet, #3268). */
export const TREASURY_PARK = TreasuryParkFacetABI as Abi;

/** The refusal `finishFallbackInKind` raises when the loan already carries
 *  a parked lender leg (a payment the token refused, held for the lender
 *  side): the lender slice would have no place to park. */
export const LENDER_LEG_PARKED = 'FallbackLenderLegParked';

/** `getFallbackEnd(loanId)`, as the protocol reports it now. All zero when
 *  the loan has no dated end (not in fallback under a live snapshot, or no
 *  entry recorded). */
export interface FallbackEnd {
  enteredAt: bigint;
  waitSeconds: bigint;
  endAt: bigint;
  /** The protocol's own answer: the date has passed, the platform is not
   *  paused and the custody can be finished. It does not foresee a revert
   *  inside a step the finish calls; the dry run does. */
  finishable: boolean;
  /** The loan already carries a parked lender leg (`getParkedLenderLeg`
   *  names a payer). The protocol then reports it unfinishable and refuses
   *  the finish by name (`FallbackLenderLegParked`) until that leg is
   *  released, so the page says why instead of a generic hold. */
  lenderLegParked: boolean;
  /** The time of the block these were read at (#4428: the finish counts as
   *  overdue on the chain's clock, never the device's); null when unread. */
  chainNow: bigint | null;
}

export async function readFallbackEnd(c: PublicClient, diamond: Hex, loanId: bigint, blockNumber?: bigint): Promise<FallbackEnd> {
  // Both reads at one block, so the parked leg and the protocol's answer
  // describe the same state.
  const at = blockNumber ?? (await c.getBlockNumber({ cacheTime: 0 }));
  const [ends, parked, chainNow] = await Promise.all([
    c.readContract({ address: diamond, abi: FALLBACK_CUSTODY, functionName: 'getFallbackEnd', args: [loanId], blockNumber: at }),
    c.readContract({ address: diamond, abi: SETTLEMENT_LEG, functionName: 'getParkedLenderLeg', args: [loanId], blockNumber: at }),
    // Only the overdue note reads it, so an unread time hides the note
    // rather than failing the dated end.
    c.getBlock({ blockNumber: at }).then(
      (b) => b.timestamp,
      () => null,
    ),
  ]);
  const [enteredAt, waitSeconds, endAt, finishable] = ends as readonly [bigint, bigint, bigint, boolean];
  const payer = (parked as { payer: Hex }).payer;
  return { enteredAt, waitSeconds, endAt, finishable, lenderLegParked: BigInt(payer) !== 0n, chainNow };
}

/** What the page can say of the dated end now. */
export type FallbackEndState =
  /** No dated end is recorded: nothing to count down or finish. */
  | { kind: 'none' }
  /** The date has not passed. */
  | { kind: 'waiting'; end: FallbackEnd }
  /** The date has passed and the protocol says it can be finished now. */
  | { kind: 'finishable'; end: FallbackEnd }
  /** A payment the token refused is already held on the loan for the lender
   *  side; the protocol will not finish it in kind until that is released. */
  | { kind: 'parked'; end: FallbackEnd }
  /** The date has passed but the protocol says it cannot be finished now
   *  (the platform is paused, or the custody is of a kind it refuses). */
  | { kind: 'held'; end: FallbackEnd };

export function fallbackEndState(end: FallbackEnd, nowSec: number): FallbackEndState {
  if (end.endAt === 0n) return { kind: 'none' };
  if (end.finishable) return { kind: 'finishable', end };
  if (end.lenderLegParked) return { kind: 'parked', end };
  if (BigInt(nowSec) < end.endAt) return { kind: 'waiting', end };
  return { kind: 'held', end };
}

/** What finishing stands on: the dated end at one block, and the protocol's
 *  dry run of the finish. */
export interface FinishReview {
  identity: string;
  loanId: bigint;
  end: FallbackEnd;
  /** null when the dry run passes, its refusal when it refuses, 'unread'
   *  when it could not be run. */
  dryRun: Refusal | null | 'unread';
  readAt: number;
}

export function finishCall(loanId: bigint) {
  return { abi: FALLBACK_CUSTODY, functionName: 'finishFallbackInKind' as const, args: [loanId] as const };
}

export async function readFinishReview(own: OwnStateClient, diamond: Hex, loanId: bigint, identity: string): Promise<FinishReview> {
  const end = await own
    .read(async (c: PublicClient) => readFallbackEnd(c, diamond, loanId, await c.getBlockNumber({ cacheTime: 0 })))
    .then((x) => x.value);
  let dryRun: FinishReview['dryRun'] = null;
  if (end.finishable) {
    const dry = await askThrough(own, (c) => c.simulateContract({ address: diamond, ...finishCall(loanId), account: own.account }));
    dryRun = dry.kind === 'reverted' ? refusalFromError(dry.error) : dry.kind === 'unreadable' ? 'unread' : null;
  }
  return { identity, loanId, end, dryRun, readAt: Date.now() };
}

/** What a re-read found changed, in words, or null. The date itself may move
 *  later while paused; only whether it can be finished matters here. */
export function finishChanged(a: FinishReview, b: FinishReview, copy: Pick<CopyAccess, 'text'>): string | null {
  if (a.end.finishable !== b.end.finishable || a.end.enteredAt !== b.end.enteredAt || a.end.lenderLegParked !== b.end.lenderLegParked)
    return copy.text('fallbackEnd.changed');
  return null;
}

/** What stops the finish here, in words (empty when nothing does). */
export function finishBlockers(r: FinishReview, copy: Copy): string[] {
  if (!r.end.finishable)
    return [copy.text(r.end.endAt === 0n ? 'fallbackEnd.noneNow' : r.end.lenderLegParked ? 'fallbackEnd.lenderLegParked' : 'fallbackEnd.notFinishableNow')];
  if (r.dryRun === 'unread') return [copy.text('fallbackEnd.dryRunUnread')];
  // A leg parked between the read and the dry run: the protocol's own name.
  if (r.dryRun !== null && r.dryRun.code === LENDER_LEG_PARKED) return [copy.text('fallbackEnd.lenderLegParked')];
  if (r.dryRun !== null) return [copy.format('repay.dryRunRefused', { reason: r.dryRun.reason })];
  return [];
}

export function finishReceipt(r: FinishReview, copy: Copy): Receipt {
  const { text, format } = copy;
  const rows: ReceiptRow[] = [];
  if (r.end.endAt > 0n) rows.push({ label: text('fallbackEnd.rowEnd'), value: { kind: 'time', unixSeconds: Number(r.end.endAt) }, binding: false });
  rows.push({ label: text('fallbackEnd.rowYouGet'), value: { kind: 'text', text: text('fallbackEnd.youGetNothing') }, binding: true });
  return {
    title: format('fallbackEnd.title', { id: r.loanId.toString() }),
    rows,
    consequences: [
      text('fallbackEnd.applySplit'),
      text('fallbackEnd.defaulted'),
      text('fallbackEnd.eachClaims'),
      text('fallbackEnd.refusedSlices'),
      text('loanClaim.pauseHolds'),
    ],
    prompts: 1,
    readAt: r.readAt,
  };
}

/** The finish's record, from the Diamond's own logs. */
export interface FinishedInKind {
  lenderPart: bigint;
  treasuryPart: bigint;
  borrowerPart: bigint;
  caller: Hex;
  /** The lender slice the token refused, held in the payer's vault for the
   *  lender side (`SettlementLegParked` for this loan), or null. */
  lenderParked: bigint | null;
  /** The treasury slice the token refused, held in the borrower's vault for
   *  the treasury (`TreasuryShareParked` in the collateral asset), or null.
   *  The finish event then reports `treasuryPart` 0. */
  treasuryParked: bigint | null;
}

type Parsed = { args: Record<string, unknown> };

export function finishedInKind(logs: readonly Log[], diamond: Hex, loanId: bigint, collateralAsset: Hex): FinishedInKind | null {
  const own = [...logs.filter((l) => l.address.toLowerCase() === diamond.toLowerCase())];
  const events = parseEventLogs({ abi: FALLBACK_CUSTODY, logs: own, eventName: 'FallbackFinishedInKind', strict: false }) as unknown as Parsed[];
  const hit = events.find((e) => BigInt(e.args.loanId as bigint) === loanId);
  if (!hit) return null;
  const legs = parseEventLogs({ abi: SETTLEMENT_LEG, logs: own, eventName: 'SettlementLegParked', strict: false }) as unknown as Parsed[];
  const lenderLeg = legs.find((e) => BigInt(e.args.loanId as bigint) === loanId);
  const treasuryPart = BigInt(hit.args.treasuryPart as bigint);
  // The finish parks at most one treasury share of this loan, in the collateral asset,
  // and only when the treasury received none of it.
  const shares = parseEventLogs({ abi: TREASURY_PARK, logs: own, eventName: 'TreasuryShareParked', strict: false }) as unknown as Parsed[];
  const share =
    treasuryPart === 0n ? shares.find((e) => BigInt(e.args.loanId as bigint) === loanId && String(e.args.asset).toLowerCase() === collateralAsset.toLowerCase()) : undefined;
  return {
    lenderPart: BigInt(hit.args.lenderPart as bigint),
    treasuryPart,
    borrowerPart: BigInt(hit.args.borrowerPart as bigint),
    caller: hit.args.caller as Hex,
    lenderParked: lenderLeg ? BigInt(lenderLeg.args.amount as bigint) : null,
    treasuryParked: share ? BigInt(share.args.amount as bigint) : null,
  };
}

/** RB-CONFIDENCE — the finish card: whether the loan was finished, and the
 *  split the protocol recorded, in the collateral asset. A slice the token
 *  refused is shown as waiting where it is held, never as paid. */
export function measureFinish(
  r: FinishReview,
  logs: readonly Log[],
  diamond: Hex,
  collateralAsset: Hex,
  amount: (v: bigint) => string,
  copy: Copy,
): LegOutcome[] {
  const { text, format } = copy;
  const done = finishedInKind(logs, diamond, r.loanId, collateralAsset);
  const label = format('fallbackEnd.legFinished', { id: r.loanId.toString() });
  if (done === null) return [missing(label, text('fallbackEnd.notFinished'))];
  const lender: LegOutcome =
    done.lenderParked !== null
      ? {
          status: 'not-done',
          label: format('fallbackEnd.legLenderParked', { amount: amount(done.lenderParked) }),
          reason: text('fallbackEnd.lenderParkedWhy'), proof: 'stated',
        }
      : { status: 'done', label: format('fallbackEnd.legLender', { amount: amount(done.lenderPart) }) };
  const treasury: LegOutcome =
    done.treasuryParked !== null
      ? {
          status: 'not-done',
          label: format('fallbackEnd.legTreasuryParked', { amount: amount(done.treasuryParked) }),
          reason: text('fallbackEnd.treasuryParkedWhy'), proof: 'stated',
        }
      : { status: 'done', label: format('fallbackEnd.legTreasury', { amount: amount(done.treasuryPart) }) };
  return [{ status: 'done', label }, lender, { status: 'done', label: format('fallbackEnd.legBorrower', { amount: amount(done.borrowerPart) }) }, treasury];
}
