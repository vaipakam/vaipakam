/**
 * #3811 (wave 2 review) — the Auto-lend candidates are the funded lending
 * balances' slots. A run whose read cutoff passes while the balances are
 * being paged must still read the slots of the pages it listed: listing every
 * balance first and reading slots after left such a run with no candidates,
 * so Auto-lend filled nothing on any run that reached the cutoff.
 */
import { describe, expect, it, vi } from 'vitest';
import { runIntentFillPass } from '../src/matcher';
import { readCutoffMs } from '../src/runWindow';

const DIAMOND = '0x00000000000000000000000000000000000000d1';
const LEND = '0x00000000000000000000000000000000000000c1';
const owner = (n: number) => `0x${n.toString(16).padStart(40, '0')}` as `0x${string}`;

describe('listActiveIntents — a partial scan still yields candidates', () => {
  it('reads the slots of each listed page before the cutoff stops the walk', async () => {
    const owners = Array.from({ length: 150 }, (_, i) => owner(i + 1));
    const notAfterMs = 10_000_000;
    let clock = 0;
    const slotReads: string[] = [];
    const pageReads: bigint[] = [];
    const client = {
      readContract: vi.fn(async (req: { functionName: string; args: readonly unknown[] }) => {
        switch (req.functionName) {
          case 'keepersPaused':
            return false;
          case 'getFundedBalances': {
            const [offset, limit] = req.args as readonly [bigint, bigint];
            const rows = owners.map((o) => ({ owner: o, lendingAsset: LEND, balance: 1n, activeSlots: 1n }));
            if (limit > 0n) {
              pageReads.push(offset);
              // The cutoff passes as soon as the first page arrives.
              clock = readCutoffMs(notAfterMs) + 1;
            }
            return [rows.slice(Number(offset), Number(offset + limit)), BigInt(rows.length)];
          }
          case 'getOwnerAssetSlots':
            slotReads.push(String(req.args[0]));
            return [];
          default:
            throw new Error(`unexpected read ${req.functionName}`);
        }
      }),
    };
    const ctx = { client, wallet: { account: { address: '0x00000000000000000000000000000000000000aa' } }, diamond: DIAMOND, chainId: 84532, notAfterMs } as never;
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const now = vi.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      await runIntentFillPass(ctx, [] as never, () => false, 0, 0, new Set(), false);
    } finally {
      now.mockRestore();
      log.mockRestore();
    }
    expect(pageReads, 'the walk stops after one page').toHaveLength(1);
    expect(slotReads.length, 'that page still has its slots read').toBe(100);
  });
});
