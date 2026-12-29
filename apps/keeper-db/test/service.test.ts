import { describe, expect, it, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { KEEPER_DB_MAX_BODY_BYTES } from '@vaipakam/lib/keeperDbPolicy';
import type { Env } from '../src/env';
import { handleRequest, statusOfFailure } from '../src/service';

const KEEPER = 'k'.repeat(40);
const PAUSE = 'p'.repeat(40);
const RELAYER = 'r'.repeat(40);

/** The part of the binding the service uses, over a real SQLite. */
function binding(ddl: string, fail?: () => Error) {
  const db = new DatabaseSync(':memory:');
  db.exec(ddl);
  const ran: string[] = [];
  const statement = (sql: string, args: (string | number | null)[] = []) => ({
    sql,
    bind: (...a: (string | number | null)[]) => statement(sql, a),
    all: async () => {
      if (fail) throw fail();
      ran.push(sql);
      const before = Number((db.prepare('SELECT total_changes() AS n').get() as { n: number }).n);
      const results = db.prepare(sql).all(...args);
      return { results, success: true, meta: { changes: Number((db.prepare('SELECT total_changes() AS n').get() as { n: number }).n) - before } };
    },
  });
  type S = ReturnType<typeof statement>;
  const d1 = {
    prepare: (sql: string) => statement(sql),
    batch: async (s: S[]) => {
      db.exec('BEGIN');
      try {
        const out = [];
        for (const x of s) out.push(await x.all());
        db.exec('COMMIT');
        return out;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
  };
  return { db, ran, d1: d1 as unknown as D1Database };
}

function setup(over: Partial<Env> = {}, fail?: () => Error) {
  const shared = binding('CREATE TABLE loans (id INTEGER); INSERT INTO loans VALUES (1), (2); CREATE TABLE notify_state (id INTEGER)', fail);
  const priv = binding('CREATE TABLE keeper_ops_alert (alert_key TEXT PRIMARY KEY)', fail);
  const env: Env = { DB: shared.d1, KEEPER_DB: priv.d1, KEEPER_TOKEN: KEEPER, AUTO_PAUSE_TOKEN: PAUSE, SAFETY_RELAYER_TOKEN: RELAYER, ...over };
  const call = async (path: string, body: unknown, token: string | null = KEEPER, init: RequestInit = {}) => {
    const res = await handleRequest(
      new Request(`https://db.example${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(token !== null && { authorization: `Bearer ${token}` }) },
        body: typeof body === 'string' ? body : JSON.stringify(body),
        ...init,
      }),
      env,
    );
    return { status: res.status, headers: res.headers, body: (await res.json()) as { success: boolean; result: { results: unknown[]; meta: { changes?: number } }[]; errors: { message: string }[] } };
  };
  return { shared, priv, call };
}

vi.spyOn(console, 'warn').mockImplementation(() => undefined);

describe("the keeper's database service", () => {
  it('runs a statement on the database the route names', async () => {
    const { call } = setup();
    const read = await call('/shared/query', { sql: 'SELECT id FROM loans WHERE id > ?1', params: [1] });
    expect(read).toMatchObject({ status: 200, body: { success: true, result: [{ results: [{ id: 2 }] }], errors: [] } });
    expect(read.headers.get('cache-control')).toBe('no-store');
    const write = await call('/keeper/query', { sql: 'INSERT INTO keeper_ops_alert VALUES (?1)', params: ['x'] });
    expect(write.body.result[0]!.meta.changes).toBe(1);
  });

  it('runs a batch whole, and none of it when one statement is refused', async () => {
    const { call, shared } = setup();
    const ok = await call('/shared/query', { batch: [{ sql: 'INSERT INTO notify_state VALUES (1)' }, { sql: 'SELECT * FROM notify_state', params: [] }] });
    expect(ok.body.result.map((r) => r.results.length)).toEqual([0, 1]);
    const no = await call('/shared/query', { batch: [{ sql: 'INSERT INTO notify_state VALUES (2)' }, { sql: 'DELETE FROM loans' }] });
    expect(no.status).toBe(403);
    expect(no.body.errors[0]!.message).toBe('not allowed for keeper on shared: a write to loans');
    expect(shared.db.prepare('SELECT count(*) AS n FROM notify_state').get()).toMatchObject({ n: 1 });
  });

  it('knows each program by its own token, and holds it to its own list', async () => {
    const { call } = setup();
    const read = { sql: 'SELECT id FROM loans' };
    expect((await call('/shared/query', read, KEEPER)).status).toBe(200);
    expect((await call('/shared/query', read, PAUSE)).status).toBe(200);
    expect((await call('/shared/query', read, RELAYER)).status).toBe(403);
    expect((await call('/shared/query', { sql: 'INSERT INTO notify_state VALUES (1)' }, PAUSE)).status).toBe(403);
  });

  it('answers nobody without a token, and says nothing about the statement', async () => {
    for (const token of [null, '', 'x'.repeat(40), KEEPER.slice(1)]) {
      const { call, shared } = setup();
      const res = await call('/shared/query', { sql: 'SELECT id FROM loans' }, token);
      expect(res).toMatchObject({ status: 401, body: { errors: [{ message: 'unauthorized' }] } });
      expect(shared.ran).toEqual([]);
    }
  });

  it('takes a missing, short or shared token for not set', async () => {
    const read = { sql: 'SELECT id FROM loans' };
    expect((await setup({ KEEPER_TOKEN: undefined }).call('/shared/query', read, KEEPER)).status).toBe(401);
    expect((await setup({ KEEPER_TOKEN: 'short' }).call('/shared/query', read, 'short')).status).toBe(401);
    expect((await setup({ AUTO_PAUSE_TOKEN: KEEPER }).call('/shared/query', read, KEEPER)).status).toBe(401);
  });

  it('refuses any other route, method or body', async () => {
    const { call } = setup();
    for (const path of ['/', '/query', '/shared', '/shared/query/', '/KEEPER/query', '/other/query']) expect((await call(path, { sql: 'SELECT 1' })).status, path).toBe(404);
    expect((await call('/shared/query', '', KEEPER, { method: 'GET', body: undefined })).status).toBe(405);
    for (const body of ['no json', '[]', 'null', {}, { sql: 1 }, { sql: 'SELECT 1', params: {} }, { sql: 'SELECT ?1', params: [{}] }, { sql: 'SELECT ?1', params: [true] }, { batch: [] }, { batch: {} }, { batch: ['SELECT 1'] }, { sql: 'SELECT 1', batch: [{ sql: 'SELECT 1' }] }]) {
      expect((await call('/shared/query', body)).status, JSON.stringify(body)).toBe(400);
    }
    // Too deep to read: refused like any other body, never a fault of ours.
    expect((await call('/shared/query', { sql: `SELECT * FROM ${'('.repeat(200_000)}loans${')'.repeat(200_000)}` })).status).toBe(400);
    expect((await call('/shared/query', { sql: 'SELECT ?1', params: ['x'.repeat(KEEPER_DB_MAX_BODY_BYTES)] })).status).toBe(413);
  });

  it('says which failures pass by themselves, and calls every other one a refusal', async () => {
    expect(statusOfFailure('D1 DB is overloaded. Too many requests queued.')).toBe(429);
    expect(statusOfFailure('D1_ERROR: Network connection lost.')).toBe(503);
    expect(statusOfFailure('D1 DB storage operation exceeded timeout which caused object to be reset.')).toBe(503);
    expect(statusOfFailure('D1_ERROR: no such table: x: SQLITE_ERROR')).toBe(400);
    expect(statusOfFailure('')).toBe(400);
    const busy = await setup({}, () => new Error('D1 DB is overloaded. Requests queued for too long.')).call('/shared/query', { sql: 'SELECT id FROM loans' });
    expect(busy).toMatchObject({ status: 429, body: { success: false } });
    expect((await setup().call('/shared/query', { sql: 'SELECT nothing FROM loans' })).status).toBe(400);
    expect((await setup({ DB: undefined }).call('/shared/query', { sql: 'SELECT id FROM loans' })).status).toBe(400);
  });
});
