/**
 * The always-on machine runtime (host/): the D1 HTTP adapter, the env it
 * builds, and the minute clock. Each is what lets the SAME tick run off
 * Cloudflare, so these tests pin the places the two hosts could differ.
 */
import { describe, expect, it } from 'vitest';
import { createD1HttpDatabase, D1HttpError } from '../host/d1Http';
import { HOST_SETTINGS } from '../host/databases';
import { buildHostEnv } from '../host/hostEnv';
import { createHostTick } from '../host/hostTick';
import { createSchemaGate } from '@vaipakam/lib/d1SchemaGate';
import {
  createTickRunner,
  minuteFloor,
  msUntilNextMinute,
  MINUTE_MS,
} from '../host/scheduler';
import { PLAIN_VAR_KEYS, resolveEnv, SECRET_BINDING_KEYS, type WorkerEnv } from '../src/env';

const ACCOUNT = 'a'.repeat(32);
const DATABASE = 'e5e927cf-56c3-42c7-9820-179a235cc84f';
const TOKEN = 'test-token-not-real';

function api(responses: unknown[]) {
  const sent: { url: string; init: RequestInit; body: unknown }[] = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    sent.push({ url, init, body: JSON.parse(init.body as string) });
    const next = responses.shift();
    if (next instanceof Error) throw next;
    const { status = 200, json } = next as { status?: number; json: unknown };
    return new Response(JSON.stringify(json), { status });
  }) as unknown as typeof fetch;
  const db = createD1HttpDatabase({ accountId: ACCOUNT, databaseId: DATABASE, apiToken: TOKEN, fetchFn });
  return { db, sent };
}

const ok = (...results: unknown[]) => ({ json: { success: true, errors: [], result: results } });

describe('D1 HTTP adapter', () => {
  it('posts one statement with its bound params to the database query endpoint', async () => {
    const { db, sent } = api([ok({ success: true, results: [{ id: 1 }], meta: { changes: 0 } })]);
    const res = await db.prepare('SELECT id FROM t WHERE a = ? AND b = ?').bind(5, 'x').all();
    expect(res.results).toEqual([{ id: 1 }]);
    expect(sent[0].url).toBe(
      `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/d1/database/${DATABASE}/query`,
    );
    expect(sent[0].body).toEqual({ sql: 'SELECT id FROM t WHERE a = ? AND b = ?', params: [5, 'x'] });
    expect((sent[0].init.headers as Record<string, string>).authorization).toBe(`Bearer ${TOKEN}`);
  });

  it('binds booleans as 1/0 and bigints as decimal strings, and refuses undefined', () => {
    const { db } = api([]);
    expect(db.prepare('x').bind(true, false, 10n ** 20n, null).params).toEqual([1, 0, '100000000000000000000', null]);
    expect(() => db.prepare('x').bind(undefined)).toThrow(/parameter 1 is undefined/);
  });

  it('first() returns the first row, a column of it, or null', async () => {
    const { db } = api([
      ok({ success: true, results: [{ a: 1, b: 2 }] }),
      ok({ success: true, results: [{ a: 1, b: 2 }] }),
      ok({ success: true, results: [] }),
    ]);
    expect(await db.prepare('q').first()).toEqual({ a: 1, b: 2 });
    expect(await db.prepare('q').first('b')).toBe(2);
    expect(await db.prepare('q').first()).toBeNull();
  });

  it('sends a batch as ONE request and returns a result per statement', async () => {
    const { db, sent } = api([
      ok({ success: true, results: [], meta: { changes: 1 } }, { success: true, results: [], meta: { changes: 0 } }),
    ]);
    const out = await db.batch([db.prepare('INSERT a').bind(1), db.prepare('INSERT b').bind(2)]);
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toEqual({ batch: [{ sql: 'INSERT a', params: [1] }, { sql: 'INSERT b', params: [2] }] });
    expect(out.map((r) => r.meta.changes)).toEqual([1, 0]);
  });

  it('refuses a batch answer whose result count does not match', async () => {
    const { db } = api([ok({ success: true, results: [] })]);
    await expect(db.batch([db.prepare('a'), db.prepare('b')])).rejects.toThrow(/batch of 2 returned 1/);
  });

  it('throws the API messages on a failure, and never the token', async () => {
    const { db } = api([{ status: 400, json: { success: false, errors: [{ message: 'no such table: t' }] } }]);
    const err = await db.prepare('SELECT 1 FROM t').all().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(D1HttpError);
    expect(String(err)).toMatch(/status 400: no such table: t/);
    expect(String(err)).not.toContain(TOKEN);
  });

  it('says a lost request has no answer, rather than guessing whether it applied', async () => {
    const { db } = api([new Error('socket hang up')]);
    await expect(db.prepare('UPDATE t SET a = 1').run()).rejects.toThrow(/request failed with no answer/);
  });

  it('refuses a malformed account or database id before any request', () => {
    expect(() => createD1HttpDatabase({ accountId: 'nope', databaseId: DATABASE, apiToken: TOKEN })).toThrow(/account id/);
    expect(() => createD1HttpDatabase({ accountId: ACCOUNT, databaseId: '../x', apiToken: TOKEN })).toThrow(/database id/);
  });
});

describe('host env', () => {
  it('treats an empty variable as unset, as an unbound var is on the Worker', () => {
    const env = buildHostEnv({
      KEEPER_ENABLED: 'false',
      LIQ_TIER3_MIN_TVL_USD: '',
      RPC_BASE_SEPOLIA: '',
    }).env as unknown as Record<string, unknown>;
    expect(env.KEEPER_ENABLED).toBe('false');
    expect('LIQ_TIER3_MIN_TVL_USD' in env).toBe(false);
    expect('RPC_BASE_SEPOLIA' in env).toBe(false);
  });

  const full = {
    [HOST_SETTINGS.accountId]: ACCOUNT,
    [HOST_SETTINGS.databaseId]: DATABASE,
    [HOST_SETTINGS.apiToken]: TOKEN,
    KEEPER_ENABLED: 'false',
    RPC_BASE_SEPOLIA: 'https://rpc.example',
    KEEPER_PRIVATE_KEY: '0xabc',
  };

  it('resolves to the same plain env a Worker resolves to', async () => {
    const resolved = await resolveEnv(buildHostEnv(full).env);
    expect(resolved.KEEPER_ENABLED).toBe('false');
    expect(resolved.RPC_BASE_SEPOLIA).toBe('https://rpc.example');
    expect(resolved.KEEPER_PRIVATE_KEY).toBe('0xabc');
    expect(typeof resolved.DB.prepare).toBe('function');
  });

  it('does not copy the D1 API token or the other host settings into the env', () => {
    const env = buildHostEnv(full).env as unknown as Record<string, unknown>;
    for (const key of Object.values(HOST_SETTINGS)) expect(env[key]).toBeUndefined();
  });

  it('leaves DB absent and names what is missing when the D1 settings are incomplete', () => {
    const { env, databaseProblem } = buildHostEnv({ KEEPER_ENABLED: 'false' });
    expect(env.DB).toBeUndefined();
    expect(databaseProblem).toBe('CLOUDFLARE_ACCOUNT_ID, D1_DATABASE_ID, CLOUDFLARE_D1_API_TOKEN unset');
  });

  it('wraps every secret resolveEnv reads as a binding, and no other field', async () => {
    // A Proxy env answers every key resolveEnv reads: a binding for the
    // listed secrets, a plain string for the rest. A secret resolveEnv reads
    // through `.get()` but SECRET_BINDING_KEYS omits would arrive as a string
    // and resolve to undefined, so every resolved field must be defined.
    const listed = new Set<string>(SECRET_BINDING_KEYS);
    const raw = new Proxy({} as Record<string, unknown>, {
      get: (_t, key) => {
        if (typeof key !== 'string') return undefined;
        if (key === 'DB' || key === 'KEEPER_DB') return { prepare: () => null };
        return listed.has(key) ? { get: async () => `v:${key}` } : `v:${key}`;
      },
    }) as unknown as WorkerEnv;
    const resolved = (await resolveEnv(raw)) as unknown as Record<string, unknown>;
    for (const [key, value] of Object.entries(resolved)) {
      if (key === 'DB' || key === 'KEEPER_DB') continue;
      expect(value, key).toBe(`v:${key}`);
    }
    // And every plain knob is carried through: a name on PLAIN_VAR_KEYS that
    // resolveEnv drops reads undefined downstream forever (#2633).
    for (const key of PLAIN_VAR_KEYS) expect(resolved[key], key).toBe(`v:${key}`);
  });

  it('carries the discount-path setting from the env file to the keeper (#2633)', async () => {
    const resolved = await resolveEnv(buildHostEnv({ ...full, DISCOUNT_PATH_CHAIN_IDS: '8453' }).env);
    expect(resolved.DISCOUNT_PATH_CHAIN_IDS).toBe('8453');
  });
});

describe('minute clock', () => {
  it('fires on minute boundaries and names the boundary as the scheduled time', () => {
    const t = 1_700_000_000_000 + 12_345;
    expect(minuteFloor(t) % MINUTE_MS).toBe(0);
    expect(minuteFloor(t)).toBeLessThanOrEqual(t);
    expect((t + msUntilNextMinute(t)) % MINUTE_MS).toBe(0);
    expect(msUntilNextMinute(minuteFloor(t))).toBe(MINUTE_MS);
  });

  it('a slow pass never holds back the others: only that pass waits for its own run (#2497 r9)', async () => {
    const lines: string[] = [];
    let release!: () => void;
    const slow = new Promise<void>((r) => (release = r));
    const started: string[] = [];
    const runner = createTickRunner({
      runTick: async (t, launch) => {
        launch('slowPass', async () => {
          started.push(`slowPass@${t}`);
          await slow;
        });
        launch('liquidator', async () => {
          started.push(`liquidator@${t}`);
        });
      },
      log: (l) => lines.push(l),
    });
    expect(runner.fire(0)).toBe(true);
    await new Promise((r) => setTimeout(r, 0));
    // The next minute: the liquidator runs again; the still-running slow pass is not relaunched.
    expect(runner.fire(MINUTE_MS)).toBe(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(started).toEqual(['slowPass@0', 'liquidator@0', `liquidator@${MINUTE_MS}`]);
    expect(lines.some((l) => /slowPass not launched at .*: its previous run is still in flight/.test(l))).toBe(true);
    expect(runner.inFlight()).toEqual(['slowPass']);
    release();
    await runner.idle();
    expect(runner.inFlight()).toEqual([]);
    expect(runner.fire(2 * MINUTE_MS)).toBe(true);
    await runner.idle();
    expect(started.at(-2)).toBe(`slowPass@${2 * MINUTE_MS}`);
  });

  it('renews the lease on every minute a pass is still in flight, whatever the new tick does (#2497 r13)', async () => {
    let release!: () => void;
    const slow = new Promise<void>((r) => (release = r));
    const renewed: number[] = [];
    let first = true;
    const runner = createTickRunner({
      // The first tick launches a long pass; every later tick is DECLINED by
      // a gate (launches nothing, and so would renew nothing itself).
      runTick: async (_t, launch) => {
        if (first) {
          first = false;
          launch('slowPass', () => slow);
        }
      },
      log: () => {},
      onSkip: async (t) => {
        renewed.push(t);
      },
    });
    runner.fire(0);
    await new Promise((r) => setTimeout(r, 0));
    for (let m = 1; m <= 3; m++) {
      runner.fire(m * MINUTE_MS);
      // eslint-disable-next-line no-await-in-loop
      await new Promise((r) => setTimeout(r, 0));
    }
    expect(renewed).toEqual([MINUTE_MS, 2 * MINUTE_MS, 3 * MINUTE_MS]);
    release();
    await runner.idle();
    runner.fire(4 * MINUTE_MS);
    await runner.idle();
    expect(renewed, 'nothing in flight: the tick renews for itself').toHaveLength(3);
  });

  it('skips a minute, and renews the lease, only while the previous tick is still LAUNCHING', async () => {
    const lines: string[] = [];
    let release!: () => void;
    const slowLaunch = new Promise<void>((r) => (release = r));
    const skipped: number[] = [];
    const runner = createTickRunner({
      runTick: async () => {
        await slowLaunch;
      },
      log: (l) => lines.push(l),
      onSkip: async (t) => {
        skipped.push(t);
      },
    });
    expect(runner.fire(0)).toBe(true);
    expect(runner.fire(MINUTE_MS)).toBe(false);
    expect(skipped).toEqual([MINUTE_MS]);
    expect(lines.at(-1)).toMatch(/skipped: the previous tick is still launching/);
    release();
    await runner.idle();
    expect(runner.fire(2 * MINUTE_MS)).toBe(true);
    await runner.idle();
  });

  it('a tick that throws is logged and does not wedge the clock', async () => {
    const lines: string[] = [];
    const runner = createTickRunner({
      runTick: async () => {
        throw new Error('boom');
      },
      log: (l) => lines.push(l),
    });
    runner.fire(0);
    await runner.idle();
    expect(lines.at(-1)).toMatch(/failed: Error: boom/);
    expect(runner.fire(MINUTE_MS)).toBe(true);
    await runner.idle();
  });
});

describe('host tick schema check', () => {
  const vars = {
    [HOST_SETTINGS.accountId]: ACCOUNT,
    [HOST_SETTINGS.databaseId]: DATABASE,
    [HOST_SETTINGS.apiToken]: TOKEN,
  };
  function setup(applied: string[] | Error, privateVerdict: { ok: true } | { ok: false; line: string } = { ok: true }) {
    const lines: string[] = [];
    const ran: number[] = [];
    const fetchFn = (async () => {
      if (applied instanceof Error) throw applied;
      return new Response(
        JSON.stringify({ success: true, errors: [], result: [{ success: true, results: applied.map((name) => ({ name })) }] }),
      );
    }) as unknown as typeof fetch;
    const tick = createHostTick({
      vars: () => vars,
      log: (l) => lines.push(l),
      gate: createSchemaGate(['0001_a.sql', '0002_b.sql']),
      // The private-database gate has its own suite (hostPrivateDb.test.ts);
      // here it passes, so these cells isolate the SHARED schema gate.
      privateGate: { check: async () => privateVerdict },
      runTick: async (_env, t) => {
        ran.push(t);
      },
      fetchFn,
    });
    return { tick, lines, ran };
  }

  it('declines with the private gate\'s own line when it fails, and runs nothing (#2497 re-cut)', async () => {
    const h = setup(['0001_a.sql', '0002_b.sql'], { ok: false, line: '[keeper-host] tick declined: keeper-private migration(s) 0002_x.sql not applied' });
    await h.tick(60_000, () => {});
    expect(h.ran, 'the shared schema is current, but the private gate holds the tick').toEqual([]);
    expect(h.lines.at(-1)).toMatch(/keeper-private migration\(s\) 0002_x\.sql not applied/);
  });

  it('runs the tick once every migration this build carries is recorded', async () => {
    const h = setup(['0001_a.sql', '0002_b.sql']);
    await h.tick(60_000, () => {});
    expect(h.ran).toEqual([60_000]);
  });

  it('declines, naming the missing migration, while one is not applied', async () => {
    const h = setup(['0001_a.sql']);
    await h.tick(60_000, () => {});
    expect(h.ran).toEqual([]);
    expect(h.lines.at(-1)).toMatch(/0002_b\.sql not applied/);
  });

  it('declines when the schema cannot be read, rather than assuming it', async () => {
    const h = setup(new Error('network down'));
    await h.tick(60_000, () => {});
    expect(h.ran).toEqual([]);
    expect(h.lines.at(-1)).toMatch(/could not read d1_migrations/);
  });

  it('leaves the no-database case to the shared tick, which declines it by name', async () => {
    const ran: number[] = [];
    const tick = createHostTick({
      vars: () => ({}),
      log: () => {},
      gate: { check: async () => { throw new Error('must not be asked'); } },
      runTick: async (env, t) => {
        expect(env.DB).toBeUndefined();
        ran.push(t);
      },
    });
    await tick(0, () => {});
    expect(ran).toEqual([0]);
  });
});
