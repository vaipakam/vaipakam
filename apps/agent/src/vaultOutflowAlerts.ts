/**
 * #3434 — owner alerts for money leaving a vault.
 *
 * Every movement out of a user's vault is recorded by the Diamond's one
 * outflow policy host (`VaultOutflowFacet`), in one of two events the indexer
 * stores in `activity_events` (the decoded arguments in `args_json`): a
 * `VaultOutflow` for a payout the policy makes itself, and a
 * `VaultGrantSettled` for what a spender took through a just-in-time
 * allowance (a swap-to-repay lot an order taker filled, a listed item a
 * marketplace conduit sold): those leave the vault with no `VaultOutflow`.
 * A settlement that took nothing (`consumed` 0) moved nothing and is not
 * listed. This pass reads the rows after its own cursor,
 * groups them by owner and transaction, and tells each owner who wants it:
 * what left, where to, of what kind, for which loan or offer, and the
 * transaction. Facts only; it says nothing about whether a movement was
 * expected.
 *
 * WHO IS TOLD. The owner's alert settings row (`user_thresholds`, the row the
 * app's alert settings write) carries `notify_vault_outflow`:
 *   1     send;
 *   0     never send;
 *   NULL  send when the account is protected on that network (on by default
 *         for protected accounts, opt-in otherwise). When protection cannot
 *         be read, send: a duplicate-looking message costs less than a
 *         missed one for an account that may be protected.
 * An owner with no settings row has asked for no alerts on that network and
 * is not told.
 *
 * WHERE. The Telegram chat linked to the owner's wallet on that network
 * (rendered and sent through the keeper routes' own `deliver`, so the
 * owner's alert phrase leads the message), and Push when the owner opted in
 * to it, each channel on its own. A Telegram send that is refused for now
 * holds the pass at that transaction, so the next tick tries it again,
 * sending only what did not go (the cursor row records what did); Push is
 * best effort, tried once per owner and transaction.
 *
 * WHAT IT READS. Only blocks the indexer has finished: its `diamond` scan
 * cursor (`indexer_cursor`) moves past a block only after every row of it is
 * stored, so a block at or below it holds every movement of its
 * transactions, and a transaction is never alerted from part of its rows.
 *
 * WHILE THE INDEXER REPLAYS. A chain reorganisation makes the indexer clear
 * the network's rows and read the chain again from the start. Until that ends
 * the stored rows are partial, so the pass waits
 * (`@vaipakam/lib/indexReplay`). The rebuild also marks this pass's position
 * to be found again ({@link RESTART}), since the block it stood on may have
 * been replaced: once the replay is over the pass takes up at the first
 * movement still inside the age bound. So a movement that waited out the
 * replay is told, and one told shortly before it may be told once more. The
 * time the replay took does not count as the movement's age (`freshSince`), up
 * to {@link OUTFLOW_MAX_AGE_AFTER_REPLAY_SECONDS}, and every alert says when the
 * movement happened.
 *
 * WHAT IT DOES NOT DO. It reads only rows the Diamond emitted
 * (`vault_emitter IS NULL`). Outside a replay's wait it never alerts a movement
 * older than {@link OUTFLOW_MAX_AGE_SECONDS}: a cursor first set, or cleared with a new
 * Diamond, starts at the newest row, and a row the indexer stores late (a
 * catch-up after an outage) is stale news, not an alert. And it
 * never lists a movement that did not leave the vault (`leftTheVault`):
 * `OwnRelease`, and a payout to the same vault, which only frees a balance
 * already there.
 *
 * WHEN. In an invocation of its own, two minutes after each main tick
 * (`tickCadence.ts`), with one budget for every network
 * (`ownerAlertBudget.ts`): a step it cannot afford is not started, and a
 * transaction it could not finish is held with what is done. Ships dark: it
 * runs only while `VAULT_OUTFLOW_ALERTS_ENABLED` is `"true"`.
 */
import { createPublicClient, erc20Abi, formatUnits, http, type Address } from 'viem';
import {
  OUTFLOW_CLASS_NAMES,
  OUTFLOW_ITEMS_MAX,
  outflowClassOf,
  parseAddressedAlert,
  plainField,
  type AddressedAlert,
  type OutflowItem,
} from '@vaipakam/lib/telegramAlerts/message';
import { chunkD1InList } from '@vaipakam/lib/d1Binds';
import { freshSince, INDEX_SETTLED_SQL, readReplayState, readReplayTimes, WAITING_ALERT_MAX_AGE_SECONDS } from '@vaipakam/lib/indexReplay';
import type { ProtectionReader } from './alertChannelChange';
import { take, type AlertBudget } from './ownerAlertBudget';
import type { KeeperChannelResult } from './keeperRoutes';

/** Most rows one chain's pass reads per tick. Kept small: the agent runs on
 *  the free plan's CPU and subrequest allowance (see `scheduled()`). */
export const OUTFLOW_ROWS_PER_TICK = 40;
/** Most owners one chain's pass works on per tick; the rest wait for the
 *  next tick (five minutes), even inside one transaction, which is then held
 *  with what is already done. The invocation's budget may stop it sooner. */
export const OUTFLOW_ALERTS_PER_TICK = 5;
/** What the pass charges the invocation's budget (`ownerAlertBudget.ts`):
 *  its opening and closing queries (the indexer's progress, the replay's
 *  times, the cursor, the rows, the cursor write), the long-transaction reads, one settings lookup
 *  per transaction, and each owner worked on: the protection read (two chain
 *  reads), the chat lookup, the locale, the Telegram send, the Push settings
 *  and the Push send. A token's label is charged by the labeler itself. */
export const OUTFLOW_OPEN_COST = 5;
/** Finding the start again after a rebuild: one query. */
export const OUTFLOW_RESTART_COST = 1;
export const OUTFLOW_LONG_TX_COST = 3;
export const OUTFLOW_SETTINGS_COST = 1;
export const OUTFLOW_OWNER_COST = 7;
/** Most owners of one transaction looked up at once: one statement's worth
 *  under D1's bind cap. The rest are looked up on a later tick. */
const OWNERS_PER_LOOKUP = 90;
/** A movement older than this is not alerted (six hours), the time an index
 *  replay kept the pass waiting not counted. */
export const OUTFLOW_MAX_AGE_SECONDS = WAITING_ALERT_MAX_AGE_SECONDS;
/** And one older than this never is, however long the replay took (three days). */
export const OUTFLOW_MAX_AGE_AFTER_REPLAY_SECONDS = 3 * 24 * 60 * 60;

/** The two stored kinds that record something leaving a vault. */
export const OUTFLOW_KINDS = ['VaultOutflow', 'VaultGrantSettled'] as const;
export type OutflowKind = (typeof OUTFLOW_KINDS)[number];
const KINDS_SQL = `kind IN ('VaultOutflow', 'VaultGrantSettled')`;

/** How an allowance settlement is named and grouped in an alert: the event
 *  carries no class, and its spender is always a swap adapter or marketplace
 *  conduit, so what it took went into a sale. */
export const ALLOWANCE_TAKEN = { className: 'AllowanceTaken', route: 'sale' } as const;

/** One stored `VaultOutflow` or `VaultGrantSettled` row, as this pass reads
 *  it. */
export interface OutflowRow {
  kind: string;
  block_number: number;
  log_index: number;
  tx_hash: string;
  block_at: number;
  args_json: string;
}

/** The decoded movement of one row; null when the row is out of shape. For
 *  an allowance settlement, `to` is the spender the allowance named, not the
 *  recipient (the event does not record one). */
export interface Movement {
  owner: string;
  vault: string;
  asset: string;
  tokenId: bigint;
  amount: bigint;
  to: string;
  /** The `VaultOutflow` class ordinal; null for an allowance settlement. */
  classOrdinal: number | null;
  ref: bigint;
}

/** Where the pass has read to on one chain. */
interface Cursor {
  block: number;
  log: number;
}

/** The position a rebuild leaves (the indexer's `reorgRebuildDecisions.json`):
 *  no position, find where to start again. */
const RESTART: Cursor = { block: -1, log: -1 };

/** What is already done in the transaction the pass is holding (a Telegram
 *  send there must be retried, or the tick's owner bound cut it): the owners
 *  each channel went to, the owners finished (told, or not wanted), and the
 *  owners tried but not finished, in the order of their last attempt, who
 *  wait behind those not tried yet and take turns among themselves, so a
 *  send that keeps failing never holds the rest back. The next tick does only
 *  what is not done, so it never repeats a message that went. */
interface Held {
  tx: string;
  telegram: string[];
  push: string[];
  seen: string[];
  tried: string[];
}

/** What the pass needs from the outside, so it runs in a test without a
 *  network. */
export interface OutflowPassDeps {
  db: D1Database;
  chainId: number;
  /** Unix seconds now. */
  now: number;
  /** The owners' linked Telegram chats, in order; null where none. */
  chatsOf(pairs: { wallet: string; chainId: number }[]): Promise<(string | null)[]>;
  /** Render and send one alert to a chat (`keeperRoutes.deliver`). */
  deliver(m: AddressedAlert, chatId: string): Promise<KeeperChannelResult>;
  protection: ProtectionReader;
  /** The words for an amount of an asset (`assetLabeler`). */
  label(asset: string, tokenId: bigint, amount: bigint): Promise<string>;
  /** Send the Push notice for one alert; undefined when this agent has no
   *  Push signer. Best effort: the caller logs a failure and goes on. */
  /** Its result (whether a notice went) is not needed here: Push is best effort. */
  push?: (wallet: string, m: AddressedAlert) => Promise<boolean | void>;
  /** The invocation's budget, shared by every network's pass. */
  budget: AlertBudget;
}

/** What one chain's pass did, for the log line and the tests. */
export interface OutflowPassResult {
  sent: number;
  skipped: number;
  cursor: Cursor | null;
  /** Stopped at a transaction whose Telegram send must be retried. (A
   *  transaction held only by the per-tick owner bound does not set it.) */
  heldForRetry: boolean;
}

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/** A row's arguments as a movement, or null when any field is out of shape
 *  (a row this build cannot read is skipped, never guessed at). An
 *  allowance settlement (`VaultGrantSettled`) reads as what its spender took
 *  (`consumed`), with `to` the spender: the event names no recipient, and the
 *  alert says so rather than calling the spender one. */
export function movementOf(argsJson: string, kind: string = 'VaultOutflow'): Movement | null {
  let a: Record<string, unknown>;
  try {
    const v = JSON.parse(argsJson) as unknown;
    if (typeof v !== 'object' || v === null) return null;
    a = v as Record<string, unknown>;
  } catch {
    return null;
  }
  const addr = (x: unknown) => (typeof x === 'string' && ADDRESS.test(x) ? x.toLowerCase() : null);
  const int = (x: unknown) => {
    if (typeof x === 'number' && Number.isSafeInteger(x) && x >= 0) return BigInt(x);
    if (typeof x === 'string' && /^\d{1,78}$/.test(x)) return BigInt(x);
    return null;
  };
  const owner = addr(a.owner);
  const vault = addr(a.vault);
  const asset = addr(a.asset);
  if (kind === 'VaultGrantSettled') {
    const spender = addr(a.spender);
    const tokenId = int(a.tokenId);
    const consumed = int(a.consumed);
    const ref = int(a.ref);
    if (!owner || !vault || !asset || !spender || tokenId === null || consumed === null || ref === null) return null;
    return { owner, vault, asset, tokenId, amount: consumed, to: spender, classOrdinal: null, ref };
  }
  if (kind !== 'VaultOutflow') return null;
  const to = addr(a.to);
  const tokenId = int(a.tokenId);
  const amount = int(a.amount);
  const cls = int(a.class_);
  const ref = int(a.ref);
  if (!owner || !vault || !asset || !to || tokenId === null || amount === null || cls === null || ref === null) return null;
  if (cls > 255n) return null;
  return { owner, vault, asset, tokenId, amount, to, classOrdinal: Number(cls), ref };
}

/** The class ordinal of `OwnRelease`, which releases a lien in the owner's
 *  own vault and moves nothing out of it. */
const OWN_RELEASE = OUTFLOW_CLASS_NAMES.indexOf('OwnRelease');

/** Whether a movement left the vault: an allowance settlement that took
 *  something; otherwise not `OwnRelease`, and not paid to the same vault (a
 *  holder's claim on funds already in their own vault is recorded as a
 *  movement but only frees the balance). The SQL filter below,
 *  {@link LEFT_THE_VAULT_SQL}, states the same rule for the long-transaction
 *  read. */
export function leftTheVault(m: Movement): boolean {
  if (m.classOrdinal === null) return m.amount > 0n;
  return m.classOrdinal !== OWN_RELEASE && m.to !== m.vault && outflowClassOf(m.classOrdinal) !== null;
}
const LEFT_THE_VAULT_SQL = `((kind = 'VaultGrantSettled' AND CAST(json_extract(args_json, '$.consumed') AS TEXT) NOT IN ('0', ''))
  OR (kind = 'VaultOutflow' AND CAST(json_extract(args_json, '$.class_') AS INTEGER) != ${OWN_RELEASE}
  AND LOWER(json_extract(args_json, '$.to')) != LOWER(json_extract(args_json, '$.vault'))))`;

/** The name and group of a movement, for its alert line. */
function classOfMovement(m: Movement): { className: string; route: OutflowItem['route'] } | null {
  return m.classOrdinal === null ? ALLOWANCE_TAKEN : outflowClassOf(m.classOrdinal);
}

/** Whether an owner wants this alert, from the settings row's flag and, for
 *  the default, the account's protection. */
export async function wantsOutflowAlert(
  flag: number | null,
  read: ProtectionReader,
  owner: string,
  chainId: number,
): Promise<boolean> {
  if (flag === 1) return true;
  if (flag === 0) return false;
  const p = await read(owner, chainId);
  return p === null ? true : p.enabled;
}

/** Run the pass for one chain. */
export async function runVaultOutflowPass(d: OutflowPassDeps): Promise<OutflowPassResult> {
  const result: OutflowPassResult = { sent: 0, skipped: 0, cursor: null, heldForRetry: false };
  if (!take(d.budget, OUTFLOW_OPEN_COST)) return result;
  const index = await readReplayState(d.db, d.chainId);
  const ingested = index.cursorBlock;
  if (ingested === null) return result; // the indexer has finished no block here yet
  const stored = await readCursor(d.db, d.chainId);
  let cursor = stored?.at ?? null;
  if (!cursor) {
    // First run (or the first after a new Diamond cleared the cursor): start
    // at the newest row, so nothing already stored is announced. Taken even
    // while the indexer replays: what it stores after this is read later.
    const newest = await d.db
      .prepare(
        `SELECT block_number, log_index FROM activity_events
          WHERE chain_id = ? AND ${KINDS_SQL} AND block_number <= ?
          ORDER BY block_number DESC, log_index DESC LIMIT 1`,
      )
      .bind(d.chainId, ingested)
      .first<{ block_number: number; log_index: number }>();
    const start = newest ? { block: newest.block_number, log: newest.log_index } : { block: 0, log: -1 };
    await startCursor(d.db, d.chainId, start, d.now);
    result.cursor = start;
    return result;
  }
  // Partial rows prove nothing, and an unknown state is not a settled one.
  if (index.replaying !== false) return result;
  const since = freshSince(
    d.now,
    OUTFLOW_MAX_AGE_SECONDS,
    OUTFLOW_MAX_AGE_AFTER_REPLAY_SECONDS,
    await readReplayTimes(d.db, d.chainId),
  );
  if (cursor.block === RESTART.block) {
    if (!take(d.budget, OUTFLOW_RESTART_COST)) return result;
    cursor = await restartCursor(d, ingested, since);
    await writeCursor(d.db, d.chainId, cursor, null, d.now);
    result.cursor = cursor;
  }

  const { results: fetched } = await d.db
    .prepare(
      `SELECT kind, block_number, log_index, tx_hash, block_at, args_json FROM activity_events
        WHERE chain_id = ? AND ${KINDS_SQL} AND vault_emitter IS NULL
          AND (block_number > ? OR (block_number = ? AND log_index > ?)) AND block_number <= ?
        ORDER BY block_number ASC, log_index ASC LIMIT ?`,
    )
    .bind(d.chainId, cursor.block, cursor.block, cursor.log, ingested, OUTFLOW_ROWS_PER_TICK + 1)
    .all<OutflowRow>();
  if (fetched.length === 0) return result;

  // Whole transactions only: when the read was cut by its limit, the last
  // transaction may continue past it, so it waits for the next tick, unless
  // it is the only one (then the rest of it is counted, never lost).
  const txs = groupByTx(fetched);
  const cut = fetched.length > OUTFLOW_ROWS_PER_TICK;
  const whole = cut && txs.length > 1 ? txs.slice(0, -1) : txs;

  let at: Cursor = cursor;
  let held: Held | null = null;
  let alerts = 0;
  for (const tx of whole) {
    const long = cut && txs.length === 1;
    // A step the budget cannot afford is not started: the cursor stays
    // before this transaction, and the next invocation reads it again.
    if (long && !take(d.budget, OUTFLOW_LONG_TX_COST)) break;
    const view = long ? await longTx(d.db, d.chainId, tx) : shortTx(tx);
    const movedAt = tx.rows[0]!.block_at;
    const stale = movedAt < since;
    if (!stale && view.byOwner.size > 0) {
      const affordable = Math.min(
        OUTFLOW_ALERTS_PER_TICK - alerts,
        Math.floor((d.budget.remaining - OUTFLOW_SETTINGS_COST) / OUTFLOW_OWNER_COST),
      );
      if (affordable <= 0 || !take(d.budget, OUTFLOW_SETTINGS_COST)) break;
      const key = `${tx.rows[0]!.block_number}:${tx.hash}`;
      const done = stored?.held?.tx === key ? stored.held : { tx: key, telegram: [], push: [], seen: [], tried: [] };
      const outcome = await alertOwners(d, { hash: tx.hash, at: movedAt }, view, done, affordable);
      result.sent += outcome.sent;
      result.skipped += outcome.skipped;
      alerts += outcome.used;
      if (outcome.retry || outcome.more) {
        result.heldForRetry = outcome.retry;
        held = done;
        break;
      }
    }
    at = view.end;
  }
  if (at !== cursor || held) {
    await writeCursor(d.db, d.chainId, at, held, d.now);
    result.cursor = at;
  }
  return result;
}

interface TxGroup {
  hash: string;
  rows: OutflowRow[];
}

/** One transaction as the alerts need it: each owner's movements (at most
 *  {@link OUTFLOW_ITEMS_MAX} listed), each owner's total, and its last row. */
interface TxView {
  byOwner: Map<string, Movement[]>;
  totals: Map<string, number>;
  end: Cursor;
}

function groupByTx(rows: readonly OutflowRow[]): TxGroup[] {
  const out: TxGroup[] = [];
  for (const r of rows) {
    const last = out[out.length - 1];
    const key = r.tx_hash.toLowerCase();
    if (last && last.hash === key && last.rows[0]!.block_number === r.block_number) last.rows.push(r);
    else out.push({ hash: key, rows: [r] });
  }
  return out;
}

/** A transaction read whole. */
function shortTx(tx: TxGroup): TxView {
  const byOwner = new Map<string, Movement[]>();
  for (const row of tx.rows) {
    const m = movementOf(row.args_json, row.kind);
    if (!m || !leftTheVault(m)) continue;
    const list = byOwner.get(m.owner) ?? [];
    list.push(m);
    byOwner.set(m.owner, list);
  }
  const last = tx.rows[tx.rows.length - 1]!;
  return {
    byOwner,
    totals: new Map([...byOwner].map(([o, l]) => [o, l.length])),
    end: { block: last.block_number, log: last.log_index },
  };
}

/** A transaction longer than one read: the first movements of EVERY owner in
 *  it (not only those in the first read), each owner's total, and its last
 *  row, so the cursor moves past it only with every owner considered. */
async function longTx(db: D1Database, chainId: number, tx: TxGroup): Promise<TxView> {
  const block = tx.rows[0]!.block_number;
  const where = `chain_id = ? AND ${KINDS_SQL} AND vault_emitter IS NULL AND block_number = ? AND LOWER(tx_hash) = ?`;
  const [listed, counts, last] = await Promise.all([
    db
      .prepare(
        `SELECT kind, args_json FROM (
           SELECT kind, args_json, log_index,
                  ROW_NUMBER() OVER (PARTITION BY LOWER(json_extract(args_json, '$.owner')) ORDER BY log_index) AS rn
             FROM activity_events WHERE ${where} AND ${LEFT_THE_VAULT_SQL}
         ) WHERE rn <= ? ORDER BY log_index`,
      )
      .bind(chainId, block, tx.hash, OUTFLOW_ITEMS_MAX)
      .all<{ kind: string; args_json: string }>(),
    db
      .prepare(
        `SELECT LOWER(json_extract(args_json, '$.owner')) AS owner, COUNT(*) AS n
           FROM activity_events WHERE ${where} AND ${LEFT_THE_VAULT_SQL} GROUP BY owner`,
      )
      .bind(chainId, block, tx.hash)
      .all<{ owner: string | null; n: number }>(),
    db.prepare(`SELECT MAX(log_index) AS last FROM activity_events WHERE ${where}`).bind(chainId, block, tx.hash).first<{ last: number | null }>(),
  ]);
  const byOwner = new Map<string, Movement[]>();
  for (const r of listed.results) {
    const m = movementOf(r.args_json, r.kind);
    if (!m || !leftTheVault(m)) continue;
    const list = byOwner.get(m.owner) ?? [];
    list.push(m);
    byOwner.set(m.owner, list);
  }
  const totals = new Map<string, number>();
  for (const r of counts.results) if (r.owner) totals.set(r.owner, r.n);
  const fallback = tx.rows[tx.rows.length - 1]!.log_index;
  return { byOwner, totals, end: { block, log: Math.max(fallback, last?.last ?? fallback) } };
}

/** Tell each owner in one transaction, where they want it, on each channel
 *  on its own, working on at most `budget` owners with settings (an owner
 *  with none costs nothing and is passed over). A Telegram send that must be
 *  retried leaves the transaction held, but Push is still tried, and every
 *  other owner is still told; owners past the budget leave it held too
 *  (`more`). What went is added to `done`, so the next tick does only what
 *  did not. */
async function alertOwners(
  d: OutflowPassDeps,
  tx: { hash: string; at: number },
  view: TxView,
  done: Held,
  budget: number,
): Promise<{ sent: number; skipped: number; retry: boolean; more: boolean; used: number }> {
  const byOwner = view.byOwner;
  const pending = [...byOwner.keys()].filter((o) => !done.seen.includes(o));
  // Owners not tried yet first, then those whose send must be retried, the
  // longest since their last attempt first (`tried` is kept in attempt
  // order), so retries take turns and no fixed prefix holds the rest back.
  const ordered = [...pending.filter((o) => !done.tried.includes(o)), ...done.tried.filter((o) => pending.includes(o))];
  const owners = ordered.slice(0, OWNERS_PER_LOOKUP);
  const flags = await settingsOf(d.db, d.chainId, owners);
  const out = { sent: 0, skipped: 0, retry: false, more: ordered.length > owners.length, used: 0 };
  const wanted: string[] = [];
  for (const owner of owners) {
    if (!flags.has(owner)) {
      out.skipped++;
      done.seen.push(owner);
      continue;
    }
    if (out.used >= budget) {
      out.more = true;
      continue;
    }
    out.used++;
    d.budget.remaining -= OUTFLOW_OWNER_COST; // `budget` owners were afforded before this call
    if (await wantsOutflowAlert(flags.get(owner) ?? null, d.protection, owner, d.chainId)) wanted.push(owner);
    else {
      out.skipped++;
      done.seen.push(owner);
    }
  }
  if (wanted.length === 0) return out;
  const chats = await d.chatsOf(wanted.map((wallet) => ({ wallet, chainId: d.chainId })));
  for (let i = 0; i < wanted.length; i++) {
    const owner = wanted[i]!;
    const moves = byOwner.get(owner)!;
    const listed = moves.slice(0, OUTFLOW_ITEMS_MAX);
    const items: OutflowItem[] = [];
    for (const m of listed) {
      const cls = classOfMovement(m)!; // leftTheVault checked it
      items.push({
        what: plainField(await d.label(m.asset, m.tokenId, m.amount)) ?? 'an asset',
        to: m.to,
        ...(m.classOrdinal === null ? { byAllowance: true } : {}),
        route: cls.route,
        className: cls.className,
        ref: m.ref > BigInt(Number.MAX_SAFE_INTEGER) ? 0 : Number(m.ref),
      });
    }
    const total = view.totals.get(owner) ?? moves.length;
    // Through the one alert parser, as every keeper alert is: it neutralizes
    // a bare domain in a token's symbol (the deployer's choice) and refuses
    // anything out of shape.
    const alert = parseAddressedAlert({
      chainId: d.chainId,
      wallet: owner,
      alert: { kind: 'outflow', txHash: tx.hash, at: tx.at, items, more: Math.min(10_000, Math.max(0, total - items.length)) },
    });
    if (!alert) {
      out.skipped++;
      done.seen.push(owner);
      continue;
    }
    const chatId = chats[i] ?? null;
    let retryHere = false;
    if (chatId !== null && !done.telegram.includes(owner)) {
      const r = await d.deliver(alert, chatId);
      if (r === 'retry') {
        out.retry = true;
        retryHere = true;
      } else {
        done.telegram.push(owner);
        if (r === 'sent') out.sent++;
      }
    }
    if (d.push && !done.push.includes(owner)) {
      try {
        await d.push(owner, alert);
      } catch (err) {
        console.error('[agent] vault outflow Push not sent:', err instanceof Error ? err.name : 'error');
      }
      // Push is best effort: tried once per transaction, never repeated.
      done.push.push(owner);
    }
    // A retried owner moves to the back of `tried`: last attempted, last
    // in line next time.
    done.tried = done.tried.filter((o) => o !== owner);
    if (!retryHere) done.seen.push(owner);
    else done.tried.push(owner);
  }
  return out;
}

/** The owners' `notify_vault_outflow` flags, keyed by owner; an owner with no
 *  settings row on the chain is absent. */
async function settingsOf(db: D1Database, chainId: number, owners: readonly string[]): Promise<Map<string, number | null>> {
  // Chunked under D1's bound-parameter cap: a transaction may move from
  // more owners' vaults than one statement can name.
  const out = new Map<string, number | null>();
  for (const c of chunkD1InList(owners, { before: [chainId] })) {
    const { results } = await db
      .prepare(`SELECT wallet, notify_vault_outflow AS flag FROM user_thresholds WHERE chain_id = ? AND wallet IN (${c.placeholders})`)
      .bind(...c.binds)
      .all<{ wallet: string; flag: number | null }>();
    for (const r of results) out.set(r.wallet.toLowerCase(), r.flag);
  }
  return out;
}

/** Where to start again after a rebuild: at the last movement too old to be
 *  alerted, so the next one read is the first the age bound still allows. */
async function restartCursor(d: OutflowPassDeps, ingested: number, since: number): Promise<Cursor> {
  const last = await d.db
    .prepare(
      `SELECT block_number, log_index FROM activity_events
        WHERE chain_id = ? AND ${KINDS_SQL} AND block_number <= ? AND block_at < ?
        ORDER BY block_number DESC, log_index DESC LIMIT 1`,
    )
    .bind(d.chainId, ingested, since)
    .first<{ block_number: number; log_index: number }>();
  return last ? { block: last.block_number, log: last.log_index } : { block: 0, log: -1 };
}

async function readCursor(db: D1Database, chainId: number): Promise<{ at: Cursor; held: Held | null } | null> {
  const row = await db
    .prepare(`SELECT block_number, log_index, held_tx, held_done FROM vault_outflow_alert_cursor WHERE chain_id = ?`)
    .bind(chainId)
    .first<{ block_number: number; log_index: number; held_tx: string | null; held_done: string | null }>();
  if (!row) return null;
  return { at: { block: row.block_number, log: row.log_index }, held: heldOf(row.held_tx, row.held_done) };
}

/** The stored held state, or null when there is none or it is out of shape
 *  (then the retry may repeat a message: a duplicate, never a lost alert). */
function heldOf(tx: string | null, json: string | null): Held | null {
  if (!tx || !json) return null;
  try {
    const v = JSON.parse(json) as { telegram?: unknown; push?: unknown; seen?: unknown; tried?: unknown };
    const list = (x: unknown) => (Array.isArray(x) ? x.filter((w): w is string => typeof w === 'string') : []);
    return { tx, telegram: list(v.telegram), push: list(v.push), seen: list(v.seen), tried: list(v.tried) };
  } catch {
    return null;
  }
}

/** The first position on a network. Another run's, written first, stands. */
async function startCursor(db: D1Database, chainId: number, c: Cursor, now: number): Promise<void> {
  await db
    .prepare(
      `INSERT INTO vault_outflow_alert_cursor (chain_id, block_number, log_index, held_tx, held_done, updated_at)
       VALUES (?, ?, ?, NULL, NULL, ?) ON CONFLICT (chain_id) DO NOTHING`,
    )
    .bind(chainId, c.block, c.log, now)
    .run();
}

/** Move the position. Writes nothing once a rebuild has been claimed since
 *  the pass read the state: its restart mark must stand. */
async function writeCursor(db: D1Database, chainId: number, c: Cursor, held: Held | null, now: number): Promise<void> {
  const tx = held?.tx ?? null;
  const json = held ? JSON.stringify({ telegram: held.telegram, push: held.push, seen: held.seen, tried: held.tried }) : null;
  await db
    .prepare(
      `UPDATE vault_outflow_alert_cursor
          SET block_number = ?, log_index = ?, held_tx = ?, held_done = ?, updated_at = ?
        WHERE chain_id = ? AND ${INDEX_SETTLED_SQL}`,
    )
    .bind(c.block, c.log, tx, json, now, chainId, chainId)
    .run();
}

/**
 * The words for an amount of an asset, read from the token over `rpc`:
 *   an ERC-20 whose `decimals` and `symbol` answer: "1.5 USDC";
 *   a token id other than 0: "token #7 of 0xabc…" (with the count when not 1);
 *   otherwise: "1500000 units of 0xabc…".
 * Each asset is read once per labeler. The symbol is the deployer's choice,
 * so the caller passes the words through `plainField`.
 */
export function assetLabeler(rpc: string, budget?: AlertBudget): (asset: string, tokenId: bigint, amount: bigint) => Promise<string> {
  const client = createPublicClient({ transport: http(rpc, { batch: true, retryCount: 0, timeout: 5_000 }) });
  const meta = new Map<string, Promise<{ decimals: number; symbol: string } | null>>();
  const read = (asset: string) => {
    let p = meta.get(asset);
    if (!p) {
      // One batched request per token, charged to the invocation; past the
      // budget the amount is shown in units, which is still true.
      if (budget && !take(budget, 1)) return Promise.resolve(null);
      p = Promise.all([
        client.readContract({ address: asset as Address, abi: erc20Abi, functionName: 'decimals' }),
        client.readContract({ address: asset as Address, abi: erc20Abi, functionName: 'symbol' }),
      ]).then(
        ([decimals, symbol]) => (Number(decimals) <= 36 ? { decimals: Number(decimals), symbol: String(symbol) } : null),
        () => null,
      );
      meta.set(asset, p);
    }
    return p;
  };
  return async (asset, tokenId, amount) => {
    if (tokenId !== 0n) return amount === 1n ? `token #${tokenId} of ${asset}` : `${amount} of token #${tokenId} of ${asset}`;
    const m = await read(asset);
    if (!m) return `${amount} units of ${asset}`;
    const symbol = plainField(m.symbol);
    return symbol ? `${formatUnits(amount, m.decimals)} ${symbol}` : `${formatUnits(amount, m.decimals)} of ${asset}`;
  };
}
