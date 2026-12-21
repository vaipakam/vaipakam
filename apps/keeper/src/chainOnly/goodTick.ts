/**
 * Chain-only mode (#4850): what an ordinary tick hands the host when it ran
 * with both databases answering, so the host can refresh its local record
 * (`record.ts`).
 *
 * The record names EVERY private send the keeper database still holds, with
 * no age limit (Security, #4853): the database keeps a row until its send is
 * mined, reported lapsed or copied publicly and pruned. Case B holds each
 * network named there until the chain's mined nonce passes the send.
 *
 * The record is written BEFORE the tick's passes launch, so the private sends
 * this tick makes are in the next tick's record, not this one's. That gap is
 * at most one tick, and a send it misses is at least a whole lease term (ten
 * minutes) old before case B could send on its network: older than the
 * private nonce window (seven), after which the normal keeper itself reports
 * an unmined, uncopied send lapsed and lets its nonce go. So case B treats
 * such a send no worse than the ordinary tick does.
 */
import type { KeeperD1 } from '../env';
import type { RecordPrivateSend } from './record';

export interface GoodTick {
  runnerId: string;
  /** Wall-clock ms taken just before the lease claim that succeeded. */
  leaseRenewedAt: number;
  /** The lease acquisition (database ms) that claim was under. */
  leaseAcquiredAt: number;
  /** chain id → configured Diamond, lowercase; the indexer was just read to agree. */
  diamonds: ReadonlyMap<number, string>;
  /** Networks whose lease takeover is not done this tick (sent nothing there). */
  takeoverPending: readonly number[];
  /** Every private send the keeper database still holds, of any age. */
  unminedPrivateSends: () => Promise<RecordPrivateSend[]>;
}

/**
 * Every private send the keeper database still holds, copied publicly or not
 * and of any age. A row leaves the table only when its send is mined, is
 * reported lapsed, or was copied publicly and pruned, so each row is a send
 * whose nonce the chain may not have passed yet.
 */
export async function unminedPrivateSends(db: KeeperD1): Promise<RecordPrivateSend[]> {
  const { results } = await db
    .prepare(
      `SELECT network_id, address, nonce, sent_at_ms FROM keeper_private_send
       ORDER BY sent_at_ms`,
    )
    .all<{ network_id: number; address: string; nonce: number; sent_at_ms: number }>();
  return (results ?? []).map((r) => ({
    chainId: Number(r.network_id),
    account: String(r.address).toLowerCase(),
    nonce: Number(r.nonce),
    sentAtMs: Number(r.sent_at_ms),
  }));
}
