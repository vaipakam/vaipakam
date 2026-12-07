/**
 * apps/keeper — one keeper runner at a time (#2503).
 *
 * The keeper can run on a Cloudflare Worker or on an always-on machine
 * (`host/`), and every copy signs with the same key. Two copies running at
 * once would race each other's sends (the per-network send ordering, #2486,
 * holds only within one process) and each other's per-tick state. So every
 * tick first claims a lease row in the keeper's PRIVATE database
 * (`apps/keeper/migrations/0009_keeper_runner_lease.sql`) and declines, by
 * name, while another runner holds it.
 *
 * #1722 — the row lived in the shared database until then, where the indexer
 * and the agent can write any table: either could hold the lease with an
 * expiry years out and stop every keeper pass, liquidations included. Only
 * the keeper binds `KEEPER_DB`, and a lease running past
 * {@link LEASE_MAX_TERM_MS} is not honoured even there.
 *
 * The rules, all in one statement so two claimants cannot both win:
 *
 *   - a claim succeeds when there is no row, when the claimant already holds
 *     it (a renewal), when it has expired, or when its expiry lies further out
 *     than the longest term a keeper ever writes ({@link LEASE_MAX_TERM_MS}).
 *     No claim this code makes produces such a row, so one can only come from
 *     a writer that is not a keeper runner, or from a database clock that
 *     jumped backwards; either way, honouring it would idle the keeper for
 *     however long the row says;
 *   - a successful claim moves the expiry to `now + LEASE_TTL_MS`, and keeps
 *     `acquired_at` only while the same holder renews an UNEXPIRED lease. A
 *     new holder, or the same holder claiming a lapsed lease, starts a new
 *     acquisition, which is what fences off a pass begun under the old one;
 *   - "now" is the DATABASE's clock, read inside the statement, never the
 *     claimant's. The Worker and a machine keep independent clocks, so a
 *     runner whose clock ran ahead would otherwise see a live lease as
 *     expired and take it, and one whose clock ran behind would hold it past
 *     its TTL;
 *   - nothing else touches the row, so a runner that stops renewing (its
 *     machine died, its schedule was removed) hands over by itself once its
 *     lease runs out, and a live runner renews every minute.
 *
 * Identity is `KEEPER_RUNNER_ID`. The Worker's comes from `wrangler.jsonc`;
 * on a machine it defaults to `host:<host name>` (`host/hostEnv.ts`) unless
 * the env file sets one. Here, a tick with no identity declines rather than
 * guessing one, because two runners that guessed the same name would each
 * think they held the lease.
 *
 * Every failure declines. A tick that cannot confirm it is the only runner
 * (the table is missing, the database is unreachable) does not run, which is
 * the safe direction for a process that signs.
 *
 * The fence (#4320). A claim alone could not stop a runner whose single
 * pass outlives the TTL: a standby host takes the lapsed lease and both send.
 * So a held claim returns the lease's `acquired_at` as a fence token, and
 * every signature first calls {@link renewHeldLease} with it (armed in
 * `signingGuard.ts` by the tick). That renewal succeeds only while the row
 * still names this holder, under this same acquisition, and has not expired
 * by the database's clock. A pass whose lease lapsed, even with no successor
 * yet, signs nothing more: its next tick must claim again, which starts a new
 * acquisition and a new pass. A refused renewal never extends the lease, so a
 * stalled runner cannot keep a standby out.
 */

import { redactedError } from '@vaipakam/lib/errorDescription';

/** How long a claim lasts without renewal. Ticks renew every minute. */
export const LEASE_TTL_MS = 10 * 60_000;

/**
 * The furthest out a lease's expiry may lie and still be honoured (#1722).
 * Equal to the TTL: every claim sets the expiry to exactly `now + TTL`, so a
 * live row written by a runner of this code is never further out than this.
 * A future build that lengthens the TTL must lengthen this with it, or a
 * runner on this build would read the newer runner's lease as one to take.
 */
export const LEASE_MAX_TERM_MS = LEASE_TTL_MS;

/**
 * How much of the lease must remain for a signed send to be broadcast
 * (#4320, design ruling 2026-12-07). Every signature renews the lease to a
 * full {@link LEASE_TTL_MS} first, so this discards a send whose renewal was
 * issued more than `TTL - margin` (five minutes) before its broadcast, and
 * any broadcast leaves at least five minutes before a standby could take
 * over. See {@link createPassLeaseFence} for how it is measured.
 */
export const LEASE_BROADCAST_MARGIN_MS = 5 * 60_000;

/** The single lease row's key. */
export const LEASE_NAME = 'keeper';

export type LeaseClaim =
  | {
      held: true;
      acquired: boolean;
      /** The lease's `acquired_at` (database milliseconds): the fence token
       *  every send of this pass presents to {@link renewHeldLease}. */
      acquiredAt: number;
    }
  | { held: false; reason: string };

/**
 * Claim or renew the lease for `holder`. Never throws: a failure is a
 * decline with its cause, so a broken database cannot start a tick.
 */
export async function claimRunnerLease(
  db: D1Database,
  holder: string | undefined,
  ttlMs: number = LEASE_TTL_MS,
  maxTermMs: number = LEASE_MAX_TERM_MS,
  /** The lease's name: `keeper` for the keeper, `safety-relayer` for the
   *  fee relayer (#4201), which runs as its own unit with its own key. */
  lease: string = LEASE_NAME,
): Promise<LeaseClaim> {
  if (holder === undefined || holder.trim() === '') {
    return {
      held: false,
      reason: 'KEEPER_RUNNER_ID is not set, so this runner cannot claim the one-runner lease',
    };
  }
  try {
    // `now` is the database's clock in milliseconds, fixed for the whole
    // statement (julianday works on every SQLite D1 runs). SET assignments
    // read the OLD row, so `acquired_at` compares against the previous
    // holder. The upsert WHERE makes it a no-op (no RETURNING row) while
    // someone else holds an unexpired lease whose expiry is within the
    // maximum term; `WHERE true` is the SELECT's own clause, which SQLite
    // requires before ON CONFLICT.
    const row = await db
      .prepare(
        `INSERT INTO keeper_runner_lease (lease, holder, acquired_at, renewed_at, expires_at)
         SELECT ?1, ?2, now, now, now + ?3
           FROM (SELECT CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) AS now)
          WHERE true
         ON CONFLICT (lease) DO UPDATE SET
           acquired_at = CASE WHEN keeper_runner_lease.holder = excluded.holder
                               AND keeper_runner_lease.expires_at > excluded.renewed_at
                              THEN keeper_runner_lease.acquired_at
                              ELSE excluded.acquired_at END,
           holder = excluded.holder,
           renewed_at = excluded.renewed_at,
           expires_at = excluded.expires_at
         WHERE keeper_runner_lease.holder = excluded.holder
            OR keeper_runner_lease.expires_at <= excluded.renewed_at
            OR keeper_runner_lease.expires_at > excluded.renewed_at + ?4
         RETURNING acquired_at, renewed_at`,
      )
      .bind(lease, holder, ttlMs, maxTermMs)
      .first<{ acquired_at: number; renewed_at: number }>();
    if (row !== null) {
      return {
        held: true,
        acquired: Number(row.acquired_at) === Number(row.renewed_at),
        acquiredAt: Number(row.acquired_at),
      };
    }
    const other = await db
      .prepare('SELECT holder, expires_at FROM keeper_runner_lease WHERE lease = ?1')
      .bind(lease)
      .first<{ holder: string; expires_at: number }>();
    if (other === null) {
      // Released between the two statements; the next tick claims it.
      return { held: false, reason: 'the one-runner lease changed hands while it was being claimed' };
    }
    return {
      held: false,
      reason: `runner "${other.holder}" holds the one-runner lease until ${new Date(Number(other.expires_at)).toISOString()}`,
    };
  } catch (err) {
    return {
      held: false,
      reason: `could not claim the one-runner lease (${redactedError(err, { stack: false })})`,
    };
  }
}

/** What a pass presents to {@link renewHeldLease}: who it is, which lease,
 *  and the acquisition its claim returned. */
export interface LeaseFence {
  lease: string;
  holder: string;
  acquiredAt: number;
}

export type LeaseRenewal = { held: true } | { held: false; reason: string };

/**
 * Renew the lease for a pass that already holds it, and only then (#4320).
 *
 * Unlike {@link claimRunnerLease} this never takes a lease: it succeeds only
 * when the row names the same holder, carries the same `acquired_at` (the
 * pass's own acquisition, so a lease that lapsed and was re-claimed by this
 * holder's next tick does not license the older pass), and has not expired by
 * the database's clock. Never throws: any failure refuses.
 */
export async function renewHeldLease(
  db: D1Database,
  fence: LeaseFence,
  ttlMs: number = LEASE_TTL_MS,
): Promise<LeaseRenewal> {
  try {
    const row = await db
      .prepare(
        `UPDATE keeper_runner_lease
            SET renewed_at = (SELECT CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)),
                expires_at = (SELECT CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)) + ?4
          WHERE lease = ?1
            AND holder = ?2
            AND acquired_at = ?3
            AND expires_at > (SELECT CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER))
         RETURNING renewed_at`,
      )
      .bind(fence.lease, fence.holder, fence.acquiredAt, ttlMs)
      .first<{ renewed_at: number }>();
    if (row !== null) return { held: true };
    const now = await db
      .prepare(
        `SELECT holder, acquired_at, expires_at,
                CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) AS now
           FROM keeper_runner_lease WHERE lease = ?1`,
      )
      .bind(fence.lease)
      .first<{ holder: string; acquired_at: number; expires_at: number; now: number }>();
    if (now === null) return { held: false, reason: 'the one-runner lease row is gone' };
    if (now.holder !== fence.holder) {
      return { held: false, reason: `runner "${now.holder}" now holds the one-runner lease` };
    }
    if (Number(now.acquired_at) !== fence.acquiredAt) {
      return { held: false, reason: 'the one-runner lease was re-acquired since this pass began' };
    }
    return {
      held: false,
      reason: `this pass's one-runner lease lapsed at ${new Date(Number(now.expires_at)).toISOString()}`,
    };
  } catch (err) {
    return {
      held: false,
      reason: `could not confirm the one-runner lease (${redactedError(err, { stack: false })})`,
    };
  }
}

/**
 * The fence one pass holds (#4320): {@link renewHeldLease} before each
 * signature, and before each broadcast a check that the broadcast margin is
 * still left. The margin is measured from the moment the last successful
 * renewal was ISSUED, on the host's MONOTONIC clock (security K1): the
 * database set the expiry to its own time plus the TTL at or after that
 * moment, so `issued + TTL` is the earliest the lease can lapse, and a wall
 * clock set back cannot make more of it appear to remain. The elapsed time
 * is the LARGER of the monotonic and the wall-clock reading, because Linux's
 * monotonic clock stops while a machine is suspended and the lease's does
 * not; a wall clock set forward can only discard a send, never let one
 * through. The check makes no call, so nothing can stall between it and the
 * send.
 */
export function createPassLeaseFence(
  db: D1Database,
  fence: LeaseFence,
  monotonicMs: () => number = () => performance.now(),
  ttlMs: number = LEASE_TTL_MS,
  marginMs: number = LEASE_BROADCAST_MARGIN_MS,
  wallMs: () => number = Date.now,
): { renew(): Promise<LeaseRenewal>; beforeBroadcast(): Promise<LeaseRenewal> } {
  let renewedFrom: { mono: number; wall: number } | null = null;
  return {
    async renew() {
      const issued = { mono: monotonicMs(), wall: wallMs() };
      const verdict = await renewHeldLease(db, fence, ttlMs);
      renewedFrom = verdict.held ? issued : null;
      return verdict;
    },
    async beforeBroadcast() {
      if (renewedFrom === null) return { held: false, reason: 'no renewal of the one-runner lease precedes this send' };
      const elapsed = Math.max(monotonicMs() - renewedFrom.mono, wallMs() - renewedFrom.wall);
      const left = ttlMs - elapsed;
      if (left < marginMs) {
        return {
          held: false,
          reason: `only ${Math.max(0, Math.floor(left / 1000))} s of the one-runner lease remain, under the ${marginMs / 1000} s broadcast margin`,
        };
      }
      return { held: true };
    },
  };
}
