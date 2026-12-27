/**
 * How a pass spends one run's window (#2572 r5, src/runWindow.ts).
 */
import { describe, expect, it } from 'vitest';
import { readCutoffMs, runIndex, runInTurn, SEND_RESERVE_MS, walkReadCutoffMs } from '../src/runWindow';

describe('runIndex', () => {
  it('counts cadence steps from the scheduled time, not the clock', () => {
    const tick = { scheduledTimeMs: 600_000, deadlineMs: 0 };
    expect(runIndex(tick, 60_000, 9_999_999)).toBe(10);
    expect(runIndex(tick, 300_000)).toBe(2);
  });

  it('reads the clock only for an invocation that is not a cron tick', () => {
    expect(runIndex({ scheduledTimeMs: undefined, deadlineMs: 0 }, 60_000, 180_000)).toBe(3);
  });
});

describe('readCutoffMs', () => {
  it('leaves the send reserve before the run deadline', () => {
    expect(readCutoffMs(100_000)).toBe(100_000 - SEND_RESERVE_MS);
  });
});

describe('walkReadCutoffMs', () => {
  it('leaves the walk time before it stops taking work, whatever it keeps in hand', () => {
    for (const reserve of [0, 12_000]) {
      const walkStops = 100_000 - reserve;
      expect(walkStops - walkReadCutoffMs(100_000, reserve)).toBe(SEND_RESERVE_MS);
    }
  });
});

describe('runInTurn', () => {
  const tick = { scheduledTimeMs: 0, deadlineMs: 90_000 };

  /** Runners that each take `takes[i]` ms of a shared clock. */
  async function play(takes: readonly number[], works: readonly boolean[] = takes.map(() => true)) {
    let now = 0;
    const given: number[] = [];
    await runInTurn(
      tick,
      takes.map((ms, i) => ({ works: works[i]!, run: async (t) => {
        given.push(t.deadlineMs);
        expect(t.scheduledTimeMs).toBe(0);
        now += ms;
      } })),
      () => now,
    );
    return given;
  }

  it('gives each an equal share when every one uses all of its own', async () => {
    expect(await play([30_000, 30_000, 30_000])).toEqual([30_000, 60_000, 90_000]);
  });

  it('passes unused time on, and the last gets all that is left', async () => {
    expect(await play([0, 10_000, 0])).toEqual([30_000, 45_000, 90_000]);
  });

  it('sets no time aside for one that is switched off, and still calls it', async () => {
    expect(await play([0, 0, 0], [false, true, false])).toEqual([90_000, 90_000, 90_000]);
    expect(await play([0, 45_000, 0], [false, true, true])).toEqual([90_000, 45_000, 90_000]);
  });

  it('never hands out a deadline past the run\'s own once the run is over', async () => {
    expect(await play([200_000, 0])).toEqual([45_000, 200_000]);
  });
});
