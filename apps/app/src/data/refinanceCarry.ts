/**
 * #4068 — setting a borrowing's saved settings again on the loan a refinance
 * opened.
 *
 * A refinance closes the old loan and opens a new one. The standing settings
 * (collateral top-up, interest and due-date payments from the reserve, the
 * exit instruction, automatic extension) live on the BORROWING the old loan
 * counted in, not on the loan, so the new loan has none until its holder adds
 * it to that borrowing with one explicit step, `gather(borrowingId,
 * newLoanId)`. Nothing is copied or signed again, and nothing happens on its
 * own.
 *
 * Finding the borrowing is the part that needs care. `borrowingOf(oldLoan)`
 * reads only the borrowing a loan counts in NOW, and a repaid loan counts in
 * none, so it reads 0 right after the refinance. The id comes from the
 * membership events filed under the old loan instead: the last
 * `BorrowingLoanAdded`, unless a later `BorrowingLoanSeparated` or a
 * token-moved `BorrowingLoanDropped` for that same borrowing took it out
 * before it closed. The old loan itself comes from the `LoanRefinanced` event
 * in the transaction that opened the new loan (the refinance completes inside
 * that accept or match), read from the chain's receipt, never assumed.
 *
 * What is not known is stated as not known: an indexer that cannot answer,
 * or a membership history too long to read whole, gives `unknown`, never
 * "no settings".
 */
import { useQuery } from '@tanstack/react-query';
import { usePublicClient } from 'wagmi';
import { decodeEventLog, type Address, type Hex, type PublicClient } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { useActiveChain } from '../chain/useActiveChain';
import { fetchActivity, type IndexedActivityEvent } from './indexer';
import { freshData } from '../lib/freshData';

/** `LibBorrowing.DROP_TOKEN_MOVED`: the loan's borrower token left the owner. */
export const DROP_TOKEN_MOVED = 2;

export const MEMBERSHIP_KINDS = ['BorrowingLoanAdded', 'BorrowingLoanSeparated', 'BorrowingLoanDropped'] as const;
const PAGE = 200;
const MAX_PAGES = 3;

/** An exit instruction's settings, as stored (`LibVaipakam.ExitSettings`). */
export interface ExitView {
  form: number;
  actInFastMarket: boolean;
  toleranceBps: number;
  levelHf: bigint;
  targetHf: bigint;
}

/** A borrower's renewal limits, as stored (`LibVaipakam.BorrowerExtendLimits`). */
export interface ExtendCapsView {
  enabled: boolean;
  minRateBps: number;
  maxRateBps: number;
  maxNewExpiry: bigint;
  /** The wallet that wrote them: the owner's manager at the time. */
  setter: Address;
}

/** The settings a borrowing carries, as `getBorrowing` returns them. */
export interface BorrowingView {
  owner: Address;
  lendingAsset: Address;
  collateralAsset: Address;
  instructions: {
    topUpTriggerHf: bigint;
    topUpTargetHf: bigint;
    payInterest: boolean;
    repayAtDue: boolean;
    repayLeadSeconds: number;
  };
  exitLive: ExitView;
  exitPending: ExitView;
  exitPendingAt: bigint;
  extendCaps: ExtendCapsView;
  extendCapsPending: ExtendCapsView;
  extendCapsPendingAt: bigint;
}

/** One setting that acts on a loan in the borrowing, with its figures. */
export type CarriedSetting =
  | { kind: 'topUp'; triggerHf: bigint; targetHf: bigint }
  | { kind: 'payInterest' }
  | { kind: 'repayAtDue'; leadSeconds: number }
  | { kind: 'exit'; changeWaitingFrom: bigint | null }
  | {
      kind: 'extend';
      /** The limits as stored now. */
      live: ExtendLimits;
      /** A change waiting on them, from `at`, or null. It is in force once
       *  due unless the owner's vault is locked (a lock cancels it), which
       *  the card resolves with {@link extendInForce}. */
      change: { at: bigint; next: ExtendLimits } | null;
    };

/** Renewal limits as they act on a loan: `on` only while enabled and written
 *  by the owner's current manager (`LibSettingsLoosening.extendCapsOn`). */
export interface ExtendLimits {
  on: boolean;
  minRateBps: number;
  maxRateBps: number;
  latestExpiry: bigint;
}

function extendLimits(caps: ExtendCapsView, manager: string): ExtendLimits {
  return {
    on: extendCapsOn(caps, manager),
    minRateBps: Number(caps.minRateBps),
    maxRateBps: Number(caps.maxRateBps),
    latestExpiry: BigInt(caps.maxNewExpiry),
  };
}

/**
 * The renewal limits a gather would actually carry, read the way
 * `LibStandingInstructions.extendCapsInForce` reads them: a waiting change
 * applies once due, with no further write, unless the owner's vault is
 * locked. `locked` null means the lock could not be read; a change that is
 * already due is then reported as possibly applying (`dueUnread`), never
 * silently dropped. `waiting` is a change still ahead, which will also act on
 * the loan after it is added.
 */
export function extendInForce(
  s: Extract<CarriedSetting, { kind: 'extend' }>,
  nowSec: bigint,
  locked: boolean | null,
): { inForce: ExtendLimits; waiting: { at: bigint; next: ExtendLimits } | null; dueUnread: { at: bigint; next: ExtendLimits } | null } {
  const ch = s.change;
  if (ch === null) return { inForce: s.live, waiting: null, dueUnread: null };
  if (BigInt(nowSec) < ch.at) return { inForce: s.live, waiting: ch, dueUnread: null };
  if (locked === false) return { inForce: ch.next, waiting: null, dueUnread: null };
  if (locked === true) return { inForce: s.live, waiting: null, dueUnread: null };
  return { inForce: s.live, waiting: null, dueUnread: ch };
}

/** What the borrowing would switch on for a loan that joins it, in a fixed
 *  order. Empty when it carries no settings. `manager` is the owner's
 *  protection manager: renewal limits another wallet wrote do not act. A
 *  waiting change to the renewal limits is listed with them, so limits that
 *  are off now but switch on when the change applies are never hidden. */
export function carriedSettings(b: BorrowingView, manager: string): CarriedSetting[] {
  const out: CarriedSetting[] = [];
  const exitSet = Number(b.exitLive.form) !== 0 || BigInt(b.exitPendingAt) !== 0n;
  if (exitSet) {
    out.push({ kind: 'exit', changeWaitingFrom: BigInt(b.exitPendingAt) !== 0n ? BigInt(b.exitPendingAt) : null });
  }
  if (BigInt(b.instructions.topUpTriggerHf) !== 0n) {
    out.push({
      kind: 'topUp',
      triggerHf: BigInt(b.instructions.topUpTriggerHf),
      targetHf: BigInt(b.instructions.topUpTargetHf),
    });
  }
  if (b.instructions.payInterest) out.push({ kind: 'payInterest' });
  if (b.instructions.repayAtDue) out.push({ kind: 'repayAtDue', leadSeconds: Number(b.instructions.repayLeadSeconds) });
  const live = extendLimits(b.extendCaps, manager);
  const at = BigInt(b.extendCapsPendingAt);
  const change = at !== 0n ? { at, next: extendLimits(b.extendCapsPending, manager) } : null;
  if (live.on || (change !== null && change.next.on)) out.push({ kind: 'extend', live, change });
  return out;
}

/**
 * The rule `BorrowingFacet.gather` applies to decide whether a gather waits
 * the owner's protection delay, written once for the app as
 * `LibSettingsLoosening` writes it once for the contracts: the gather waits
 * when it would loosen anything for the loan, compared with the settings the
 * loan has now (its current borrowing's in force, or none). Loosening is a
 * sale instruction switched on, sooner, wider or at a worse price, or
 * renewal limits switched on or allowed a higher highest rate. The
 * destination's live settings and any change waiting on it are both
 * compared, since the waiting one reaches the loan when it applies.
 */
export function exitLoosens(cur: ExitView, next: ExitView): boolean {
  if (Number(next.form) === 0) return false;
  return (
    Number(cur.form) === 0 ||
    Number(next.form) !== Number(cur.form) ||
    BigInt(next.levelHf) > BigInt(cur.levelHf) ||
    BigInt(next.targetHf) > BigInt(cur.targetHf) ||
    Number(next.toleranceBps) > Number(cur.toleranceBps) ||
    (next.actInFastMarket && !cur.actInFastMarket)
  );
}

/** Renewal limits loosen when they are switched on or their highest rate rises. */
export function extendLoosens(cur: ExtendCapsView, curOn: boolean, next: ExtendCapsView, nextOn: boolean): boolean {
  if (!nextOn) return false;
  return !curOn || Number(next.maxRateBps) > Number(cur.maxRateBps);
}

/** Renewal limits count only while enabled and written by the owner's
 *  current manager (`LibSettingsLoosening.extendCapsOn`). */
export function extendCapsOn(caps: ExtendCapsView, manager: string): boolean {
  return caps.enabled && caps.setter.toLowerCase() === manager.toLowerCase();
}

/** A waiting change counts as in force once due, unless the owner's vault is
 *  locked (a lock cancels it): `LibStandingInstructions.exitInForce` and
 *  `extendCapsInForce`. */
function inForce<T>(live: T, pending: T, pendingAt: bigint, nowSec: bigint, locked: boolean): T {
  const at = BigInt(pendingAt);
  return at !== 0n && nowSec >= at && !locked ? pending : live;
}

const NO_EXIT: ExitView = { form: 0, actInFastMarket: false, toleranceBps: 0, levelHf: 0n, targetHf: 0n };
const NO_CAPS: ExtendCapsView = {
  enabled: false,
  minRateBps: 0,
  maxRateBps: 0,
  maxNewExpiry: 0n,
  setter: '0x0000000000000000000000000000000000000000',
};

/** What a gather's delay decision compares, read at one block. */
export interface GatherCompare {
  /** The borrowing the loan counts in now, or null for none. */
  src: BorrowingView | null;
  /** The borrowing the loan would join. */
  dst: BorrowingView;
  /** `protectionManagerOf(owner)`: the owner's manager. Source and
   *  destination share the owner (a loan counts only in its holder's
   *  borrowing, and the card offers only the holder's own). */
  manager: Address;
  /** Block time of the read. */
  nowSec: bigint;
}

/** Whether the gather would loosen anything for the loan
 *  (`LibSettingsLoosening.gatherLoosens`). `locked` is the owner's vault
 *  lock, which decides whether a due waiting change on the source is in
 *  force. */
export function gatherLoosens(g: GatherCompare, locked: boolean): boolean {
  const { src, dst, manager, nowSec } = g;
  const srcExit = src ? inForce(src.exitLive, src.exitPending, src.exitPendingAt, nowSec, locked) : NO_EXIT;
  const srcCaps = src ? inForce(src.extendCaps, src.extendCapsPending, src.extendCapsPendingAt, nowSec, locked) : NO_CAPS;
  const srcOn = src !== null && extendCapsOn(srcCaps, manager);
  if (exitLoosens(srcExit, dst.exitLive)) return true;
  if (BigInt(dst.exitPendingAt) !== 0n && exitLoosens(srcExit, dst.exitPending)) return true;
  if (extendLoosens(srcCaps, srcOn, dst.extendCaps, extendCapsOn(dst.extendCaps, manager))) return true;
  return (
    BigInt(dst.extendCapsPendingAt) !== 0n &&
    extendLoosens(srcCaps, srcOn, dst.extendCapsPending, extendCapsOn(dst.extendCapsPending, manager))
  );
}

/** A big-integer id from an activity row's args, or null. */
function argId(args: IndexedActivityEvent['args'], name: string): bigint | null {
  let a: unknown = args;
  if (typeof a === 'string') {
    try {
      a = JSON.parse(a);
    } catch {
      return null;
    }
  }
  const raw = (a as Record<string, unknown> | null)?.[name];
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  try {
    return BigInt(raw);
  } catch {
    return null;
  }
}

/**
 * The borrowing `loanId` last counted in, from its membership rows (any
 * order). Walked in chain order: an add makes that borrowing current; a
 * separate, or a token-moved drop, from the CURRENT borrowing ends it. A drop
 * because the loan closed keeps it (it counted there when it closed), and a
 * drop from a borrowing it had already left is the lazy record of that move.
 * 0 when it counted in none at the end.
 */
export function lastBorrowingOf(rows: readonly IndexedActivityEvent[]): bigint {
  const ordered = [...rows].sort((a, b) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex);
  let current = 0n;
  for (const r of ordered) {
    const b = argId(r.args, 'borrowingId');
    if (b === null || b === 0n) continue;
    if (r.kind === 'BorrowingLoanAdded') current = b;
    else if (r.kind === 'BorrowingLoanSeparated' && b === current) current = 0n;
    else if (r.kind === 'BorrowingLoanDropped' && b === current && argId(r.args, 'reason') === BigInt(DROP_TOKEN_MOVED)) {
      current = 0n;
    }
  }
  return current;
}

/** The old loan a refinance replaced with `newLoanId`, from the logs of the
 *  transaction that opened it. null when that transaction was no refinance. */
export function refinancedFrom(
  logs: readonly { address: string; topics: readonly Hex[]; data: Hex }[],
  diamond: string,
  newLoanId: number,
): bigint | null {
  for (const log of logs) {
    if (log.address.toLowerCase() !== diamond.toLowerCase()) continue;
    try {
      const ev = decodeEventLog({
        abi: DIAMOND_ABI_VIEM,
        topics: log.topics as [Hex, ...Hex[]],
        data: log.data,
      }) as unknown as { eventName: string; args: Record<string, unknown> };
      if (ev.eventName === 'LoanRefinanced' && BigInt(ev.args.newLoanId as bigint) === BigInt(newLoanId)) {
        return BigInt(ev.args.oldLoanId as bigint);
      }
    } catch {
      // Not one of ours, or not an event this ABI names.
    }
  }
  return null;
}

/** A waiting gather of the new loan, as `getPendingGather` returns it. */
export interface PendingGather {
  borrowingId: bigint;
  effectiveAt: bigint;
  tokenUnmoved: boolean;
}

/** What the card can say and offer. */
export type CarryState =
  /** The indexer or the chain could not answer: say so, offer nothing. */
  | { kind: 'unknown' }
  /** The loan replaced no earlier loan, or the earlier one counted in no
   *  borrowing, or that borrowing carries no settings: nothing to say. */
  | { kind: 'none' }
  /** The earlier borrowing is on another pair: its settings cannot act on
   *  this loan, so they are set fresh. */
  | { kind: 'pairDiffers'; oldLoanId: bigint; borrowingId: bigint }
  /** The earlier borrowing belongs to another account. */
  | { kind: 'notOwner'; oldLoanId: bigint; borrowingId: bigint }
  /** The loan already counts in the earlier borrowing. */
  | { kind: 'joined'; oldLoanId: bigint; borrowingId: bigint }
  /** A gather into the earlier borrowing is waiting the owner's delay. */
  | {
      kind: 'waiting';
      oldLoanId: bigint;
      borrowingId: bigint;
      owner: Address;
      settings: CarriedSetting[];
      /** Block time of the read. */
      nowSec: bigint;
      effectiveAt: bigint;
      /** Chain time at the read had reached `effectiveAt`. */
      due: boolean;
      tokenUnmoved: boolean;
    }
  /** The holder may set the settings again. `countsIn` is a borrowing the
   *  loan counts in now (it would leave it), else 0. */
  | {
      kind: 'ready';
      oldLoanId: bigint;
      borrowingId: bigint;
      owner: Address;
      settings: CarriedSetting[];
      /** What decides whether the gather waits the owner's delay. */
      compare: GatherCompare;
      countsIn: bigint;
    };

export interface CarryInputs {
  oldLoanId: bigint;
  borrowingId: bigint;
  borrowing: BorrowingView;
  /** `borrowingOf(newLoanId)`. */
  countsIn: bigint;
  /** `getBorrowing(countsIn)`, or null when the loan counts in none. */
  current: BorrowingView | null;
  /** `protectionManagerOf(borrowing.owner)`. */
  manager: Address;
  pending: PendingGather;
  /** Block time of the read. */
  chainNowSec: bigint;
  holder: string;
  lendingAsset: string;
  collateralAsset: string;
}

/** The card's state from what was read. Pure. */
export function carryState(i: CarryInputs): CarryState {
  const { oldLoanId, borrowingId, borrowing } = i;
  if (BigInt(i.countsIn) === borrowingId) return { kind: 'joined', oldLoanId, borrowingId };
  if (borrowing.owner.toLowerCase() !== i.holder.toLowerCase()) return { kind: 'notOwner', oldLoanId, borrowingId };
  if (
    borrowing.lendingAsset.toLowerCase() !== i.lendingAsset.toLowerCase() ||
    borrowing.collateralAsset.toLowerCase() !== i.collateralAsset.toLowerCase()
  ) {
    return { kind: 'pairDiffers', oldLoanId, borrowingId };
  }
  const settings = carriedSettings(borrowing, i.manager);
  if (BigInt(i.pending.borrowingId) === borrowingId) {
    return {
      kind: 'waiting',
      oldLoanId,
      borrowingId,
      owner: borrowing.owner,
      settings,
      nowSec: BigInt(i.chainNowSec),
      effectiveAt: BigInt(i.pending.effectiveAt),
      due: BigInt(i.chainNowSec) >= BigInt(i.pending.effectiveAt),
      tokenUnmoved: i.pending.tokenUnmoved,
    };
  }
  if (settings.length === 0) return { kind: 'none' };
  return {
    kind: 'ready',
    oldLoanId,
    borrowingId,
    owner: borrowing.owner,
    settings,
    compare: { src: i.current, dst: borrowing, manager: i.manager, nowSec: BigInt(i.chainNowSec) },
    countsIn: BigInt(i.countsIn),
  };
}

type Ctx = { client: PublicClient; diamond: Address; chainId: number };

/** The old loan `newLoanId` replaced: 0n when none, null when unknown. A
 *  loan whose opening the indexer has not read yet is unknown, not "none":
 *  every loan opens with a `LoanInitiated`, so its absence is lag. */
export async function readRefinancedFrom(ctx: Ctx, newLoanId: number): Promise<bigint | null> {
  const page = await fetchActivity(ctx.chainId, { loanId: newLoanId, kinds: ['LoanInitiated'], limit: 5 });
  if (!page) return null;
  const opened = page.events.find((e) => e.kind === 'LoanInitiated' && e.loanId === newLoanId);
  if (!opened) return null;
  const receipt = await ctx.client.getTransactionReceipt({ hash: opened.txHash as Hex });
  return refinancedFrom(receipt.logs, ctx.diamond, newLoanId) ?? 0n;
}

/** The borrowing `oldLoanId` last counted in: 0n when none, null when the
 *  indexer could not answer or the history was too long to read whole. */
export async function readLastBorrowing(chainId: number, oldLoanId: bigint): Promise<bigint | null> {
  const rows: IndexedActivityEvent[] = [];
  let before: string | undefined;
  for (let p = 0; p < MAX_PAGES; p += 1) {
    const page = await fetchActivity(chainId, { loanId: Number(oldLoanId), kinds: MEMBERSHIP_KINDS, limit: PAGE, before });
    if (!page) return null;
    rows.push(...page.events);
    if (!page.nextBefore) return lastBorrowingOf(rows);
    before = page.nextBefore;
  }
  return null;
}

/** Everything the card needs, read at one block. */
export async function readCarryState(
  ctx: Ctx,
  newLoanId: number,
  holder: string,
  lendingAsset: string,
  collateralAsset: string,
): Promise<CarryState> {
  const oldLoanId = await readRefinancedFrom(ctx, newLoanId);
  if (oldLoanId === null) return { kind: 'unknown' };
  if (oldLoanId === 0n) return { kind: 'none' };
  const borrowingId = await readLastBorrowing(ctx.chainId, oldLoanId);
  if (borrowingId === null) return { kind: 'unknown' };
  if (borrowingId === 0n) return { kind: 'none' };
  const head = await ctx.client.getBlock();
  const block = head.number;
  const read = <T,>(functionName: string, args: readonly unknown[]) =>
    ctx.client.readContract({
      address: ctx.diamond,
      abi: DIAMOND_ABI_VIEM,
      functionName,
      args: args as unknown[],
      blockNumber: block,
    }) as Promise<T>;
  const [borrowing, countsIn, pending] = await Promise.all([
    read<BorrowingView>('getBorrowing', [borrowingId]),
    read<bigint>('borrowingOf', [BigInt(newLoanId)]),
    read<PendingGather>('getPendingGather', [BigInt(newLoanId)]),
  ]);
  // The gather's delay rule compares with the settings the loan has now, and
  // counts renewal limits only when the owner's current manager wrote them.
  const [current, manager] = await Promise.all([
    BigInt(countsIn) !== 0n && BigInt(countsIn) !== borrowingId
      ? read<BorrowingView>('getBorrowing', [BigInt(countsIn)])
      : Promise.resolve(null),
    read<Address>('protectionManagerOf', [borrowing.owner]),
  ]);
  return carryState({
    oldLoanId,
    borrowingId,
    borrowing,
    countsIn,
    current,
    manager,
    pending,
    chainNowSec: head.timestamp,
    holder,
    lendingAsset,
    collateralAsset,
  });
}

export const carryQueryKey = (chainId: number, loanId: number) => ['refinanceCarry', chainId, loanId] as const;

/** The card's state for the connected holder. A failed read is `unknown`. */
export function useRefinanceCarry(loanId: number, lendingAsset: string, collateralAsset: string, enabled: boolean) {
  const { readChain, address } = useActiveChain();
  const client = usePublicClient({ chainId: readChain.chainId });
  const q = useQuery({
    queryKey: [...carryQueryKey(readChain.chainId, loanId), address?.toLowerCase()],
    enabled: enabled && Boolean(address) && Boolean(client),
    // A waiting change becomes due on chain time, so a live card is read
    // again to offer the completion once it is; an unanswered read is
    // retried. A loan with nothing to carry is not polled.
    refetchInterval: (query: { state: { data?: CarryState } }) => {
      const k = query.state.data?.kind;
      if (k === 'waiting' || k === 'ready') return 30_000;
      return k === 'unknown' ? 60_000 : false;
    },
    queryFn: async (): Promise<CarryState> => {
      try {
        return await readCarryState(
          { client: client as PublicClient, diamond: readChain.diamondAddress as Address, chainId: readChain.chainId },
          loanId,
          address as string,
          lendingAsset,
          collateralAsset,
        );
      } catch {
        return { kind: 'unknown' };
      }
    },
  });
  return { ...q, data: freshData(q) };
}
