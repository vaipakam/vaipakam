/**
 * LN-62 — a borrower's payment reserve (#2814, #3681, Borrowing A). A
 * borrowing is one owner's set of loans on one pair; its owner can set aside
 * the lending token in their own vault for it. The standing instructions
 * that pay interest or repay at the due date draw on that reserve, and an
 * extension of the borrowing's earliest-due loan inside its extension window
 * draws on what the payments do not need. It is the reserve of kind 0; the
 * collateral reserve (kind 1) belongs to the top-up instruction and is not
 * listed here. The reserve stays the depositor's: it is not free balance
 * while reserved, it is never moved by anyone else, and the depositor can
 * take back what is unused whatever its loans' states and whether or not
 * they still own the borrowing.
 *
 * Everything here is read from the chain. The index only names the
 * borrowings a wallet funded or withdrew a reserve for (candidates widen,
 * never decide); each is then read as `withdrawBorrowingReserve` reads it,
 * and the protocol's dry run is the last word on whether it pays now (it
 * also checks the account's manager and the sanctions screen).
 */
import { parseEventLogs, type Abi, type Log, type PublicClient } from 'viem';
import { BorrowingFacetABI, LoanFacetABI, StandingInstructionFacetABI, StandingInstructionPlanFacetABI } from '@vaipakam/contracts/abis';
import type { CopyAccess } from '../copy/useCopy';
import { closed, OPEN, unknownVerdict, type Refusal, type Verdict } from '../eligibility/types';
import type { LoanDetails } from '../positions/loanView';
import { ASSET_ERC20, LOAN_STATUS_ACTIVE } from '../positions/model';
import { answerOrNull } from '../reads/answer';
import type { IndexerClient } from '../reads/world/indexerClient';
import { frozenRefusal, type FrozenState } from '../sanctions/posture';

type Hex = `0x${string}`;

export const STANDING = StandingInstructionFacetABI as Abi;
const PLAN = StandingInstructionPlanFacetABI as Abi;
const BORROWING = BorrowingFacetABI as Abi;
const LOAN = LoanFacetABI as Abi;

/** The reserve kind this list is about: the payment reserve. */
export const RESERVE_PAYMENT = 0;

/** The events the indexer files under the reserve's depositor; each names
 *  the borrowing. Either kind widens the candidates; the row is read for the
 *  payment reserve only. */
export const RESERVE_KINDS = ['BorrowingReserveFunded', 'BorrowingReserveFundedFromVault', 'BorrowingReserveWithdrawn'] as const;

/** The collateral reserve (#3681 kind 1), which only moves between the
 *  owner's borrowings here (#4534). */
export const RESERVE_COLLATERAL = 1;

/** How far a discovery walks the wallet's history (pages of 100). */
const MAX_PAGES = 10;

/** The borrowings the index names under `wallet` for a reserve step, from
 *  each row's `borrowingId`. Throws when the index does not answer, so the
 *  surface states that instead of an empty list. */
export async function discoverReserveBorrowings(indexer: IndexerClient, chainId: number, wallet: Hex): Promise<{ borrowingIds: bigint[]; complete: boolean }> {
  const ids = new Set<string>();
  let before: string | null = null;
  const done = (complete: boolean) => ({ borrowingIds: [...ids].map((s) => BigInt(s)), complete });
  for (let page = 0; page < MAX_PAGES; page++) {
    const q = new URLSearchParams({ chainId: String(chainId), actor: wallet, kind: RESERVE_KINDS.join(','), limit: '100' });
    if (before) q.set('before', before);
    const res: { events?: { args?: { borrowingId?: unknown } | null }[]; nextBefore?: string | null } = await indexer.getJson(`/activity?${q.toString()}`);
    for (const e of res.events ?? []) {
      const id = e.args?.borrowingId;
      if ((typeof id === 'string' || typeof id === 'number') && /^\d+$/.test(String(id)) && String(id) !== '0') ids.add(String(id));
    }
    if (!res.nextBefore) return done(true);
    before = res.nextBefore;
  }
  return done(false);
}

/** `getBorrowingReserve(borrowingId, wallet)`: the borrowing's owner, its
 *  lending token and this wallet's payment reserve for it. */
export interface BorrowingReserve {
  owner: Hex;
  asset: Hex;
  reserved: bigint;
}

/** One loan the borrowing has stored, and whether it still counts in it. */
export interface BorrowingLoan {
  loanId: bigint;
  /** Null when the loan could not be read. */
  loan: LoanDetails | null;
  /** Null when unread. A loan stops counting when it ends or its borrower
   *  token moves. */
  counts: boolean | null;
}

/** This wallet's collateral reserve for a borrowing (#4534): the
 *  borrowing's collateral token and what the wallet has reserved in it. */
export interface CollateralReserve {
  asset: Hex;
  reserved: bigint;
}

/** One borrowing as the depositor's withdrawal reads it. */
export interface ReserveRow {
  borrowingId: bigint;
  /** Null when the reserve view could not be read. */
  reserve: BorrowingReserve | null;
  /** Null when the reserve view could not be read (with `reserve`). */
  collateral: CollateralReserve | null;
  /** Null when the borrowing's loan list could not be read. */
  loans: BorrowingLoan[] | null;
}

interface ReserveViewTuple {
  owner: Hex;
  paymentAsset: Hex;
  paymentReserve: bigint;
  collateralAsset: Hex;
  collateralReserve: bigint;
}

/** One borrowing, every read at one block (`blockNumber`, or the head). */
export async function readReserveRow(c: PublicClient, diamond: Hex, borrowingId: bigint, wallet: Hex, blockNumber?: bigint): Promise<ReserveRow> {
  const at = { blockNumber: blockNumber ?? (await c.getBlockNumber({ cacheTime: 0 })) };
  const read = <T>(abi: Abi, functionName: string, args: readonly unknown[]) => answerOrNull(c.readContract({ address: diamond, abi, functionName, args, ...at }) as Promise<T>);
  const [view, ids] = await Promise.all([read<ReserveViewTuple>(PLAN, 'getBorrowingReserve', [borrowingId, wallet]), read<readonly bigint[]>(BORROWING, 'getBorrowingLoans', [borrowingId])]);
  const loans =
    ids === null
      ? null
      : await Promise.all(
          ids.map(async (loanId) => {
            const [loan, drop] = await Promise.all([read<LoanDetails>(LOAN, 'getLoanDetails', [loanId]), read<number>(BORROWING, 'borrowingDropReason', [borrowingId, loanId])]);
            return { loanId, loan, counts: drop === null ? null : Number(drop) === 0 };
          }),
        );
  return {
    borrowingId,
    reserve: view ? { owner: view.owner, asset: view.paymentAsset, reserved: view.paymentReserve } : null,
    collateral: view ? { asset: view.collateralAsset, reserved: view.collateralReserve } : null,
    loans,
  };
}

/** The borrowing `loanId` counts in now, or 0 (a loan that has ended counts
 *  in none); null when unread. */
export function readBorrowingOf(c: PublicClient, diamond: Hex, loanId: bigint): Promise<bigint | null> {
  return answerOrNull(c.readContract({ address: diamond, abi: BORROWING, functionName: 'borrowingOf', args: [loanId] }) as Promise<bigint>);
}

/** Whether an extension of a loan in the borrowing can still draw on this
 *  wallet's reserve: the wallet owns the borrowing (an extension charges only
 *  its owner), and a loan still counts in it that can be extended (running,
 *  an ERC-20 loan, no interest cadence). `null` when an input is unread. */
export function reserveDrawable(row: ReserveRow, wallet: Hex): boolean | null {
  if (row.reserve === null) return null;
  if (row.reserve.owner.toLowerCase() !== wallet.toLowerCase()) return false;
  if (row.loans === null) return null;
  let unread = false;
  for (const l of row.loans) {
    if (l.loan === null || l.counts === null) {
      unread = true;
      continue;
    }
    const extendable = Number(l.loan.status) === LOAN_STATUS_ACTIVE && Number(l.loan.assetType) === ASSET_ERC20 && Number(l.loan.periodicInterestCadence) === 0;
    if (l.counts && extendable) return true;
  }
  return unread ? null : false;
}

/** Whether the row belongs on the list: a reserve left, or a read that
 *  failed (said so, never dropped). */
export function reserveRowShown(row: ReserveRow): boolean {
  if (row.reserve === null) return true;
  return row.reserve.reserved > 0n || (row.collateral?.reserved ?? 0n) > 0n;
}

/**
 * RB-ELIG for `withdrawBorrowingReserve` (kind 0), in the order it checks: the protocol
 * pause (the withdrawal is one of the withdrawals a pause stops); the
 * sanctions screen on the caller, which here is fail-open in an outage, so
 * only a flagged wallet is refused (RB-FROZEN); then whether anything is
 * reserved. The account-manager check is the dry run's.
 */
export function reserveVerdict(row: ReserveRow, paused: boolean | null, copy: Pick<CopyAccess, 'text'>, readAt: number, frozen?: FrozenState): Verdict {
  const { text } = copy;
  const refuse = (code: string, reason: string, switchClass: '2' | null = null): Verdict =>
    closed([{ code, reason, reopensAt: null, remedy: null } satisfies Refusal], switchClass, readAt, 'own');
  if (paused === null) return unknownVerdict(text('reserve.unread'));
  if (paused) return refuse('EnforcedPause', text('reserve.paused'), '2');
  if (frozen === 'flagged') return closed([frozenRefusal('flagged', copy)], null, readAt, 'own');
  if (row.reserve === null) return unknownVerdict(text('reserve.unread'));
  if (row.reserve.reserved === 0n) return refuse('LoanReserveZeroAmount', text('reserve.nothing'));
  return { ...OPEN, readAt, rail: 'own' };
}

/** The whole row as a key: any change to what the review states reopens it. */
export function reserveRowKey(row: ReserveRow): string {
  return [
    row.reserve ? `${row.reserve.owner.toLowerCase()}:${row.reserve.asset.toLowerCase()}=${row.reserve.reserved}` : 'unread',
    row.collateral ? `${row.collateral.asset.toLowerCase()}=${row.collateral.reserved}` : 'unread',
    row.loans === null ? 'unread' : row.loans.map((l) => `${l.loanId}:${l.loan ? l.loan.status : '?'}:${l.counts === null ? '?' : l.counts ? 1 : 0}`).join(','),
  ].join('|');
}

// ─── The transaction's own record ─────────────────────────────────────────

/** What the transaction recorded as withdrawn from `holder`'s payment
 *  reserve for `borrowingId`: the amount, and what stays reserved after it. */
export function reserveLogs(logs: readonly Log[], diamond: Hex, borrowingId: bigint, holder: Hex): { asset: Hex; amount: bigint; reserved: bigint }[] {
  const own = logs.filter((l) => l.address.toLowerCase() === diamond.toLowerCase());
  const events = parseEventLogs({ abi: STANDING, logs: [...own], strict: false }) as unknown as { eventName: string; args: Record<string, unknown> }[];
  return events
    .filter(
      (e) =>
        e.eventName === 'BorrowingReserveWithdrawn' &&
        Number(e.args.kind) === RESERVE_PAYMENT &&
        BigInt(String(e.args.borrowingId ?? -1)) === borrowingId &&
        String(e.args.holder).toLowerCase() === holder.toLowerCase(),
    )
    .map((e) => ({ asset: e.args.asset as Hex, amount: BigInt(String(e.args.amount)), reserved: BigInt(String(e.args.reserved)) }));
}
