/**
 * The event ledger's `matching` read keeps every statement under D1's
 * bound-parameter cap however many values a caller asks for (#3734: the
 * Terms alert asks for every wallet of a batch in two spellings).
 */
import { describe, expect, it } from 'vitest';
import type { D1Database } from '@cloudflare/workers-types';
import { d1EventLedger } from '../src/eventLedger';
import { createSharedD1 } from './helpers/schemas';

const CHAIN = 31337;
const addr = (n: number) => `0x${n.toString(16).padStart(40, '0')}`;

describe('d1EventLedger.matching', () => {
  it('reads a list wider than the cap in chunks, each under it, and merges the rows in order', async () => {
    const { d1 } = createSharedD1();
    const N = 130;
    // Inserted newest first, so the order is the merge's own work.
    for (let i = N; i >= 1; i--) {
      // eslint-disable-next-line no-await-in-loop
      await d1
        .prepare(
          `INSERT INTO activity_events (chain_id, block_number, log_index, tx_hash, kind, args_json, block_at)
           VALUES (?1, ?2, 0, ?3, 'StandingInstructionsSet', ?4, ?2)`,
        )
        .bind(CHAIN, i, `0x${i.toString(16)}`, JSON.stringify({ borrowingId: String(i), owner: addr(i) }))
        .run();
    }
    const widths: number[] = [];
    const counting = {
      prepare(sql: string) {
        const stmt = d1.prepare(sql);
        return {
          bind(...binds: unknown[]) {
            widths.push(binds.length);
            return stmt.bind(...binds);
          },
        };
      },
    } as unknown as D1Database;
    const values = Array.from({ length: N }, (_, i) => addr(i + 1)).flatMap((a) => [a, a.toUpperCase().replace('0X', '0x')]);
    const rows = await d1EventLedger(counting).matching(CHAIN, ['StandingInstructionsSet', 'StandingInstructionsCleared'], 'owner', values);
    expect(rows).not.toBeNull();
    expect(rows!.map((r) => r.block)).toEqual(Array.from({ length: N }, (_, i) => i + 1));
    expect(widths.length).toBeGreaterThan(1);
    expect(Math.max(...widths)).toBeLessThanOrEqual(100);
  });
});
