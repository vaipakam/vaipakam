import { assertGuardedWriteLanded, epochWriteGuard } from './epochFence';
import type { GasPricingCode } from './txFee';

/** A public named reason a step is not running (#4855). Only these codes are
 *  ever written: the row is public, so it carries no infrastructure detail. */
export type StepReason = GasPricingCode;

const passes = {
  'owner alerts': 'protectedAccount',
  roll: 'matcher',
  // The roll pass's held-payment re-commit (#3629, #4858): its own switch,
  // HELD_RECOMMIT_ENABLED, so its own row.
  recommit: 'matcher',
  topUp: 'standingInstructions',
  payments: 'standingInstructions',
  extend: 'autoLifecycle',
  // The basket form of each collateral step (#4537), under its own switch.
  'basket liquidation': 'liquidator',
  'basket default': 'graceDefault',
  'basket interest': 'periodicSettle',
  'basket exit': 'exitRunner',
} as const;

/** An observation of one scan, never a promise about an individual loan.
 * Publication is best effort and must not stop the next scan or send. */
export async function reportScan(
  db: D1Database,
  chainId: number,
  diamond: string,
  step: keyof typeof passes,
  observedAt: number,
  armed: boolean,
  reason: StepReason | null = null,
  /** How often this step is scanned on this chain, in seconds, so a reader can
   *  tell a late report from a slow one. Null reads as the reader's floor. */
  intervalSec: number | null = null,
): Promise<void> {
  const pass = passes[step];
  try {
    const guard = epochWriteGuard(chainId);
    if (guard.binds[1] !== diamond.toLowerCase()) throw new Error('wrong epoch');
    const result = await db
      .prepare(
        `INSERT INTO keeper_step_status (chain_id, pass, step, diamond, observed_at, armed, reason, interval_sec)
       SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE ${guard.where}
       ON CONFLICT(chain_id, pass, step) DO UPDATE SET
         diamond = excluded.diamond, observed_at = excluded.observed_at, armed = excluded.armed,
         reason = excluded.reason, interval_sec = excluded.interval_sec
       WHERE excluded.observed_at >= keeper_step_status.observed_at`,
      )
      .bind(chainId, pass, step, diamond.toLowerCase(), observedAt, armed ? 1 : 0, reason, intervalSec, ...guard.binds)
      .run();
    assertGuardedWriteLanded(result, `${step} scan`);
  } catch {
    console.warn(`[${pass}] chain=${chainId} ${step} status unavailable`);
  }
}
