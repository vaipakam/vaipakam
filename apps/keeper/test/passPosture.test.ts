/**
 * #4584 — the keeper's pass posture in the SHARED database, where the app
 * can read whether a runner is on. Real SQL on the indexer's migrations; the
 * epoch fence is the one the tick arms.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDeployment } from '@vaipakam/contracts/deployments';
import type { Env } from '../src/env';
import { passIsArmed, subStepArmed } from '../src/keeper';
import { armDecisionRecord, noteSwitch, recordedRun, resetDecisionRecordForTest } from '../src/decisionRecord';
import { disarmEpochFence } from '../src/epochFence';
import { armPassPosture, reportPassPosture, disarmPassPosture } from '../src/passPosture';
import { KEEPER_PASSES } from '../src/passSchedule';
import { createKeeperD1, createSharedD1 } from './helpers/schemas';
import { readKeeperHealth } from '../../indexer/src/keeperHealth';
import { settleIndexer } from './helpers/epochFence';

const CHAIN = 84532;
const DIAMOND = getDeployment(CHAIN)!.diamond;
const OTHER = '0x' + '2'.repeat(40);
const NOW = 1_800_000_000;

let shared: ReturnType<typeof createSharedD1>;

interface Row {
  chain_id: number;
  pass: string;
  armed: number;
  interval_sec: number;
  reported_at: number;
  build: string;
}

function rows(): Row[] {
  return shared.db.prepare('SELECT * FROM keeper_pass_posture ORDER BY chain_id, pass').all() as Row[];
}

beforeEach(() => {
  shared = createSharedD1();
  disarmEpochFence();
  disarmPassPosture();
  resetDecisionRecordForTest();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('reportPassPosture', () => {
  it('writes nothing once disarmed, as a chain-only stay runs, whatever a normal tick armed', async () => {
    const touched = vi.fn();
    armPassPosture({ prepare: touched, batch: touched } as unknown as D1Database, [CHAIN], () => 'b1', () => NOW);
    disarmPassPosture();
    await reportPassPosture('graceDefault', true, 60);
    expect(touched).not.toHaveBeenCalled();
  });

  it('is what the public health route states, on and off alike, for its own interval and this deployment', async () => {
    settleIndexer(shared, CHAIN, DIAMOND);
    armPassPosture(shared.d1 as unknown as D1Database, [CHAIN], () => 'keeper@abc', () => NOW);
    await reportPassPosture('exitRunner', false, 60);
    await reportPassPosture('protectedAccount', true, 3600);
    await reportPassPosture('matcher', false, 60);
    // An older step report never turns the later "off" back on.
    shared.db
      .prepare('INSERT INTO keeper_step_status (chain_id, pass, step, diamond, observed_at, armed) VALUES (?, ?, ?, ?, ?, 1)')
      .run(CHAIN, 'matcher', 'roll', DIAMOND.toLowerCase(), NOW - 60);
    const read = async (now: number) =>
      Object.fromEntries((await readKeeperHealth(shared.d1 as never, CHAIN, now)).rows.map((r) => [r.pass, [r.armed, r.reportedAt, r.build]]));
    expect(await read(NOW)).toEqual({
      exitRunner: ['absent', NOW, 'keeper@abc'],
      matcher: ['absent', NOW, 'keeper@abc'],
      protectedAccount: ['present', NOW, 'keeper@abc'],
    });
    const later = await read(NOW + 1_000);
    expect(later.exitRunner[0]).toBe('unknown');
    expect(later.protectedAccount[0]).toBe('present');
    shared.db.prepare('UPDATE indexer_deployment SET reset_pending = 1').run();
    expect(await read(NOW)).toEqual({});
  });

  it('writes one row per pass per network, and replaces it on the next report', async () => {
    settleIndexer(shared, CHAIN, DIAMOND);
    armPassPosture(shared.d1 as unknown as D1Database, [CHAIN], () => 'keeper@abc', () => NOW);
    await reportPassPosture('exitRunner', true, 300);
    expect(rows()).toEqual([
      { chain_id: CHAIN, pass: 'exitRunner', armed: 1, interval_sec: 300, reported_at: NOW, build: 'keeper@abc' },
    ]);
    armPassPosture(shared.d1 as unknown as D1Database, [CHAIN], () => 'keeper@def', () => NOW + 60);
    await reportPassPosture('exitRunner', false, 300);
    expect(rows()).toEqual([
      { chain_id: CHAIN, pass: 'exitRunner', armed: 0, interval_sec: 300, reported_at: NOW + 60, build: 'keeper@def' },
    ]);
  });

  it('writes nothing while unarmed, and nothing into an epoch the indexer has left', async () => {
    await reportPassPosture('exitRunner', true, 60);
    expect(rows()).toEqual([]);
    // The indexer moved to another Diamond after the tick armed: refused by the statement's own guard.
    settleIndexer(shared, CHAIN, DIAMOND);
    armPassPosture(shared.d1 as unknown as D1Database, [CHAIN], () => 'b', () => NOW);
    shared.db.prepare('UPDATE indexer_deployment SET diamond = ? WHERE chain_id = ?').run(OTHER, CHAIN);
    await reportPassPosture('exitRunner', true, 60);
    expect(rows()).toEqual([]);
    expect(console.warn).toHaveBeenCalledWith(expect.stringMatching(/exitRunner posture not written on 84532/));
  });

  it('never throws into the pass when the write fails', async () => {
    const broken = {
      prepare: () => ({ bind: () => ({}) }),
      batch: async () => {
        throw new Error('D1 down');
      },
    } as unknown as D1Database;
    settleIndexer(shared, CHAIN, DIAMOND);
    armPassPosture(broken, [CHAIN], () => 'b', () => NOW);
    await expect(reportPassPosture('exitRunner', true, 60)).resolves.toBeUndefined();
    expect(console.warn).toHaveBeenCalledWith(expect.stringMatching(/exitRunner posture not written/));
  });
});

describe('recordedRun hands the switch decision to the posture report', () => {
  function armBoth(): void {
    const keeper = createKeeperD1();
    armDecisionRecord(keeper.d1 as never, [{ id: CHAIN, diamond: DIAMOND }], () => NOW * 1000);
    settleIndexer(shared, CHAIN, DIAMOND);
    armPassPosture(shared.d1 as unknown as D1Database, [CHAIN], () => 'b', () => NOW);
  }
  const report = (runner: string, on: boolean) => reportPassPosture(runner, on, 120);

  it('reports on and off as the pass judged them', async () => {
    armBoth();
    await recordedRun('exitRunner', async () => noteSwitch('exitRunner', true), report);
    await recordedRun('standingInstructions', async () => noteSwitch('standingInstructions', false, 'STANDING_TOPUP_ENABLED unset'), report);
    expect(rows().map((r) => [r.pass, r.armed, r.interval_sec])).toEqual([
      ['exitRunner', 1, 120],
      ['standingInstructions', 0, 120],
    ]);
  });

  it('reports nothing for a run that judged no switch, so the row ages out to unknown', async () => {
    armBoth();
    await recordedRun('exitRunner', async () => {}, report);
    expect(rows()).toEqual([]);
  });

  it("reports a failed run's switch decision and still rethrows the pass's own failure", async () => {
    armBoth();
    await expect(
      recordedRun('exitRunner', async () => {
        noteSwitch('exitRunner', true);
        throw new Error('pass failed');
      }, report),
    ).rejects.toThrow('pass failed');
    expect(rows().map((r) => r.armed)).toEqual([1]);
  });

  it("records an armed pass as on whatever its sub-steps' flags say", async () => {
    armBoth();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const env = { KEEPER_ENABLED: 'true', KEEPER_PRIVATE_KEY: `0x${'a'.repeat(64)}` } as Env;
    await recordedRun('matcher', async () => {
      if (!passIsArmed(env, 'matcher')) return;
      subStepArmed(env, 'matcher', 'held-payment re-commit', 'HELD_RECOMMIT_ENABLED');
    }, report);
    expect(rows().map((r) => [r.pass, r.armed])).toEqual([['matcher', 1]]);
  });
});

describe('a schedule slot with several runners', () => {
  // The real slot and the real gates; the runners find no network to serve.
  const slot = KEEPER_PASSES.find((p) => p.name === 'positionUpkeep')!;
  const base = { KEEPER_ENABLED: 'true', KEEPER_PRIVATE_KEY: `0x${'a'.repeat(64)}` };
  it.each([
    [{ POSITION_UPKEEP_ENABLED: 'true' }, 1, 0, 0, 0, 0],
    [{ FALLBACK_END_ENABLED: 'true' }, 0, 1, 0, 0, 0],
    [{ PARKED_RELEASE_ENABLED: 'true' }, 0, 0, 1, 0, 0],
    [{ PRICE_SILENCE_ENABLED: 'true' }, 0, 0, 0, 1, 0],
    [{ PRICE_DAY_FILL_ENABLED: 'true' }, 0, 0, 0, 0, 1],
    [{ POSITION_UPKEEP_ENABLED: 'true', FALLBACK_END_ENABLED: 'true' }, 1, 1, 0, 0, 0],
    [{ POSITION_UPKEEP_ENABLED: 'true', FALLBACK_END_ENABLED: 'true', PARKED_RELEASE_ENABLED: 'true' }, 1, 1, 1, 0, 0],
    [{ POSITION_UPKEEP_ENABLED: 'true', FALLBACK_END_ENABLED: 'true', PARKED_RELEASE_ENABLED: 'true', PRICE_SILENCE_ENABLED: 'true' }, 1, 1, 1, 1, 0],
    [{ POSITION_UPKEEP_ENABLED: 'true', FALLBACK_END_ENABLED: 'true', PARKED_RELEASE_ENABLED: 'true', PRICE_SILENCE_ENABLED: 'true', PRICE_DAY_FILL_ENABLED: 'true' }, 1, 1, 1, 1, 1],
    [{}, 0, 0, 0, 0, 0],
  ])('reports each runner by its own switch: %o', async (flags, position, fallback, heldLeg, silence, days) => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const keeper = createKeeperD1();
    armDecisionRecord(keeper.d1 as never, [{ id: CHAIN, diamond: DIAMOND }], () => NOW * 1000);
    settleIndexer(shared, CHAIN, DIAMOND);
    armPassPosture(shared.d1 as unknown as D1Database, [CHAIN], () => 'b', () => NOW);
    const env = { ...base, ...flags, DB: shared.d1, KEEPER_DB: keeper.d1 } as unknown as Env;
    await recordedRun(
      slot.name,
      () => slot.run(env, { scheduledTimeMs: NOW * 1000, deadlineMs: Date.now() + 5_000 }),
      (runner, on) => reportPassPosture(runner, on, slot.cadenceMinutes * 60),
    );
    expect(rows().map((r) => [r.pass, r.armed])).toEqual([
      ['fallbackEnd', fallback],
      ['parkedRelease', heldLeg],
      ['positionUpkeep', position],
      ['priceDayFill', days],
      ['priceSilence', silence],
    ]);
    const run = keeper.db.prepare('SELECT switch, held_by, ended FROM keeper_pass_run').get() as { switch: string; held_by: string | null; ended: string };
    expect(run.switch).toBe(position + fallback + heldLeg + silence + days > 0 ? 'on' : 'off');
    expect(run.ended).toBe(position + fallback + heldLeg + silence + days > 0 ? 'done' : 'switched-off');
    if (position === 1 && fallback === 0) expect(run.held_by).toMatch(/^fallbackEnd: FALLBACK_END_ENABLED/);
    if (position === 1 && fallback === 1 && heldLeg === 0) expect(run.held_by).toMatch(/^parkedRelease: PARKED_RELEASE_ENABLED/);
    if (position === 1 && heldLeg === 1 && silence === 0) expect(run.held_by).toMatch(/^priceSilence: PRICE_SILENCE_ENABLED/);
    if (position === 1 && silence === 1 && days === 0) expect(run.held_by).toMatch(/^priceDayFill: PRICE_DAY_FILL_ENABLED/);
  });
});

describe('one switch judgement per pass', () => {
  // `passIsArmed` records a runner's switch under its name, so a second call
  // inside a runner (for a step of it) would report a runner that does not
  // exist. A step's flag goes through `subStepArmed`.
  function sources(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? sources(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : [],
    );
  }
  it('no source file outside keeper.ts calls passIsArmed more than once', () => {
    const src = join(__dirname, '..', 'src');
    const over = sources(src)
      .filter((f) => !f.endsWith(join('src', 'keeper.ts')))
      .map((f) => [f, (readFileSync(f, 'utf8').match(/\bpassIsArmed\(/g) ?? []).length] as const)
      .filter(([, n]) => n > 1);
    expect(over).toEqual([]);
  });
});
