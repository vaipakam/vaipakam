import { assertGuardedWriteLanded, epochWriteGuard } from './epochFence';

/** Publish only an observed roll scan. The shared database is distinct
 * from the keeper's private decision history. A failed report ages out. */
export async function reportRollScan(db: D1Database, chainId: number, diamond: string, observedAt: number, armed: boolean): Promise<void> {
  try {
    const guard = epochWriteGuard(chainId);
    if (guard.binds[1] !== diamond.toLowerCase()) throw new Error('wrong epoch');
    const result = await db.prepare(
      `INSERT INTO keeper_step_status (chain_id, pass, step, diamond, observed_at, armed)
       SELECT ?, 'matcher', 'roll', ?, ?, ? WHERE ${guard.where}
       ON CONFLICT(chain_id, pass, step) DO UPDATE SET
         diamond = excluded.diamond, observed_at = excluded.observed_at, armed = excluded.armed
       WHERE excluded.observed_at >= keeper_step_status.observed_at`
    ).bind(chainId, diamond.toLowerCase(), observedAt, armed ? 1 : 0, ...guard.binds).run();
    assertGuardedWriteLanded(result, 'roll scan');
  } catch {
    console.warn(`[matcher] chain=${chainId} roll status unavailable`);
  }
}
