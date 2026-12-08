/**
 * #4358 — the wallet holder reads carry a per-IP budget that fails closed,
 * and a 200 answer is kept at the edge for a short time.
 */
import { describe, expect, it } from 'vitest';
import type { Env } from '../src/env';
import { HOLDER_LOOKUP_CACHE_SECONDS, serveHolderLookup } from '../src/holderLookup';

const OPEN = { limit: async () => ({ success: true }) };
const SPENT = { limit: async () => ({ success: false }) };
const URL_A = 'https://idx/loans/by-current-holder/0x' + '11'.repeat(20) + '?chainId=84532';

function memoryCache() {
  const store = new Map<string, Response>();
  return {
    store,
    match: async (req: RequestInfo | URL) => store.get(new Request(req as RequestInfo).url)?.clone(),
    put: async (req: RequestInfo | URL, res: Response) => {
      store.set(new Request(req as RequestInfo).url, res);
    },
  };
}

function ctx() {
  const pending: Promise<unknown>[] = [];
  return { pending, waitUntil: (p: Promise<unknown>) => void pending.push(p) };
}

const ok = (body: unknown = { loans: [] }) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Cache-Control': 'public, max-age=10' } });

describe('holder reads: budget and edge cache (#4358)', () => {
  it('refuses with 429 and a retry hint when the budget is spent, before the handler runs', async () => {
    let ran = 0;
    const res = await serveHolderLookup(
      new Request(URL_A),
      { HOLDER_LOOKUP_RATELIMIT: SPENT } as unknown as Env,
      ctx(),
      async () => {
        ran++;
        return ok();
      },
      memoryCache(),
    );
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBe('60');
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(ran).toBe(0);
  });

  it('fails closed with 503 when the binding is missing or throws', async () => {
    const missing = await serveHolderLookup(new Request(URL_A), {} as Env, ctx(), async () => ok(), null);
    expect(missing.status).toBe(503);
    const throws = await serveHolderLookup(
      new Request(URL_A),
      { HOLDER_LOOKUP_RATELIMIT: { limit: async () => { throw new Error('down'); } } } as unknown as Env,
      ctx(),
      async () => ok(),
      null,
    );
    expect(throws.status).toBe(503);
  });

  it('caches a 200 answer by URL and serves the next ask from the cache', async () => {
    const cache = memoryCache();
    const env = { HOLDER_LOOKUP_RATELIMIT: OPEN } as unknown as Env;
    let ran = 0;
    const handler = async () => {
      ran++;
      return ok({ loans: [{ loanId: 7 }] });
    };
    const c = ctx();
    const first = await serveHolderLookup(new Request(URL_A), env, c, handler, cache);
    await Promise.all(c.pending);
    expect(first.headers.get('Cache-Control')).toBe(`public, max-age=${HOLDER_LOOKUP_CACHE_SECONDS}`);
    expect(await first.json()).toEqual({ loans: [{ loanId: 7 }] });
    const second = await serveHolderLookup(new Request(URL_A), env, ctx(), handler, cache);
    expect(await second.json()).toEqual({ loans: [{ loanId: 7 }] });
    expect(ran).toBe(1);
    // Another network is another key.
    await serveHolderLookup(new Request(URL_A.replace('84532', '421614')), env, ctx(), handler, cache);
    expect(ran).toBe(2);
  });

  it('takes a slot even when the answer is cached', async () => {
    const cache = memoryCache();
    const c = ctx();
    await serveHolderLookup(new Request(URL_A), { HOLDER_LOOKUP_RATELIMIT: OPEN } as unknown as Env, c, async () => ok(), cache);
    await Promise.all(c.pending);
    const res = await serveHolderLookup(
      new Request(URL_A),
      { HOLDER_LOOKUP_RATELIMIT: SPENT } as unknown as Env,
      ctx(),
      async () => ok(),
      cache,
    );
    expect(res.status).toBe(429);
  });

  it('never caches a refusal from the handler', async () => {
    const cache = memoryCache();
    const c = ctx();
    const res = await serveHolderLookup(
      new Request(URL_A),
      { HOLDER_LOOKUP_RATELIMIT: OPEN } as unknown as Env,
      c,
      async () => new Response('{"error":"chain-not-served"}', { status: 404 }),
      cache,
    );
    await Promise.all(c.pending);
    expect(res.status).toBe(404);
    expect(cache.store.size).toBe(0);
  });
});
