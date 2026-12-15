/**
 * #3525 — keep the network's latest sequencer outage window beside the loan
 * clock snapshot (`protocol_config.outage_window_json`, migration 0151).
 *
 * A grace end inside `[downAt, windowEnd)` moves to `windowEnd`
 * (`LibLoanClock.outageMoved`). The window comes from the price guard's
 * sequencer feed, and no event announces it, so the config refresh's event
 * gate cannot keep it: it is read ONCE per chain pass, at the chain head the
 * pass was bounded by, and every loan the routes date reads that one value
 * (`readLoanClockSnapshot`). A failed read stores NULL: the routes then serve
 * the unmoved grace end and say it can still move, never a stale window as
 * if current.
 */
import type { Address, PublicClient } from 'viem';
import { outageWindowToJson, readOutageWindow } from '@vaipakam/lib/loanClock';
import { redactedError } from '@vaipakam/lib/errorDescription';
import type { Env } from './env';

export async function refreshOutageWindow(opts: {
  env: Env;
  chainId: number;
  client: PublicClient;
  diamond: Address;
  /** The chain head this pass was bounded by. */
  headBlock: bigint;
}): Promise<void> {
  let json: string | null = null;
  let block: number | null = null;
  try {
    const w = await readOutageWindow({
      client: opts.client,
      diamond: opts.diamond,
      blockNumber: opts.headBlock,
    });
    json = JSON.stringify(outageWindowToJson(w));
    block = Number(opts.headBlock);
  } catch (err) {
    console.warn(
      `[outage-window] chain ${opts.chainId}: the sequencer outage window did not read; ` +
        `grace ends are served unmoved and marked as able to move: ${redactedError(err)}`,
    );
  }
  try {
    // UPDATE only: a chain with no snapshot row yet has no grace schedule to
    // date a loan with either, and the config refresh creates the row.
    //
    // NEVER BACKWARDS (Codex #4514 r2). A replica can report a head below the
    // one already stored; a window read there may predate an outage the
    // stored one knows about, and storing it would serve an earlier grace end
    // as known. So a successful read replaces only a window read at the same
    // block or earlier. A failed read always clears the window to unknown
    // (never a wrong date), and keeps the highest block seen, so an older
    // read cannot then slip in as known.
    const head = Number(opts.headBlock);
    const stmt =
      json === null
        ? opts.env.DB.prepare(
            `UPDATE protocol_config SET outage_window_json = NULL,
               outage_window_block = MAX(COALESCE(outage_window_block, 0), ?)
             WHERE chain_id = ?`,
          ).bind(head, opts.chainId)
        : opts.env.DB.prepare(
            `UPDATE protocol_config SET outage_window_json = ?, outage_window_block = ?
             WHERE chain_id = ? AND (outage_window_block IS NULL OR outage_window_block <= ?)`,
          ).bind(json, block, opts.chainId, head);
    await stmt.run();
  } catch (err) {
    // A database the 0151 migration has not reached: the routes read the
    // window as unknown there, which is what not writing it leaves.
    if (err instanceof Error && /no such column/i.test(err.message)) return;
    throw err;
  }
}
