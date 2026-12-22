/**
 * #4157 — every caller budget the indexer takes reaches the handler that
 * takes it.
 *
 * A limiter binding fails closed (`@vaipakam/lib/rateLimit`): a route whose
 * env lacks it refuses every request with 503. Two things must hold for a
 * route to serve at all, and neither is checked by the route's own tests,
 * which build their env by hand:
 *
 *   1. `wrangler.jsonc` declares the binding, and under its own namespace;
 *   2. `resolveEnv` carries it into the resolved `Env`, since every route
 *      after the early ones is handed that env, not the raw bindings.
 *
 * The limiters taken before `resolveEnv` (WebSocket subscriptions and receipt hints, read
 * off the raw env in `index.ts`) are named below with its reason.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = new URL('../src/', import.meta.url).pathname;
const WRANGLER = readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8');
const ENV_TS = readFileSync(new URL('../src/env.ts', import.meta.url), 'utf8');

/** Taken off the RAW env before `resolveEnv` runs, so `resolveEnv` need not carry it. */
const RAW_ENV_LIMITERS = new Set(['WS_SUBSCRIBE_RATELIMIT', 'RECEIPT_RATELIMIT']);

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return sources(p);
    return p.endsWith('.ts') ? [p] : [];
  });
}

const taken = new Set<string>();
for (const f of sources(SRC)) {
  for (const m of readFileSync(f, 'utf8').matchAll(/takeCallerSlot\(\s*\w+\s*,\s*\w+\.([A-Z_]+_RATELIMIT)\s*\)/g)) {
    taken.add(m[1]);
  }
}

describe('caller limiters reach their handlers (#4157)', () => {
  it('finds the limiters the routes take', () => {
    expect([...taken]).toEqual(expect.arrayContaining(['STATEMENT_RATELIMIT', 'LENDER_WAIT_RATELIMIT']));
  });

  it.each([...taken].sort())('%s is declared in wrangler.jsonc and carried to the handler', (name) => {
    expect(WRANGLER, `wrangler.jsonc declares ${name}`).toMatch(new RegExp(`"name":\\s*"${name}"`));
    if (!RAW_ENV_LIMITERS.has(name)) {
      expect(ENV_TS, `resolveEnv carries ${name}`).toContain(`${name}: raw.${name}`);
    }
  });

  it('gives every limiter its own namespace', () => {
    const ids = [...WRANGLER.matchAll(/"type":\s*"ratelimit",\s*"namespace_id":\s*"(\d+)"/g)].map((m) => m[1]);
    expect(ids.length).toBeGreaterThanOrEqual(taken.size);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
