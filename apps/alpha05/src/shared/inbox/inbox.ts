/**
 * The wallet's inbox (#3180 Alerts, ACC-54, RB-INBOX): the free, in-app
 * alerts the protocol's index keeps for a wallet on one network
 * (`GET /notifications/:address?chainId&limit&before`), newest first. The
 * index writes one row per recipient when a loan starts, is repaid in part
 * or in full, defaults or is liquidated, nears its due date, enters or
 * leaves its grace period, or crosses a health band, and when a reward
 * entry nears or reaches its claim deadline. Since #3721 it also writes one
 * to a position token's owner when that token is approved for transfer to
 * an address, or every token of the owner is opened to an operator. Since
 * #4192 it writes one when a loan's terms change and, to the other side, when
 * one side agrees to a change or takes that back. Since #4534 it writes one
 * to a borrowing's owner when a reserve refill rule is set, runs, or was due
 * and did not run. A row says how things stood when written: the page each
 * row opens reads the loan from the chain. A refill that ran also states what
 * moved, which is over and no page reads back.
 *
 * Every answer is checked against what was asked (the network and the
 * wallet); a row whose shape cannot be read is counted and the count stated,
 * never dropped in silence. A kind this app has no words for is kept and
 * shown as such.
 */
import { isReconciledNotification } from '@vaipakam/lib/notificationProvenance';
import { RESERVE_REFILL_NOTIF_MAP, type ReserveRefillNotifKind } from '@vaipakam/lib/reserveRefillNotifications';
import { IndexerUnavailable, type IndexerClient } from '../reads/world/indexerClient';
import { loanChangeFacts, type LoanChangeFacts } from './loanChange';

type Hex = `0x${string}`;

/** Rows per page; the first page also feeds the header's count. */
export const INBOX_PAGE = 50;

export const INBOX_KINDS = [
  'loan_matched',
  'partial_repay',
  'loan_repaid',
  'loan_defaulted',
  'internal_matched',
  'loan_ended',
  'maturity_7d',
  'maturity_1d',
  'grace_entered',
  'grace_ended',
  'hf_warn',
  'hf_alert',
  'hf_critical',
  'loan_extended',
  'loan_terms_agreed',
  'loan_change_proposed',
  'loan_change_withdrawn',
  'reward_final_notice',
  'reward_expired',
  'position_approved',
  'position_approved_all',
  'refill_rule_set',
  'reserve_refilled',
  'refill_skipped',
  'refill_rule_ended',
] as const;
export type InboxKind = (typeof INBOX_KINDS)[number];

/** Why the platform ended a refill rule its owner did not end
 *  (`RefillRuleEndedByPlatform`); a code this app does not know is said as
 *  one. */
export type RefillEndedWhy = 'holder' | 'asset' | 'other';
const ENDED_WHY: Readonly<Record<number, RefillEndedWhy>> = { 1: 'holder', 2: 'asset' };

export interface InboxRow {
  /** The index's row id: assigned in the order rows are written and never
   *  reused, so "newer than the last one seen" is `id > seen`, whatever
   *  block a row is stamped with. */
  id: number;
  /** The kind, or null for a kind this app has no words for (`rawKind` keeps it). */
  kind: InboxKind | null;
  rawKind: string;
  loanId: bigint | null;
  /** Unix seconds the index stamped (the block time for a chain event). */
  createdAt: number;
  /** The reward entry a reward row names. */
  entryId: string | null;
  /** True for a row the index wrote when a check found an outcome no event
   *  had announced: `createdAt` is then when it found out, not when the
   *  outcome happened, and the row says so. */
  reconciled: boolean;
  /** #3721 — what a position-token approval row names: the token (null for
   *  an approval over every token) and the address it was opened to, shown
   *  whole because a look-alike shortened address is exactly what the owner
   *  checking it must not be shown. Null on every other kind. */
  approval: { tokenId: string | null; to: Hex } | null;
  /** #4534 step 3b — what a reserve refill row names: the borrowing (these
   *  rows name no loan), what a run moved and what the reserve then held, or
   *  why a due refill did not run, or why the platform ended the rule. Null
   *  on every other kind. */
  refill: { borrowingId: string; moved: { asset: Hex; amount: bigint; reserved: bigint } | null; skipped: { reason: number; nextAt: number } | null; ended: RefillEndedWhy | null } | null;
  /** #4192 — the terms a row about a changed loan, or one side's agreement
   *  to change it, was written with; null on every other kind, and where the
   *  row does not carry them whole. */
  change: LoanChangeFacts | null;
}

export interface InboxPage {
  rows: InboxRow[];
  /** The cursor for the next (older) page; null at the end. */
  nextBefore: string | null;
  /** Rows on this page whose shape could not be read. */
  unreadable: number;
  /** The ids of those unreadable rows whose id itself could be read, so the
   *  page can tell a new row it could not show from one not yet loaded. */
  unreadableIds: number[];
}

const KINDS = new Set<string>(INBOX_KINDS);
const MAX_DATE_SECONDS = 8_640_000_000_000;

function wholeNumber(v: unknown): number | null {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null;
}

/** One row, or null when its shape cannot be read. */
export function parseInboxRow(raw: unknown): InboxRow | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const id = wholeNumber(r.id);
  const createdAt = wholeNumber(r.createdAt);
  // A time past what a date can hold is no time this row can be shown with.
  if (id === null || createdAt === null || createdAt > MAX_DATE_SECONDS || typeof r.kind !== 'string' || r.kind.length === 0) return null;
  let loanId: bigint | null = null;
  if (r.loanId !== null && r.loanId !== undefined) {
    const n = typeof r.loanId === 'string' && /^\d+$/.test(r.loanId) ? BigInt(r.loanId) : wholeNumber(r.loanId) !== null ? BigInt(r.loanId as number) : null;
    if (n === null) return null;
    loanId = n;
  }
  const kind = KINDS.has(r.kind) ? (r.kind as InboxKind) : null;
  const reward = kind === 'reward_final_notice' || kind === 'reward_expired';
  const data = typeof r.data === 'object' && r.data !== null ? (r.data as Record<string, unknown>) : null;
  const entry = data?.entryId;
  const entryId = typeof entry === 'string' && /^\d+$/.test(entry) ? entry : wholeNumber(entry) !== null ? String(entry) : null;
  const approval = kind === 'position_approved' || kind === 'position_approved_all' ? approvalOf(kind, data) : null;
  // A loan row names its loan, a reward row its entry, an approval row its
  // address (and token) and a refill row its borrowing; one that does not has nothing to say.
  if (approval === undefined) return null;
  const refill = kind !== null && REFILL_KINDS.has(kind) ? refillOf(kind as ReserveRefillNotifKind | 'refill_rule_ended', data) : null;
  if (refill === undefined) return null;
  if (kind !== null && !reward && approval === null && refill === null && loanId === null) return null;
  if (reward && entryId === null) return null;
  return { id, kind, rawKind: r.kind, loanId, createdAt, entryId, reconciled: isReconciledNotification(typeof r.eventKind === 'string' ? r.eventKind : null), approval, refill, change: loanChangeFacts(kind, data) };
}

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

const REFILL_KINDS = new Set<string>([...Object.values(RESERVE_REFILL_NOTIF_MAP), 'refill_rule_ended']);
const DIGITS = /^\d{1,78}$/;

/** A refill row's borrowing and outcome, or undefined when its data does not
 *  carry what the row states. */
function refillOf(kind: ReserveRefillNotifKind | 'refill_rule_ended', data: Record<string, unknown> | null): InboxRow['refill'] | undefined {
  const text = (v: unknown): string | null => (typeof v === 'string' && DIGITS.test(v) ? v : null);
  const borrowingId = text(data?.borrowingId);
  if (borrowingId === null) return undefined;
  if (kind === 'refill_rule_set') return { borrowingId, moved: null, skipped: null, ended: null };
  if (kind === 'refill_rule_ended') {
    const reason = wholeNumber(data?.reason);
    return reason === null ? undefined : { borrowingId, moved: null, skipped: null, ended: ENDED_WHY[reason] ?? 'other' };
  }
  if (kind === 'refill_skipped') {
    const reason = wholeNumber(data?.reason);
    const nextAt = wholeNumber(data?.nextAt);
    return reason === null || nextAt === null ? undefined : { borrowingId, moved: null, skipped: { reason, nextAt }, ended: null };
  }
  const amount = text(data?.amount);
  const reserved = text(data?.reserved);
  const asset = data?.asset;
  if (amount === null || reserved === null || typeof asset !== 'string' || !ADDRESS.test(asset)) return undefined;
  return { borrowingId, moved: { asset: asset as Hex, amount: BigInt(amount), reserved: BigInt(reserved) }, skipped: null, ended: null };
}

/** An approval row's token and address, or undefined when its data does not
 *  carry what the row names. */
function approvalOf(kind: 'position_approved' | 'position_approved_all', data: Record<string, unknown> | null): InboxRow['approval'] | undefined {
  const to = kind === 'position_approved' ? data?.approved : data?.operator;
  if (typeof to !== 'string' || !ADDRESS.test(to)) return undefined;
  if (kind === 'position_approved_all') return { tokenId: null, to: to as Hex };
  const tokenId = data?.tokenId;
  if (typeof tokenId !== 'string' || !/^\d+$/.test(tokenId)) return undefined;
  return { tokenId, to: to as Hex };
}

/** One page of `account`'s inbox on `chainId`, newest first. Throws
 *  {@link IndexerUnavailable} when the index does not answer, or answers for
 *  another network or wallet. */
export async function readInboxPage(indexer: IndexerClient, chainId: number, account: Hex, before: string | null = null, limit = INBOX_PAGE): Promise<InboxPage> {
  const q = new URLSearchParams({ chainId: String(chainId), limit: String(limit) });
  if (before !== null) q.set('before', before);
  const res: { chainId?: unknown; address?: unknown; notifications?: unknown; nextBefore?: unknown } = await indexer.getJson(
    `/notifications/${account.toLowerCase()}?${q.toString()}`,
  );
  if (res.chainId !== chainId || typeof res.address !== 'string' || res.address.toLowerCase() !== account.toLowerCase() || !Array.isArray(res.notifications)) {
    throw new IndexerUnavailable('shape', 'The index answered for another network or wallet.');
  }
  const nextBefore =
    res.nextBefore === null || res.nextBefore === undefined ? null : typeof res.nextBefore === 'string' && /^\d+:\d+:\d+$/.test(res.nextBefore) ? res.nextBefore : undefined;
  if (nextBefore === undefined) throw new IndexerUnavailable('shape', 'The index’s page cursor could not be read.');
  const rows: InboxRow[] = [];
  let unreadable = 0;
  const unreadableIds: number[] = [];
  for (const raw of res.notifications) {
    const row = parseInboxRow(raw);
    if (row !== null) {
      rows.push(row);
      continue;
    }
    unreadable++;
    const id = typeof raw === 'object' && raw !== null ? wholeNumber((raw as Record<string, unknown>).id) : null;
    if (id !== null) unreadableIds.push(id);
  }
  return { rows, nextBefore, unreadable, unreadableIds };
}

export interface InboxNewer {
  /** How many of the wallet's rows have an id above the one asked about. */
  count: number;
  /** True when the index stopped counting at its cap: "at least". */
  capped: boolean;
  /** The wallet's newest row id (0 when it has none). */
  newestId: number;
}

/** How many of `account`'s rows on `chainId` the index wrote after row
 *  `seen`, and its newest id. Counted by the index over every row, not
 *  from a page: ids follow write order and pages follow chain order, so a
 *  row stamped with an older block can be new while sorting below the
 *  first page. Throws {@link IndexerUnavailable} when the index does not
 *  answer, answers for another network or wallet, or leaves the count out
 *  (an index that predates it). */
export async function readInboxNewer(indexer: IndexerClient, chainId: number, account: Hex, seen: number): Promise<InboxNewer> {
  const q = new URLSearchParams({ chainId: String(chainId), limit: '1', newerThan: String(seen) });
  const res: { chainId?: unknown; address?: unknown; newerThan?: unknown } = await indexer.getJson(`/notifications/${account.toLowerCase()}?${q.toString()}`);
  if (res.chainId !== chainId || typeof res.address !== 'string' || res.address.toLowerCase() !== account.toLowerCase()) {
    throw new IndexerUnavailable('shape', 'The index answered for another network or wallet.');
  }
  const n = typeof res.newerThan === 'object' && res.newerThan !== null ? (res.newerThan as Record<string, unknown>) : null;
  const count = wholeNumber(n?.count);
  const newestId = wholeNumber(n?.newestId);
  if (n === null || n.id !== seen || count === null || newestId === null || typeof n.capped !== 'boolean') {
    throw new IndexerUnavailable('shape', 'The index did not count the new alerts.');
  }
  return { count, capped: n.capped, newestId };
}

/** Where a row points: its loan's page, Claims for a reward entry, or the
 *  positions for a token approval or a refill row. */
export function inboxTarget(row: InboxRow): string | null {
  if (row.kind === 'reward_final_notice' || row.kind === 'reward_expired') return '/claims';
  // An approval names a token, not a loan; each position shows its token's
  // approval with the step that removes it.
  if (row.approval !== null) return '/positions';
  // A refill row names a borrowing; its rule is on each of its loans' pages.
  if (row.refill !== null) return '/positions';
  return row.loanId === null ? null : `/positions/${row.loanId.toString()}`;
}
