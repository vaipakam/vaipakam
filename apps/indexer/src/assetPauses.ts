/**
 * #3978 / #4498 — the per-asset pause record.
 *
 * A standing pause names one ground from a fixed list and carries the
 * keccak-256 of its public notice (the block committed to
 * docs/ops/AssetPauseLog.md); a notice may be attached once later, a repeated
 * pause records its own ground and notice, and a lift carries its own notice
 * and repeats the ground in force and the time the asset was first paused.
 * Beside it the watcher may open a timed window, which states a signal, its
 * end and its figures, and ends by itself. This module stores every
 * `AssetPauseEnabled`, `AssetPauseNoticeAttached`, `AssetPauseDisabled` and
 * `AssetAutoPaused` the Diamond emits in `asset_pause_events` (migration
 * 0167), one row per event, and serves `/assets/pauses`: the standing pauses
 * in force and the windows still open on one network, and the record behind
 * them.
 *
 * WRITE RULE. Rows are keyed by (chain, block, log index) and written with
 * INSERT OR IGNORE, so a re-scan of an overlapping range changes nothing. The
 * table reads nothing but the events, so it is replay-derived: a rebuild or a
 * new Diamond clears it with the chain's other rows and the replay writes it
 * again (deploymentEpoch.ts).
 *
 * FOLD. As `LibAssetPause` keeps it: a pause of an asset already paused takes
 * over the ground and notice and leaves the first pause's time; a later
 * `notice` row fills a notice left to follow; a `lift` ends the standing pause
 * and any window. A window is open until its stated end or a lift.
 */
import type { Env } from './env';
import { redactedError } from '@vaipakam/lib/errorDescription';
import { chainNotServed, requestedChainId } from './servedChain';
import { jsonResponse } from './offerRoutes';

/** The grounds, by the contract's enum value (`LibVaipakam.AssetPauseGround`). */
export const ASSET_PAUSE_GROUNDS: Readonly<Record<number, string>> = {
  1: 'HostileTokenCode',
  2: 'WrongReading',
  3: 'PosingAsAnother',
};

/** A window's signals, by the contract's enum value (`LibVaipakam.AssetPauseSignal`). */
export const ASSET_PAUSE_SIGNALS: Readonly<Record<number, string>> = {
  1: 'PricesDisagree',
  2: 'WithdrawalsTooFast',
};

export const ASSET_PAUSE_EVENT_NAMES = [
  'AssetPauseEnabled',
  'AssetPauseNoticeAttached',
  'AssetPauseDisabled',
  'AssetAutoPaused',
] as const;

const ZERO_HASH = '0x' + '00'.repeat(32);

/** The decoded log fields this module reads. */
export interface AssetPauseLog {
  eventName: string;
  args: Record<string, unknown>;
  blockNumber: bigint;
  transactionHash: string;
  logIndex: number;
}

export type AssetPauseKind = 'pause' | 'notice' | 'lift' | 'window';

/** One row as `asset_pause_events` stores it. */
export interface AssetPauseRow {
  blockNumber: number;
  logIndex: number;
  txHash: string;
  blockTime: number;
  kind: AssetPauseKind;
  asset: string;
  /** Null for a window, and for the lift of a window alone. */
  ground: number | null;
  /** Null when a pause's notice is to follow, and for a window. */
  notice: string | null;
  /** A lift's: when the asset was first paused. */
  pausedAt: number | null;
  /** A window's signal, end and figures. */
  signal: number | null;
  until: number | null;
  reason: string | null;
  /** The asset's pause count after the event; null for an attached notice. */
  count: number | null;
}

/** The row one decoded log describes, or null for any other event. */
export function assetPauseRowOf(log: AssetPauseLog, blockTime: number): AssetPauseRow | null {
  const a = log.args;
  const base = {
    blockNumber: Number(log.blockNumber),
    logIndex: log.logIndex,
    txHash: String(log.transactionHash).toLowerCase(),
    blockTime,
    asset: String(a.asset).toLowerCase(),
    ground: Number((a.ground ?? 0) as number | bigint) || null,
    notice: null,
    pausedAt: null,
    signal: null,
    until: null,
    reason: null,
    count: a.count === undefined ? null : Number(a.count as number | bigint),
  };
  const hash = (v: unknown): string | null => {
    const h = String(v ?? '').toLowerCase();
    return h === '' || h === ZERO_HASH ? null : h;
  };
  switch (log.eventName) {
    case 'AssetPauseEnabled':
      return { ...base, kind: 'pause', notice: hash(a.notice) };
    case 'AssetPauseNoticeAttached':
      return { ...base, kind: 'notice', notice: hash(a.notice) };
    case 'AssetPauseDisabled':
      return { ...base, kind: 'lift', notice: hash(a.liftNotice), pausedAt: Number(a.pausedAt as number | bigint) || null };
    case 'AssetAutoPaused':
      return { ...base, kind: 'window', signal: Number(a.signal as number | bigint), until: Number(a.until as number | bigint), reason: String(a.reason ?? '') };
    default:
      return null;
  }
}

/**
 * Store one scan's pause events, in one batch. Throws when a block's chain
 * time is missing (the scan records every block's time before its handlers
 * run, so a gap is a fault, never a reason to store a guess). Returns the
 * rows written or already present.
 */
export async function recordAssetPauseLogs(
  db: D1Database,
  chainId: number,
  logs: readonly AssetPauseLog[],
  blockTimes: ReadonlyMap<bigint, number>,
): Promise<number> {
  const statements: D1PreparedStatement[] = [];
  for (const log of logs) {
    if (!(ASSET_PAUSE_EVENT_NAMES as readonly string[]).includes(log.eventName)) continue;
    const blockTime = blockTimes.get(log.blockNumber);
    if (blockTime === undefined) throw new Error(`recordAssetPauseLogs: no chain time for block ${log.blockNumber}`);
    const r = assetPauseRowOf(log, blockTime);
    if (r === null) continue;
    statements.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO asset_pause_events
             (chain_id, block_number, log_index, tx_hash, block_time, kind, asset, ground, notice, paused_at,
              signal, until_at, reason, pause_count)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(chainId, r.blockNumber, r.logIndex, r.txHash, r.blockTime, r.kind, r.asset, r.ground, r.notice, r.pausedAt, r.signal, r.until, r.reason, r.count),
    );
  }
  if (statements.length > 0) await db.batch(statements);
  return statements.length;
}

/** One standing pause in force, as `/assets/pauses` serves it. */
export interface AssetPauseInForce {
  asset: string;
  /** The ground of the newest pause. */
  ground: number;
  groundName: string | null;
  /** When the asset was first paused; a repeated pause does not move it. */
  pausedAt: number;
  /** The newest pause's transaction. */
  pauseTx: string;
  /** The asset's pause count, which a lift names. */
  count: number | null;
  /** The notice hash, or null while it is to follow. */
  notice: string | null;
  noticeToFollow: boolean;
  /** The transaction that attached the notice, when it came later. */
  noticeTx: string | null;
}

/** One watcher's window still open, as `/assets/pauses` serves it. */
export interface AssetPauseWindow {
  asset: string;
  signal: number;
  signalName: string | null;
  openedAt: number;
  /** When it ends by itself. */
  until: number;
  reason: string;
  tx: string;
  count: number | null;
}

/** Fold the rows of one network, in chain order, into the standing pauses in
 *  force and the windows open at `now` (unix seconds). */
export function foldAssetPauses(rows: readonly AssetPauseRow[], now: number): { pauses: AssetPauseInForce[]; windows: AssetPauseWindow[] } {
  const sorted = [...rows].sort((x, y) => x.blockNumber - y.blockNumber || x.logIndex - y.logIndex);
  const open = new Map<string, AssetPauseInForce>();
  const windows = new Map<string, AssetPauseWindow>();
  for (const r of sorted) {
    if (r.kind === 'pause') {
      open.set(r.asset, {
        asset: r.asset,
        ground: r.ground ?? 0,
        groundName: ASSET_PAUSE_GROUNDS[r.ground ?? 0] ?? null,
        pausedAt: open.get(r.asset)?.pausedAt ?? r.blockTime,
        pauseTx: r.txHash,
        count: r.count,
        notice: r.notice,
        noticeToFollow: r.notice === null,
        noticeTx: null,
      });
    } else if (r.kind === 'notice') {
      const p = open.get(r.asset);
      if (p && p.notice === null && r.notice !== null) {
        p.notice = r.notice;
        p.noticeToFollow = false;
        p.noticeTx = r.txHash;
      }
    } else if (r.kind === 'window') {
      windows.set(r.asset, {
        asset: r.asset,
        signal: r.signal ?? 0,
        signalName: ASSET_PAUSE_SIGNALS[r.signal ?? 0] ?? null,
        openedAt: r.blockTime,
        until: r.until ?? 0,
        reason: r.reason ?? '',
        tx: r.txHash,
        count: r.count,
      });
      // The window moves the asset's count, so a lift must name the new one.
      const p = open.get(r.asset);
      if (p) p.count = r.count;
    } else {
      open.delete(r.asset);
      windows.delete(r.asset);
    }
  }
  return {
    pauses: [...open.values()].sort((x, y) => x.pausedAt - y.pausedAt || x.asset.localeCompare(y.asset)),
    windows: [...windows.values()].filter((w) => w.until > now).sort((x, y) => x.until - y.until || x.asset.localeCompare(y.asset)),
  };
}

interface StoredRow {
  block_number: number;
  log_index: number;
  tx_hash: string;
  block_time: number;
  kind: AssetPauseKind;
  asset: string;
  ground: number | null;
  notice: string | null;
  paused_at: number | null;
  signal: number | null;
  until_at: number | null;
  reason: string | null;
  pause_count: number | null;
}

/** The most record rows one answer carries, newest first. */
export const ASSET_PAUSE_RECORD_CAP = 500;

/**
 * GET /assets/pauses?chainId= — the standing pauses in force on one network,
 * each with its ground, time and notice hash ("noticeToFollow" while a pause
 * placed without one waits for it), the watcher's windows still open, each
 * with its signal, end and figures, and the newest record rows (pauses,
 * attached notices, lifts and windows) behind them. The record is the chain's own
 * events; the notice text is in the public pause log, and its keccak-256 is
 * the hash shown here.
 */
export async function handleAssetPauses(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const chainId = requestedChainId(url);
  const notServed = chainNotServed(env, chainId);
  if (notServed) return notServed;
  try {
    const res = await env.DB.prepare(
      `SELECT block_number, log_index, tx_hash, block_time, kind, asset, ground, notice, paused_at,
              signal, until_at, reason, pause_count
         FROM asset_pause_events WHERE chain_id = ? ORDER BY block_number, log_index`,
    )
      .bind(chainId)
      .all<StoredRow>();
    const rows: AssetPauseRow[] = (res.results ?? []).map((r) => ({
      blockNumber: r.block_number,
      logIndex: r.log_index,
      txHash: r.tx_hash,
      blockTime: r.block_time,
      kind: r.kind,
      asset: r.asset,
      ground: r.ground,
      notice: r.notice,
      pausedAt: r.paused_at,
      signal: r.signal,
      until: r.until_at,
      reason: r.reason,
      count: r.pause_count,
    }));
    const record = rows
      .slice(-ASSET_PAUSE_RECORD_CAP)
      .reverse()
      .map((r) => ({
        kind: r.kind,
        asset: r.asset,
        ground: r.ground,
        groundName: r.ground === null ? null : (ASSET_PAUSE_GROUNDS[r.ground] ?? null),
        notice: r.notice,
        pausedAt: r.pausedAt,
        signal: r.signal,
        signalName: r.signal === null ? null : (ASSET_PAUSE_SIGNALS[r.signal] ?? null),
        until: r.until,
        reason: r.reason,
        count: r.count,
        at: r.blockTime,
        block: r.blockNumber,
        tx: r.txHash,
      }));
    return jsonResponse({ chainId, ...foldAssetPauses(rows, Math.floor(Date.now() / 1000)), record, recordTruncated: rows.length > ASSET_PAUSE_RECORD_CAP });
  } catch (err) {
    console.error('[assetPauses] read failed', redactedError(err));
    return jsonResponse({ error: 'the pause record could not be read' }, 503);
  }
}
