/**
 * The confidence-tier rule (approved 2026-11-29, draft 2 with security's
 * additions): the pure step function in `tierEvidence.ts`, its settings, and
 * the run's random start. Security's tests are marked (S).
 */
import { describe, expect, it } from 'vitest';
import {
  MAX_TIER,
  measuredStep,
  nextKeeperTier,
  requiredSeconds,
  type TierEvidenceRow,
  type TierRules,
} from '../src/tierEvidence';

const RULES: TierRules = { stepSec: 86_400, topStepSec: 7 * 86_400, intervalSec: 900 };
const CHAIN = 8453;
const ASSET = '0x00000000000000000000000000000000000000a1';
const T0 = 1_800_000_000;

/** Runs `n` confirming runs `every` seconds apart from `start`, feeding each
 *  result back, and returns the last decision. */
function confirmRuns(
  keeperTier: number,
  measured: number,
  chainTier: number | null,
  start: number,
  every: number,
  n: number,
  from: TierEvidenceRow | null = null,
) {
  let row = from;
  let d = nextKeeperTier(row, { measured, chainTier }, keeperTier, CHAIN, ASSET, start, RULES);
  for (let i = 1; i < n; i++) {
    row = d.held;
    d = nextKeeperTier(row, { measured, chainTier }, keeperTier, CHAIN, ASSET, start + i * every, RULES);
  }
  return d;
}

describe('the measured step (rule 1)', () => {
  it('is the highest test size that clears on at least one route', () => {
    expect(measuredStep([50n, 60n, 70n, 80n], 100n)).toBe(3);
    expect(measuredStep([50n, 60n, 70n, 200n], 100n)).toBe(2);
    expect(measuredStep([50n, 60n, 200n, -1n], 100n)).toBe(1);
    expect(measuredStep([200n, 50n, 50n, 50n], 100n)).toBe(0);
    expect(measuredStep([-1n, 50n, 50n, 50n], 100n)).toBe(0);
  });
});

describe('a step up (rule 3)', () => {
  it('needs 24 hours of confirmed depth below the top and 7 days for the top', () => {
    expect(requiredSeconds(2, RULES)).toBe(86_400);
    expect(requiredSeconds(MAX_TIER, RULES)).toBe(7 * 86_400);
    // 1→2: one run every 10 minutes; 24 hours is reached at the 145th run.
    expect(confirmRuns(1, 2, 3, T0, 600, 144).target).toBeNull();
    expect(confirmRuns(1, 2, 3, T0, 600, 145).target).toBe(2);
    // 2→3: a day is far from enough.
    expect(confirmRuns(2, 3, 3, T0, 600, 145).target).toBeNull();
    expect(confirmRuns(2, 3, 3, T0, 600, 7 * 144 + 1).target).toBe(3);
  });

  it('comes one step at a time, however deep the routes measure', () => {
    const d = confirmRuns(1, 3, 3, T0, 600, 145);
    expect(d.target).toBe(2);
    // On the next run, at tier 2, the count toward 3 starts from nothing.
    const next = nextKeeperTier(d.row, { measured: 3, chainTier: 3 }, 2, CHAIN, ASSET, T0 + 145 * 600, RULES);
    expect(next.target).toBeNull();
    expect(next.row).toMatchObject({ toward_tier: 3, depth_seconds: 0, confirming_runs: 1 });
  });

  it('(S) is refused when the routes clear the top but the chain does not measure it', () => {
    const d = confirmRuns(2, 3, 2, T0, 600, 7 * 144 + 1);
    expect(d.target).toBeNull();
    expect(d.row.toward_tier).toBeNull();
    expect(d.note).toContain("the chain's own measurement measures 2");
    // An unreadable chain measurement confirms nothing either.
    expect(confirmRuns(2, 3, null, T0, 600, 7 * 144 + 1).target).toBeNull();
  });

  it('never steps up past the chain measurement below the top either (rule 5)', () => {
    expect(confirmRuns(1, 2, 1, T0, 600, 145).target).toBeNull();
  });

  it('ends the count on a run with evidence that does not confirm the step', () => {
    const half = confirmRuns(1, 2, 3, T0, 600, 100);
    const flat = nextKeeperTier(half.held, { measured: 1, chainTier: 3 }, 1, CHAIN, ASSET, T0 + 100 * 600, RULES);
    expect(flat.row).toMatchObject({ toward_tier: null, depth_seconds: 0 });
  });

  it('keeps its evidence while the send has not landed', () => {
    const d = confirmRuns(1, 2, 3, T0, 600, 145);
    expect(d.row).toMatchObject({ keeper_tier: 2, toward_tier: null });
    expect(d.held).toMatchObject({ keeper_tier: 1, toward_tier: 2 });
    // The chain still reads 1: the next run sends again on the same evidence.
    const again = nextKeeperTier(d.held, { measured: 2, chainTier: 3 }, 1, CHAIN, ASSET, T0 + 145 * 600, RULES);
    expect(again.target).toBe(2);
  });

  it('does not carry a count kept for another keeperTier', () => {
    const d = confirmRuns(1, 2, 3, T0, 600, 145);
    // The chain moved to 2 behind the store's back: the row named tier 1.
    const r = nextKeeperTier(d.held, { measured: 3, chainTier: 3 }, 2, CHAIN, ASSET, T0 + 145 * 600, RULES);
    expect(r.row).toMatchObject({ toward_tier: 3, depth_seconds: 0, confirming_runs: 1 });
  });
});

describe('the gap rule (S)', () => {
  const started = nextKeeperTier(null, { measured: 2, chainTier: 3 }, 1, CHAIN, ASSET, T0, RULES).row;

  it('counts a gap of exactly one interval', () => {
    const r = nextKeeperTier(started, { measured: 2, chainTier: 3 }, 1, CHAIN, ASSET, T0 + 900, RULES);
    expect(r.row).toMatchObject({ depth_seconds: 900, confirming_runs: 2 });
  });

  it('does not count a gap of one interval plus a second, and does not end the count', () => {
    const r = nextKeeperTier(started, { measured: 2, chainTier: 3 }, 1, CHAIN, ASSET, T0 + 901, RULES);
    expect(r.row).toMatchObject({ depth_seconds: 0, confirming_runs: 2, count_started_ts: T0 });
    expect(r.note).toContain('a gap of 901s did not count');
    const later = nextKeeperTier(r.row, { measured: 2, chainTier: 3 }, 1, CHAIN, ASSET, T0 + 901 + 600, RULES);
    expect(later.row.depth_seconds).toBe(600);
  });
});

describe('a step down (rule 4)', () => {
  it('is at once, by any number of steps, floored at 1', () => {
    const top: TierEvidenceRow = confirmRuns(2, 3, 3, T0, 600, 10).row;
    expect(nextKeeperTier(top, { measured: 1, chainTier: 3 }, 3, CHAIN, ASSET, T0, RULES).target).toBe(1);
    expect(nextKeeperTier(top, { measured: 0, chainTier: 3 }, 3, CHAIN, ASSET, T0, RULES).target).toBe(1);
    expect(nextKeeperTier(top, { measured: 0, chainTier: 3 }, 1, CHAIN, ASSET, T0, RULES).target).toBeNull();
  });

  it('does not wait for the chain: a disagreeing chain measurement never stops a step down', () => {
    expect(nextKeeperTier(null, { measured: 2, chainTier: null }, 3, CHAIN, ASSET, T0, RULES).target).toBe(2);
  });

  it('(S) follows at once when an outside source holds a top-tier asset one step below', () => {
    // The pass turns a clear answer against into a measured step of 2.
    const r = nextKeeperTier(null, { measured: MAX_TIER - 1, chainTier: 3 }, 3, CHAIN, ASSET, T0, RULES);
    expect(r.target).toBe(2);
  });
});

describe('the settings', () => {
  it('default to the approved figures and can only be made stricter', async () => {
    const { tierRules, jitterSec } = await import('../src/liquidityConfidence');
    expect(tierRules({} as never)).toEqual({ stepSec: 86_400, topStepSec: 604_800, intervalSec: 900 });
    expect(jitterSec({} as never)).toBe(20);
    const strict = tierRules({
      LIQ_CONFIDENCE_STEP_HOURS: '48',
      LIQ_CONFIDENCE_TOP_STEP_DAYS: '14',
      LIQ_CONFIDENCE_INTERVAL_MINUTES: '5',
    } as never);
    expect(strict).toEqual({ stepSec: 172_800, topStepSec: 1_209_600, intervalSec: 300 });
    // Weaker than approved, or malformed: the default.
    const weak = tierRules({
      LIQ_CONFIDENCE_STEP_HOURS: '1',
      LIQ_CONFIDENCE_TOP_STEP_DAYS: '3',
      LIQ_CONFIDENCE_INTERVAL_MINUTES: '600',
    } as never);
    expect(weak).toEqual({ stepSec: 86_400, topStepSec: 604_800, intervalSec: 900 });
    expect(jitterSec({ LIQ_CONFIDENCE_JITTER_SECONDS: '0' } as never)).toBe(20);
  });
});

describe('the run start (rule 2)', () => {
  it('waits a random time within the jitter, and states the rule', async () => {
    const { runLiquidityConfidence } = await import('../src/liquidityConfidence');
    const waits: number[] = [];
    const lines: string[] = [];
    const log = console.log;
    console.log = (...a: unknown[]) => void lines.push(a.join(' '));
    try {
      await runLiquidityConfidence(
        {} as never,
        { scheduledTimeMs: undefined, deadlineMs: Date.now() + 120_000 },
        { sleep: async (ms) => void waits.push(ms), random: () => 0.5 },
      );
    } finally {
      console.log = log;
    }
    expect(waits).toEqual([10_000]);
    const rule = lines.find((l) => l.includes('liq-confidence rule:'));
    expect(rule).toContain('for 86400s (604800s to the top tier)');
    expect(rule).toContain('first 20s of each minute');
    expect(rule).toContain('DeFiLlama off (MARKET_DATA_DEFILLAMA_ENABLED unset)');
  });

  it('takes no more than a third of the read window', async () => {
    const { runLiquidityConfidence } = await import('../src/liquidityConfidence');
    const waits: number[] = [];
    const log = console.log;
    console.log = () => {};
    try {
      // 40 s to the deadline, 30 s to the read cutoff: at most 10 s.
      await runLiquidityConfidence(
        {} as never,
        { scheduledTimeMs: undefined, deadlineMs: Date.now() + 40_000 },
        { sleep: async (ms) => void waits.push(ms), random: () => 0.999 },
      );
    } finally {
      console.log = log;
    }
    expect(waits[0]).toBeLessThanOrEqual(10_000);
  });
});
