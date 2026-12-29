/**
 * apps/keeper: how long a failing forced sale may be held for a silent venue
 * (#4960, `failedSale.ts` asks it).
 *
 * Anyone may call the sale, so a hold that never ends protects nobody and
 * keeps the lender waiting. Every hold therefore ends:
 *
 *  - some venue answered and another did not: after 6 hours for an overdue,
 *    healthy loan and 1 hour for one under its liquidation line. Both are
 *    operator settings with a ceiling in code (24 and 6 hours);
 *  - no venue answered: after those ceilings.
 *
 * Only time in which this keeper could read the network counts, so an outage
 * of our own node does not run the clock. The liquidator reads every network
 * every minute; each of its runs that did adds the seconds since the last one
 * ({@link observeSaleHolds}), unless that was too long ago to call the time
 * between them read. A hold whose loan is no longer due is dropped there and
 * by the default pass, which also covers a sale that worked: it closes the
 * loan, or brings it back above its line.
 *
 * Which limit applies is the present run's: the time held is one count,
 * whatever the venues said during it.
 *
 * A database that cannot be read ends no hold.
 */
import { redactedError } from '@vaipakam/lib/errorDescription';
import type { Env, KeeperD1 } from './env';
import { resolveHeldVenueAlerts } from './loanSkips';

/** An overdue loan above its liquidation line, or one under it. */
export type SaleHoldKind = 'default' | 'liquidation';

const HOUR = 3_600;
const MIN_LIMIT_SEC = 10 * 60;
/** The longest a hold may last, and what it lasts while no venue answers. */
export const SALE_HOLD_CEILING_SEC: Record<SaleHoldKind, number> = { default: 24 * HOUR, liquidation: 6 * HOUR };
/** The hold while some venue answered, unless a setting says otherwise. */
export const SALE_HOLD_DEFAULT_SEC: Record<SaleHoldKind, number> = { default: 6 * HOUR, liquidation: HOUR };
/** Two reads of a network further apart than this leave the time between
 *  them uncounted. */
export const READ_GAP_MAX_SEC = 300;

/** The limit for one kind of sale. A setting that is not a whole number of
 *  minutes from 10 up is not one, and the default holds; one above the
 *  ceiling is the ceiling. */
export function saleHoldLimitSec(
  env: Pick<Env, 'SALE_HOLD_OVERDUE_MINUTES' | 'SALE_HOLD_LIQUIDATION_MINUTES'>,
  kind: SaleHoldKind,
  someAnswered: boolean,
): number {
  const ceiling = SALE_HOLD_CEILING_SEC[kind];
  if (!someAnswered) return ceiling;
  const raw = (kind === 'default' ? env.SALE_HOLD_OVERDUE_MINUTES : env.SALE_HOLD_LIQUIDATION_MINUTES)?.trim() ?? '';
  const sec = /^\d{1,6}$/.test(raw) ? Number(raw) * 60 : 0;
  return sec < MIN_LIMIT_SEC ? SALE_HOLD_DEFAULT_SEC[kind] : Math.min(sec, ceiling);
}

/** Where a hold stands: the seconds counted and the limit that applies now. */
export interface HoldStanding {
  heldSec: number;
  limitSec: number;
}

/** One pass's view of the holds on one Diamond. */
export interface SaleHolds {
  /** Open the hold if it is new; how it stands, or null when unknown. */
  stand(loanId: bigint, kind: SaleHoldKind, someAnswered: boolean): Promise<HoldStanding | null>;
  /** Every venue answered: the hold is over. */
  clear(loanId: bigint, kind: SaleHoldKind): Promise<void>;
  /** Drop the holds on these loans, seen not due for `kind`. */
  notDue(kind: SaleHoldKind, loanIds: readonly bigint[]): Promise<void>;
}

/** For a caller whose steps never record a failed sale: no hold is kept, and
 *  none ends. */
export const ENDLESS_HOLDS: SaleHolds = { stand: async () => null, clear: async () => {}, notDue: async () => {} };

const nowSec = () => Math.floor(Date.now() / 1000);
const failed = (what: string, err: unknown) =>
  console.error(`[keeper] sale-hold ${what} failed: ${redactedError(err, { stack: false }).slice(0, 200)}`);

/** The holds in the keeper's private database. Nothing here throws. */
export function saleHolds(env: Env, chainId: number, diamond: string, now: () => number = nowSec): SaleHolds {
  const db = env.KEEPER_DB;
  const at = diamond.toLowerCase();
  return {
    async stand(loanId, kind, someAnswered) {
      try {
        await db
          .prepare(
            `INSERT OR IGNORE INTO keeper_sale_hold (chain_id, diamond, loan_id, kind, held_sec, read_at)
               VALUES (?1, ?2, ?3, ?4, 0, ?5)`,
          )
          .bind(chainId, at, Number(loanId), kind, now())
          .run();
        const row = await db
          .prepare(`SELECT held_sec FROM keeper_sale_hold WHERE chain_id = ?1 AND diamond = ?2 AND loan_id = ?3 AND kind = ?4`)
          .bind(chainId, at, Number(loanId), kind)
          .first<{ held_sec: number }>();
        return row === null ? null : { heldSec: row.held_sec, limitSec: saleHoldLimitSec(env, kind, someAnswered) };
      } catch (err) {
        failed(`read chain=${chainId} loan=${loanId}`, err);
        return null;
      }
    },
    async clear(loanId, kind) {
      await drop(env, chainId, at, [{ loanId, kind }]);
    },
    async notDue(kind, loanIds) {
      await drop(env, chainId, at, loanIds.map((loanId) => ({ loanId, kind })));
    },
  };
}

/** The held rows of one Diamond. */
async function rowsOf(db: KeeperD1, chainId: number, diamond: string): Promise<{ loan_id: number; kind: SaleHoldKind }[]> {
  const r = await db
    .prepare('SELECT loan_id, kind FROM keeper_sale_hold WHERE chain_id = ?1 AND diamond = ?2')
    .bind(chainId, diamond)
    .all<{ loan_id: number; kind: SaleHoldKind }>();
  return r.results ?? [];
}

/** Remove the named holds that stand. When none is left on the network, its
 *  venue alerts are forgotten too, so the next silence is told at once. */
async function drop(
  env: Env,
  chainId: number,
  diamond: string,
  over: readonly { loanId: bigint; kind: SaleHoldKind }[],
): Promise<void> {
  if (over.length === 0) return;
  try {
    const rows = await rowsOf(env.KEEPER_DB, chainId, diamond);
    const gone = rows.filter((r) => over.some((o) => o.kind === r.kind && Number(o.loanId) === r.loan_id));
    for (const g of gone) {
      // eslint-disable-next-line no-await-in-loop
      await env.KEEPER_DB
        .prepare('DELETE FROM keeper_sale_hold WHERE chain_id = ?1 AND diamond = ?2 AND loan_id = ?3 AND kind = ?4')
        .bind(chainId, diamond, g.loan_id, g.kind)
        .run();
    }
    if (gone.length > 0 && gone.length === rows.length) await resolveHeldVenueAlerts(env, chainId);
  } catch (err) {
    failed(`clear chain=${chainId}`, err);
  }
}

/** What one liquidator run read of a network. */
export interface NetworkSeen {
  /** Every active loan, or null when the list was not read whole. */
  active: ReadonlySet<bigint> | null;
  /** The loans whose health factor was read at or above the line. */
  healthy: readonly bigint[];
}

/** After a liquidator run that read the network at `at` (unix s): count the
 *  time since the last one, then drop what is no longer due. Never throws. */
export async function observeSaleHolds(env: Env, chainId: number, diamond: string, at: number, seen: NetworkSeen): Promise<void> {
  const key = diamond.toLowerCase();
  try {
    await env.KEEPER_DB
      .prepare(
        `UPDATE keeper_sale_hold
            SET held_sec = held_sec + CASE WHEN ?3 - read_at BETWEEN 0 AND ?4 THEN ?3 - read_at ELSE 0 END,
                read_at = MAX(read_at, ?3)
          WHERE chain_id = ?1 AND diamond = ?2`,
      )
      .bind(chainId, key, at, READ_GAP_MAX_SEC)
      .run();
    const rows = await rowsOf(env.KEEPER_DB, chainId, key);
    if (rows.length === 0) return;
    const healthy = new Set(seen.healthy);
    const over = rows
      .map((r) => ({ loanId: BigInt(r.loan_id), kind: r.kind }))
      .filter((r) => (seen.active !== null && !seen.active.has(r.loanId)) || (r.kind === 'liquidation' && healthy.has(r.loanId)));
    await drop(env, chainId, key, over);
  } catch (err) {
    failed(`count chain=${chainId}`, err);
  }
}
