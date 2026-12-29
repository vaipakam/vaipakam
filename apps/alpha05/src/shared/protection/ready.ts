/**
 * #3345 part 2 — the owner's controls over the protected Ready balance
 * (#3344, `ReadyBalanceFacet`): set the idle period after which an unused
 * Ready balance stops counting, move a Ready balance back to Protected, and
 * cancel a top-up still waiting its delay.
 *
 * The protocol's rules, read from the facet:
 *
 * - `setReadyIdlePeriod(idle)`: the owner only, with protected mode on, the
 *   account not locked or retired. `0` means no
 *   expiry, otherwise the bounds `getReadyIdleBounds` reports (1 to 30 days).
 *   Turning an expiry on, or shortening it, applies at once; lengthening it
 *   or turning it off waits the account's delay and is refused in a pause.
 * - `releaseReady(account, asset, amount)`: the owner or a signer, at once,
 *   even while locked or paused. The page sends the largest amount, which
 *   the facet reads as everything held, a matured top-up included.
 * - `cancelReadyTopUp(account, asset)`: the owner or a signer, only while
 *   the top-up still waits.
 * - `cancelReadyIdleChange(account)`: the owner or a signer, before the
 *   waiting change of the idle period applies, also while paused.
 *
 * The app never moves a Ready balance except by the reader's own step.
 */
import { parseEventLogs, type Abi, type Log, type PublicClient } from 'viem';
import { AdminFacetABI, ReadyBalanceFacetABI } from '@vaipakam/contracts/abis';
import type { OwnStateClient } from '../../chain/ownRail';
import type { CopyAccess } from '../copy/useCopy';
import { refusalFromError } from '../eligibility/refusal';
import type { Refusal } from '../eligibility/types';
import { answerOrNull } from '../reads/answer';
import { missing, type LegOutcome } from '../tx/outcome';
import { askThrough } from '../tx/simulate';
import { formatSpan, formatUtc } from '../ui/format';
import { readRecordOrAbsent } from './signers';

type Hex = `0x${string}`;
type Copy = Pick<CopyAccess, 'text' | 'format'>;
const READY = ReadyBalanceFacetABI as Abi;
const ADMIN = AdminFacetABI as Abi;

/** `ReadyMoved.direction` for a Ready balance moved back to Protected. */
export const READY_TO_PROTECTED = 2;

export type ReadyChoice = { action: 'setIdle'; idle: number } | { action: 'release'; asset: Hex } | { action: 'cancelTopUp'; asset: Hex } | { action: 'cancelIdle' };
export type ReadyAction = ReadyChoice['action'];

/** The parts of the account's mode the Ready rules read. */
export interface ReadyMode {
  enabled: boolean;
  locked: boolean;
  retired: boolean;
  delaySeconds: number;
}

/** `ReadyBalanceFacet.Status`, in the contract's order. */
export const READY_STATUS = ['counts', 'notProtected', 'locked', 'retired', 'voided', 'expired'] as const;
export type ReadyStatus = (typeof READY_STATUS)[number];

export const readyStatus = (n: number | bigint): ReadyStatus | null => READY_STATUS[Number(n)] ?? null;

/** One asset's Ready balance, as `getReadyBalance` reports it. */
export interface ReadyAssetView {
  /** What counts now: zero once voided or expired, while the account is
   *  locked or off, and never above the free balance. */
  effective: bigint;
  /** What is recorded in the current epoch, whether it counts or not. */
  stored: bigint;
  /** A top-up and when it counts (0 = none). The facet still reports one
   *  whose time has passed until a write folds it. */
  pending: bigint;
  pendingAt: number;
  /** When the balance stops counting (0 = no expiry, or nothing held). */
  readyUntil: number;
  status: ReadyStatus | null;
  free: bigint;
}

/**
 * What `releaseReady` would move at `now`: the stored amount and a matured
 * top-up, each only while it has not expired (`LibReadyBalance.settle`
 * zeroes an expired amount and drops an expired top-up before the release
 * reads it). `exact` is false only where the read cannot tell: both a
 * stored amount and a matured top-up, a single expiry date for the two,
 * and the counted figure capped by the free balance. Then `amount` is the
 * most it can move.
 */
export function releasableReady(a: ReadyAssetView, now: number): { amount: bigint; exact: boolean } {
  if (a.status === 'expired' || a.status === 'voided') return { amount: 0n, exact: true };
  const matured = a.pending > 0n && now >= a.pendingAt ? a.pending : 0n;
  const raw = a.stored + matured;
  if (raw === 0n || a.readyUntil === 0) return { amount: raw, exact: true };
  if (now > a.readyUntil) return { amount: 0n, exact: true };
  // One part alone: the date is that part's own.
  if (matured === 0n || a.stored === 0n) return { amount: raw, exact: true };
  // Both: the date is the later of the two, so the earlier may have lapsed.
  // A counted figure under the free balance is the whole of what counts.
  if (a.status === 'counts' && a.effective < a.free) return { amount: a.effective, exact: true };
  return { amount: raw, exact: false };
}

/** Everything a Ready review reads, at one block. */
export interface ReadyFacts {
  account: Hex;
  mode: ReadyMode | 'absent' | null;
  paused: boolean | null;
  /** The idle period in force, seconds (0 = no expiry); null when unread. */
  idle: number | null;
  pendingIdle: { seconds: number; at: number } | null | 'unread';
  bounds: { min: number; max: number } | null;
  /** The chosen asset's balance (release and cancel only); null when unread
   *  or not asked. */
  asset: ReadyAssetView | null;
  chainNow: number | null;
  readAt: number;
}

export interface ReadyReview {
  identity: string;
  choice: ReadyChoice;
  facts: ReadyFacts;
  dryRun: Refusal | null | 'unread';
  readAt: number;
}

export type RawReadyView = {
  effective: bigint;
  stored: bigint;
  pending: bigint;
  pendingAt: bigint | number;
  readyUntil: bigint | number;
  status: number | bigint;
  free: bigint;
};

export const readyAssetView = (v: RawReadyView): ReadyAssetView => ({
  effective: v.effective,
  stored: v.stored,
  pending: v.pending,
  pendingAt: Number(v.pendingAt),
  readyUntil: Number(v.readyUntil),
  status: readyStatus(v.status),
  free: v.free,
});

export async function readReadyFacts(c: PublicClient, diamond: Hex, account: Hex, asset: Hex | null): Promise<ReadyFacts> {
  const block = await c.getBlock({ blockTag: 'latest' });
  const at = { blockNumber: block.number };
  const read = <T>(functionName: string, args: readonly unknown[], abi: Abi = READY) =>
    answerOrNull(c.readContract({ address: diamond, abi, functionName, args, ...at }) as Promise<T>);
  const [rec, paused, settings, bounds, view] = await Promise.all([
    readRecordOrAbsent(c, diamond, account, block.number),
    read<boolean>('paused', [], ADMIN),
    read<readonly [number | bigint, number | bigint, number | bigint, boolean]>('getReadySettings', [account]),
    read<readonly [number | bigint, number | bigint]>('getReadyIdleBounds', []),
    asset === null ? Promise.resolve(null) : read<RawReadyView>('getReadyBalance', [account, asset]),
  ]);
  const m = rec === 'absent' || rec === null ? null : rec.record;
  return {
    account,
    mode: rec === 'absent' ? 'absent' : m === null ? null : { enabled: m.enabled, locked: m.locked, retired: m.retired, delaySeconds: m.delaySeconds },
    paused,
    idle: settings === null ? null : Number(settings[0]),
    pendingIdle: settings === null ? 'unread' : settings[3] ? { seconds: Number(settings[1]), at: Number(settings[2]) } : null,
    bounds: bounds === null ? null : { min: Number(bounds[0]), max: Number(bounds[1]) },
    asset: view === null ? null : readyAssetView(view),
    chainNow: Number(block.timestamp),
    readAt: Date.now(),
  };
}

/** The chain's clock now: the block time at the read plus what has passed. */
export function readyClock(f: Pick<ReadyFacts, 'chainNow' | 'readAt'>, nowMs: number): number | null {
  return f.chainNow === null ? null : f.chainNow + Math.max(0, Math.floor((nowMs - f.readAt) / 1000));
}

/** Whether a change of the idle period from `current` to `next` waits the
 *  delay: turning an expiry on or shortening it applies at once. */
export function idleWaits(current: number, next: number): boolean {
  return !(next !== 0 && (current === 0 || next <= current));
}

/** The call that runs the choice; every one goes to the Diamond. */
/** The amount a release was reviewed at: what `releasableReady` gives at
 *  the review's own block. The call sends exactly this, never "all", so a
 *  top-up that matures while the wallet is open stays in Ready instead of
 *  joining a move the reader did not see; the facet caps it at what still
 *  counts when it lands. Null when the balance or the clock was unread. */
export function reviewedRelease(r: Pick<ReadyReview, 'facts'>): bigint | null {
  const a = r.facts.asset;
  return a === null || r.facts.chainNow === null ? null : releasableReady(a, r.facts.chainNow).amount;
}

export function readyCall(choice: ReadyChoice, account: Hex, diamond: Hex, releaseAmount: bigint = 0n) {
  switch (choice.action) {
    case 'setIdle':
      return { address: diamond, abi: READY, functionName: 'setReadyIdlePeriod', args: [choice.idle] as readonly unknown[] };
    case 'release':
      return { address: diamond, abi: READY, functionName: 'releaseReady', args: [account, choice.asset, releaseAmount] as readonly unknown[] };
    case 'cancelTopUp':
      return { address: diamond, abi: READY, functionName: 'cancelReadyTopUp', args: [account, choice.asset] as readonly unknown[] };
    case 'cancelIdle':
      return { address: diamond, abi: READY, functionName: 'cancelReadyIdleChange', args: [account] as readonly unknown[] };
  }
}

const choiceAsset = (c: ReadyChoice): Hex | null => ('asset' in c ? c.asset : null);

export async function readReadyReview(own: OwnStateClient, diamond: Hex, choice: ReadyChoice, identity: string, copy: Copy): Promise<ReadyReview> {
  const account = own.account;
  const facts = await own.read((c: PublicClient) => readReadyFacts(c, diamond, account, choiceAsset(choice))).then((x) => x.value);
  const base: ReadyReview = { identity, choice, facts, dryRun: null, readAt: Date.now() };
  if (readyBlockers(base, copy).length > 0) return base;
  const call = readyCall(choice, account, diamond, reviewedRelease(base) ?? 0n);
  const dry = await askThrough(own, (c) => c.simulateContract({ ...call, account }));
  return { ...base, dryRun: dry.kind === 'answered' ? null : dry.kind === 'reverted' ? refusalFromError(dry.error) : 'unread', readAt: Date.now() };
}

/** What stops the choice, in words (empty when nothing does), most
 *  fundamental first. A fact the review could not read stops nothing here:
 *  the protocol's dry run answers for it. */
export function readyBlockers(r: ReadyReview, copy: Copy): string[] {
  const { text, format } = copy;
  const f = r.facts;
  const m = f.mode;
  if (m === 'absent') return [text('safety.unavailable')];
  if (m !== null && !m.enabled) return [text('ready.modeOff')];
  const now = readyClock(f, Date.now());
  const c = r.choice;
  switch (c.action) {
    case 'setIdle': {
      if (m !== null && m.retired) return [text('safety.retired')];
      if (m !== null && m.locked) return [text('ready.locked')];
      // Turning the period on, or shortening it, goes through in a pause.
      if (f.paused === true && f.idle !== null && idleWaits(f.idle, c.idle)) return [text('ready.paused')];
      if (f.bounds !== null && c.idle !== 0 && (c.idle < f.bounds.min || c.idle > f.bounds.max))
        return [format('ready.outOfRange', { min: formatSpan(f.bounds.min), max: formatSpan(f.bounds.max) })];
      const pend = f.pendingIdle === 'unread' ? null : f.pendingIdle;
      if (pend !== null && pend.seconds === c.idle) return [format('ready.idleAsked', { at: formatUtc(pend.at) })];
      if (f.idle !== null && f.idle === c.idle && pend === null) return [text('ready.idleSame')];
      break;
    }
    case 'release': {
      const a = f.asset;
      // The amount sent is the reviewed one, so it must have been read.
      if (a === null || f.chainNow === null) return [text('ready.balanceUnread')];
      if (releasableReady(a, f.chainNow).amount === 0n)
        return [a.status === 'expired' && a.readyUntil > 0 ? format('ready.expiredNothing', { at: formatUtc(a.readyUntil) }) : text('ready.nothingHeld')];
      break;
    }
    case 'cancelTopUp': {
      const a = f.asset;
      if (a !== null && a.pending === 0n) return [text('ready.noTopUp')];
      if (a !== null && now !== null && now >= a.pendingAt) return [text('ready.topUpLive')];
      break;
    }
    case 'cancelIdle': {
      const w = f.pendingIdle;
      if (w === null || (w !== 'unread' && now !== null && now >= w.at)) return [text('ready.noIdleChange')];
      break;
    }
  }
  if (r.dryRun !== null && r.dryRun !== 'unread') return [format('safety.dryRunRefused', { reason: r.dryRun.reason })];
  return [];
}

/** What a re-read found changed, in words, or null when nothing the review
 *  states moved. */
export function readyChanged(a: ReadyReview, b: ReadyReview, copy: Pick<CopyAccess, 'text'>): string | null {
  const { text } = copy;
  const key = (r: ReadyReview) =>
    JSON.stringify([r.facts.mode, r.facts.idle, r.facts.pendingIdle, r.facts.asset, r.facts.bounds], (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
  if (key(a) !== key(b)) return text('ready.changed');
  if (a.facts.paused !== b.facts.paused) return text('repay.changedVerdict');
  if ((a.dryRun === null) !== (b.dryRun === null) || (a.dryRun === 'unread') !== (b.dryRun === 'unread')) return text('repay.changedVerdict');
  return null;
}

const TITLE = {
  setIdle: 'ready.titleSetIdle',
  release: 'ready.titleRelease',
  cancelTopUp: 'ready.titleCancelTopUp',
  cancelIdle: 'ready.titleCancelIdle',
} as const satisfies Record<ReadyAction, string>;

export function readyTitle(action: ReadyAction): (typeof TITLE)[ReadyAction] {
  return TITLE[action];
}

type Args = Record<string, unknown>;

/** The choice's outcome, from the Diamond's own logs for this account.
 *  `amountText` writes an amount of an asset for the reader. */
export function measureReady(r: ReadyReview, logs: readonly Log[], diamond: Hex, copy: Copy, amountText: (asset: Hex, amount: bigint) => string): LegOutcome[] {
  const { text, format } = copy;
  const account = r.facts.account.toLowerCase();
  const events = (parseEventLogs({ abi: READY, logs: logs.filter((l) => l.address.toLowerCase() === diamond.toLowerCase()), strict: false }) as unknown as {
    eventName: string;
    args: Args;
  }[]).filter((e) => String(e.args.account ?? '').toLowerCase() === account);
  const c = r.choice;
  const notRecorded = (): LegOutcome[] => [missing(text(TITLE[c.action]), text('ready.notRecorded'))];
  switch (c.action) {
    case 'setIdle': {
      // An earlier change whose wait was over is recorded first, with its own
      // period: only the last statement is this step's.
      const last = events.filter((e) => e.eventName === 'ReadyIdlePeriodSet' || e.eventName === 'ReadyIdlePeriodChangeRequested').at(-1);
      if (last === undefined) return notRecorded();
      return [{ status: 'done', label: idleLegText(Number(last.args.idle), last.eventName === 'ReadyIdlePeriodSet' ? null : Number(last.args.liveAt), copy) }];
    }
    case 'release': {
      // What had ended already is recorded before the move itself.
      const moved = events.findLast(
        (e) => e.eventName === 'ReadyMoved' && Number(e.args.direction) === READY_TO_PROTECTED && String(e.args.asset ?? '').toLowerCase() === c.asset.toLowerCase(),
      );
      return moved ? [{ status: 'done', label: format('ready.legReleased', { amount: amountText(c.asset, BigInt(moved.args.amount as bigint)) }) }] : notRecorded();
    }
    case 'cancelTopUp': {
      const gone = events.findLast((e) => e.eventName === 'ReadyTopUpCancelled' && String(e.args.asset ?? '').toLowerCase() === c.asset.toLowerCase());
      return gone ? [{ status: 'done', label: format('ready.legCancelled', { amount: amountText(c.asset, BigInt(gone.args.amount as bigint)) }) }] : notRecorded();
    }
    case 'cancelIdle':
      return events.some((e) => e.eventName === 'ReadyIdlePeriodChangeCancelled') ? [{ status: 'done', label: text('ready.legIdleCancelled') }] : notRecorded();
  }
}

function idleLegText(idle: number, liveAt: number | null, copy: Copy): string {
  const { text, format } = copy;
  if (liveAt === null) return idle === 0 ? text('ready.legIdleOff') : format('ready.legIdleSet', { span: formatSpan(idle) });
  return idle === 0 ? format('ready.legIdleOffAsked', { at: formatUtc(liveAt) }) : format('ready.legIdleAsked', { span: formatSpan(idle), at: formatUtc(liveAt) });
}
