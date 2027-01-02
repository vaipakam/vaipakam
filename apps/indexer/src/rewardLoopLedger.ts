/**
 * RL-2 (#1303) — reward loop-closure ledger
 * (docs/DesignsAndPlans/VpfiRecyclingLoopClosureDesign.md §6 RL-2).
 *
 * Consumes the Diamond's reward events from the ingest's decoded-log stream and
 * maintains the per-user reward-retention ledger plus the per-day flow
 * components behind `loopClosureRatio`:
 *
 *   - `InteractionRewardsClaimed(user, fromDay, toDay, amount)` —
 *     `distributed[user][D]` (every claim payout, wallet- or
 *     vault-delivered).
 *   - `StagingDelivered(key, user, amount, venue)` — a payment of its own: a
 *     day too large for one transaction is prepared in pages and paid by the
 *     last page. No `InteractionRewardsClaimed` and no
 *     `RewardDeliveredToVault` states that money, so this event is both the
 *     `distributed` entry and, at the vault, the retention credit. A share set
 *     apart for a flagged claimant reached nobody and is not counted; its
 *     release is an ordinary claim with its own events.
 *   - `RewardDeliveredToVault(user, amount, claimDayId)` (RL-1, #1302) —
 *     `vault_delivered[user][D]` and a retention CREDIT.
 *   - `VaultVpfiDebited(user, amount, recipient)` — a retention DEBIT,
 *     min-clamped to the current ledger balance: debits spend
 *     reward-delivered VPFI FIRST, and later personal deposits can never
 *     re-inflate the ledger (a naive `min(balance, cumDelivered)` clamp
 *     would falsely report full retention after a withdraw + re-fund).
 *
 * Day basis: `D = floor(blockTimestamp / 86400)` — the UTC epoch-day the
 * tokens actually left protocol custody, applied identically to BOTH sides
 * of the ratio, so every indexer reading the same events reports the same
 * number and a claim spanning many finalized reward days is never re-split.
 * Logs whose block timestamp fell back to the ingest's wall-clock sentinel
 * get ONE in-place retry via the caller-supplied `retryTimestamp`; if the
 * timestamp is still unavailable the ledger THROWS, failing the whole scan
 * so the cursor does not advance past the event (Codex #1310 r2 P1: the
 * cron path has no guaranteed overlapping scan, so a silent skip would
 * lose the event forever; day bucketing must never lock in a sentinel).
 *
 * Exactly-once: the ingest can re-scan overlapping block ranges, so each
 * event's effects apply only if its `reward_loop_events` row inserts fresh,
 * and the insert + every table update run in ONE `db.batch()` (a D1
 * transaction) — a crash can't split "recorded" from "applied". Ordering
 * within a scan follows the decoded-log order (block, logIndex), and the
 * single-writer ChainIngestDO serializes scans, so the min-clamp reads are
 * race-free.
 *
 * One-time backfill (Codex #1310 P2): on a chain whose ingest cursor is
 * already past historical reward events, the live wiring alone would
 * omit prior wallet-paid distributions from `cum_distributed` and
 * OVERSTATE closure. First invocation per chain therefore replays the
 * same event kinds from the `activity_events` ledger (which records
 * every decoded event since the indexer's genesis) through the same
 * ratio-critical apply-one path, then stamps
 * `reward_loop_totals.backfill_done`. A ledger built before the indexer
 * counted one of the kinds is cleared and replayed the same way
 * ({@link PROJECTION_VERSION}). The dedup key is identical, so
 * backfill and live application can overlap safely, and the backfill runs
 * BEFORE this scan's rows land in activity_events (Codex #1310 r2 P2) so
 * it can never consume a sentinel-stamped row from the current scan.
 * Historical vault debits that predate the `VaultVpfiDebited` event are
 * replayed from `NotificationFeeBilled` rows, bounded to blocks BEFORE
 * the first VaultVpfiDebited row (Codex #1310 r2 P1) — past that boundary
 * both events fire in the same transaction and replaying both would
 * double-decrement. (`activity_events.block_at` can itself carry a rare
 * wall-clock sentinel from a historical RPC hiccup — it is the best
 * available record for history and accepted as-is for the backfill only.)
 *
 * Known understatement: liquidation-fallback round trips (#1566 slice 2).
 * A VPFI-collateral fallback moves the borrower's collateral out of the
 * vault and back in within one transaction: the liquidation's pull before
 * a swap attempt in which every route fails, and a claim-time retry's pull
 * when the retry fails. Each pull emits `VaultVpfiDebited`; each return is a
 * protocol deposit with no credit event, and by design nothing re-inflates
 * this ledger. So that borrower's retention reads low by up to the
 * round-tripped amount, clamped at the ledger balance. The metric stays
 * the conservative lower bound TokenomicsTechSpec's RL-2 rules require (it
 * may never overstate closure). Observability only: no funds move on it.
 *
 * `absorbed[D]` / `cum_absorbed`: deliberately ZERO until the governor
 * stack's recycle-bucket events exist. When PR-3a lands its
 * `VpfiRecycled(class, …)` credit event, add a branch here crediting
 * `cum_absorbed` (and a per-day absorbed column) from that event — the
 * ratio endpoints already carry the term.
 *
 * All amounts are 18-dec wei as decimal strings; arithmetic is JS BigInt
 * (wei overflows SQLite int64).
 */

import type { Env } from './env';
import { LAST_EVENT_UPSERT_SET } from './lastEvent';

/**
 * `indexer_cursor.kind` of the INGEST TIME WATERMARK: `last_block` holds a
 * unix time in SECONDS (the `MARKET_SWEEP_CURSOR_KIND` precedent), not a
 * block number. Every event in a block timestamped STRICTLY BEFORE it has
 * been ingested — and, since this ledger applies inside the scan before the
 * cursor advances, folded into the loop-closure tables.
 *
 * WHY A TIME, AND WHY STRICTLY BEFORE. Loop closure buckets by the UTC day
 * of the block timestamp, so the only way to say which days are COMPLETE is
 * to know how far in time the record reaches; a block number cannot answer
 * that without an RPC read the route must not make. The stamp is the
 * timestamp of the settled head a caught-up pass reached. A later block can
 * share that timestamp on some chains, so the head's own second is not
 * claimed — only everything before it.
 *
 * Without it the route padded every day in its window with zeros, so the day
 * in progress and any day the indexer had not reached yet read as "nothing
 * paid out" — a guess presented as a fact.
 *
 * Written by `chainIndexer`'s caught-up stamp, monotonically (a regressed
 * head never moves it back); read by `/metrics/loop-closure`.
 */
export const INGESTED_BEFORE_TIME_KIND = 'ingested-before-time';

/** The decoded-log slice this module consumes (structural subset of the
 *  ingest's DecodedLog — kept local so the module stays unit-testable). */
export interface RewardLoopLog {
  eventName: string;
  args: Record<string, unknown>;
  blockNumber: bigint;
  transactionHash: string;
  /** Optional: a log replayed from a stored event may not carry it. */
  transactionIndex?: number | null;
  logIndex: number;
}

/**
 * The version of the rules below. BUMP IT when a kind is added or counted
 * differently: a chain whose ledger was built under an older version is
 * cleared and replayed from `activity_events`, in order, because a clamped
 * debit cannot be corrected by adding an earlier credit afterwards.
 *
 * 1 — `StagingDelivered` is counted.
 */
const PROJECTION_VERSION = 1;

const HANDLED = new Set([
  'InteractionRewardsClaimed',
  'StagingDelivered',
  'RewardDeliveredToVault',
  'VaultVpfiDebited',
  // PR-3a (#1312) — the recycle-bucket credit event: the absorption term's
  // designated feed (spec §9). Not user-keyed; applied as a per-day
  // aggregate + cumulative counter.
  'VpfiRecycled',
  // #1504 — pre-launch absorption now announces itself separately. RL-2's
  // ratio buckets by the UTC block day and is about VALUE LEAVING/RE-ENTERING
  // the sink, not about programme days, so a pre-launch credit belongs here
  // exactly as a scheduled one does. Omitting it would have made
  // `absorbed[D]`, `cum_absorbed` and both published ratios permanently
  // undercount (Codex #1508 r1 P2) — the fix for one metric silently
  // breaking a different one.
  'VpfiRecycledPreLaunch',
]);

/** Kinds applied as retention DEBITS. Beyond the canonical
 *  `VaultVpfiDebited`, the backfill replays the pre-boundary historical
 *  debit-observable event (Codex #1310 post-merge round), a notification
 *  fee pull (`NotificationFeeBilled`), which emits `VaultVpfiDebited` too
 *  once the RL-2 facet is live (the boundary rule prevents double-counting).
 */
const DEBIT_KINDS = new Set([
  'VaultVpfiDebited',
  'NotificationFeeBilled',
]);

const ZERO_ADDR = '0x0000000000000000000000000000000000000000';

/** `LibVaipakam.RewardDelivery`, as `StagingDelivered.venue` carries it. */
const VENUE_VAULT = 2;
/** Set apart for a flagged claimant: not delivered. */
export const VENUE_SANCTIONS_HELD = 3;

/** Whose ledger rows an event touches, by how much, and where it arrived. */
interface RewardMovement {
  user: string;
  amount: bigint;
  /** `StagingDelivered` only: the payment reached the user's vault. */
  toVault: boolean;
}

/**
 * What one event says, or null when it moves nothing here. The ONE reading of
 * an event's arguments, for the live scan (decoded values) and the replay
 * (`activity_events` JSON, bigints as strings) alike.
 */
function movementOf(
  kind: string,
  args: Record<string, unknown>,
): RewardMovement | null {
  // `VpfiRecycled(source, refId, amount, dayId)` names no user;
  // `NotificationFeeBilled(loanId, isLenderSide, payer, vpfiAmount, …)` names
  // the payer; every other kind carries (user, amount).
  const recycled = kind === 'VpfiRecycled' || kind === 'VpfiRecycledPreLaunch';
  const fee = kind === 'NotificationFeeBilled';
  const user = recycled
    ? ZERO_ADDR
    : String((fee ? args.payer : args.user) ?? '').toLowerCase();
  const amount = BigInt(String((fee ? args.vpfiAmount : args.amount) ?? '0'));
  if (!user.startsWith('0x') || amount < 0n) return null;
  if (kind !== 'StagingDelivered') return { user, amount, toVault: false };
  const venue = Number(args.venue);
  // Set apart: it reached nobody. Its release is a claim with its own events.
  if (venue === VENUE_SANCTIONS_HELD) return null;
  return { user, amount, toVault: venue === VENUE_VAULT };
}

interface LedgerEvent extends RewardMovement {
  blockNumber: number;
  /** Null for an event replayed from `activity_events`, which keeps none. */
  txIndex: number | null;
  logIndex: number;
  txHash: string;
  kind: string;
  blockAt: number;
}

function big(v: string | null | undefined): bigint {
  return BigInt(v ?? '0');
}

/** Apply ONE event's ledger effects exactly once. Returns true when the
 *  event was fresh (false = dedup replay, skipped). Shared by the live
 *  ingest path and the one-time activity_events backfill. */
async function applyOne(
  env: Env,
  chainId: number,
  ev: LedgerEvent,
): Promise<boolean> {
  const dayId = Math.floor(ev.blockAt / 86400);
  // #3921 B2 — every ledger row this event changes names it. The rows
  // accumulate many events and the columns move forward only, so each names
  // the latest event folded into it.
  const at = [ev.blockNumber, ev.txIndex, ev.logIndex] as const;

  // Exactly-once gate: skip events already applied by a prior scan or
  // by the backfill (same key space).
  const seen = await env.DB.prepare(
    `SELECT 1 FROM reward_loop_events
      WHERE chain_id = ? AND block_number = ? AND log_index = ?`,
  )
    .bind(chainId, ev.blockNumber, ev.logIndex)
    .first();
  if (seen) return false;

  // Absorption credits are day-aggregates, not per-user retention flows —
  // handled on their own branch (dedup row + day absorbed + cum counter).
  if (ev.kind === 'VpfiRecycled' || ev.kind === 'VpfiRecycledPreLaunch') {
    const dayAbs = await env.DB.prepare(
      `SELECT absorbed FROM reward_loop_day
        WHERE chain_id = ? AND day_id = ?`,
    )
      .bind(chainId, dayId)
      .first<{ absorbed: string }>();
    const totalsAbs = await env.DB.prepare(
      `SELECT cum_absorbed FROM reward_loop_totals WHERE chain_id = ?`,
    )
      .bind(chainId)
      .first<{ cum_absorbed: string }>();
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO reward_loop_events
           (chain_id, block_number, log_index, tx_hash, kind, user,
            amount, day_id, retained_delta, block_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, '0', ?)`,
      ).bind(
        chainId,
        ev.blockNumber,
        ev.logIndex,
        ev.txHash.toLowerCase(),
        ev.kind,
        ev.user,
        ev.amount.toString(),
        dayId,
        ev.blockAt,
      ),
      env.DB.prepare(
        `INSERT INTO reward_loop_day
           (chain_id, day_id, absorbed, last_event_block, last_event_tx_index, last_event_log_index)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (chain_id, day_id)
         DO UPDATE SET absorbed = excluded.absorbed, ${LAST_EVENT_UPSERT_SET}`,
      ).bind(
        chainId,
        dayId,
        (big(dayAbs?.absorbed) + ev.amount).toString(),
        ...at,
      ),
      env.DB.prepare(
        `INSERT INTO reward_loop_totals
           (chain_id, cum_absorbed, last_event_block, last_event_tx_index, last_event_log_index)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (chain_id)
         DO UPDATE SET cum_absorbed = excluded.cum_absorbed, ${LAST_EVENT_UPSERT_SET}`,
      ).bind(chainId, (big(totalsAbs?.cum_absorbed) + ev.amount).toString(), ...at),
    ]);
    return true;
  }

  // Current state reads (race-free under the single-writer DO).
  const retention = await env.DB.prepare(
    `SELECT retained FROM reward_retention WHERE chain_id = ? AND user = ?`,
  )
    .bind(chainId, ev.user)
    .first<{ retained: string }>();
  const dayRow = await env.DB.prepare(
    `SELECT distributed, vault_delivered, reward_funded_debits
       FROM reward_day_user
      WHERE chain_id = ? AND day_id = ? AND user = ?`,
  )
    .bind(chainId, dayId, ev.user)
    .first<{
      distributed: string;
      vault_delivered: string;
      reward_funded_debits: string;
    }>();
  const totals = await env.DB.prepare(
    `SELECT cum_distributed, retained_stock
       FROM reward_loop_totals WHERE chain_id = ?`,
  )
    .bind(chainId)
    .first<{ cum_distributed: string; retained_stock: string }>();

  let retained = big(retention?.retained);
  let distributed = big(dayRow?.distributed);
  let vaultDelivered = big(dayRow?.vault_delivered);
  let rewardFundedDebits = big(dayRow?.reward_funded_debits);
  let cumDistributed = big(totals?.cum_distributed);
  let retainedStock = big(totals?.retained_stock);
  let retainedDelta = 0n;

  if (ev.kind === 'InteractionRewardsClaimed') {
    distributed += ev.amount;
    cumDistributed += ev.amount;
  } else if (ev.kind === 'StagingDelivered') {
    // One event states both the payment and where it arrived.
    distributed += ev.amount;
    cumDistributed += ev.amount;
    if (ev.toVault) {
      retained += ev.amount;
      retainedStock += ev.amount;
      vaultDelivered += ev.amount;
      retainedDelta = ev.amount;
    }
  } else if (ev.kind === 'RewardDeliveredToVault') {
    retained += ev.amount;
    retainedStock += ev.amount;
    vaultDelivered += ev.amount;
    retainedDelta = ev.amount;
  } else {
    // A DEBIT_KINDS event (VaultVpfiDebited live, or a pre-boundary
    // historical withdraw/fee replayed by the backfill) —
    // min-clamped retention decrement.
    const dec = ev.amount < retained ? ev.amount : retained;
    retained -= dec;
    retainedStock -= dec;
    rewardFundedDebits += dec;
    retainedDelta = -dec;
  }

  // One transaction: dedup row + every state write. The totals upsert
  // deliberately updates ONLY the two counters this path owns —
  // `cum_absorbed` (PR-3a's future feed) and `backfill_done` are
  // preserved by the ON CONFLICT column list.
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO reward_loop_events
         (chain_id, block_number, log_index, tx_hash, kind, user,
          amount, day_id, retained_delta, block_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      chainId,
      ev.blockNumber,
      ev.logIndex,
      ev.txHash.toLowerCase(),
      ev.kind,
      ev.user,
      ev.amount.toString(),
      dayId,
      retainedDelta.toString(),
      ev.blockAt,
    ),
    env.DB.prepare(
      `INSERT INTO reward_retention
         (chain_id, user, retained, last_event_block, last_event_tx_index, last_event_log_index)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (chain_id, user)
       DO UPDATE SET retained = excluded.retained, ${LAST_EVENT_UPSERT_SET}`,
    ).bind(chainId, ev.user, retained.toString(), ...at),
    env.DB.prepare(
      `INSERT INTO reward_day_user
         (chain_id, day_id, user, distributed, vault_delivered,
          reward_funded_debits,
          last_event_block, last_event_tx_index, last_event_log_index)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (chain_id, day_id, user)
       DO UPDATE SET distributed = excluded.distributed,
                     vault_delivered = excluded.vault_delivered,
                     reward_funded_debits = excluded.reward_funded_debits,
                     ${LAST_EVENT_UPSERT_SET}`,
    ).bind(
      chainId,
      dayId,
      ev.user,
      distributed.toString(),
      vaultDelivered.toString(),
      rewardFundedDebits.toString(),
      ...at,
    ),
    env.DB.prepare(
      `INSERT INTO reward_loop_totals
         (chain_id, cum_distributed, retained_stock,
          last_event_block, last_event_tx_index, last_event_log_index)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (chain_id)
       DO UPDATE SET cum_distributed = excluded.cum_distributed,
                     retained_stock = excluded.retained_stock,
                     ${LAST_EVENT_UPSERT_SET}`,
    ).bind(chainId, cumDistributed.toString(), retainedStock.toString(), ...at),
  ]);
  return true;
}

/** Parse a reward event out of an `activity_events` backfill row. */
function eventFromActivityRow(row: {
  block_number: number;
  log_index: number;
  tx_hash: string;
  kind: string;
  args_json: string;
  block_at: number;
}): LedgerEvent | null {
  try {
    const args = JSON.parse(row.args_json) as Record<string, unknown>;
    const movement = movementOf(row.kind, args);
    if (!movement) return null;
    return {
      ...movement,
      blockNumber: row.block_number,
      txIndex: null,
      logIndex: row.log_index,
      txHash: row.tx_hash,
      kind: row.kind,
      blockAt: row.block_at,
    };
  } catch {
    return null;
  }
}

/** The version stamp an empty ledger starts from. */
function ledgerStamp(env: Env, chainId: number): D1PreparedStatement {
  return env.DB.prepare(
    `INSERT INTO reward_loop_totals /* last-event: unchanged — an empty ledger, no event folded in yet */
       (chain_id, projection_version) VALUES (?, ?)`,
  ).bind(chainId, PROJECTION_VERSION);
}

/**
 * Empty the chain's ledger so that it is replayed under the current rules.
 * One transaction with the version stamp: a pass that stops half-way through
 * the replay goes on with it instead of clearing again, and the routes answer
 * "replaying" (`backfill_done = 0`) for as long as it takes.
 */
async function clearLedger(env: Env, chainId: number): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM reward_loop_events WHERE chain_id = ?`).bind(chainId),
    env.DB.prepare(`DELETE FROM reward_retention WHERE chain_id = ?`).bind(chainId),
    env.DB.prepare(`DELETE FROM reward_day_user WHERE chain_id = ?`).bind(chainId),
    env.DB.prepare(`DELETE FROM reward_loop_day WHERE chain_id = ?`).bind(chainId),
    env.DB.prepare(`DELETE FROM reward_loop_totals WHERE chain_id = ?`).bind(chainId),
    ledgerStamp(env, chainId),
  ]);
}

/** One-time per-chain backfill from the activity_events ledger (see the
 *  module header). Idempotent: dedup keys match the live path, and an
 *  interrupted backfill resumes after its last applied event. Exported so the
 *  ingest's caught-up quiet tick can seed the tables on a chain with no
 *  new logs (Codex #1310 r2 P2 — without this, /metrics/loop-closure
 *  would serve zeros until an unrelated future log arrived). */
export async function ensureRewardLoopBackfill(
  env: Env,
  chainId: number,
): Promise<void> {
  const totals = await env.DB.prepare(
    `SELECT backfill_done, projection_version
       FROM reward_loop_totals WHERE chain_id = ?`,
  )
    .bind(chainId)
    .first<{ backfill_done: number; projection_version: number }>();
  if (!totals) {
    // Every event written to the ledger writes the totals row with it, so a
    // chain without that row has nothing to clear.
    await ledgerStamp(env, chainId).run();
  } else if (totals.projection_version < PROJECTION_VERSION) {
    await clearLedger(env, chainId);
  } else if (totals.backfill_done) {
    return;
  }

  // Debit-observability boundary: before the first VaultVpfiDebited row,
  // a notification fee was visible only as NotificationFeeBilled: replay
  // those as debits so historical deliveries later spent don't overstate
  // retention. From the boundary on, the fee's transaction emits BOTH
  // events, so the fee rows are excluded to avoid double-decrementing.
  const boundaryRow = await env.DB.prepare(
    `SELECT block_number AS b, log_index AS li FROM activity_events
      WHERE chain_id = ? AND kind = 'VaultVpfiDebited'
      ORDER BY block_number ASC, log_index ASC LIMIT 1`,
  )
    .bind(chainId)
    .first<{ b: number; li: number }>();

  // Where an earlier pass stopped. The replay applies in (block, log) order
  // and nothing else writes the ledger before it is done, so its last event is
  // the resume position, moved in the same transaction as the figures. A
  // retry therefore reads nothing again for what it already applied, and a
  // history longer than one pass may query always gets further.
  const last = await env.DB.prepare(
    `SELECT block_number AS b, log_index AS li FROM reward_loop_events
      WHERE chain_id = ?
      ORDER BY block_number DESC, log_index DESC LIMIT 1`,
  )
    .bind(chainId)
    .first<{ b: number; li: number }>();

  const rows = await env.DB.prepare(
    `SELECT block_number, log_index, tx_hash, kind, args_json, block_at
       FROM activity_events
      WHERE chain_id = ? AND (block_number, log_index) > (?, ?)
        AND kind IN ('InteractionRewardsClaimed',
                     'StagingDelivered',
                     'RewardDeliveredToVault',
                     'VaultVpfiDebited',
                     'VpfiRecycled',
                     'VpfiRecycledPreLaunch',
                     'NotificationFeeBilled')
      ORDER BY block_number ASC, log_index ASC`,
  )
    .bind(chainId, last?.b ?? -1, last?.li ?? -1)
    .all<{
      block_number: number;
      log_index: number;
      tx_hash: string;
      kind: string;
      args_json: string;
      block_at: number;
    }>();

  for (const row of rows.results ?? []) {
    // The historical debit-observable kind (a notification fee)
    // replays ONLY strictly before the first
    // VaultVpfiDebited (block, log_index) — from that point each such tx
    // also emits the canonical debit event and replaying the twin would
    // double-decrement. A missing boundary means NO VaultVpfiDebited has
    // been indexed yet (the right-after-migration state) — every
    // historical row is pre-boundary and must replay (Codex #1310 r3).
    // The log-index comparison covers an upgrade-block mix of old-facet
    // and new-facet txs (Codex post-merge P3).
    if (
      row.kind !== 'VaultVpfiDebited' &&
      DEBIT_KINDS.has(row.kind) &&
      boundaryRow &&
      (row.block_number > boundaryRow.b ||
        (row.block_number === boundaryRow.b &&
          row.log_index > boundaryRow.li))
    ) {
      continue;
    }
    const ev = eventFromActivityRow(row);
    if (ev) await applyOne(env, chainId, ev);
  }

  await env.DB.prepare(
    `INSERT INTO reward_loop_totals (chain_id, backfill_done)
     /* last-event: unchanged — the backfill's progress flag */
     VALUES (?, 1)
     ON CONFLICT (chain_id) DO UPDATE SET backfill_done = 1`,
  )
    .bind(chainId)
    .run();
}

/**
 * Apply the RL-2 ledger effects for one block's decoded logs. Returns the
 * number of events applied fresh (replays skip).
 *
 * PRECONDITION: the caller has already run {@link ensureRewardLoopBackfill}
 * for this chain in the current pass, before any `activity_events` row of
 * the pass was inserted. The chain scan does it once at the top of
 * `runChainPass`, above every return (pinned by
 * oneTimeBackfillReachability.test.ts). This function used to repeat that
 * check itself, which once the scan went block by block (#2221) cost one D1
 * read per event block for a flag the pass had already set (#2835); the
 * check is a per-pass step, so it lives in the per-pass prologue only.
 *
 * @param fallbackTimestampBlocks Blocks whose `blockTimestamps` entry is
 *        the ingest's wall-clock sentinel. A reward log in such a block
 *        gets ONE retry via `retryTimestamp`; if the real timestamp is
 *        still unavailable this function THROWS so the whole scan fails
 *        and the cursor never advances past the event (reward events are
 *        rare — failing the tick beats corrupting the day bucketing).
 * @param retryTimestamp Re-fetches a block's chain timestamp (seconds),
 *        returning null on failure. Optional for unit tests.
 */
export async function applyRewardLoopLedger(
  logs: RewardLoopLog[],
  env: Env,
  chainId: number,
  blockTimestamps: Map<bigint, number>,
  fallbackTimestampBlocks: Set<bigint> = new Set(),
  retryTimestamp?: (blockNumber: bigint) => Promise<number | null>,
): Promise<number> {
  let applied = 0;
  for (const log of logs) {
    if (!HANDLED.has(log.eventName)) continue;
    let blockAt: number | undefined;
    if (fallbackTimestampBlocks.has(log.blockNumber)) {
      blockAt = (await retryTimestamp?.(log.blockNumber)) ?? undefined;
    } else {
      blockAt = blockTimestamps.get(log.blockNumber);
    }
    if (blockAt === undefined) {
      throw new Error(
        `reward-loop: unrecoverable block timestamp for block ` +
          `${log.blockNumber} (chain ${chainId}) — failing the scan so ` +
          `the cursor does not advance past a reward event`,
      );
    }

    const movement = movementOf(log.eventName, log.args);
    if (!movement) continue;

    const fresh = await applyOne(env, chainId, {
      ...movement,
      blockNumber: Number(log.blockNumber),
      txIndex: log.transactionIndex ?? null,
      logIndex: log.logIndex,
      txHash: log.transactionHash,
      kind: log.eventName,
      blockAt,
    });
    if (fresh) applied++;
  }
  return applied;
}
