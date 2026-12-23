/**
 * How a lane that takes a few rows a tick shares itself among all of them
 * (#4944 r5).
 *
 * A lane selects the rows still owed some work, takes the first few, and tries
 * again next tick whatever is left. Ordered by age or by id alone, a row whose
 * read keeps failing never leaves the front, and enough of those keep every
 * row behind them from ever being tried. So a lane starts each tick after the
 * last row it TRIED, whether or not that row was done, and wraps round:
 *
 *   ORDER BY (key > pointer) DESC, key ASC
 *
 * Nothing about the row itself is recorded: a failed read stays owed, and
 * nothing marks it fresh or absent. The pointer is one `indexer_cursor` row a
 * lane (`kind`), saved after the page, so a failing row costs its turn once a
 * lap.
 *
 * And a lane stops after a few failed rows in one tick
 * ({@link MAX_FAILED_ROWS}). The lanes run one after the other on one budget,
 * so without that a lane of failing rows spends what the next one needs, every
 * tick.
 */
import { redactedError } from '@vaipakam/lib/errorDescription';
import type { Cost } from './subrequestBudget';

/** Failed rows after which a lane leaves the rest of the tick to the others. */
export const MAX_FAILED_ROWS = 3;

/** Saving the pointer: reserved with every row, so a lane that ran always
 *  says how far it got. */
export const ROTATION_SAVE_COST: Cost = { external: 0, d1Queries: 1 };

/** `cost` with the pointer's save after it. */
export const withRotationSave = (cost: Cost): Cost => ({
  external: cost.external + ROTATION_SAVE_COST.external,
  d1Queries: cost.d1Queries + ROTATION_SAVE_COST.d1Queries,
});

/** The pointers, by lane. */
export const OFFER_HEAL_ROTATION_KIND = 'offer_heal_rotation';
export const LOAN_HEAL_ROTATION_KIND = 'loan_heal_rotation';
export const COLLATERAL_LEG_ROTATION_KIND = 'collateral_leg_rotation';
export const LISTING_SWEEP_ROTATION_KIND = 'listing_sweep_rotation';

/** Record the last row a lane tried. A pointer not saved costs the lane its
 *  turn-taking for one tick and no row, so it never fails the pass. */
export async function saveRotation(db: D1Database, chainId: number, kind: string, lastTried: number): Promise<void> {
  try {
    await db
      .prepare(
        `INSERT INTO indexer_cursor (chain_id, kind, last_block, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(chain_id, kind) DO UPDATE SET last_block = excluded.last_block, updated_at = excluded.updated_at`,
      )
      .bind(chainId, kind, lastTried, Math.floor(Date.now() / 1000))
      .run();
  } catch (err) {
    console.warn(`[workRotation] ${kind} pointer not saved on chain ${chainId}`, redactedError(err));
  }
}
