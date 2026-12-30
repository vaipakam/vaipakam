/**
 * #4534 step 3b — the owner's inbox rows for the reserve refill: a rule they
 * signed lets their borrowing's collateral reserve be topped up from their own
 * free vault balance (`ReserveRefillFacet`). The four events name the owner
 * and a borrowing, never a loan, so the rows need no loan lookup:
 *
 *   - `ReserveRefillRuleSet` (`refill_rule_set`): the platform's record of a
 *     standing permission given with the owner's signature, so an owner who did
 *     not give it learns of it;
 *   - `ReserveRefillRun` (`reserve_refilled`): an amount joined the reserve.
 *     Nothing left the vault. The vault lets one reserve refill at most once an
 *     hour, so every run gets its own row;
 *   - `ReserveRefillSkipped` (`refill_skipped`): a refill was due and none ran,
 *     with the contract's reason;
 *   - `RefillRuleEndedByPlatform` (`refill_rule_ended`): the platform ended the
 *     rule because of a fact only it sees: a loan of the borrowing changed
 *     holder, or the reserve is to hold another asset. An owner ending their own
 *     rule emits the vault's event alone, so it writes no row here.
 *
 * SKIPS ARE THINNED. Anyone may send the walk that records a skip, any number
 * of times while the same cause lasts, so a row per event would let a stranger
 * fill the owner's inbox. One row per borrowing, reason and UTC day is written:
 * the first of that day. Every skip stays in the activity history.
 */

/** Source event -> the inbox kind its owner row carries. */
export const RESERVE_REFILL_NOTIF_MAP = Object.freeze({
  ReserveRefillRuleSet: 'refill_rule_set',
  ReserveRefillRun: 'reserve_refilled',
  ReserveRefillSkipped: 'refill_skipped',
  RefillRuleEndedByPlatform: 'refill_rule_ended',
} as const);

export type ReserveRefillEvent = keyof typeof RESERVE_REFILL_NOTIF_MAP;
export type ReserveRefillNotifKind = (typeof RESERVE_REFILL_NOTIF_MAP)[ReserveRefillEvent];

/** The minimal source-log shape the planner reads. */
export interface ReserveRefillSourceLog {
  eventName: string;
  args: Record<string, unknown>;
  blockNumber: bigint;
  logIndex: number;
}

/** One inbox row (the indexer's `notifications` table shape). */
export interface ReserveRefillNotifRow {
  chainId: number;
  recipient: string;
  kind: ReserveRefillNotifKind;
  loanId: null;
  eventKind: ReserveRefillEvent;
  blockNumber: number;
  logIndex: number;
  createdAt: number;
  dedupKey: string;
  dataJson: string;
}

/**
 * What each row's `data` carries. Amounts and health factors (1e18) are
 * decimal strings, times are Unix seconds. The words are each app's own.
 */
export interface RefillRuleSetData {
  borrowingId: string;
  asset: string;
  triggerHf: string;
  targetHf: string;
  floor: string;
  maxPerRefill: string;
  maxPerWindow: string;
  endsAt: number;
}
export interface ReserveRefilledData {
  borrowingId: string;
  asset: string;
  amount: string;
  /** What the owner has in the reserve after it. */
  reserved: string;
  /** The limit that set the amount: 1 the need, 2 most per refill, 3 the
   *  24-hour most, 4 the floor, 5 the owner's own balance. */
  binding: number;
}
export interface RefillSkippedData {
  borrowingId: string;
  /** The contract's reason, 1 to 13 (`ReserveRefillSkipped`). */
  reason: number;
  /** When a time-bound reason lifts; 0 otherwise. */
  nextAt: number;
  /** What the loans due still lacked, in the reserve's asset. */
  gap: string;
}
export interface RefillRuleEndedData {
  borrowingId: string;
  /** The signed rule that ended. */
  commitment: string;
  /** 1: a loan of the borrowing changed holder; 2: the reserve is to hold
   *  another asset. */
  reason: number;
}
type Data = RefillRuleSetData | ReserveRefilledData | RefillSkippedData | RefillRuleEndedData;

const ZERO_ADDR = '0x0000000000000000000000000000000000000000';
const DAY = 86_400;

function addr(v: unknown): string | null {
  return typeof v === 'string' && /^0x[0-9a-fA-F]{40}$/.test(v) && v.toLowerCase() !== ZERO_ADDR ? v.toLowerCase() : null;
}

function uint(v: unknown): string | null {
  if (typeof v !== 'bigint' && typeof v !== 'number' && typeof v !== 'string') return null;
  const s = String(v);
  return /^[0-9]+$/.test(s) ? s : null;
}

function small(v: unknown): number | null {
  const s = uint(v);
  if (s === null) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) ? n : null;
}

/** The row's data, or null when the event does not carry what it must say. */
function dataOf(event: ReserveRefillEvent, borrowingId: string, a: Record<string, unknown>): Data | null {
  if (event === 'ReserveRefillSkipped') {
    const [reason, nextAt, gap] = [small(a.reason), small(a.nextAt), uint(a.gap)];
    return reason === null || nextAt === null || gap === null ? null : { borrowingId, reason, nextAt, gap };
  }
  if (event === 'RefillRuleEndedByPlatform') {
    const [commitment, reason] = [a.commitment, small(a.reason)];
    return typeof commitment !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(commitment) || reason === null
      ? null
      : { borrowingId, commitment: commitment.toLowerCase(), reason };
  }
  const asset = addr(a.asset);
  if (asset === null) return null;
  if (event === 'ReserveRefillRun') {
    const [amount, reserved, binding] = [uint(a.amount), uint(a.reserved), small(a.binding)];
    return amount === null || reserved === null || binding === null ? null : { borrowingId, asset, amount, reserved, binding };
  }
  const [triggerHf, targetHf, floor] = [uint(a.triggerHf), uint(a.targetHf), uint(a.floor)];
  const [maxPerRefill, maxPerWindow, endsAt] = [uint(a.maxPerRefill), uint(a.maxPerWindow), small(a.endsAt)];
  if (triggerHf === null || targetHf === null || floor === null) return null;
  if (maxPerRefill === null || maxPerWindow === null || endsAt === null) return null;
  return { borrowingId, asset, triggerHf, targetHf, floor, maxPerRefill, maxPerWindow, endsAt };
}

/** The rows for a scan's refill events, to the lowercased owner each names. A
 *  log missing its owner, its borrowing or a figure its row states gets none. */
export function planReserveRefillNotifications(
  chainId: number,
  logs: readonly ReserveRefillSourceLog[],
  blockTimestamps: ReadonlyMap<bigint, number>,
  nowSec: number,
): ReserveRefillNotifRow[] {
  const rows: ReserveRefillNotifRow[] = [];
  const seen = new Set<string>();
  for (const log of logs) {
    if (!Object.hasOwn(RESERVE_REFILL_NOTIF_MAP, log.eventName)) continue;
    const event = log.eventName as ReserveRefillEvent;
    const recipient = addr(log.args.owner);
    const borrowingId = uint(log.args.borrowingId);
    if (recipient === null || borrowingId === null) continue;
    const data = dataOf(event, borrowingId, log.args);
    if (data === null) continue;
    const kind = RESERVE_REFILL_NOTIF_MAP[event];
    const createdAt = blockTimestamps.get(log.blockNumber) ?? nowSec;
    const blockNumber = Number(log.blockNumber);
    // Only a skip is thinned; every other event is a row of its own.
    const which = event === 'ReserveRefillSkipped' && 'reason' in data ? `reason:${data.reason}:day:${Math.floor(createdAt / DAY)}` : `${blockNumber}:${log.logIndex}`;
    const dedupKey = `${chainId}:${recipient}:${kind}:borrowing:${borrowingId}:${which}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    rows.push({
      chainId,
      recipient,
      kind,
      loanId: null,
      eventKind: event,
      blockNumber,
      logIndex: log.logIndex,
      createdAt,
      dedupKey,
      dataJson: JSON.stringify(data),
    });
  }
  return rows;
}
