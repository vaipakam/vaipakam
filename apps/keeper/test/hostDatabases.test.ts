/**
 * How a program on the keeper machine opens its two databases
 * (`host/databases.ts`), the way through the keeper's own database service
 * from end to end, and the count of the requests it sends (`host/dbRequests.ts`).
 */
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleRequest } from '../../keeper-db/src/service';
import type { Env as ServiceEnv } from '../../keeper-db/src/env';
import { PRIVATE_DB_ID } from '../scripts/lib/keeper-databases.mjs';
import { classifyDbFailure } from '../src/chainOnly/faultRun';
import { D1HttpError } from '../host/d1Http';
import { databaseStartLine, openDatabases } from '../host/databases';
import { countedDbFetch, createDbRequestWatch, dbAlertLine, perFiveMinutes } from '../host/dbRequests';
import { createKeeperD1, createSharedD1 } from './helpers/schemas';

const ACCOUNT = { CLOUDFLARE_ACCOUNT_ID: '0123456789abcdef0123456789abcdef', D1_DATABASE_ID: 'e5e927cf-56c3-42c7-9820-179a235cc84f', CLOUDFLARE_D1_API_TOKEN: 'account-token' };
const TOKEN = 'k'.repeat(40);
const SERVICE = { KEEPER_DB_SERVICE_URL: 'https://db.example', KEEPER_DB_SERVICE_TOKEN: TOKEN };

/** A fetch that notes where it was sent and answers an empty result. */
function noting() {
  const seen: { url: string; auth: string | null }[] = [];
  const fetchFn = (async (url: RequestInfo | URL, init?: RequestInit) => {
    seen.push({ url: String(url), auth: new Headers(init?.headers).get('authorization') });
    return new Response(JSON.stringify({ success: true, result: [{ results: [], success: true, meta: {} }], errors: [] }));
  }) as typeof fetch;
  return { seen, fetchFn };
}

describe('openDatabases', () => {
  it("opens both on Cloudflare's API with the account settings, the private one by its pinned id", async () => {
    const { seen, fetchFn } = noting();
    const opened = openDatabases(ACCOUNT, fetchFn);
    expect(opened).toMatchObject({ problem: null, route: "Cloudflare's D1 API" });
    await opened.db!.prepare('SELECT 1').all();
    await opened.keeperDb!.prepare('SELECT 1').all();
    expect(seen.map((s) => s.url.split('/database/')[1])).toEqual([`${ACCOUNT.D1_DATABASE_ID}/query`, `${PRIVATE_DB_ID}/query`]);
    expect(seen.every((s) => s.auth === 'Bearer account-token')).toBe(true);
  });

  it('opens both on the service when it is set, and never sends it the account token', async () => {
    for (const vars of [SERVICE, { ...ACCOUNT, ...SERVICE }]) {
      const { seen, fetchFn } = noting();
      const opened = openDatabases(vars, fetchFn);
      expect(opened.problem).toBeNull();
      await opened.db!.prepare('SELECT 1').all();
      await opened.keeperDb!.prepare('SELECT 1').all();
      expect(seen).toEqual([
        { url: 'https://db.example/shared/query', auth: `Bearer ${TOKEN}` },
        { url: 'https://db.example/keeper/query', auth: `Bearer ${TOKEN}` },
      ]);
    }
    expect(openDatabases(SERVICE).route).toBe("the keeper's own database service");
    expect(openDatabases({ ...ACCOUNT, ...SERVICE }).route).toContain('CLOUDFLARE_D1_API_TOKEN is set and not used, so remove it');
  });

  it('opens nothing when the service is half set or its address is wrong, and names no value', () => {
    const cases: Record<string, string>[] = [
      { ...ACCOUNT, KEEPER_DB_SERVICE_URL: 'https://db.example' },
      { ...ACCOUNT, KEEPER_DB_SERVICE_TOKEN: TOKEN },
      ...['http://db.example', 'db.example', 'https://db.example/shared', 'https://u:p@db.example', 'https://db.example/?x=1'].map((url) => ({ ...ACCOUNT, ...SERVICE, KEEPER_DB_SERVICE_URL: url })),
    ];
    for (const vars of cases) {
      const opened = openDatabases(vars);
      expect(opened.db, vars.KEEPER_DB_SERVICE_URL).toBeUndefined();
      expect(opened.keeperDb).toBeUndefined();
      expect(opened.route).toBeNull();
      expect(opened.problem).toMatch(/no database is bound$/);
      expect(opened.problem).not.toMatch(/db\.example|kkkk|account-token/);
    }
  });
});

describe('what a program says of its databases at its start', () => {
  it('names the way, or why there is none', () => {
    expect(databaseStartLine(SERVICE)).toBe("databases: the keeper's own database service");
    expect(databaseStartLine(ACCOUNT)).toBe("databases: Cloudflare's D1 API");
    expect(databaseStartLine({ ...ACCOUNT, CLOUDFLARE_D1_API_TOKEN: '' })).toBe('no databases: CLOUDFLARE_D1_API_TOKEN unset; every run will decline');
    for (const k of ['CLOUDFLARE_ACCOUNT_ID', 'D1_DATABASE_ID']) {
      expect(databaseStartLine({ ...ACCOUNT, [k]: 'mistyped' })).toBe(`no databases: ${k} is not an id; no database is bound; every run will decline`);
    }
  });

  it.each([['keeper-host', []], ['safety-relayer', ['--safety-relayer']], ['auto-pause', ['--auto-pause']]] as const)('%s says it, with a leftover account token named', async (tag, args) => {
    const env = { PATH: process.env.PATH, HOME: process.env.HOME, ...ACCOUNT, ...SERVICE };
    const { stdout } = await promisify(execFile)(process.execPath, ['--import', 'tsx', 'host/main.ts', ...args, '--check'], { cwd: fileURLToPath(new URL('..', import.meta.url)), env });
    expect(stdout).toContain(`[${tag}] databases: the keeper's own database service; CLOUDFLARE_D1_API_TOKEN is set and not used, so remove it\n`);
    expect(stdout).not.toMatch(/kkkk|account-token/);
  }, 60_000);
});

describe('through the service, end to end', () => {
  const service = (over: Partial<ServiceEnv> = {}) => {
    const shared = createSharedD1();
    const priv = createKeeperD1();
    const env: ServiceEnv = { DB: shared.d1 as D1Database, KEEPER_DB: priv.d1 as D1Database, KEEPER_TOKEN: TOKEN, ...over };
    const fetchFn = ((url: string, init: RequestInit) => handleRequest(new Request(url, init), env)) as unknown as typeof fetch;
    return { shared, priv, ...openDatabases(SERVICE, fetchFn) };
  };
  const failure = async (run: Promise<unknown>) => run.then(() => expect.unreachable('it must fail'), (err: unknown) => err as D1HttpError);

  beforeEach(() => void vi.spyOn(console, 'warn').mockImplementation(() => undefined));
  afterEach(() => vi.restoreAllMocks());

  it('reads, writes and batches as the binding does', async () => {
    const { keeperDb } = service();
    const put = keeperDb!.prepare('INSERT INTO keeper_ops_alert (alert_key, first_seen_at, last_sent_at) VALUES (?1, ?2, ?3)');
    await put.bind('a', 1, 2).run();
    const [, rows] = await keeperDb!.batch<{ alert_key: string }>([put.bind('b', 1, 2), keeperDb!.prepare('SELECT alert_key FROM keeper_ops_alert ORDER BY 1')]);
    expect(rows!.results.map((r) => r.alert_key)).toEqual(['a', 'b']);
    expect(await keeperDb!.prepare('SELECT last_sent_at FROM keeper_ops_alert WHERE alert_key = ?1').bind('a').first('last_sent_at')).toBe(2);
  });

  it('reads a refused statement and a wrong token as refusals, never as an outage', async () => {
    const refused = await failure(service().db!.prepare('SELECT * FROM telegram_nothing').all());
    expect(refused).toMatchObject({ status: 403, noAnswer: false });
    expect(classifyDbFailure(refused, 'shared')).toBe('refused');
    const unknown = await failure(service({ KEEPER_TOKEN: undefined }).db!.prepare('SELECT 1').all());
    expect(unknown.status).toBe(401);
    expect(classifyDbFailure(unknown, 'shared')).toBe('refused');
  });

  it('reads an overloaded shared database as an outage, and an overloaded private one as a refusal', async () => {
    const busy = { prepare: () => ({ bind: () => ({ all: async () => Promise.reject(new Error('D1 DB is overloaded. Too many requests queued.')) }) }) } as unknown as D1Database;
    const opened = service({ DB: busy, KEEPER_DB: busy });
    const shared = await failure(opened.db!.prepare('SELECT 1').all());
    expect(shared.status).toBe(429);
    expect(classifyDbFailure(shared, 'shared')).toBe('transport');
    expect(classifyDbFailure(await failure(opened.keeperDb!.prepare('SELECT 1').all()), 'keeper')).toBe('refused');
  });
});

describe('the count of database requests', () => {
  const ON = { DB_REQUEST_COUNT_ENABLED: 'true' };
  const rows = (h: ReturnType<typeof createKeeperD1>) => h.db.prepare('SELECT program, runner, at, requests, seconds FROM keeper_db_requests ORDER BY at, program').all();
  const ask = countedDbFetch((async () => new Response('')) as typeof fetch);
  const send = async (n: number) => {
    for (let i = 0; i < n; i += 1) await ask('https://db.example');
  };
  let now = 0;
  const watch = (program: 'keeper' | 'auto-pause', log: (l: string) => void = () => undefined) => createDbRequestWatch({ program, log, nowSec: () => now });
  /** Bring the module's count to zero, whatever ran before. */
  const settle = async () => {
    now = 1_000;
    const w = watch('auto-pause');
    now += 300;
    await w(ON, 'settle', createKeeperD1().d1 as D1Database);
  };

  beforeEach(settle);
  afterEach(() => vi.restoreAllMocks());

  it('writes one row every five minutes, and only when it is switched on', async () => {
    const h = createKeeperD1();
    const w = watch('auto-pause');
    await send(7);
    now += 299;
    await w(ON, 'host:a', h.d1 as D1Database);
    now += 1;
    await w({}, 'host:a', h.d1 as D1Database);
    expect(rows(h)).toEqual([]);
    await w(ON, 'host:a', h.d1 as D1Database);
    await send(2);
    now += 310;
    await w(ON, 'host:a', h.d1 as D1Database);
    expect(rows(h)).toMatchObject([{ program: 'auto-pause', runner: 'host:a', requests: 7, seconds: 300 }, { requests: 2, seconds: 310 }]);
  });

  it('keeps a count it could not write for the next row, and fails nothing', async () => {
    const h = createKeeperD1();
    const log = vi.fn();
    const w = watch('auto-pause', log);
    await send(3);
    now += 300;
    await w(ON, 'host:a', { prepare: () => ({ bind: () => ({}) }), batch: async () => Promise.reject(new Error('down')) } as unknown as D1Database);
    expect(log).toHaveBeenCalledOnce();
    await send(1);
    now += 60;
    await w(ON, 'host:a', h.d1 as D1Database);
    expect(rows(h)).toMatchObject([{ requests: 4, seconds: 360 }]);
  });

  it('tells the operators once when all programs together pass the line, and clears it', async () => {
    const texts: string[] = [];
    vi.stubGlobal('fetch', async (_: string, init: RequestInit) => {
      texts.push((JSON.parse(String(init.body)) as { text: string }).text);
      return new Response(JSON.stringify({ ok: true }));
    });
    const h = createKeeperD1();
    const vars = { ...ON, DB_REQUEST_ALERT_PER_5_MIN: '10', TG_OPS_BOT_TOKEN: 't', TG_OPS_CHAT_ID: '1' };
    const [keeper, pause] = [watch('keeper'), watch('auto-pause')];
    const round = async (keeperSent: number, pauseSent: number) => {
      now += 300;
      await send(pauseSent);
      await pause(vars, 'host:a', h.d1 as D1Database);
      await send(keeperSent);
      await keeper(vars, 'host:a', h.d1 as D1Database);
    };
    await round(4, 6);
    expect(texts).toEqual([]);
    await round(5, 6);
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain('11 requests in five minutes, above the line of 10 (auto-pause 6, keeper 5)');
    await round(9, 9);
    expect(texts).toHaveLength(1);
    await round(1, 1);
    await round(9, 9);
    expect(texts).toHaveLength(2);
    vi.unstubAllGlobals();
  });

  it('reads the line as a positive whole number or not at all', () => {
    expect(dbAlertLine({ DB_REQUEST_ALERT_PER_5_MIN: ' 25 ' })).toBe(25);
    for (const v of [undefined, '', '0', '-1', '1.5', 'many', '1e3']) expect(dbAlertLine({ DB_REQUEST_ALERT_PER_5_MIN: v })).toBeNull();
    expect(perFiveMinutes([
      { program: 'keeper', runner: 'a', requests: 60, seconds: 600 },
      { program: 'keeper', runner: 'a', requests: 999, seconds: 300 },
      { program: 'keeper', runner: 'b', requests: 5, seconds: 300 },
    ])).toEqual({ total: 35, parts: [['keeper', 35]] });
  });
});
