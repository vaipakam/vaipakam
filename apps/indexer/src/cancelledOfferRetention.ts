/**
 * Cancelled-offer retention prune.
 *
 * Drops `offers` rows where `status = 'cancelled'` and the
 * `cancelled_at` stamp is older than the operator-chosen window
 * (default 30 days, override via `CANCELLED_OFFER_RETENTION_DAYS`).
 *
 * Why retention rather than indefinite keep: cancelled rows are
 * how the Dashboard's "Cancelled" filter renders without a per-row
 * RPC round-trip (cancelled offers have their on-chain storage slot
 * deleted, so a fresh `getOffer(id)` can't disambiguate
 * "cancelled" from "never existed"). They accumulate over time and
 * have zero value once a user is past the window where they'd
 * still be looking up "what cancellation am I investigating?".
 *
 * Index hygiene: the migration ships
 * `idx_offers_cancelled_at` as a partial index covering only
 * cancelled rows, so this DELETE doesn't scan the active /
 * accepted population. Cheap enough to ride alongside the diag
 * prune in the existing 5-min cron tick.
 *
 * Failure mode: same as the diag prune — wrap in `.catch()` at
 * the scheduled() call site so a transient D1 hiccup doesn't
 * wedge the rest of the tick.
 */

import type { Env } from './env';
import { DAY, WAIT_WINDOWS } from './lenderWait';

const DEFAULT_RETENTION_DAYS = 30;
const MIN_RETENTION_DAYS = 1;

/** The configured retention in days, as the prune reads it. */
export function cancelledRetentionDays(env: Pick<Env, 'CANCELLED_OFFER_RETENTION_DAYS'>): number {
  const rawDays = env.CANCELLED_OFFER_RETENTION_DAYS ?? String(DEFAULT_RETENTION_DAYS);
  const parsed = Number(rawDays);
  return isFinite(parsed) ? Math.max(MIN_RETENTION_DAYS, Math.floor(parsed)) : DEFAULT_RETENTION_DAYS;
}

/**
 * #4145 — a cancelled offer POSTED within the lender waiting-time figure's
 * longest window (plus a day) is kept whatever the retention: the figure
 * counts it as posted and cancelled, and dropping it would make the figure
 * read faster than what happened. Older ones go as before.
 */
export const KEEP_POSTED_WITHIN_DAYS = Math.max(...WAIT_WINDOWS) + 1;

/**
 * Removes the cancelled offers past both windows above.
 *
 * #3744 — an offer that still keeps an amount for its token's holder stays,
 * however old: the holder can collect it at any time, and the kept-amounts
 * list takes the asset's kind, which the collection needs, from this row.
 * Once the amount is collected the row goes as any other.
 */
export async function pruneOldCancelledOffers(env: Env, now = Math.floor(Date.now() / 1000)): Promise<void> {
  const cutoff = now - cancelledRetentionDays(env) * DAY;
  const postedCutoff = now - KEEP_POSTED_WITHIN_DAYS * DAY;
  await env.DB
    .prepare(
      `DELETE FROM offers
       WHERE status = 'cancelled'
         AND cancelled_at IS NOT NULL
         AND cancelled_at < ?
         AND created_at < ?
         AND NOT EXISTS (
           SELECT 1 FROM offer_refund_holds h
            WHERE h.chain_id = offers.chain_id AND h.offer_id = offers.offer_id
              AND h.collected_block IS NULL)`,
    )
    .bind(cutoff, postedCutoff)
    .run();
}

/**
 * #757 Phase A — prune the inbound-webhook delivery dedupe table. The rows only
 * bound DUPLICATE work (an exact-seen short-circuit); correctness never depends
 * on them, so a short window well past any provider retry horizon is enough.
 * Without this dedicated prune the table would grow unbounded.
 */
const WEBHOOK_DELIVERY_RETENTION_HOURS = 6;

export async function pruneOldWebhookDeliveries(env: Env): Promise<void> {
  const cutoff =
    Math.floor(Date.now() / 1000) - WEBHOOK_DELIVERY_RETENTION_HOURS * 3600;
  await env.DB
    .prepare(`DELETE FROM webhook_deliveries WHERE seen_at < ?`)
    .bind(cutoff)
    .run();
}
