/**
 * LN-62 — a borrower's two borrowing reserves (#2814, #3681, Borrowing A,
 * #4537 A4). A borrowing is one owner's set of loans on one pair (or one
 * basket loan); its owner can set aside tokens in their own vault for it.
 * The payment reserve (kind 0) holds the lending token: the standing
 * instructions that pay interest or repay at the due date draw on it, and an
 * extension of the borrowing's earliest-due loan inside its extension window
 * draws on what the payments do not need. The collateral reserve (kind 1)
 * holds the pair's collateral token, or on a basket borrowing the leg its
 * owner named: the collateral top-up draws on it. Both are listed and taken
 * back here, the one place a reserve is released after its loans end (a loan
 * page reads only the borrowing its loan counts in now, which is none once
 * the loan ends). Each reserve stays the depositor's: it is not free balance
 * while reserved, it is never moved by anyone else, and the depositor can
 * take back what is unused whatever its loans' states and whether or not
 * they still own the borrowing. One case keeps it there: while the owner's
 * account or position tokens are locked, it goes on paying the borrowing's
 * open loans, so it comes back only after they end or the lock does.
 *
 * Everything here is read from the chain. The index only names the
 * borrowings a wallet funded or withdrew a reserve for (candidates widen,
 * never decide); each is then read as `withdrawBorrowingReserve` reads it,
 * and the protocol's dry run is the last word on whether it pays now.
 *
 * A replaced account's reserves are its own still; the wallet that replaced
 * it takes them back for it, into that account's vault.
 */
import { parseEventLogs, type Abi, type ContractFunctionReturnType, type Log, type PublicClient } from 'viem';
import { BorrowingFacetABI, LoanFacetABI, ProtectedAccountFacetABI, StandingInstructionFacetABI, StandingInstructionPlanFacetABI } from '@vaipakam/contracts/abis';
import type planTyped from '../abi/typed/StandingInstructionPlanFacet';
import type { CopyAccess } from '../copy/useCopy';
import { closed, OPEN, unknownVerdict, type Refusal, type Verdict } from '../eligibility/types';
import type { LoanDetails } from '../positions/loanView';
import { ASSET_ERC20, LOAN_STATUS_ACTIVE } from '../positions/model';
import { forReader } from '../protection/managedCopy';
import type { Acting } from '../protection/manager';
import { answerOrNull } from '../reads/answer';
import type { IndexerClient } from '../reads/world/indexerClient';
import { callerBar, frozenRefusal, type FrozenState } from '../sanctions/posture';

type Hex = `0x${string}`;

export const STANDING = StandingInstructionFacetABI as Abi;
const PLAN = StandingInstructionPlanFacetABI as Abi;
const BORROWING = BorrowingFacetABI as Abi;
const LOAN = LoanFacetABI as Abi;
const PROTECTED = ProtectedAccountFacetABI as Abi;

/** The two reserve kinds, as `withdrawBorrowingReserve` takes them. */
export const RESERVE_PAYMENT = 0;
export const RESERVE_COLLATERAL = 1;
export type ReserveKind = typeof RESERVE_PAYMENT | typeof RESERVE_COLLATERAL;
export const RESERVE_KIND_LIST: readonly ReserveKind[] = [RESERVE_PAYMENT, RESERVE_COLLATERAL];

/** The events the indexer files under the reserve's depositor; each names
 *  the borrowing. Either event widens the candidates; each borrowing is then
 *  read for both reserve kinds. */
export const RESERVE_KINDS = ['BorrowingReserveFunded', 'BorrowingReserveWithdrawn'] as const;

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

/** `getBorrowingReserve(borrowingId, wallet)` for one kind: the
 *  borrowing's owner, the token that reserve holds and this wallet's amount
 *  in it. For a basket borrowing's collateral reserve the token is the leg
 *  its owner named, zero until named (nothing can be reserved before). */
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

/** One reserve of one borrowing, as the depositor's withdrawal reads it. */
export interface ReserveRow {
  borrowingId: bigint;
  kind: ReserveKind;
  /** Null when the reserve view could not be read. */
  reserve: BorrowingReserve | null;
  /** Null when the borrowing's loan list could not be read. */
  loans: BorrowingLoan[] | null;
  /** Whether a lock or a recovery of the borrowing owner's account, or a
   *  lock of its position tokens, holds its settings (`raiseHoldOf`). Null
   *  when unread. */
  ownerHeld: boolean | null;
}

/** The view's fields this read stands on, from the compiled ABI. */
type ReserveViewTuple = Pick<
  ContractFunctionReturnType<typeof planTyped, 'view', 'getBorrowingReserve'>,
  'owner' | 'paymentAsset' | 'paymentReserve' | 'collateralAsset' | 'collateralReserve'
>;

/** One borrowing's reserve of `kind`, every read at one block
 *  (`blockNumber`, or the head). */
export async function readReserveRow(c: PublicClient, diamond: Hex, borrowingId: bigint, wallet: Hex, kind: ReserveKind, blockNumber?: bigint): Promise<ReserveRow> {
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
  const hold = view === null ? null : BigInt(view.owner) === 0n ? 0 : await read<number>(PROTECTED, 'raiseHoldOf', [view.owner]);
  return { borrowingId, kind, reserve: view ? reserveOfKind(view, kind) : null, loans, ownerHeld: hold === null ? null : Number(hold) !== 0 };
}

/** Both reserves of one borrowing, at one block: one row per kind. */
export async function readReserveRows(c: PublicClient, diamond: Hex, borrowingId: bigint, wallet: Hex, blockNumber: bigint): Promise<ReserveRow[]> {
  return Promise.all(RESERVE_KIND_LIST.map((kind) => readReserveRow(c, diamond, borrowingId, wallet, kind, blockNumber)));
}

/** The view's fields for one reserve kind. */
export function reserveOfKind(view: ReserveViewTuple, kind: ReserveKind): BorrowingReserve {
  return kind === RESERVE_PAYMENT
    ? { owner: view.owner, asset: view.paymentAsset, reserved: view.paymentReserve }
    : { owner: view.owner, asset: view.collateralAsset, reserved: view.collateralReserve };
}

/** The borrowing `loanId` counts in now, or 0 (a loan that has ended counts
 *  in none); null when unread. */
export function readBorrowingOf(c: PublicClient, diamond: Hex, loanId: bigint): Promise<bigint | null> {
  return answerOrNull(c.readContract({ address: diamond, abi: BORROWING, functionName: 'borrowingOf', args: [loanId] }) as Promise<bigint>);
}

/** Whether a step on a loan in the borrowing can still draw on this
 *  wallet's reserve: the wallet owns the borrowing (only its owner's reserve
 *  is drawn), and a loan still counts in it that the step can act on. For the
 *  payment reserve that is a loan an extension can act on (running, an ERC-20
 *  loan, no interest cadence); for the collateral reserve, a running loan the
 *  top-up can add to. `null` when an input is unread. */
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
    const running = Number(l.loan.status) === LOAN_STATUS_ACTIVE;
    const actable = row.kind === RESERVE_COLLATERAL ? running : running && Number(l.loan.assetType) === ASSET_ERC20 && Number(l.loan.periodicInterestCadence) === 0;
    if (l.counts && actable) return true;
  }
  return unread ? null : false;
}

/** Whether the reserve stays where it is because its owner's account is held
 *  while a loan still counts in the borrowing: the reserve goes on paying
 *  that loan (`LibBorrowing.requireReserveReleasable`). Null when an input is
 *  unread. */
export function reserveHeld(row: ReserveRow): boolean | null {
  if (row.ownerHeld === false) return false;
  const open = row.loans === null ? null : row.loans.some((l) => l.counts === true) ? true : row.loans.some((l) => l.counts === null) ? null : false;
  if (open === false) return false;
  return row.ownerHeld === null || open === null ? null : true;
}

/** Whether the row belongs on the list: a reserve left, or a read that
 *  failed (said so, never dropped). */
export function reserveRowShown(row: ReserveRow): boolean {
  if (row.reserve === null) return true;
  return row.reserve.reserved > 0n;
}

/**
 * RB-ELIG for `withdrawBorrowingReserve` (either kind), in the order it
 * checks: the protocol pause (the withdrawal is one of the withdrawals a
 * pause stops); whether the caller manages the account the reserve belongs
 * to (`acting`, from `actingFor`: its own wallet, or the one that replaced
 * it); the sanctions screen on the caller, which refuses a flagged wallet
 * and, in an outage, one confirmed flagged before (RB-FROZEN); whether
 * anything is reserved; and whether the reserve must stay for a loan that is
 * still open while its owner's account is locked (`reserveHeld`). `managed` is the account when the reader acts for one
 * they manage, for the words only.
 */
export function reserveVerdict(row: ReserveRow, paused: boolean | null, acting: Acting, copy: Pick<CopyAccess, 'text'>, readAt: number, frozen?: FrozenState, managed: Hex | null = null): Verdict {
  const { text } = copy;
  const refuse = (code: string, reason: string, switchClass: '2' | null = null): Verdict =>
    closed([{ code, reason, reopensAt: null, remedy: null } satisfies Refusal], switchClass, readAt, 'own');
  if (paused === null) return unknownVerdict(text('reserve.unread'));
  if (paused) return refuse('EnforcedPause', text(forReader('reserve.paused', managed)), '2');
  if (acting === 'unread') return unknownVerdict(text('reserve.unread'));
  if (acting === 'other') return refuse('NotAccountManager', text('reserve.notManager'));
  const bar = callerBar(frozen);
  if (bar !== null) return closed([frozenRefusal(bar, copy)], null, readAt, 'own');
  if (row.reserve === null) return unknownVerdict(text('reserve.unread'));
  if (row.reserve.reserved === 0n) return refuse('LoanReserveZeroAmount', text('reserve.nothing'));
  const held = reserveHeld(row);
  if (held === null) return unknownVerdict(text('reserve.unread'));
  if (held) return refuse('LockedReservePaysOpenLoan', text('reserve.heldForLoan'));
  return { ...OPEN, readAt, rail: 'own' };
}

/** The whole row as a key: any change to what the review states reopens it. */
export function reserveRowKey(row: ReserveRow): string {
  return [
    `kind${row.kind}`,
    row.reserve ? `${row.reserve.owner.toLowerCase()}:${row.reserve.asset.toLowerCase()}=${row.reserve.reserved}` : 'unread',
    row.loans === null ? 'unread' : row.loans.map((l) => `${l.loanId}:${l.loan ? l.loan.status : '?'}:${l.counts === null ? '?' : l.counts ? 1 : 0}`).join(','),
    row.ownerHeld === null ? 'held?' : row.ownerHeld ? 'held' : 'free',
  ].join('|');
}

// ─── The transaction's own record ─────────────────────────────────────────

/** What the transaction recorded as withdrawn from `holder`'s reserve of
 *  `kind` for `borrowingId`: the amount, and what stays reserved after it. */
export function reserveLogs(logs: readonly Log[], diamond: Hex, borrowingId: bigint, holder: Hex, kind: ReserveKind): { asset: Hex; amount: bigint; reserved: bigint }[] {
  const own = logs.filter((l) => l.address.toLowerCase() === diamond.toLowerCase());
  const events = parseEventLogs({ abi: STANDING, logs: [...own], strict: false }) as unknown as { eventName: string; args: Record<string, unknown> }[];
  return events
    .filter(
      (e) =>
        e.eventName === 'BorrowingReserveWithdrawn' &&
        Number(e.args.kind) === kind &&
        BigInt(String(e.args.borrowingId ?? -1)) === borrowingId &&
        String(e.args.holder).toLowerCase() === holder.toLowerCase(),
    )
    .map((e) => ({ asset: e.args.asset as Hex, amount: BigInt(String(e.args.amount)), reserved: BigInt(String(e.args.reserved)) }));
}
