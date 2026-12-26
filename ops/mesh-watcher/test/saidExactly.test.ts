/**
 * The watcher says exactly what it saw: only a complete, current reading
 * changes or clears stored state; one record of what happened to each
 * message feeds health and the notice; settings and options are read
 * strictly.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WATCHED_VIEW_FACETS } from '../src/abi';
import abiReaders from '../src/abiReaders.json';
import { deliverFindings } from '../src/deliver';
import { readConfig } from '../src/env';
import { classify } from '../src/errors';
import { eventStartWrites, scanEvents, WATCHED_EVENT_ENTRIES, type EventClient } from '../src/eventAlerts';
import { makeFinding } from '../src/finding';
import worker from '../src/index';
import type { BaseChainBooks, MeshObservation } from '../src/invariants';
import { READS_BEHIND } from '../src/judged';
import { observeMesh } from '../src/mesh';
import { runTick } from '../src/runner';
import { AlertStore } from '../src/store';
import { main as abiSubsetMain } from '../scripts/abi-subset.mjs';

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

const CANONICAL = 84532;
const MIRROR = 421614;

/** Books whose commit identity is broken: one critical finding. */
function brokenBooks(): BaseChainBooks {
  return {
    chainId: MIRROR,
    reported: 1000n,
    consumed: 400n,
    avail: 700n,
    attributed: 900n,
    retired: 250n,
    released: 100n,
    outstanding: 151n,
    repat: { netDraw: 0n, lifetimeReleased: 0n },
    keeperDraw: 0n,
    recycledAcked: 0n,
  };
}

function observation(o: Partial<MeshObservation> = {}): MeshObservation {
  return {
    canonicalChainId: CANONICAL,
    expectedChainIds: [CANONICAL, MIRROR],
    rotation: [CANONICAL, MIRROR],
    observedChainId: MIRROR,
    books: [brokenBooks()],
    freshLocals: new Map(),
    allLocals: new Map(),
    gaps: [],
    membershipCurrent: true,
    ...o,
  };
}

let sent: string[] = [];
let accept: (text: string) => boolean = () => true;

beforeEach(() => {
  sent = [];
  accept = () => true;
  vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
    const text = (JSON.parse(init.body) as { text: string }).text;
    const ok = accept(text);
    if (ok) sent.push(text);
    return new Response(ok ? '{}' : 'no', { status: ok ? 200 : 500 });
  });
});
afterEach(() => vi.unstubAllGlobals());

const env = (DB: D1Database) => ({
  DB,
  CANONICAL_CHAIN_ID: String(CANONICAL),
  TG_OPS_BOT_TOKEN: 't',
  TG_OPS_CHAT_ID: '1',
});

const cron = (scheduledTimeMs: number) => ({
  scope: { kind: 'cron' as const, cron: '*/5 * * * *', scheduledTimeMs },
});

describe('stored state changes only on a complete, current reading', () => {
  it('does not forget a sent alert when the reading that would show it failed', async () => {
    const { binding } = d1();
    const mocked = vi.mocked(observeMesh);
    mocked.mockResolvedValueOnce(observation());
    await runTick(env(binding), cron(300_000));
    mocked.mockResolvedValueOnce(
      observation({ books: [], gaps: [{ chainId: MIRROR, reason: 'no-rpc', source: 'base-books', detail: 'x' }] }),
    );
    await runTick(env(binding), cron(600_000));
    mocked.mockResolvedValueOnce(observation());
    await runTick(env(binding), cron(900_000));
    expect(sent.filter((t) => t.includes('outstanding + retired'))).toHaveLength(1);
  });

  it('removes nothing on a membership read from a stale head', async () => {
    const { db, binding } = d1();
    db.exec("INSERT INTO streak_state (chain_id, signal, marker, streak, updated_at) VALUES (97, 'stuck-settlement', 'm', 3, 0)");
    vi.mocked(observeMesh).mockResolvedValueOnce(observation({ membershipCurrent: false }));
    await runTick(env(binding), cron(300_000));
    expect(db.prepare('SELECT COUNT(*) AS n FROM streak_state WHERE chain_id = 97').get()).toEqual({ n: 1 });
  });

  it('counts one scheduled time once', async () => {
    const { db, binding } = d1();
    vi.mocked(observeMesh).mockResolvedValue(observation());
    await runTick(env(binding), cron(300_000));
    await runTick(env(binding), cron(300_000));
    expect(db.prepare("SELECT streak FROM streak_state WHERE signal = 'stuck-settlement'").get()).toEqual({ streak: 1 });
  });
});

const ADDRESS = `0x${'11'.repeat(20)}` as const;
const quietClient = {
  getBlock: async () => ({ number: 1_000_000n }),
  getLogs: async () => [],
  multicall: async () => [],
} as unknown as EventClient;

const scanInput = (cursors: ReadonlyMap<string, { nextBlock: bigint; notified: boolean; address?: string | null }>) => ({
  client: quietClient,
  chainId: CANONICAL,
  addresses: { timelock: ADDRESS },
  deployBlock: 900_000n,
  cursors,
  logRange: 5_000n,
  initialLookback: 20_000n,
  labels: new Map<string, string>(),
});

describe('event positions', () => {
  it('starts afresh when the watched address changed', async () => {
    const scan = await scanEvents(
      scanInput(new Map([['timelock', { nextBlock: 999_000n, notified: true, address: `0x${'22'.repeat(20)}` }]])),
    );
    expect(scan.scans[0]!.from).toBe(980_000n);
    expect(scan.findings[0]!.detail).toContain('address changed');
  });

  it('keeps a position without an address only when it is at or after the deploy block', async () => {
    const kept = await scanEvents(scanInput(new Map([['timelock', { nextBlock: 999_000n, notified: true }]])));
    expect(kept.scans[0]!.from).toBe(999_000n);
    const old = await scanEvents(scanInput(new Map([['timelock', { nextBlock: 100n, notified: true }]])));
    expect(old.scans[0]!.from).toBe(980_000n);
  });

  it('fixes the first start block even when that first read is refused', async () => {
    const { binding } = d1();
    const store = new AlertStore(binding);
    const tick = async (head: bigint, refused: boolean) => {
      const cursors = await store.loadEventCursors(CANONICAL);
      const client = {
        ...quietClient,
        getBlock: async () => ({ number: head }),
        getLogs: async () => {
          if (refused) throw new Error('refused');
          return [];
        },
      } as unknown as EventClient;
      const scan = await scanEvents({
        ...scanInput(cursors.ok ? cursors.value : new Map()),
        client,
        deployBlock: null,
      });
      await store.commit(eventStartWrites(CANONICAL, scan, 1));
      return scan;
    };
    await tick(1_000_000n, true);
    const second = await tick(1_002_000n, false);
    expect(second.scans[0]!.from).toBe(980_000n);
  });

  it('stores the first start block once, and never moves it', async () => {
    const { db, binding } = d1();
    const store = new AlertStore(binding);
    const op = { kind: 'startEventCursor' as const, chainId: CANONICAL, contract: 'timelock', address: ADDRESS, nextBlock: 5n, at: 1 };
    await store.commit([op]);
    await store.commit([{ ...op, nextBlock: 9n }]);
    expect(db.prepare('SELECT next_block FROM event_cursor').get()).toEqual({ next_block: 5 });
    await store.commit([{ ...op, address: `0x${'22'.repeat(20)}`, nextBlock: 9n }]);
    expect(db.prepare('SELECT next_block FROM event_cursor').get()).toEqual({ next_block: 9 });
  });
});

const finding = (code: string) =>
  makeFinding({ code, variant: 'x', severity: 'critical', chainId: MIRROR, title: code, detail: code, identity: [code] });

describe('one record of delivery', () => {
  const deliver = (binding: D1Database, extra: Partial<Parameters<typeof deliverFindings>[0]> = {}) =>
    deliverFindings({
      store: new AlertStore(binding),
      telegram: { token: 't', chatId: '1' },
      findings: [finding('commit-identity')],
      repeatSeconds: 60,
      now: 1,
      dedupAvailable: true,
      writes: [],
      probeText: 'probe',
      format: (f) => f.title,
      ...extra,
    });

  it('a rejected finding is not verified by an accepted probe', async () => {
    accept = (t) => t === 'probe';
    const report = await deliver(d1().binding);
    expect(report).toMatchObject({ attempted: 2, accepted: 1, rejected: 1, probe: true, verified: false });
  });

  it('the storage notice names only the part that failed', async () => {
    const { db, binding } = d1();
    db.exec('DROP TABLE streak_state');
    const report = await deliver(binding, {
      writes: [{ kind: 'saveStreak', signal: 's', chainId: 1, state: { marker: 'm', streak: 1 }, at: 1 }],
    });
    expect(report.storage.streaks).not.toBeNull();
    expect(report.storage.dedupe).toBeNull();
    const notice = sent.find((t) => t.includes('storage is degraded'))!;
    expect(notice).toContain('windowed advisories');
    expect(notice).not.toContain('duplicates');
  });
});

describe('what a tick says', () => {
  it('counts missing readings, and tells a second failing contract apart', async () => {
    const { binding } = d1();
    const gap = (mark: string) => ({ chainId: MIRROR, reason: 'no-rpc' as const, source: 'event-logs' as const, detail: mark, mark });
    vi.mocked(observeMesh).mockResolvedValueOnce(observation({ books: [], gaps: [gap('timelock:http')] }));
    const first = await runTick(env(binding), cron(300_000));
    expect(first.unhealthyBecause.join()).toContain('1 reading(s) missing');
    vi.mocked(observeMesh).mockResolvedValueOnce(observation({ books: [], gaps: [gap('sanctionsList:http,timelock:http')] }));
    await runTick(env(binding), cron(600_000));
    expect(sent).toHaveLength(2);
  });

  it('reports a failed tick alert that was rejected as not verified', async () => {
    accept = () => false;
    vi.mocked(observeMesh).mockRejectedValueOnce(new Error('boom'));
    const summary = await runTick(env(d1().binding), cron(300_000));
    expect(summary.deliveryVerified).toBe(false);
  });
});

describe('strict input', () => {
  it.each(['', '  ', '1.5', '1e3', '-1', '0', '99999999999999999999'])('refuses STUCK_WINDOW_TICKS %j', (raw) => {
    expect(() => readConfig({ CANONICAL_CHAIN_ID: '84532', STUCK_WINDOW_TICKS: raw } as never)).toThrow(
      'STUCK_WINDOW_TICKS',
    );
  });

  it.each(['', '  ', '-1', '0x10'])('refuses BUCKET_COVERAGE_TOLERANCE_WEI %j', (raw) => {
    expect(() =>
      readConfig({ CANONICAL_CHAIN_ID: '84532', BUCKET_COVERAGE_TOLERANCE_WEI: raw } as never),
    ).toThrow('BUCKET_COVERAGE_TOLERANCE_WEI');
  });

  it('refuses a repeat interval and a canonical chain id it cannot read', () => {
    expect(() => readConfig({ CANONICAL_CHAIN_ID: '84532', ALERT_REPEAT_SECONDS: 'x' } as never)).toThrow('ALERT_REPEAT_SECONDS');
    expect(() => readConfig({ CANONICAL_CHAIN_ID: '4294967296' } as never)).toThrow('CANONICAL_CHAIN_ID');
  });

  it.each(['?chain=', '?chain=0', '?chain=4294967296', '?chain=1&chain=2', '?chian=1', '?chain=1&x=1'])(
    'refuses POST /run%s before reading any binding',
    async (query) => {
      const get = vi.fn(async () => 'x');
      const res = await worker.fetch(
        new Request(`https://w.example/run${query}`, { method: 'POST', headers: { authorization: 'Bearer k' } }),
        { WATCHER_RUN_TOKEN: 'k', TG_OPS_BOT_TOKEN: { get } } as never,
      );
      expect(res.status).toBe(400);
      expect(get).not.toHaveBeenCalled();
    },
  );

  it('lets a revert, an RPC code and an HTTP status win over words in the text', () => {
    const http = Object.assign(new Error('gateway timeout'), { status: 504 });
    const rpc = Object.assign(new Error('request timed out upstream'), { name: 'RpcRequestError', code: -32000 });
    const revert = new Error('execution reverted: deadline');
    expect(classify(http).kind).toBe('http');
    expect(classify(rpc).kind).toBe('rpc-error');
    expect(classify(revert).kind).toBe('contract-revert');
    expect(classify(Object.assign(new Error('took too long'), { name: 'TimeoutError' })).kind).toBe('timeout');
  });

  it('lists exactly what the readers read', () => {
    expect([...abiReaders].sort()).toEqual(
      [
        ...WATCHED_VIEW_FACETS.map((v) => `${v.facetFile}.function:${v.name}`),
        ...WATCHED_EVENT_ENTRIES.map((e) => `${e.facetFile}.${e.type}:${e.name}`),
      ].sort(),
    );
  });

  it.each([['--writ'], ['--write', '--ad', 'A:b'], ['extra'], ['--check', '--write'], ['--write', '--add']])(
    'the subset script refuses %j and writes nothing',
    (...argv) => {
      const path = new URL('../src/abiSubset.json', import.meta.url);
      const before = readFileSync(path, 'utf8');
      expect(abiSubsetMain(argv)).not.toBe(0);
      expect(readFileSync(path, 'utf8')).toBe(before);
    },
  );
});

describe('the reads behind each finding code', () => {
  it('has a row for every code the tick can raise', () => {
    const source = (name: string) =>
      readFileSync(new URL(`../src/${name}`, import.meta.url), 'utf8');
    const text = source('invariants.ts') + source('runner.ts');
    const codes = new Set(
      [...text.matchAll(/(?:\bcode: |\badd\(\s*|_SIGNAL = )'([a-z-]+)'/g)].map((m) => m[1]!),
    );
    expect(codes.size).toBeGreaterThan(12);
    expect([...codes].filter((code) => !(code in READS_BEHIND))).toEqual([]);
  });
});
