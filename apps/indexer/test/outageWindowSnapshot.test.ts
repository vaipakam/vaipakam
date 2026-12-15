/**
 * #3525 — the chain pass stores the sequencer outage window beside the loan
 * clock, once per pass, and never lets a read at an older head replace a
 * newer window (Codex #4514 r2).
 */
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { PublicClient } from 'viem';
import { readOutageWindowSnapshot } from '@vaipakam/lib/loanClockSnapshot';
import type { Env } from '../src/env';
import { refreshOutageWindow } from '../src/outageWindowSnapshot';
import { createSqliteD1 } from './helpers/sqliteD1';

const MIGRATIONS_DIR = new URL('../migrations/', import.meta.url);
const FILES = readdirSync(MIGRATIONS_DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map((f) => readFileSync(new URL(f, MIGRATIONS_DIR), 'utf8'));
const CHAIN = 84532;
const DIAMOND = '0x00000000000000000000000000000000000000d1' as const;

function harness() {
  const h = createSqliteD1(FILES);
  h.db
    .prepare(
      `INSERT INTO protocol_config (chain_id, bundle_json, grace_buckets_json,
         pause_intervals_json, source_block, updated_at) VALUES (?, '[]', '[]', '[]', 1, 1)`,
    )
    .run(CHAIN);
  const env = { DB: h.d1 } as unknown as Env;
  const pass = (headBlock: bigint, answer: readonly [bigint, bigint] | Error) =>
    refreshOutageWindow({
      env,
      chainId: CHAIN,
      diamond: DIAMOND,
      headBlock,
      client: {
        readContract: async () => {
          if (answer instanceof Error) throw answer;
          return answer;
        },
      } as unknown as PublicClient,
    });
  const stored = () => readOutageWindowSnapshot(h.d1 as never, CHAIN);
  return { pass, stored };
}

describe('refreshOutageWindow (#3525)', () => {
  it('stores the window and the block it was read at', async () => {
    const h = harness();
    await h.pass(100n, [10n, 20n]);
    expect(await h.stored()).toEqual({ window: { downAt: 10n, windowEnd: 20n }, block: 100 });
  });

  it('never replaces a window with one read at an older head', async () => {
    const h = harness();
    await h.pass(100n, [10n, 20n]);
    await h.pass(90n, [0n, 0n]); // a lagging replica, before the outage
    expect(await h.stored()).toEqual({ window: { downAt: 10n, windowEnd: 20n }, block: 100 });
    await h.pass(101n, [0n, 0n]);
    expect(await h.stored()).toEqual({ window: { downAt: 0n, windowEnd: 0n }, block: 101 });
  });

  it('clears the window to unknown when the read fails, and an older read stays out', async () => {
    const h = harness();
    await h.pass(100n, [10n, 20n]);
    await h.pass(105n, new Error('rpc down'));
    expect(await h.stored()).toBeNull();
    await h.pass(102n, [0n, 0n]);
    expect(await h.stored()).toBeNull();
    await h.pass(106n, [0n, 0n]);
    expect(await h.stored()).toEqual({ window: { downAt: 0n, windowEnd: 0n }, block: 106 });
  });
});
