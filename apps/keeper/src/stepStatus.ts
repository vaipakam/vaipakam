import { assertGuardedWriteLanded, epochWriteGuard } from './epochFence';

const passes = {
  'owner alerts': 'protectedAccount',
  roll: 'matcher',
  topUp: 'standingInstructions',
  payments: 'standingInstructions',
  extend: 'autoLifecycle',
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
): Promise<void> {
  const pass = passes[step];
  try {
    const guard = epochWriteGuard(chainId);
    if (guard.binds[1] !== diamond.toLowerCase()) throw new Error('wrong epoch');
    const result = await db
      .prepare(
        `INSERT INTO keeper_step_status (chain_id, pass, step, diamond, observed_at, armed)
       SELECT ?, ?, ?, ?, ?, ? WHERE ${guard.where}
       ON CONFLICT(chain_id, pass, step) DO UPDATE SET
         diamond = excluded.diamond, observed_at = excluded.observed_at, armed = excluded.armed
       WHERE excluded.observed_at >= keeper_step_status.observed_at`,
      )
      .bind(chainId, pass, step, diamond.toLowerCase(), observedAt, armed ? 1 : 0, ...guard.binds)
      .run();
    assertGuardedWriteLanded(result, `${step} scan`);
  } catch {
    console.warn(`[${pass}] chain=${chainId} ${step} status unavailable`);
  }
}
