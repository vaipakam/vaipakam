/**
 * #4147 — the Auto-lend book: what every slot could lend now, as the market
 * ledger last stated it (migration 0140).
 *
 * SOURCE. The contracts state each fact whole in one event when it changes,
 * so the book is a fold of those events and reads nothing else:
 *
 *   LenderIntentSet          a slot's terms (and that it is active)
 *   LenderIntentCancelled    the slot's end
 *   LenderIntentRateTermsSet the slot's market link on its rate floor
 *   SlotLedgerSet            the slot's live principal
 *   InstantSlotSet           the slot's instant-market consents
 *   LendingBalanceSet        the lender's lending balance and open room
 *   BasketSlotSet            a basket slot's terms, market link and accepted
 *                            assets (#4537)
 *   BasketSlotCancelled      the basket slot's end
 *
 * BASKET SLOTS. A basket slot is keyed on chain (owner, lending asset,
 * address(0), slot), so its row here has the zero address as its collateral
 * asset: the owner's basket slot on that lending asset, never a pair with an
 * asset at address zero. Its accepted assets, each with the owner's cap, are
 * in `basket_slot_assets`, standing only while the slot's terms are the
 * BasketSlotSet they came from. A pair read never asks for the zero address
 * (the lend book refuses it), and the contracts' lending-asset totals count
 * basket slots with the rest.
 *
 * WRITE RULE. Each group of columns keeps the (block, log index) of the event
 * that last wrote it, and a group is replaced only by a later event, so a
 * re-scan of an overlapping range or an out-of-order batch never puts an
 * older state back. One statement per group per scan, whatever the number of
 * events (the rows travel as one bound JSON array, read through `json_each`).
 *
 * The instant-market consent is cleared by every new set of terms
 * (`setLenderIntent` deletes it without an event), so a consent counts only
 * while its event is later than the slot's terms: {@link instantConsentLive}.
 *
 * SEED. The table arrives on chains already scanned, so {@link seedAutoLendBook}
 * replays the recorded events (`activity_events`) up to the scan cursor in
 * bounded, resumable steps, through the same mapping and write rule. Until
 * its mark is written the book's reads answer that it is not ready, never a
 * thin book.
 */
import type { Env } from './env';
import { LAST_EVENT_UPSERT_SET } from './lastEvent';
import type { Cost } from './subrequestBudget';
import { BASKET_COLLATERAL } from './pairScope';
import type { SeedMark } from './seedMarks';

/** The decoded log fields this module reads. */
export interface BookLog {
  eventName: string;
  args: Record<string, unknown>;
  blockNumber: bigint;
  /** Optional: an event replayed from `activity_events` does not carry it. */
  transactionIndex?: number | null;
  logIndex: number;
}

/** The events that write the book. */
export const BOOK_EVENTS = [
  'LenderIntentSet',
  'LenderIntentCancelled',
  'LenderIntentRateTermsSet',
  'SlotLedgerSet',
  'InstantSlotSet',
  'LendingBalanceSet',
  'BasketSlotSet',
  'BasketSlotCancelled',
] as const;
type BookEvent = (typeof BOOK_EVENTS)[number];
const BOOK_EVENT_SET: ReadonlySet<string> = new Set(BOOK_EVENTS);

interface Position {
  blockNumber: number;
  txIndex: number | null;
  logIndex: number;
}
interface SlotKey {
  owner: string;
  lendingAsset: string;
  collateralAsset: string;
  slot: number;
}

export type SlotTermsRow = SlotKey &
  Position & {
    active: 0 | 1;
    maxExposure: string | null;
    minRateBps: number | null;
    maxDurationDays: number | null;
    minFill: string | null;
    lendUntil: number | null;
  };
export type SlotLinkRow = SlotKey & Position & { linkKind: number; linkMarginBps: number };
export type SlotLiveRow = SlotKey & Position & { live: string };
export type SlotInstantRow = SlotKey & Position & { fills: 0 | 1 };
export type BalanceRow = Position & { owner: string; lendingAsset: string; balance: string; openRoom: string };
/** One accepted asset of a basket slot, from the BasketSlotSet that named it. */
export type BasketAssetRow = Position & {
  owner: string;
  lendingAsset: string;
  slot: number;
  legIndex: number;
  asset: string;
  lenderCapBps: number;
};
/** A basket slot whose accepted assets an event restated (set) or ended
 *  (cancel): the slots whose stored list the scan re-judges. */
export type BasketSlotKeyRow = { owner: string; lendingAsset: string; slot: number };

/** The collateral key a basket slot has on chain: the owner's basket slot on
 *  the lending asset, never a pair. */
export const BASKET_SLOT_COLLATERAL = BASKET_COLLATERAL;

export interface BookRows {
  terms: SlotTermsRow[];
  link: SlotLinkRow[];
  live: SlotLiveRow[];
  instant: SlotInstantRow[];
  balance: BalanceRow[];
  basketAssets: BasketAssetRow[];
  basketSlots: BasketSlotKeyRow[];
}

const lower = (v: unknown): string => String(v).toLowerCase();
const dec = (v: unknown): string => BigInt(v as bigint).toString();
/** The largest time stored: a uint64 passes through a JS number on its way to
 *  D1, exact only to 2^53 - 1. A later time is held there, which every read
 *  still treats as "not yet". */
const MAX_STORED_TIME = BigInt(Number.MAX_SAFE_INTEGER);
const time = (v: unknown): number => {
  const t = BigInt(v as bigint);
  return Number(t > MAX_STORED_TIME ? MAX_STORED_TIME : t);
};

/** The book rows a scan's events describe, each group in chain order. */
export function bookRows(logs: readonly BookLog[]): BookRows {
  const out: BookRows = { terms: [], link: [], live: [], instant: [], balance: [], basketAssets: [], basketSlots: [] };
  for (const log of logs) {
    if (!BOOK_EVENT_SET.has(log.eventName)) continue;
    const a = log.args;
    const pos: Position = {
      blockNumber: Number(log.blockNumber),
      txIndex: log.transactionIndex ?? null,
      logIndex: log.logIndex,
    };
    const name = log.eventName as BookEvent;
    if (name === 'LendingBalanceSet') {
      out.balance.push({
        ...pos,
        owner: lower(a.owner),
        lendingAsset: lower(a.lendingAsset),
        balance: dec(a.balance),
        openRoom: dec(a.openRoom),
      });
      continue;
    }
    const basket = name === 'BasketSlotSet' || name === 'BasketSlotCancelled';
    const key: SlotKey = {
      owner: lower(a.owner),
      lendingAsset: lower(a.lendingAsset),
      collateralAsset: basket ? BASKET_SLOT_COLLATERAL : lower(a.collateralAsset),
      slot: Number(a.slot),
    };
    if (basket) out.basketSlots.push({ owner: key.owner, lendingAsset: key.lendingAsset, slot: key.slot });
    switch (name) {
      case 'LenderIntentSet':
        out.terms.push({
          ...key,
          ...pos,
          active: 1,
          maxExposure: dec(a.maxExposure),
          minRateBps: Number(a.minRateBps),
          maxDurationDays: Number(a.maxDurationDays),
          minFill: dec(a.minFillAmount),
          lendUntil: time(a.lendUntil),
        });
        break;
      case 'BasketSlotSet': {
        // The terms, the link and the accepted assets, all stated by the one
        // event; a basket slot has no LenderIntentRateTermsSet of its own.
        const t = a.terms as Record<string, unknown>;
        out.terms.push({
          ...key,
          ...pos,
          active: 1,
          maxExposure: dec(t.maxExposure),
          minRateBps: Number(t.minRateBps),
          maxDurationDays: Number(t.maxDurationDays),
          minFill: dec(t.minFillAmount),
          lendUntil: time(t.lendUntil),
        });
        out.link.push({ ...key, ...pos, linkKind: Number(a.linkKind), linkMarginBps: Number(a.linkMarginBps) });
        const assets = (a.assets as unknown[]) ?? [];
        const caps = (a.lenderCapsBps as unknown[]) ?? [];
        assets.forEach((asset, i) =>
          out.basketAssets.push({
            ...pos,
            owner: key.owner,
            lendingAsset: key.lendingAsset,
            slot: key.slot,
            legIndex: i,
            asset: lower(asset),
            lenderCapBps: Number(caps[i]),
          }),
        );
        break;
      }
      case 'LenderIntentCancelled':
      case 'BasketSlotCancelled':
        out.terms.push({
          ...key,
          ...pos,
          active: 0,
          maxExposure: null,
          minRateBps: null,
          maxDurationDays: null,
          minFill: null,
          lendUntil: null,
        });
        break;
      case 'LenderIntentRateTermsSet':
        out.link.push({ ...key, ...pos, linkKind: Number(a.linkKind), linkMarginBps: Number(a.linkMarginBps) });
        break;
      case 'SlotLedgerSet':
        out.live.push({ ...key, ...pos, live: dec(a.live) });
        break;
      case 'InstantSlotSet':
        out.instant.push({ ...key, ...pos, fills: a.fills === true ? 1 : 0 });
        break;
    }
  }
  const order = (x: Position, y: Position) => x.blockNumber - y.blockNumber || x.logIndex - y.logIndex;
  for (const list of Object.values(out) as Position[][]) list.sort(order);
  return out;
}

/** Whether the slot's instant-market consent to fill stands: given, and given
 *  after the slot's current terms (new terms clear it on chain). */
export function instantConsentLive(r: {
  instant_fills: number | null;
  instant_block: number | null;
  instant_log: number | null;
  terms_block: number | null;
  terms_log: number | null;
}): boolean {
  if (r.instant_fills !== 1 || r.instant_block === null || r.instant_log === null) return false;
  if (r.terms_block === null || r.terms_log === null) return true;
  return r.instant_block > r.terms_block || (r.instant_block === r.terms_block && r.instant_log > r.terms_log);
}

const KEY_COLS = 'chain_id, owner, lending_asset, collateral_asset, slot';
const KEY_VALS = `?1, json_extract(value, '$.owner'), json_extract(value, '$.lendingAsset'),
         json_extract(value, '$.collateralAsset'), json_extract(value, '$.slot')`;
const POS_VALS = `json_extract(value, '$.blockNumber'), json_extract(value, '$.txIndex'), json_extract(value, '$.logIndex')`;
/** The later-event test for one group's stored position. */
const later = (b: string, l: string) =>
  `(auto_lend_slot.${b} IS NULL OR excluded.${b} > auto_lend_slot.${b}
     OR (excluded.${b} = auto_lend_slot.${b} AND excluded.${l} > auto_lend_slot.${l}))`;

/** One upsert per slot group: the group's columns and its position. */
function slotUpsert(cols: readonly string[], vals: readonly string[], b: string, l: string): string {
  const groupCols = cols.join(', ');
  return `INSERT INTO auto_lend_slot (${KEY_COLS}, ${groupCols}, ${b}, ${l}, updated_at,
            last_event_block, last_event_tx_index, last_event_log_index)
  SELECT ${KEY_VALS}, ${vals.join(', ')}, json_extract(value, '$.blockNumber'), json_extract(value, '$.logIndex'), ?2,
         ${POS_VALS}
    FROM json_each(?3) WHERE true
  ON CONFLICT (${KEY_COLS}) DO UPDATE SET
    ${cols.map((c) => `${c} = excluded.${c}`).join(', ')},
    ${b} = excluded.${b}, ${l} = excluded.${l}, updated_at = excluded.updated_at,
    ${LAST_EVENT_UPSERT_SET}
  WHERE ${later(b, l)}`;
}

const j = (field: string) => `json_extract(value, '$.${field}')`;

export const UPSERT_TERMS = slotUpsert(
  ['active', 'max_exposure', 'min_rate_bps', 'max_duration_days', 'min_fill', 'lend_until'],
  [j('active'), j('maxExposure'), j('minRateBps'), j('maxDurationDays'), j('minFill'), j('lendUntil')],
  'terms_block',
  'terms_log',
);
export const UPSERT_LINK = slotUpsert(['link_kind', 'link_margin_bps'], [j('linkKind'), j('linkMarginBps')], 'link_block', 'link_log');
export const UPSERT_LIVE = slotUpsert(['live'], [j('live')], 'live_block', 'live_log');
export const UPSERT_INSTANT = slotUpsert(['instant_fills'], [j('fills')], 'instant_block', 'instant_log');

/** A basket slot's accepted assets, written only for the BasketSlotSet that
 *  is the slot's stored terms now (run after the terms upsert, in the same
 *  batch), so an older set replayed late never lands. */
export const UPSERT_BASKET_ASSETS = `INSERT INTO basket_slot_assets
    (chain_id, owner, lending_asset, slot, leg_index, asset, lender_cap_bps, terms_block, terms_log, updated_at,
     last_event_block, last_event_tx_index, last_event_log_index)
  SELECT ?1, ${j('owner')}, ${j('lendingAsset')}, ${j('slot')}, ${j('legIndex')}, ${j('asset')}, ${j('lenderCapBps')},
         ${j('blockNumber')}, ${j('logIndex')}, ?2, ${POS_VALS}
    FROM json_each(?3)
   WHERE EXISTS (SELECT 1 FROM auto_lend_slot s
                  WHERE s.chain_id = ?1 AND s.owner = ${j('owner')} AND s.lending_asset = ${j('lendingAsset')}
                    AND s.collateral_asset = '${BASKET_SLOT_COLLATERAL}' AND s.slot = ${j('slot')}
                    AND s.terms_block = ${j('blockNumber')} AND s.terms_log = ${j('logIndex')})
  ON CONFLICT (chain_id, owner, lending_asset, slot, leg_index) DO UPDATE SET
    asset = excluded.asset, lender_cap_bps = excluded.lender_cap_bps,
    terms_block = excluded.terms_block, terms_log = excluded.terms_log, updated_at = excluded.updated_at,
    ${LAST_EVENT_UPSERT_SET}`;

/** Drop, for the basket slots a scan touched, every accepted asset that is
 *  not from the slot's stored terms: what a later set no longer names, and
 *  the whole list once the slot is cancelled. */
export const PRUNE_BASKET_ASSETS = `DELETE FROM basket_slot_assets
  WHERE chain_id = ?1
    AND (owner, lending_asset, slot) IN (SELECT ${j('owner')}, ${j('lendingAsset')}, ${j('slot')} FROM json_each(?2))
    AND NOT EXISTS (SELECT 1 FROM auto_lend_slot s
                     WHERE s.chain_id = basket_slot_assets.chain_id AND s.owner = basket_slot_assets.owner
                       AND s.lending_asset = basket_slot_assets.lending_asset
                       AND s.collateral_asset = '${BASKET_SLOT_COLLATERAL}' AND s.slot = basket_slot_assets.slot
                       AND s.active = 1
                       AND s.terms_block = basket_slot_assets.terms_block AND s.terms_log = basket_slot_assets.terms_log)`;

export const UPSERT_BALANCE = `INSERT INTO lending_balance
    (chain_id, owner, lending_asset, balance, open_room, block_number, log_index, updated_at,
     last_event_block, last_event_tx_index, last_event_log_index)
  SELECT ?1, ${j('owner')}, ${j('lendingAsset')}, ${j('balance')}, ${j('openRoom')},
         ${j('blockNumber')}, ${j('logIndex')}, ?2, ${POS_VALS}
    FROM json_each(?3) WHERE true
  ON CONFLICT (chain_id, owner, lending_asset) DO UPDATE SET
    balance = excluded.balance, open_room = excluded.open_room,
    block_number = excluded.block_number, log_index = excluded.log_index,
    updated_at = excluded.updated_at,
    ${LAST_EVENT_UPSERT_SET}
  WHERE excluded.block_number > lending_balance.block_number
     OR (excluded.block_number = lending_balance.block_number AND excluded.log_index > lending_balance.log_index)`;

interface Statement {
  bind(...values: unknown[]): Statement;
}
export interface BookDb {
  prepare(sql: string): Statement;
  batch(statements: Statement[]): Promise<unknown[]>;
}

/** The statements that fold `rows` in, one per non-empty group. */
function upserts(db: BookDb, chainId: number, rows: BookRows, now: number): Statement[] {
  const out: Statement[] = [];
  const add = (sql: string, list: readonly unknown[]) => {
    if (list.length > 0) out.push(db.prepare(sql).bind(chainId, now, JSON.stringify(list)));
  };
  add(UPSERT_TERMS, rows.terms);
  add(UPSERT_LINK, rows.link);
  add(UPSERT_LIVE, rows.live);
  add(UPSERT_INSTANT, rows.instant);
  add(UPSERT_BALANCE, rows.balance);
  // After the terms: the assets follow the terms each slot now holds.
  add(UPSERT_BASKET_ASSETS, rows.basketAssets);
  if (rows.basketSlots.length > 0) out.push(db.prepare(PRUNE_BASKET_ASSETS).bind(chainId, JSON.stringify(rows.basketSlots)));
  return out;
}

/** Fold one scan's book events in, in one batch, so a failure leaves every
 *  update or none. Returns the events applied. */
export async function recordAutoLendBook(db: BookDb, chainId: number, logs: readonly BookLog[], now: number): Promise<number> {
  const rows = bookRows(logs);
  const statements = upserts(db, chainId, rows, now);
  if (statements.length === 0) return 0;
  await db.batch(statements);
  return logs.filter((l) => BOOK_EVENT_SET.has(l.eventName)).length;
}

/** The cursor kind that marks a chain's book as seeded from history. */
export const BOOK_SEED_CURSOR_KIND = 'auto_lend_book_seed';
/** The seed's progress between passes: the last block whose book events are
 *  all replayed. Removed when the seed completes, with the mark. */
export const BOOK_SEED_PROGRESS_KIND = 'auto_lend_book_seed_progress';
/** Book events replayed in one pass at most. */
export const BOOK_SEED_PAGE = 500;
/** What one seed pass costs at most, counted per statement as D1 meters a
 *  batch: the state read and the page read (2); then either the whole-block
 *  read, the five group upserts, the basket-asset upsert and prune and the
 *  progress write (9), or the seven writes, the seeded mark and the progress
 *  delete (9). Eleven either way. */
export const BOOK_SEED_PASS_COST: Cost = { external: 0, d1Queries: 11 };

export type BookSeedStep =
  | { state: 'seeded' }
  | { state: 'progress'; replayed: number; through: number }
  | { state: 'done'; replayed: number };

interface SeedEventRow {
  block_number: number;
  log_index: number;
  kind: string;
  args_json: string;
}

const KIND_LIST = BOOK_EVENTS.map((k) => `'${k}'`).join(', ');

/**
 * Seed the book from the events already recorded, up to the scan cursor
 * `through`, one bounded step per call. Same shape as the rental seed
 * (`rentalRights.ts`): progress is always a whole block, a page inside one
 * block reads that block whole, a failed call resumes where the last good one
 * stopped, and replaying a block twice is harmless under the write rule. The
 * mark is written by the call that reaches `through`, in the same batch as
 * its rows. A new deployment epoch clears the mark with the chain's rows.
 */
export async function seedAutoLendBook(
  db: Env['DB'],
  chainId: number,
  through: number,
  now: number,
  knownMarks?: readonly SeedMark[],
): Promise<BookSeedStep> {
  // #3945 — the pass reads every seed's marks in one query and hands them in
  // (`readSeedMarks`); a caller without them pays this read itself.
  const marks =
    knownMarks ??
    ((
      await db
        .prepare('SELECT kind, last_block FROM indexer_cursor WHERE chain_id = ? AND kind IN (?, ?)')
        .bind(chainId, BOOK_SEED_CURSOR_KIND, BOOK_SEED_PROGRESS_KIND)
        .all<SeedMark>()
    ).results ?? []);
  if (marks.some((m) => m.kind === BOOK_SEED_CURSOR_KIND)) return { state: 'seeded' };
  const progressRow = marks.find((m) => m.kind === BOOK_SEED_PROGRESS_KIND);
  const after = progressRow?.last_block ?? -1;

  const page =
    (
      await db
        .prepare(
          `SELECT block_number, log_index, kind, args_json FROM activity_events
            WHERE chain_id = ? AND kind IN (${KIND_LIST}) AND block_number > ? AND block_number <= ?
            ORDER BY block_number, log_index
            LIMIT ?`,
        )
        .bind(chainId, after, through, BOOK_SEED_PAGE)
        .all<SeedEventRow>()
    ).results ?? [];
  const done = page.length < BOOK_SEED_PAGE;
  let rows = page;
  let reached = through;
  if (!done) {
    const last = page[page.length - 1].block_number;
    rows = page.filter((r) => r.block_number < last);
    if (rows.length === 0) {
      rows =
        (
          await db
            .prepare(
              `SELECT block_number, log_index, kind, args_json FROM activity_events
                WHERE chain_id = ? AND kind IN (${KIND_LIST}) AND block_number = ?
                ORDER BY log_index`,
            )
            .bind(chainId, last)
            .all<SeedEventRow>()
        ).results ?? [];
    }
    reached = rows[rows.length - 1].block_number;
  }

  const mapped = bookRows(
    rows.map((r) => ({
      eventName: r.kind,
      args: JSON.parse(r.args_json) as Record<string, unknown>,
      blockNumber: BigInt(r.block_number),
      logIndex: r.log_index,
    })),
  );
  const writes = upserts(db as unknown as BookDb, chainId, mapped, now) as unknown as D1PreparedStatement[];
  if (done) {
    writes.push(
      db
        .prepare(
          `INSERT INTO indexer_cursor (chain_id, kind, last_block, updated_at) VALUES (?, ?, ?, ?)
           ON CONFLICT (chain_id, kind) DO NOTHING`,
        )
        .bind(chainId, BOOK_SEED_CURSOR_KIND, through, now),
    );
    if (progressRow) {
      writes.push(db.prepare('DELETE FROM indexer_cursor WHERE chain_id = ? AND kind = ?').bind(chainId, BOOK_SEED_PROGRESS_KIND));
    }
  } else {
    writes.push(
      db
        .prepare(
          `INSERT INTO indexer_cursor (chain_id, kind, last_block, updated_at) VALUES (?, ?, ?, ?)
           ON CONFLICT (chain_id, kind) DO UPDATE SET
             last_block = excluded.last_block, updated_at = excluded.updated_at
           WHERE excluded.last_block > indexer_cursor.last_block`,
        )
        .bind(chainId, BOOK_SEED_PROGRESS_KIND, reached, now),
    );
  }
  await db.batch(writes);
  return done ? { state: 'done', replayed: rows.length } : { state: 'progress', replayed: rows.length, through: reached };
}
