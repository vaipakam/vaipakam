/**
 * apps/keeper — the liquidator's third phase (#4142): binds the internal
 * match availability record (`matchAvailability.ts`) to the keeper's
 * environment. Fail-open: nothing here can reach the liquidation path, which
 * has finished for every network before this runs.
 */

import { createPublicClient, http, type Address } from 'viem';
import { redactedError } from '@vaipakam/lib/errorDescription';
import type { ChainConfig, Env } from './env';
import { d1EventLedger } from './eventLedger';
import type { HfReading } from './hfBandNotifications';
import { HF_LIQUIDATION_THRESHOLD } from './hfLine';
import { resolveKeeperAccount } from './keeper';
import { observeMatchAvailability, weeklyMatchAvailabilityReport } from './matchAvailability';
import { sendOpsNoticeDigest } from './opsAlert';

export async function runMatchAvailability(
  env: Env,
  chain: ChainConfig,
  readings: readonly HfReading[],
  block: bigint,
  deadlineMs: number,
): Promise<void> {
  try {
    const resolved = resolveKeeperAccount(env.KEEPER_PRIVATE_KEY ?? '');
    // The liquidator ran, so its gate accepted the key; this cannot be taken.
    if (!('account' in resolved)) return;
    const liquidatable = readings
      .filter((r) => r.hf < HF_LIQUIDATION_THRESHOLD)
      .sort((a, b) => (a.hf < b.hf ? -1 : a.hf > b.hf ? 1 : 0))
      .map((r) => r.id);
    const deps = {
      keeperDb: env.KEEPER_DB,
      ledger: d1EventLedger(env.DB),
      client: createPublicClient({ transport: http(chain.rpc) }),
      chainId: chain.id,
      chainName: chain.name,
      diamond: chain.diamond as Address,
      keeper: resolved.account.address,
      block,
      nowSec: Math.floor(Date.now() / 1000),
      deadlineMs,
    };
    const look = await observeMatchAvailability(deps, liquidatable);
    console.log(
      `[keeper] match-availability chain=${chain.name} switch=${look.switchOn === null ? 'unread' : look.switchOn ? 'on' : 'off'} inWindow=${look.inWindow} opened=${look.opened} ended=${look.ended} previews=match:${look.previews.match}/none:${look.previews.noMatch}/unread:${look.previews.unread} skipped=new:${look.skipped.new}/open:${look.skipped.open} routes=${look.routesResolved}`,
    );
    const weekly = await weeklyMatchAvailabilityReport(deps, look.switchOn, async (header, lines, footer) => {
      // Delivered or journaled (no ops chat configured) both count as done;
      // a failed post or the epoch fence's refusal is tried on a later run.
      const outcome = await sendOpsNoticeDigest(env, header, lines, footer, chain.id);
      return outcome === 'sent' || outcome === 'unconfigured';
    });
    if (weekly !== 'not-due') console.log(`[keeper] match-availability chain=${chain.name} weekly report ${weekly}`);
  } catch (err) {
    console.error(
      `[keeper] match-availability chain=${chain.name} failed (fail-open): ${redactedError(err, { stack: false }).slice(0, 200)}`,
    );
  }
}
