/**
 * #4145 part 2a — the share of Auto-lend money lent, per lending asset.
 *
 * CAPTURE. Once a UTC day per lending asset, the indexer reads the market
 * ledger's `getMarketLedger(lendingAsset)` at a settled block and stores lent
 * from slots and available, with the block, its time and whether the chain
 * called it settled (`auto_lend_share_daily`, migration 0137). The assets are
 * the ones the ledger has reported a lending balance or a slot for
 * (`LendingBalanceSet`, `SlotLedgerSet`). One network per hourly run, the
 * first that still lacks a reading today, so the external reads stay bounded
 * by {@link captureCost}.
 *
 * READ. `GET /lenders/auto-lend-share` returns the readings of the last 30
 * days and the figure the one shared rule (`@vaipakam/lib/autoLendShareAnswer`)
 * makes of them. A missing day stays missing. When the latest reading is
 * older than yesterday the answer is `stale` and states no figure, because
 * the days the capture missed are not known to be quiet.
 *
 * WORDS. Auto-lend money in an asset, all pairs; the share lent. Never a
 * yield, a forecast or a ranking.
 */
import { type Address } from 'viem';
import { MarketLedgerFacetABI } from '@vaipakam/contracts/abis';
import { redactedError } from '@vaipakam/lib/errorDescription';
import { slotRefusalStatus, takeCallerSlot } from '@vaipakam/lib/rateLimit';
import {
  AUTO_LEND_SHARE_MIN_DAYS,
  AUTO_LEND_SHARE_NOTICE,
  AUTO_LEND_SHARE_SCOPE,
  AUTO_LEND_SHARE_WINDOW_DAYS,
  autoLendShareOf,
  type AutoLendShareAnswer,
  type AutoLendShareDay,
} from '@vaipakam/lib/autoLendShareAnswer';
import { createChainClient, type Cost } from './subrequestBudget';
import { getChainConfigs, type Env } from './env';
import { resolveSettledHead } from './settledHead';
import { isMissingSelectorRevert } from './recycleRoutes';
import { chainNotServed, requestedChainId } from './servedChain';

const DAY = 86_400;
/** Most assets one capture reads; the rest are read on the next hourly run. */
export const MAX_ASSETS_PER_CAPTURE = 12;
/** D1 statements the pass may spend per network: the asset list and today's rows. */
export const AUTO_LEND_SHARE_D1_PER_CHAIN = 2;

/** What one capture of `n` assets costs: the chain id, up to three head reads, one read per asset, one write. */
export function captureCost(n: number): Cost {
  return { external: 4 + n, d1Queries: 1 };
}

/** The lending assets the ledger has reported for this network that have no reading on `day`. */
export async function assetsToRead(db: D1Database, chainId: number, day: number): Promise<string[]> {
  const [assetsRes, doneRes] = await db.batch([
    db
      .prepare(
        `SELECT DISTINCT lower(json_extract(args_json, '$.lendingAsset')) AS asset
           FROM activity_events WHERE chain_id = ? AND kind IN ('LendingBalanceSet', 'SlotLedgerSet')`,
      )
      .bind(chainId),
    db.prepare('SELECT lending_asset FROM auto_lend_share_daily WHERE chain_id = ? AND day = ?').bind(chainId, day),
  ]);
  const done = new Set(((doneRes.results ?? []) as { lending_asset: string }[]).map((r) => r.lending_asset));
  return ((assetsRes.results ?? []) as { asset: string | null }[])
    .map((r) => r.asset)
    .filter((a): a is string => typeof a === 'string' && /^0x[0-9a-f]{40}$/.test(a) && !done.has(a))
    .sort();
}

/** One reading per asset at one settled block, written as that block's UTC day. */
export async function captureAutoLendShare(env: Env, chainId: number, assets: readonly string[], now: number): Promise<number> {
  const chain = getChainConfigs(env).find((c) => c.id === chainId);
  if (!chain?.rpc || assets.length === 0) return 0;
  const client = createChainClient(chain.rpc, env.fetchFn, { timeout: 10_000, retryCount: 0 });
  const [observed, head] = await Promise.all([client.getChainId(), resolveSettledHead(client)]);
  if (observed !== chainId) {
    console.warn(`[autoLendShare] RPC for chain ${chainId} reports ${observed}; nothing stored`);
    return 0;
  }
  const readings: { asset: string; lent: bigint; available: bigint }[] = [];
  for (const asset of assets) {
    try {
      const r = (await client.readContract({
        address: chain.diamond as Address,
        abi: MarketLedgerFacetABI,
        functionName: 'getMarketLedger',
        args: [asset as Address],
        blockNumber: head.block,
      })) as readonly [bigint, bigint, bigint, bigint, bigint];
      // The outputs in the ABI's order: setAside, available, lent, lentFromSlots, lentInstant.
      readings.push({ asset, lent: r[3], available: r[1] });
    } catch (err) {
      if (isMissingSelectorRevert(err)) {
        console.warn(`[autoLendShare] chain ${chainId} Diamond routes no getMarketLedger; nothing stored`);
        return 0;
      }
      throw err;
    }
  }
  const blockAt = Number(head.timestamp);
  const day = Math.floor(blockAt / DAY);
  const rows = readings.map((r) => ({
    c: chainId,
    l: r.asset,
    d: day,
    b: Number(head.block),
    t: blockAt,
    s: head.settled ? 1 : 0,
    x: r.lent.toString(),
    a: r.available.toString(),
    at: now,
  }));
  // First reading of the day wins: a later run never moves a day's block.
  await env.DB.prepare(
    `INSERT OR IGNORE INTO auto_lend_share_daily
       (chain_id, lending_asset, day, block_number, block_at, block_settled, lent_from_slots, available, captured_at)
     SELECT json_extract(value, '$.c'), json_extract(value, '$.l'), json_extract(value, '$.d'),
            json_extract(value, '$.b'), json_extract(value, '$.t'), json_extract(value, '$.s'),
            json_extract(value, '$.x'), json_extract(value, '$.a'), json_extract(value, '$.at')
       FROM json_each(?)`,
  )
    .bind(JSON.stringify(rows))
    .run();
  return rows.length;
}

/** The networks in order, starting one further along each hour. */
export function rotatedForHour<T>(items: readonly T[], now: number): T[] {
  if (items.length === 0) return [];
  const start = Math.floor(now / 3600) % items.length;
  return [...items.slice(start), ...items.slice(0, start)];
}

/**
 * The hourly pass: the first network that still lacks a reading today gets
 * one capture of up to {@link MAX_ASSETS_PER_CAPTURE} assets. The order the
 * networks are tried in starts one further along each hour, so a network
 * whose reads keep failing takes its turn and no more: it never holds every
 * later network's readings back. `affordsCapture` is asked before the
 * external reads are sent.
 */
export async function refreshAutoLendShare(
  env: Env,
  chainIds: readonly number[],
  now: number,
  affordsCapture: (cost: Cost) => boolean,
): Promise<void> {
  const day = Math.floor(now / DAY);
  for (const chainId of rotatedForHour(chainIds, now)) {
    try {
      const assets = (await assetsToRead(env.DB, chainId, day)).slice(0, MAX_ASSETS_PER_CAPTURE);
      if (assets.length === 0) continue;
      if (!affordsCapture(captureCost(assets.length))) {
        console.warn(`[autoLendShare] chain ${chainId}: too little allowance left this run; next hour reads it`);
        return;
      }
      const n = await captureAutoLendShare(env, chainId, assets, now);
      console.log(`[autoLendShare] chain ${chainId}: ${n} readings`);
      return;
    } catch (err) {
      console.error(`[autoLendShare] chain ${chainId} failed`, redactedError(err));
      return;
    }
  }
}

// ─── Read ────────────────────────────────────────────────────────────

interface StoredRow {
  day: number;
  block_number: number;
  block_at: number;
  block_settled: number;
  lent_from_slots: string;
  available: string;
}

/** The answer from the stored rows of the window. Pure, so the tests run it through the parser. */
export function autoLendShareAnswerOf(
  scope: { chainId: number; lendingAsset: string },
  rows: readonly StoredRow[],
  now: number,
): AutoLendShareAnswer {
  const today = Math.floor(now / DAY);
  const days: AutoLendShareDay[] = rows
    .filter((r) => r.day > today - AUTO_LEND_SHARE_WINDOW_DAYS && r.day <= today)
    .sort((a, b) => a.day - b.day)
    .map((r) => ({
      day: r.day,
      blockNumber: r.block_number,
      blockAt: r.block_at,
      blockSettled: r.block_settled === 1,
      lentFromSlots: r.lent_from_slots,
      available: r.available,
    }));
  const rule = autoLendShareOf(days);
  const latest = days.length ? days[days.length - 1]!.day : null;
  const state =
    days.length === 0
      ? 'not-computed'
      : latest! < today - 1
        ? 'stale'
        : rule.daysCounted >= AUTO_LEND_SHARE_MIN_DAYS
          ? 'shown'
          : 'withheld';
  return {
    ...scope,
    notice: AUTO_LEND_SHARE_NOTICE,
    scope: AUTO_LEND_SHARE_SCOPE,
    windowDays: AUTO_LEND_SHARE_WINDOW_DAYS,
    minDays: AUTO_LEND_SHARE_MIN_DAYS,
    state,
    reason: state === 'withheld' ? 'not-enough-activity' : null,
    daysCounted: rule.daysCounted,
    daysWithoutMoney: rule.daysWithoutMoney,
    shareBps: state === 'shown' ? rule.shareBps : null,
    days,
  };
}

function json(body: unknown, status = 200, cache = 'public, max-age=600'): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Cache-Control': cache },
  });
}

const ASSET_RE = /^0x[0-9a-fA-F]{40}$/;

/** GET /lenders/auto-lend-share — one lending asset's readings and figure. */
export async function handleAutoLendShare(req: Request, env: Env): Promise<Response> {
  // One limiter for the lender figures: the same caller reads both at once.
  const refusal = slotRefusalStatus(await takeCallerSlot(req, env.LENDER_WAIT_RATELIMIT));
  if (refusal) return json({ error: refusal.error }, refusal.status, 'no-store');
  const url = new URL(req.url);
  const lending = url.searchParams.get('lendingAsset');
  if (!lending || !ASSET_RE.test(lending)) return json({ error: 'bad-lending-asset' }, 400);
  const chainId = requestedChainId(url);
  const notServed = chainNotServed(env, chainId);
  if (notServed) return notServed;
  const scope = { chainId, lendingAsset: lending.toLowerCase() };
  const now = Math.floor(Date.now() / 1000);
  try {
    const res = await env.DB.prepare(
      `SELECT day, block_number, block_at, block_settled, lent_from_slots, available
         FROM auto_lend_share_daily
        WHERE chain_id = ? AND lending_asset = ? AND day > ?
        ORDER BY day`,
    )
      .bind(chainId, scope.lendingAsset, Math.floor(now / DAY) - AUTO_LEND_SHARE_WINDOW_DAYS)
      .all<StoredRow>();
    return json(autoLendShareAnswerOf(scope, res.results ?? [], now));
  } catch (err) {
    console.error('[autoLendShare] read failed', redactedError(err));
    return json({ error: 'auto-lend-share-failed' }, 500, 'no-store');
  }
}
