/**
 * #4584 — `GET /health/keeper`: the keeper's per-pass posture, with the
 * staleness rule applied here (a row older than max(15 min, 3 x interval)
 * reads `unknown`), an unrecognised value read as `unknown`, and a read
 * failure (the table missing before migration 0154) answered 503 uncached.
 */
import { readFileSync } from 'node:fs';
import { createSqliteD1 } from './helpers/sqliteD1';
import { describe, expect, it } from 'vitest';
import { handleKeeperSteps, handleKeeperHealth, readKeeperHealth, staleAfterSeconds } from '../src/keeperHealth';

type Row = Record<string, unknown>;

function fakeDb(rows: Row[] | Error) {
  const seen: { sql: string; binds: unknown[] }[] = [];
  return {
    seen,
    prepare(sql: string) {
      return {
        bind(...binds: unknown[]) {
          return {
            async all<T>() {
              seen.push({ sql, binds });
              if (rows instanceof Error) throw rows;
              return { results: rows.filter((r) => r.chain_id === binds[0]) as T[] };
            },
          };
        },
      };
    },
  };
}

const NOW = 1_800_000_000;

describe('keeper health', () => {
  it('bounds staleness at max(15 minutes, 3 intervals)', () => {
    expect(staleAfterSeconds(60)).toBe(900);
    expect(staleAfterSeconds(600)).toBe(1800);
    expect(staleAfterSeconds(null)).toBe(900);
    expect(staleAfterSeconds(-5)).toBe(900);
  });

  it('states each row, and reads a stale or unrecognised row as unknown', async () => {
    const db = fakeDb([
      { chain_id: 84532, pass: 'standingInstructions', armed: 'present', interval_sec: 60, reported_at: NOW - 100, build: 'abc123' },
      { chain_id: 84532, pass: 'exitRunner', armed: 'absent', interval_sec: 60, reported_at: NOW - 899, build: null },
      { chain_id: 84532, pass: 'matcher', armed: 'present', interval_sec: 60, reported_at: NOW - 901, build: 'abc123' },
      { chain_id: 84532, pass: 'periodicSettle', armed: 'present', interval_sec: 600, reported_at: NOW - 1700, build: '' },
      { chain_id: 84532, pass: 'graceDefault', armed: 'maybe', interval_sec: 60, reported_at: NOW, build: 'abc123' },
      { chain_id: 84532, pass: 'autoLifecycle', armed: 1, interval_sec: 60, reported_at: NOW + 30, build: 'abc123' },
      { chain_id: 84532, pass: 'broken', armed: 'present', interval_sec: 60, reported_at: null, build: 'abc123' },
      { chain_id: 421614, pass: 'matcher', armed: 'present', interval_sec: 60, reported_at: NOW, build: 'x' },
    ]);
    const h = await readKeeperHealth(db, 84532, NOW);
    expect(h.chainId).toBe(84532);
    expect(h.reportedAt).toBe(NOW + 30);
    const by = Object.fromEntries(h.rows.map((r) => [r.pass, r]));
    expect(by.standingInstructions).toEqual({ pass: 'standingInstructions', armed: 'present', reportedAt: NOW - 100, build: 'abc123' });
    expect(by.exitRunner.armed).toBe('absent');
    expect(by.exitRunner.build).toBeNull();
    expect(by.matcher.armed).toBe('unknown');
    expect(by.periodicSettle.armed).toBe('present');
    expect(by.periodicSettle.build).toBeNull();
    expect(by.graceDefault.armed).toBe('unknown');
    expect(by.autoLifecycle.armed).toBe('unknown');
    expect(by.broken).toBeUndefined();
    expect(h.rows).toHaveLength(6);
  });

  it('answers no rows with a null time', async () => {
    const h = await readKeeperHealth(fakeDb([]), 1, NOW);
    expect(h).toEqual({ chainId: 1, reportedAt: null, rows: [] });
  });

  it('refuses a missing or malformed chainId', async () => {
    for (const q of ['', '?chainId=', '?chainId=0', '?chainId=abc', '?chainId=-1']) {
      const res = await handleKeeperHealth(new Request(`https://x/health/keeper${q}`), fakeDb([]), () => NOW);
      expect(res.status).toBe(400);
    }
  });

  it('serves the posture with a short public cache', async () => {
    const db = fakeDb([{ chain_id: 8453, pass: 'exitRunner', armed: 'present', interval_sec: 60, reported_at: NOW, build: 'b' }]);
    const res = await handleKeeperHealth(new Request('https://x/health/keeper?chainId=8453'), db, () => NOW);
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=60');
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(await res.json()).toEqual({ chainId: 8453, reportedAt: NOW, rows: [{ pass: 'exitRunner', armed: 'present', reportedAt: NOW, build: 'b' }] });
    expect(db.seen[0].binds).toEqual([8453]);
  });

  it('answers 503, uncached, when the table cannot be read', async () => {
    const res = await handleKeeperHealth(
      new Request('https://x/health/keeper?chainId=8453'),
      fakeDb(new Error('no such table: keeper_pass_posture')),
      () => NOW,
    );
    expect(res.status).toBe(503);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });
});

describe('matcher roll scan status', () => {
  const req = new Request('https://indexer.example/keeper/steps?chainId=84532');
  it('reports only fresh armed observations and never caches a call', async () => {
    const db = fakeDb([[100,1], [99,1], [999,0], [1001,1]].map(([observed_at, armed]) =>
      ({ chain_id: 84532, pass: 'matcher', step: 'roll', diamond: '0xabc', observed_at, armed })));
    const response = await handleKeeperSteps(req, db, 1000);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const body = await response.json() as { steps: {running: boolean}[] };
    expect(body.steps.map((s) => s.running)).toEqual([true, false, false, false]);
    expect(db.seen[0]!.binds).toEqual([84532]);
    expect(db.seen[0]!.sql).toContain('reset_pending = 0');
  });
  it('carries the named reason a step is not running, and publishes nothing but a known code (#4855)', async () => {
    const rows = [['GAS_PRICE_UNAVAILABLE', 0], [null, 1], ['rpc https://secret.example down', 0], [undefined, 1]].map(
      ([reason, armed]) => ({ chain_id: 84532, pass: 'matcher', step: 'roll', diamond: '0xabc', observed_at: 990, armed, reason }));
    const body = await (await handleKeeperSteps(req, fakeDb(rows), 1000)).json() as { steps: { reason: unknown }[] };
    expect(body.steps.map((s) => s.reason)).toEqual(['GAS_PRICE_UNAVAILABLE', null, null, null]);
  });
  it('judges a step late by its own interval, and by the floor when it has none (#4537)', async () => {
    // Scanned every 30 minutes: late after 90, not after 15.
    const row = (observed_at: number, interval_sec?: number | null) => ({ chain_id: 84532, pass: 'graceDefault', step: 'basket default', diamond: '0xabc', observed_at, armed: 1, interval_sec });
    const now = 100_000;
    const rows = [row(now - 5400, 1800), row(now - 5401, 1800), row(now - 901, null), row(now - 901), row(now - 900, 60)];
    const body = await (await handleKeeperSteps(req, fakeDb(rows), now)).json() as { staleAfterSeconds: number; steps: { running: boolean; staleAfterSeconds: number }[] };
    expect(body.steps.map((s) => s.running)).toEqual([true, false, false, false, true]);
    expect(body.steps.map((s) => s.staleAfterSeconds)).toEqual([5400, 5400, 900, 900, 900]);
    expect(body.staleAfterSeconds).toBe(900);
  });
  it('distinguishes unavailable data and invalid chain ids', async () => {
    expect((await handleKeeperSteps(req, fakeDb(new Error('missing table')))).status).toBe(503);
    expect((await handleKeeperSteps(new Request('https://example.com/keeper/steps'), fakeDb([]))).status).toBe(400);
  });
});

it('reports independent loan scans for the settled deployment, and the switch decision apart from them', async () => {
  const h = createSqliteD1(['0063_indexer_deployment', '0154_keeper_pass_posture', '0159_keeper_step_status', '0160_keeper_step_reason'].map((name) =>
    readFileSync(new URL(`../migrations/${name}.sql`, import.meta.url), 'utf8')));
  h.db.prepare("INSERT INTO indexer_deployment VALUES (84532, '0xABC', 1, 1, 0, 0)").run();
  const put = h.db.prepare('INSERT OR REPLACE INTO keeper_step_status (chain_id, pass, step, diamond, observed_at, armed) VALUES (84532, ?, ?, ?, ?, ?)');
  put.run('matcher', 'roll', '0xabc', NOW, 1);
  put.run('matcher', 'recommit', '0xabc', NOW, 0);
  put.run('standingInstructions', 'payments', '0xabc', NOW, 1);
  put.run('autoLifecycle', 'extend', '0xabc', NOW, 0);
  put.run('matcher', 'extend', '0xabc', NOW, 1);
  put.run('standingInstructions', 'topUp', '0xold', NOW, 1);
  const steps = async () => (await (await handleKeeperSteps(
    new Request('https://x/keeper/steps?chainId=84532'), h.d1, NOW,
  )).json() as { steps: {step: string; running: boolean}[] }).steps.map(x => [x.step, x.running]);
  const posture = async () => (await readKeeperHealth(h.d1, 84532, NOW)).rows.find(r => r.pass === 'standingInstructions')?.armed;
  expect(await steps()).toEqual([['extend', false], ['recommit', false], ['roll', true], ['payments', true]]);
  // A step report alone is not a switch decision.
  expect(await posture()).toBeUndefined();
  const report = h.db.prepare('INSERT OR REPLACE INTO keeper_pass_posture VALUES (84532, ?, ?, 60, ?, ?)');
  report.run('standingInstructions', 1, NOW, 'b1');
  expect(await posture()).toBe('present');
  put.run('standingInstructions', 'topUp', '0xabc', NOW - 901, 1);
  expect((await steps()).at(-1)).toEqual(['topUp', false]);
  put.run('standingInstructions', 'topUp', '0xabc', NOW, 0);
  expect(await posture()).toBe('unknown');
  put.run('standingInstructions', 'topUp', '0xabc', NOW - 901, 0);
  expect(await posture()).toBe('present');
  put.run('standingInstructions', 'topUp', '0xold', NOW, 0);
  expect(await posture()).toBe('present');
  put.run('standingInstructions', 'topUp', '0xabc', NOW, 1);
  expect(await posture()).toBe('present');
  // #4537: each basket step is published under its own pass, and no other.
  const baskets = [['liquidator', 'basket liquidation'], ['graceDefault', 'basket default'], ['periodicSettle', 'basket interest'], ['exitRunner', 'basket exit']];
  for (const [pass, step] of baskets) put.run(pass, step, '0xabc', NOW, 1);
  put.run('matcher', 'basket default', '0xabc', NOW, 1);
  expect((await steps()).filter(([step]) => step.startsWith('basket')).map(([step]) => step).sort()).toEqual(baskets.map(([, step]) => step).sort());
  put.run('protectedAccount', 'owner alerts', '0xabc', NOW, 1);
  put.run('matcher', 'owner alerts', '0xabc', NOW, 1);
  expect((await steps()).filter(([step]) => step === 'owner alerts')).toEqual([['owner alerts', true]]);
  put.run('protectedAccount', 'owner alerts', '0xabc', NOW, 0);
  expect(await steps()).toContainEqual(['owner alerts', false]);
  h.db.prepare('UPDATE indexer_deployment SET reset_pending = 1').run();
  expect(await steps()).toEqual([]);
  expect(await posture()).toBeUndefined();
});
