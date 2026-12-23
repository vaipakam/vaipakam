/**
 * #3811 (wave 2 review) — the Auto-lend candidates are the funded lending
 * balances' slots, and every read that finds them (the balance pages and the
 * slot reads alike) runs under ONE deadline: the run's read cutoff less the
 * preview stage's reserve (`registryReadWindow`). Past it nothing new starts,
 * a read still in flight at it is abandoned, and the candidates already read
 * are kept, so a run the deadline stops still fills from what it reached and
 * leaves the previews and sends their time.
 */
import { SendBudget } from '../src/sendBudget';
import { describe, expect, it, vi } from 'vitest';
import { listActiveIntents, registryReadWindow, runIntentFillPass } from '../src/matcher';
import { priorStageCutoffMs, readCutoffMs } from '../src/runWindow';

const DIAMOND = '0x00000000000000000000000000000000000000d1';
const LEND = '0x00000000000000000000000000000000000000c1';
const owner = (n: number) => `0x${n.toString(16).padStart(40, '0')}` as `0x${string}`;
const NOT_AFTER = 10_000_000;
const DEADLINE = priorStageCutoffMs(readCutoffMs(NOT_AFTER));

type Call = { functionName: string; args: readonly unknown[] };

const slotRow = (o: string) => ({
  owner: o, lendingAsset: LEND, collateralAsset: LEND, slot: 0, maxExposure: 1n, minRateBps: 0n,
  maxInitLtvBps: 8000, maxDurationDays: 30, minFillAmount: 1n, requiresKeeperAuth: false,
  livePrincipal: 0n, couldFill: 1n, lendUntil: 0n, acceptsProRata: false,
});

/** A chain of `owners` funded balances. `onRead` runs before each batched
 *  request is answered (and may never answer, to model a hung RPC). */
function chain(owners: readonly `0x${string}`[], onRead: (calls: readonly Call[]) => Promise<void> | void) {
  const pageReads: bigint[] = [];
  const slotReads: string[] = [];
  const answer = (c: Call): unknown => {
    switch (c.functionName) {
      case 'getFundedBalances': {
        const [offset, limit] = c.args as readonly [bigint, bigint];
        if (limit > 0n) pageReads.push(offset);
        const rows = owners.map((o) => ({ owner: o, lendingAsset: LEND, balance: 1n, activeSlots: 1n }));
        return [rows.slice(Number(offset), Number(offset + limit)), BigInt(rows.length)];
      }
      case 'getOwnerAssetSlots':
        slotReads.push(String(c.args[0]));
        return [slotRow(String(c.args[0]))];
      default:
        throw new Error(`unexpected read ${c.functionName}`);
    }
  };
  const client = {
    readContract: vi.fn(async (c: Call) => {
      if (c.functionName === 'keepersPaused') return false;
      throw new Error(`unbatched read ${c.functionName}`);
    }),
    multicall: vi.fn(async ({ contracts }: { contracts: readonly Call[] }) => {
      await onRead(contracts);
      return contracts.map((c) => ({ status: 'success', result: answer(c) }));
    }),
  };
  const ctx = {
    client,
    wallet: { account: { address: '0x00000000000000000000000000000000000000aa' } },
    diamond: DIAMOND,
    chainId: 84532,
    notAfterMs: NOT_AFTER,
  } as never;
  return { ctx, pageReads, slotReads };
}

async function quietly<T>(clock: () => number, work: () => Promise<T>): Promise<T> {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const err = vi.spyOn(console, 'error').mockImplementation(() => {});
  const now = vi.spyOn(Date, 'now').mockImplementation(clock);
  try {
    return await work();
  } finally {
    now.mockRestore();
    err.mockRestore();
    log.mockRestore();
  }
}

describe('listActiveIntents — one read deadline for the walk and the slot reads', () => {
  it('ends before the preview reserve, not at the read cutoff', () => {
    const w = registryReadWindow({ notAfterMs: NOT_AFTER } as never, () => false);
    expect(w.deadlineMs).toBe(DEADLINE);
    expect(w.deadlineMs).toBeLessThan(readCutoffMs(NOT_AFTER));
    // The chain's own budget ends it sooner when that comes first.
    expect(registryReadWindow({ notAfterMs: NOT_AFTER } as never, () => false, 1_000_000).deadlineMs).toBe(
      priorStageCutoffMs(1_000_000),
    );
  });

  it('keeps the slots it read when the deadline passes mid-page, and starts nothing after it', async () => {
    const owners = Array.from({ length: 150 }, (_, i) => owner(i + 1));
    let clock = 0;
    let slotChunks = 0;
    const c = chain(owners, (calls) => {
      if (calls[0]?.functionName === 'getOwnerAssetSlots') {
        slotChunks += 1;
        // The deadline passes while the first chunk of slots is read.
        clock = DEADLINE;
      }
    });
    const intents = await quietly(() => clock, () =>
      listActiveIntents(c.ctx, registryReadWindow(c.ctx, () => false), 0),
    );
    expect(c.pageReads, 'no second page is listed past the deadline').toEqual([0n]);
    expect(slotChunks, 'no slot chunk starts past the deadline').toBe(1);
    expect(c.slotReads).toHaveLength(40);
    expect(intents, 'the chunk read before the deadline is kept').toHaveLength(40);
  });

  it('abandons a slot read still in flight at the deadline and keeps what it had', async () => {
    const owners = Array.from({ length: 100 }, (_, i) => owner(i + 1));
    // The clock is driven by hand: it reaches the deadline while the second
    // chunk's read is in flight and never answers, so that read is cut at the
    // deadline and the chunk after it is refused.
    let clock = DEADLINE - 1_000;
    let slotChunks = 0;
    const c = chain(owners, (calls) => {
      if (calls[0]?.functionName !== 'getOwnerAssetSlots') return;
      slotChunks += 1;
      if (slotChunks !== 2) return;
      clock = DEADLINE;
      return new Promise<void>(() => {});
    });
    const started = performance.now();
    const intents = await quietly(() => clock, () =>
      listActiveIntents(c.ctx, registryReadWindow(c.ctx, () => false), 0),
    );
    expect(slotChunks, 'the chunk after the cut is not started').toBe(2);
    expect(performance.now() - started, 'the walk is not held by the hung read').toBeLessThan(5_000);
    expect(intents, 'the first chunk is kept').toHaveLength(40);
  });

  it('a fill pass reads nothing past the deadline', async () => {
    const owners = Array.from({ length: 150 }, (_, i) => owner(i + 1));
    let clock = 0;
    const c = chain(owners, (calls) => {
      // The deadline passes as soon as the first page arrives: its slots are
      // then not read, and no further page is listed.
      if (calls[0]?.functionName === 'getFundedBalances' && (calls[0].args[1] as bigint) > 0n) clock = DEADLINE;
    });
    await quietly(() => clock, () => runIntentFillPass(c.ctx, [] as never, () => false, new SendBudget(25), 0, new Set(), false));
    expect(c.pageReads).toEqual([0n]);
    expect(c.slotReads, 'nothing is read past the deadline').toHaveLength(0);
  });
});
