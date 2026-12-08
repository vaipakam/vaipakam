/**
 * #4358 — the guard on the two "what does this wallet hold" reads:
 * `GET /loans/by-current-holder/{address}` and
 * `GET /offers/by-current-holder/{address}`.
 *
 * The app's public position lookup page asks both routes for a
 * pasted wallet on every network the site serves, with no wallet connected.
 * That makes them the cheapest way for anyone to make this Worker read D1,
 * so they carry three bounds:
 *
 *   1. A per-IP budget, `HOLDER_LOOKUP_RATELIMIT` (60 a minute, declared in
 *      `wrangler.jsonc`), taken BEFORE anything else, the cache included, so
 *      a cached answer still counts against the caller. It fails closed like
 *      every limiter here (`@vaipakam/lib/rateLimit`): no binding, or a
 *      binding that throws, refuses the request. A full check of one wallet
 *      on six networks is twelve requests, so a visitor can run five a
 *      minute; the app's own offer list polls the offers route about twice a
 *      minute per open tab.
 *   2. A short edge cache: a 200 answer is kept for
 *      {@link HOLDER_LOOKUP_CACHE_SECONDS} in this Cloudflare location's
 *      cache, keyed by the full URL (address, network, page). Repeat checks
 *      of one wallet then cost no D1 read. Nothing else is cached: a refusal,
 *      an unserved network or a failed read is answered fresh each time.
 *   3. The bounds the handlers already apply: a network this indexer does not
 *      serve is refused (`chainNotServed`), and a page holds at most 200 rows.
 *
 * What the cache costs, stated: a position that changed hands within the
 * last {@link HOLDER_LOOKUP_CACHE_SECONDS} can still be listed under its old
 * holder for that long. The checker re-reads every listed token on chain
 * before it shows it, and the app's own position lists take the chain's
 * answer first, so a stale row is never shown as current.
 */
import { slotRefusalStatus, takeCallerSlot } from '@vaipakam/lib/rateLimit';
import type { Env } from './env';

/** How long one holder answer is kept at the edge, in seconds. */
export const HOLDER_LOOKUP_CACHE_SECONDS = 30;

/** The per-IP budget `wrangler.jsonc` declares for `HOLDER_LOOKUP_RATELIMIT`. */
export const HOLDER_LOOKUP_RATE_LIMIT = { limit: 60, periodSeconds: 60 } as const;

/** The edge cache this Worker can reach, or null where there is none (tests, local dev). */
type EdgeCache = Pick<Cache, 'match' | 'put'>;

function defaultCache(): EdgeCache | null {
  const c = (globalThis as { caches?: { default?: EdgeCache } }).caches;
  return c?.default ?? null;
}

function refusalResponse(error: string, status: number): Response {
  const res = new Response(
    JSON.stringify({
      error,
      limit: { ...HOLDER_LOOKUP_RATE_LIMIT, per: 'caller IP address, counted per Cloudflare location' },
    }),
    {
      status,
      headers: {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-store',
      },
    },
  );
  if (status === 429) res.headers.set('Retry-After', String(HOLDER_LOOKUP_RATE_LIMIT.periodSeconds));
  return res;
}

/**
 * Serve one holder read behind the budget and the edge cache. `handler`
 * runs only when the caller has a slot and the cache has no answer.
 */
export async function serveHolderLookup(
  req: Request,
  env: Env,
  ctx: Pick<ExecutionContext, 'waitUntil'>,
  handler: () => Promise<Response>,
  cache: EdgeCache | null = defaultCache(),
): Promise<Response> {
  const refusal = slotRefusalStatus(await takeCallerSlot(req, env.HOLDER_LOOKUP_RATELIMIT));
  if (refusal) return refusalResponse(refusal.error, refusal.status);

  // The key is the URL alone: these reads carry no credential and vary by
  // nothing else, so one caller's answer is everyone's.
  const key = new Request(new URL(req.url).toString(), { method: 'GET' });
  if (cache) {
    const hit = await cache.match(key).catch(() => undefined);
    if (hit) return hit;
  }
  const res = await handler();
  if (res.status !== 200) return res;
  const out = new Response(res.body, res);
  out.headers.set('Cache-Control', `public, max-age=${HOLDER_LOOKUP_CACHE_SECONDS}`);
  if (cache) {
    ctx.waitUntil(cache.put(key, out.clone()).catch(() => undefined));
  }
  return out;
}
