/**
 * dailyOracleSnapshot.ts — captures the on-chain
 * `OracleFacet.captureDailyPriceSnapshot` once per UTC day per
 * tracked chain. AnalyticalGettersDesign §3.4 D9–D10.
 *
 * Why this lives here, not as a one-shot deploy: the ring-buffer's
 * `s.assetPriceSnapshots[asset][dayIndex]` writes are
 * permissionless on the contract side; the Worker is the
 * scheduling glue. Without a daily caller every UTC midnight the
 * frontend's historical-TVL chart shows holes — which defeats the
 * whole Bucket-C → Bucket-A move §3.4 promised.
 *
 * The on-chain function silently skips already-captured assets per
 * day, so over-firing is harmless. Under-firing leaves a gap
 * that ANY subsequent caller can fill before the day rolls — the
 * keeper isn't a single-point-of-failure, it's the predictable-
 * cadence default.
 */
import { queuedWallet, reportSendError } from './submissionQueue';
import { ownReceipt } from './ownReceipt';
import {
  createWalletClient,
  isAddress,
  zeroAddress,
  type Address,
} from 'viem';

import type { Env, ChainConfig } from './env';
import type { PassTick } from './passSchedule';
import { getChainConfigs } from './env';
import { resolveKeeperAccount } from './keeper';
import { assertGuardedWriteLanded, epochWriteGuard } from './epochFence';
import { redactedError } from '@vaipakam/lib/errorDescription';
import { readClient, sendTransport } from './providers';

const CAPTURE_ABI = [
  {
    type: 'function',
    name: 'captureDailyPriceSnapshot',
    stateMutability: 'nonpayable',
    inputs: [{ name: 'assets', type: 'address[]' }],
    outputs: [],
  },
] as const;

/**
 * Pull the unique set of `lending_asset` ∪ `collateral_asset`
 * addresses for a given chain from the watcher's D1 indexer.
 *
 * ONE shape rule, applied here at the boundary (2026-10-16): only a
 * well-formed, non-zero address is a snapshot asset. The indexer writes a
 * `'0x'` placeholder into the asset columns of a stub row until its metadata
 * is read, and an NFT loan carries the zero address; a single such value in
 * the batch made viem refuse to encode `captureDailyPriceSnapshot`, which
 * skipped the WHOLE chain's snapshot (Base Sepolia, every tick of the
 * 2026-10-16 window). Excluding known bad literals in SQL was the per-value
 * patch that let `'0x'` through; validating the shape covers every malformed
 * value, including ones nobody has written yet. Dropped values are counted in
 * the log, never silent.
 */
async function fetchTrackedAssets(env: Env, chainId: number): Promise<Address[]> {
  const rows = await env.DB.prepare(
    `SELECT DISTINCT asset FROM (
       SELECT lending_asset    AS asset FROM loans  WHERE chain_id = ?1
       UNION
       SELECT collateral_asset AS asset FROM loans  WHERE chain_id = ?1
       UNION
       SELECT lending_asset    AS asset FROM offers WHERE chain_id = ?1
       UNION
       SELECT collateral_asset AS asset FROM offers WHERE chain_id = ?1
       UNION
       -- A basket's collateral is in its legs (#4537), not in the row's column.
       SELECT asset FROM collateral_legs WHERE chain_id = ?1
     )
     WHERE asset IS NOT NULL`,
  )
    .bind(chainId)
    .all<{ asset: string }>();
  return snapshotAssets((rows.results ?? []).map((r) => r.asset), chainId);
}

/** Keep only well-formed, non-zero addresses, deduplicated case-insensitively.
 *  `pass` names the pass in the count line (the price checkpoint pass applies
 *  the same rule to its own asset list, #3384). */
export function snapshotAssets(values: readonly string[], chainId: number, pass: string = 'dailyOracle'): Address[] {
  const kept = new Set<Address>();
  let dropped = 0;
  for (const v of values) {
    const a = typeof v === 'string' ? v.trim().toLowerCase() : '';
    if (isAddress(a, { strict: false }) && a !== zeroAddress) kept.add(a as Address);
    else dropped += 1;
  }
  if (dropped > 0) {
    console.log(`[${pass}] chain=${chainId} skipped ${dropped} non-address asset value(s) (stub placeholders or NFT loans)`);
  }
  return [...kept];
}

/**
 * Read the last day index this chain successfully captured. We
 * track this in a tiny key-value table to avoid hammering the
 * chain with submit attempts every cron tick. The on-chain side
 * would silently skip, but this saves an RPC + signing roundtrip.
 */
async function getLastCaptureDay(env: Env, chainId: number): Promise<number | null> {
  const row = await env.DB.prepare(
    `SELECT day_index FROM oracle_snapshot_state WHERE chain_id = ?1`,
  )
    .bind(chainId)
    .first<{ day_index: number }>();
  return row?.day_index ?? null;
}

async function setLastCaptureDay(env: Env, chainId: number, dayIndex: number): Promise<void> {
  const guard = epochWriteGuard(chainId); // epochFence.ts: atomic with the write
  const result = await env.DB.prepare(
    `INSERT INTO oracle_snapshot_state (chain_id, day_index, updated_at)
       SELECT ?, ?, ? WHERE ${guard.where}
       ON CONFLICT(chain_id) DO UPDATE SET day_index = excluded.day_index, updated_at = excluded.updated_at`,
  )
    .bind(chainId, dayIndex, Date.now(), ...guard.binds)
    .run();
  assertGuardedWriteLanded(result, `oracle_snapshot_state for chain ${chainId}`);
}

/** How long before the UTC day ends a capture stops being broadcast
 *  (#2572 r7). The Diamond files a capture under the day of the block that
 *  includes it, so a send broadcast just before midnight and mined after it
 *  fills the NEXT day's slot. This leaves inclusion an hour, far more than a
 *  congested testnet takes. */
export const CAPTURE_INCLUSION_RESERVE_MS = 60 * 60_000;

/** The deadline a capture's send carries (#2572 r4): the end of the UTC day
 *  it captures, less {@link CAPTURE_INCLUSION_RESERVE_MS}, NOT the run's own
 *  deadline. A capture holds nothing that goes stale within its day (the
 *  Diamond reads the prices when the transaction executes), and no later run
 *  can retry it: the pass acts only in the first minutes of the day, so a send
 *  refused at its last run's deadline would leave that day's slot empty for
 *  good. A run held this long only holds back this pass's own later runs in
 *  the window, which would attempt the same capture. Pure. */
export function captureDeadlineMs(todayIndex: number): number {
  return (todayIndex + 1) * 86_400_000 - CAPTURE_INCLUSION_RESERVE_MS;
}

/** The UTC day a mined capture was filed under: its block's day, the same
 *  rule the Diamond applies. Pure. */
export function capturedDayIndex(blockTimestampSec: bigint): number {
  return Number(blockTimestampSec / 86_400n);
}

async function captureForChain(env: Env, chain: ChainConfig): Promise<void> {
  const todayIndex = Math.floor(Date.now() / 1000 / 86400);
  const lastCapturedDay = await getLastCaptureDay(env, chain.id);
  if (lastCapturedDay === todayIndex) return;

  if (!env.KEEPER_PRIVATE_KEY) {
    // Without a keeper key the worker can't sign — skip silently.
    // A community caller can still fire `captureDailyPriceSnapshot`
    // permissionlessly via Etherscan if they want the day captured.
    return;
  }

  const assets = await fetchTrackedAssets(env, chain.id);
  if (assets.length === 0) return;

  // Through the shared resolver, not a local copy (#1540 r6). This was the
  // THIRD implementation of "normalise and check the key", and the only one
  // that built the account OUTSIDE a try — so a right-length hex value that
  // is not a valid scalar threw here, and `index.ts` logged the error.
  // Viem's message for that case contains the rejected scalar as a decimal
  // integer, from which the key is recoverable: a key-disclosure path into
  // the ops log, directly under a guarantee the operator docs had just made
  // that key material never appears there.
  const resolved = resolveKeeperAccount(env.KEEPER_PRIVATE_KEY);
  if ('problem' in resolved) {
    console.error(`[dailyOracle] KEEPER_PRIVATE_KEY ${resolved.problem}`);
    return;
  }
  const { account } = resolved;
  // Queued with the other passes' sends (#2486): same key, same chain.
  const wallet = queuedWallet(
    createWalletClient({ account, transport: sendTransport(chain.providers) }),
    chain.id,
    captureDeadlineMs(todayIndex),
  );
  const publicClient = readClient(chain.providers);

  try {
    // Nothing is read before this send, so it is the whole attempt (#4921): its
    // own estimate, nonce and fees are on one provider.
    const hash = await wallet.writeContract({
      address: chain.diamond as `0x${string}`,
      abi: CAPTURE_ABI,
      functionName: 'captureDailyPriceSnapshot',
      args: [assets],
      account,
      chain: undefined,
    });
    // Wait for inclusion before recording — a stuck or reorg'd tx
    // shouldn't bump the day-state and skip a future retry.
    const receipt = await ownReceipt(publicClient, { hash, timeout: 30_000 });
    if (receipt.status !== 'success') {
      console.error(`[dailyOracle] chain=${chain.name} day=${todayIndex} tx=${hash} REVERTED; nothing captured, not recorded`);
      return;
    }
    // Record the day the chain filed the capture under, read from the block
    // that included it (#2572 r7), never the day this run meant to capture.
    const block = await publicClient.getBlock({ blockNumber: receipt.blockNumber });
    const filedDay = capturedDayIndex(block.timestamp);
    await setLastCaptureDay(env, chain.id, filedDay);
    if (filedDay !== todayIndex) {
      console.error(
        `[dailyOracle] chain=${chain.name} capture meant for day=${todayIndex} was mined on day=${filedDay} tx=${hash}; day ${todayIndex}'s slot is still empty`,
      );
      return;
    }
    console.log(
      `[dailyOracle] chain=${chain.name} day=${todayIndex} assets=${assets.length} tx=${hash}`,
    );
  } catch (err) {
    reportSendError(`[dailyOracle] chain=${chain.name}`, err, `err=${redactedError(err, { stack: false }).slice(0, 250)}`);
  }
}

/**
 * Top-level entry — invoked from `index.ts:scheduled`. Runs the
 * capture for every tracked chain in parallel; failures are
 * isolated per-chain so one chain's stuck RPC doesn't wedge the
 * rest of the worker tick.
 */
// The tick's run deadline is deliberately not used: see `captureDeadlineMs`.
export async function runDailyOracleSnapshot(env: Env, _tick: PassTick): Promise<void> {
  // Tight pre-check: only fire inside the daily-cadence window.
  // The Worker cron runs every minute; we attempt at most ~10
  // ticks per day per chain (00:00–00:09 UTC). After 00:10 we
  // fall through and any community caller can still fire on-chain
  // permissionlessly. The D1-backed `lastCapturedDay` guard means
  // even within the 10-minute window we only submit once.
  const minutesIntoDay = Math.floor((Date.now() / 1000) % 86400 / 60);
  if (minutesIntoDay >= 10) return;

  const chains = getChainConfigs(env);
  await Promise.all(chains.map((chain) => captureForChain(env, chain)));
}
