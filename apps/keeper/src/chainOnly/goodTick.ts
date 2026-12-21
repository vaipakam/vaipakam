/**
 * Chain-only mode (#4850): what an ordinary tick hands the host when it ran
 * with both databases answering, so the host can refresh its local record
 * (`record.ts`).
 *
 * The record is written BEFORE the tick's passes launch, so the private sends
 * this tick makes are in the next tick's record, not this one's. That gap is
 * at most one tick, and it cannot reach a case-B run: case B is entered only
 * after the keeper database has been out for a whole lease term (ten
 * minutes), longer than the private nonce window (seven), so any send the
 * record missed is out of its window before case B could send on its network.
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
  /** The private sends made since `sinceMs` that are not yet copied to the public route. */
  privateSendsSince: (sinceMs: number) => Promise<RecordPrivateSend[]>;
}

/** Private sends from the keeper database, made at or after `sinceMs`, not yet sent publicly. */
export async function recentPrivateSends(db: KeeperD1, sinceMs: number): Promise<RecordPrivateSend[]> {
  const { results } = await db
    .prepare(
      `SELECT network_id, address, nonce, sent_at_ms FROM keeper_private_send
       WHERE public_at_ms IS NULL AND sent_at_ms >= ?1
       ORDER BY sent_at_ms`,
    )
    .bind(sinceMs)
    .all<{ network_id: number; address: string; nonce: number; sent_at_ms: number }>();
  return (results ?? []).map((r) => ({
    chainId: Number(r.network_id),
    account: String(r.address).toLowerCase(),
    nonce: Number(r.nonce),
    sentAtMs: Number(r.sent_at_ms),
  }));
}
