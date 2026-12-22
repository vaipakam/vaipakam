/**
 * The router serves every page-facing route behind the one origin rule
 * (#4891 follow-up). `/diag/record` and the three public reads
 * (`/quote/readiness`, `/push/status`, `/passkey/signup`) used to be served
 * ahead of the gate: another origin's preflight to `/diag/record` was
 * answered 204 with `Access-Control-Allow-Origin: null` instead of refused.
 * These cases drive the Worker's own entry point.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import worker from '../src/index';
import type { WorkerEnv } from '../src/env';
import { ROUTE_CLASSES } from '../src/originGate';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = 'https://app.example';
const OTHER = 'https://other.example';

const ctx = () => ({ waitUntil: vi.fn(), passThroughOnException: vi.fn() }) as unknown as ExecutionContext;
const env = () => ({ DB: {} as D1Database, FRONTEND_ORIGIN: APP }) as unknown as WorkerEnv;

const call = (method: string, path: string, origin: string | null, extra: Record<string, string> = {}) =>
  new Request(`https://agent.example${path}`, {
    method,
    headers: { ...(origin ? { Origin: origin } : {}), 'content-type': 'application/json', ...extra },
    body: method === 'GET' || method === 'OPTIONS' ? undefined : '{}',
  });

/** Page-facing routes: the four that used to sit ahead of the gate, the
 *  alert-preferences class and a sample of the rest. */
const PAGE_ROUTES: Array<[string, string]> = [
  ['POST', '/diag/record'],
  ['GET', '/quote/readiness'],
  ['GET', '/push/status'],
  ['GET', '/passkey/signup'],
  ['POST', '/diag/erasure'],
  ['POST', '/diag/legal-hold'],
  ['POST', '/quote/1inch'],
  ['POST', '/support/ticket'],
  ...ROUTE_CLASSES.map((r) => [r.method, r.path] as [string, string]),
];

describe('every page-facing route is behind the origin gate', () => {
  for (const [method, path] of PAGE_ROUTES) {
    it(`refuses another origin's preflight and request: ${method} ${path}`, async () => {
      const pre = await worker.fetch(
        call('OPTIONS', path, OTHER, { 'Access-Control-Request-Method': method }),
        env(),
        ctx(),
      );
      expect(pre.status).toBe(403);
      expect(pre.headers.get('Access-Control-Allow-Origin')).toBeNull();
      const res = await worker.fetch(call(method, path, OTHER), env(), ctx());
      expect(res.status).toBe(403);
      expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull();
    });

    it(`answers the frontend's preflight: ${method} ${path}`, async () => {
      const pre = await worker.fetch(
        call('OPTIONS', path, APP, { 'Access-Control-Request-Method': method }),
        env(),
        ctx(),
      );
      expect(pre.status).toBe(204);
      expect(pre.headers.get('Access-Control-Allow-Origin')).toBe(APP);
    });
  }

  it('refuses a request with no Origin on a page-facing route', async () => {
    const res = await worker.fetch(call('POST', '/diag/record', null), env(), ctx());
    expect(res.status).toBe(403);
  });

  it('serves the frontend a gated read with its own origin echoed', async () => {
    const res = await worker.fetch(call('GET', '/passkey/signup', APP), env(), ctx());
    expect(res.status).toBe(200);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(APP);
  });
});

describe('only the server and embed callers are answered ahead of the gate', () => {
  it('names no other route between the env resolve and the gate', () => {
    const src = readFileSync(resolve(HERE, '..', 'src', 'index.ts'), 'utf8');
    const start = src.indexOf('const resolved = await resolveEnv(env);');
    const gate = src.indexOf('return preflight(req, resolved);', start);
    expect(start).toBeGreaterThan(0);
    expect(gate).toBeGreaterThan(start);
    const ahead = new Set([...src.slice(start, gate).matchAll(/url\.pathname === '([^']+)'/g)].map((m) => m[1]));
    expect([...ahead].sort()).toEqual(['/frames/active-loans', '/frames/active-loans/image', '/tg/webhook']);
  });
});
