/**
 * The rules the wallet-kept lists share (#3769 watched loans, #3771 goals):
 * whose list a signed request may reach, how many entries it may hold and how
 * many changes it may make in a day. One place, so the two lists cannot
 * differ in any of them.
 *
 * WHOSE LIST. A key's signature speaks for the wallet on every network. A
 * contract wallet's approval speaks for it on the signed network only, since
 * the contract at the same address on another network may have a different
 * controller. So a request carries the deployments it may reach
 * ({@link reachOf}), and an entry records which of the two kept it (`scope`:
 * 0, or the network). The limits are counted within that scope, so one
 * network's controller can neither read another network's entries nor use up
 * their room or their day's changes.
 */
import type { ChainDeployment, SqlLike } from './store';

/** One verified request to change a wallet's list. */
export interface OwnerRequest {
  wallet: string;
  /** The signed network's deployment: what the change is about. */
  dep: ChainDeployment;
  /** The deployments the signature reaches ({@link reachOf}). Only entries on
   *  one of them count against the limit, so an entry the wallet can no
   *  longer see never takes a place. */
  deployments: readonly ChainDeployment[];
  /** How the signature verified. */
  via: 'ecdsa' | 'chain';
  /** The signed time, for the newest-first order. */
  issuedAt: number;
  now: number;
}

/** The deployments a verified signature reaches, of the ones this agent
 *  serves: all of them for a key, the signed network's for a contract. */
export function reachOf(via: OwnerRequest['via'], chainId: number, served: readonly ChainDeployment[]): ChainDeployment[] {
  return via === 'chain' ? served.filter((d) => d.chainId === chainId) : [...served];
}

/** The two lists, by the table that holds them. */
export type OwnerList = 'goals' | 'watched_loans';

/** Day counts are kept this long, then pruned. */
const CHANGE_RETENTION_DAYS = 2;

export const lower = (s: string): string => s.toLowerCase();

/** The scope an entry of this request is kept and counted in. */
export function scopeOf(r: Pick<OwnerRequest, 'via' | 'dep'>): number {
  return r.via === 'chain' ? r.dep.chainId : 0;
}

/** How many entries the request's scope holds on the served deployments. */
export function heldEntries(sql: SqlLike, list: OwnerList, r: OwnerRequest): number {
  let n = 0;
  for (const dep of r.deployments) {
    n += Number(
      sql
        .exec<{ n: number }>(
          `SELECT COUNT(*) AS n FROM ${list} WHERE wallet = ? AND scope = ? AND chain_id = ? AND diamond = ?`,
          lower(r.wallet),
          scopeOf(r),
          dep.chainId,
          lower(dep.diamond),
        )
        .toArray()[0]?.n ?? 0,
    );
  }
  return n;
}

/** Take one change from the scope's allowance for the day; false when it is
 *  spent. Runs inside the caller's transaction, with the write it guards. */
export function takeChange(sql: SqlLike, list: OwnerList, r: OwnerRequest, maxPerDay: number): boolean {
  const day = Math.floor(r.now / 86_400);
  const key = [lower(r.wallet), scopeOf(r), list, day] as const;
  const used = Number(
    sql
      .exec<{ count: number }>(`SELECT count FROM owner_changes WHERE wallet = ? AND scope = ? AND list = ? AND day = ?`, ...key)
      .toArray()[0]?.count ?? 0,
  );
  if (used >= maxPerDay) return false;
  sql.exec(
    `INSERT INTO owner_changes (wallet, scope, list, day, count) VALUES (?, ?, ?, ?, 1)
     ON CONFLICT (wallet, scope, list, day) DO UPDATE SET count = count + 1`,
    ...key,
  );
  sql.exec(`DELETE FROM owner_changes WHERE day < ?`, day - CHANGE_RETENTION_DAYS);
  return true;
}

/** Delete the wallet's entries kept for a Diamond this network no longer
 *  runs: the loan, offer or slot they name was that Diamond's. */
export function dropRetired(sql: SqlLike, list: OwnerList, wallet: string, deployments: readonly ChainDeployment[]): void {
  for (const dep of deployments) {
    sql.exec(`DELETE FROM ${list} WHERE wallet = ? AND chain_id = ? AND diamond <> ?`, lower(wallet), dep.chainId, lower(dep.diamond));
  }
}
