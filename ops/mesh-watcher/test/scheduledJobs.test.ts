/**
 * A watch that stops is noticed: the Worker looks at the scheduled jobs on
 * GitHub, ends a tick that could not do its work as a failure, and says
 * when a tick last did its work.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index';
import type { MeshObservation } from '../src/invariants';
import { observeMesh } from '../src/mesh';
import { JOB_ALERT_CODES, UNWATCHED_JOBS, WATCHED_JOBS, lateAfterHours } from '../src/scheduledJobs';

vi.mock('../src/mesh', async (original) => ({
  ...(await original<typeof import('../src/mesh')>()),
  observeMesh: vi.fn(),
}));

const DDL = readdirSync(new URL('../migrations/', import.meta.url))
  .sort()
  .map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'))
  .join('\n');

type SqlValue = number | string | null;

function d1() {
  const db = new DatabaseSync(':memory:');
  db.exec(DDL);
  const make = (sql: string, args: SqlValue[]) => ({
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    first: async () => db.prepare(sql).get(...args) ?? null,
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...args).changes) } }),
    __exec: () => db.prepare(sql).all(...args),
  });
  const binding = {
    prepare: (sql: string) => ({ bind: (...args: SqlValue[]) => make(sql, args), ...make(sql, []) }),
    batch: async (stmts: Array<{ __exec: () => unknown }>) => stmts.map((s) => ({ results: s.__exec() })),
  };
  return { db, binding: binding as unknown as D1Database };
}

const HOUR = 3_600_000;
const FIRST_OF_HOUR = 500_000 * HOUR;

const quietMesh: MeshObservation = {
  canonicalChainId: 84532,
  expectedChainIds: [84532],
  rotation: [84532],
  observedChainId: 84532,
  books: [],
  freshLocals: new Map(),
  allLocals: new Map(),
  gaps: [],
  membershipCurrent: true,
};

let sent: string[] = [];
let github: string[] = [];
let telegramAccepts = true;
/** Hours since each job's last scheduled run; a job not named ran an hour ago. */
let ages: Record<string, number> = {};
let switchedOff: string[] = [];
let githubStatus = 200;

beforeEach(() => {
  sent = [];
  github = [];
  telegramAccepts = true;
  ages = {};
  switchedOff = [];
  githubStatus = 200;
  vi.mocked(observeMesh).mockResolvedValue(quietMesh);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('fetch', async (url: string, init?: { body?: string }) => {
    if (url.startsWith('https://api.github.com/')) {
      github.push(url);
      if (githubStatus !== 200) return new Response('limit', { status: githubStatus });
      const run = /workflows\/([^/]+)\/runs\?/.exec(url);
      if (run) {
        const age = ages[run[1]!] ?? 1;
        return Response.json({
          workflow_runs: [{ run_started_at: new Date(Date.now() - age * HOUR).toISOString() }],
        });
      }
      return Response.json({
        workflows: WATCHED_JOBS.map((j) => ({
          path: `.github/workflows/${j.file}`,
          state: switchedOff.includes(j.file) ? 'disabled_manually' : 'active',
        })),
      });
    }
    if (telegramAccepts) sent.push((JSON.parse(init!.body!) as { text: string }).text);
    return new Response('{}', { status: telegramAccepts ? 200 : 500 });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const env = (DB: D1Database) => ({
  DB,
  CANONICAL_CHAIN_ID: '84532',
  TG_OPS_BOT_TOKEN: 't',
  TG_OPS_CHAT_ID: '1',
});

async function fire(e: ReturnType<typeof env>, scheduledTime: number): Promise<void> {
  const waits: Promise<unknown>[] = [];
  await worker.scheduled(
    { cron: '*/5 * * * *', scheduledTime } as ScheduledController,
    e,
    { waitUntil: (p: Promise<unknown>) => waits.push(p) } as unknown as ExecutionContext,
  );
  await Promise.all(waits);
}

const health = async (e: ReturnType<typeof env>) =>
  (await worker.fetch(new Request('https://w.example/health'), e)).json();

describe('the scheduled jobs on GitHub are looked at', () => {
  it('tells a job whose last scheduled run is too old, and when it ran', async () => {
    ages['backup-ledger.yml'] = 40;
    await fire(env(d1().binding), FIRST_OF_HOUR);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('backup-ledger.yml');
    expect(sent[0]).toContain('Last scheduled run');
  });

  it('says nothing while every job ran in time, with one call per job and one list', async () => {
    ages['backup-ledger.yml'] = 29;
    await fire(env(d1().binding), FIRST_OF_HOUR);
    expect(sent).toEqual([]);
    expect(github).toHaveLength(WATCHED_JOBS.length + 1);
    for (const url of github.filter((u) => u.includes('/runs?'))) {
      expect(url).toContain('event=schedule&branch=main&status=completed&per_page=1');
    }
  });

  it('looks once an hour, on the first tick', async () => {
    await fire(env(d1().binding), FIRST_OF_HOUR + 5 * 60_000);
    expect(github).toEqual([]);
  });

  it('tells a job that is switched off', async () => {
    switchedOff = ['cert-watch.yml'];
    await fire(env(d1().binding), FIRST_OF_HOUR);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('switched off');
  });

  it('keeps a told job told through the ticks in between, and tells it anew after a recovery', async () => {
    const e = env(d1().binding);
    ages['deploy-lag.yml'] = 20;
    await fire(e, FIRST_OF_HOUR);
    await fire(e, FIRST_OF_HOUR + 5 * 60_000);
    await fire(e, FIRST_OF_HOUR + HOUR);
    expect(sent).toHaveLength(1);
    ages = {};
    await fire(e, FIRST_OF_HOUR + 2 * HOUR);
    ages['deploy-lag.yml'] = 20;
    await fire(e, FIRST_OF_HOUR + 3 * HOUR);
    expect(sent).toHaveLength(2);
  });

  it('keeps a told job told while GitHub cannot be read, and says that after six hours', async () => {
    const e = env(d1().binding);
    ages['deploy-lag.yml'] = 20;
    await fire(e, FIRST_OF_HOUR);
    githubStatus = 403;
    for (let h = 1; h <= 6; h += 1) await fire(e, FIRST_OF_HOUR + h * HOUR);
    expect(sent).toHaveLength(1);
    await fire(e, FIRST_OF_HOUR + 7 * HOUR);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toContain('could not be read');
    githubStatus = 200;
    await fire(e, FIRST_OF_HOUR + 8 * HOUR);
    expect(sent).toHaveLength(2);
  });

  it('allows twice the interval the job is scheduled at, plus six hours', () => {
    const dir = new URL('../../../.github/workflows/', import.meta.url);
    const intervalHours = (file: string) => {
      const crons = [...readFileSync(new URL(file, dir), 'utf8').matchAll(/^\s*- cron: '([^']+)'/gm)];
      expect(crons, file).toHaveLength(1);
      const [minute, hour, ...rest] = crons[0]![1]!.split(' ');
      expect(rest, file).toEqual(['*', '*', '*']);
      if (hour === '*') return 1 / minute!.split(',').length;
      const step = /^\*\/(\d+)$/.exec(hour!);
      return step ? Number(step[1]) : 24 / hour!.split(',').length;
    };
    for (const job of WATCHED_JOBS) {
      expect(job.everyHours, job.file).toBe(intervalHours(job.file));
      expect(lateAfterHours(job)).toBe(job.file === 'backup-ledger.yml' ? 30 : 2 * job.everyHours + 6);
    }
  });

  it('names every scheduled job that reports through the alert job', () => {
    const dir = new URL('../../../.github/workflows/', import.meta.url);
    const reporting = readdirSync(dir).filter((f) => {
      const text = readFileSync(new URL(f, dir), 'utf8');
      return /^\s*- cron:/m.test(text) && /uses: \.\/\.github\/workflows\/(alert-issue|launch-check-chain)\.yml/.test(text);
    });
    expect(reporting.sort()).toEqual(
      [...WATCHED_JOBS.map((j) => j.file), ...Object.keys(UNWATCHED_JOBS)].sort(),
    );
  });

  it('does not let the mesh tick forget its alerts', () => {
    expect(JOB_ALERT_CODES).toEqual(['job-not-running', 'job-watch-unreadable']);
  });
});

describe('a tick that could not do its work ends as a failure', () => {
  it('fails on a tick that could not complete', async () => {
    vi.mocked(observeMesh).mockRejectedValueOnce(new Error('boom'));
    await expect(fire(env(d1().binding), FIRST_OF_HOUR + 5 * 60_000)).rejects.toThrow(/failed/);
  });

  it('fails on a rejected message', async () => {
    telegramAccepts = false;
    ages['cert-watch.yml'] = 99;
    await expect(fire(env(d1().binding), FIRST_OF_HOUR)).rejects.toThrow(/rejected/);
  });

  it('fails with no alert destination', async () => {
    const e = { ...env(d1().binding), TG_OPS_BOT_TOKEN: '' };
    await expect(fire(e, FIRST_OF_HOUR)).rejects.toThrow(/destination/);
  });

  it('fails on storage that cannot be used', async () => {
    const { db, binding } = d1();
    db.exec('DROP TABLE streak_state');
    await expect(fire(env(binding), FIRST_OF_HOUR)).rejects.toThrow(/storage/);
  });

  it('does not fail for a reading that is missing', async () => {
    vi.mocked(observeMesh).mockResolvedValueOnce({
      ...quietMesh,
      gaps: [{ chainId: 84532, reason: 'no-rpc', source: 'base-books', detail: 'x' }],
    });
    await expect(fire(env(d1().binding), FIRST_OF_HOUR)).resolves.toBeUndefined();
  });
});

describe('GET /health says when a scheduled tick last did its work', () => {
  it('moves on a scheduled tick that worked, and on nothing else', async () => {
    const e = env(d1().binding);
    expect(await health(e)).toEqual({ lastCompletedAt: null });
    await worker.fetch(
      new Request('https://w.example/run', { method: 'POST', headers: { authorization: 'Bearer r' } }),
      { ...e, WATCHER_RUN_TOKEN: 'r' },
    );
    expect(await health(e)).toEqual({ lastCompletedAt: null });
    vi.mocked(observeMesh).mockRejectedValueOnce(new Error('boom'));
    await fire(e, FIRST_OF_HOUR).catch(() => {});
    expect(await health(e)).toEqual({ lastCompletedAt: null });
    await fire(e, FIRST_OF_HOUR + 5 * 60_000);
    const body = (await health(e)) as { lastCompletedAt: string };
    expect(Object.keys(body)).toEqual(['lastCompletedAt']);
    expect(Date.now() - Date.parse(body.lastCompletedAt)).toBeLessThan(60_000);
  });

  it('stays still after a failed hourly pass until that pass succeeds', async () => {
    const e = env(d1().binding);
    telegramAccepts = false;
    ages['cert-watch.yml'] = 99;
    await expect(fire(e, FIRST_OF_HOUR)).rejects.toThrow(/rejected/);
    // The quiet mesh ticks in between do not stand for the hourly pass.
    await fire(e, FIRST_OF_HOUR + 5 * 60_000);
    await fire(e, FIRST_OF_HOUR + 10 * 60_000);
    expect(await health(e)).toEqual({ lastCompletedAt: null });
    telegramAccepts = true;
    await fire(e, FIRST_OF_HOUR + 60 * 60_000);
    const body = (await health(e)) as { lastCompletedAt: string | null };
    expect(body.lastCompletedAt).not.toBeNull();
  });

  it.each([
    ['moves', 69, true],
    ['stays still', 71, false],
  ])('%s when the last successful hourly pass was %i minutes ago', async (_, minutes, moves) => {
    const { db, binding } = d1();
    const at = Math.floor(Date.now() / 1000) - minutes * 60;
    db.exec(`INSERT INTO tick_heartbeat (id, completed_at) VALUES ('job-watch', ${at})`);
    const e = env(binding);
    // Only later ticks: the hourly pass never ran.
    await fire(e, FIRST_OF_HOUR + 5 * 60_000);
    const body = (await health(e)) as { lastCompletedAt: string | null };
    expect(body.lastCompletedAt !== null).toBe(moves);
  });

  it('answers 503 when the store cannot be read', async () => {
    const { db, binding } = d1();
    db.exec('DROP TABLE tick_heartbeat');
    const res = await worker.fetch(new Request('https://w.example/health'), env(binding));
    expect(res.status).toBe(503);
  });
});
