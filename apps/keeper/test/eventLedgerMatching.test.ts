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
    const { d1, seed } = createSharedD1();
    const N = 130;
    // Inserted newest first, so the order is the merge's own work.
    for (let i = N; i >= 1; i--) {
      // eslint-disable-next-line no-await-in-loop
      await seed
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

describe('d1EventLedger.lateRanges', () => {
  it('reads the ranges that arrived with rows, in the order they arrived, and marks a vault row', async () => {
    const { d1, seed } = createSharedD1();
    const gap = (chain: number, from: number, healed: number | null, rows: number) =>
      seed
        .prepare('INSERT INTO vault_event_gap (chain_id, from_block, to_block, since, healed_at, rows_added) VALUES (?1, ?2, ?3, 5, ?4, ?5)')
        .bind(chain, from, from + 9, healed, rows)
        .run();
    await gap(CHAIN, 100, null, 0); // still open
    await gap(CHAIN, 50, 20, 2);
    await gap(CHAIN, 60, 21, 0); // held nothing
    await gap(CHAIN + 1, 70, 22, 1); // another chain
    await gap(CHAIN, 10, 23, 1);
    const ledger = d1EventLedger(d1);
    const all = await ledger.lateRanges(CHAIN, 0, 10);
    expect(all).toEqual([
      { id: 2, from: 50, to: 59, since: 5, arrivedAt: 20 },
      { id: 5, from: 10, to: 19, since: 5, arrivedAt: 23 },
    ]);
    expect(await ledger.lateRanges(CHAIN, 2, 10)).toEqual(all!.slice(1));
    const row = (log: number, emitter: string | null) =>
      seed
        .prepare(
          `INSERT INTO activity_events (chain_id, block_number, log_index, tx_hash, kind, args_json, block_at, vault_emitter)
           VALUES (?1, 50, ?2, '0x1', 'VaultLocked', '{}', 1, ?3)`,
        )
        .bind(CHAIN, log, emitter)
        .run();
    await row(0, null);
    await row(1, addr(9));
    const page = async () => (await ledger.page(CHAIN, ['VaultLocked'], null, 5))!.rows.map((r) => [r.fromVault, r.arrivedLate]);
    // Block 50 is in a range that arrived late: the vault's row did, the platform's did not.
    expect(await page()).toEqual([[undefined, undefined], [true, true]]);
    await seed.prepare('UPDATE vault_event_gap SET rows_added = 0 WHERE id = 2').run();
    expect(await page()).toEqual([[undefined, undefined], [true, undefined]]);
  });
});
