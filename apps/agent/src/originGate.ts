/**
 * The agent's ONE browser-origin rule (#4891).
 *
 * Every page-facing route asks this module whether the request's `Origin`
 * may read the answer. Two lists feed it:
 *
 *   - `FRONTEND_ORIGIN`: the apps we deploy and control. They may call every
 *     route.
 *   - `PARTNER_ORIGINS`: another team's app, allowed only the route classes
 *     named below (today one class, `alert-preferences`). It is honoured
 *     only while every chain this build serves is a test network; on a build
 *     that carries any other chain the list is ignored, whatever the
 *     dashboard says. On mainnet the agent allows only apps we deploy.
 *
 * Each route under the gate either names a class in `ROUTE_CLASSES` or has
 * none. A route with no class is open to `FRONTEND_ORIGIN` only, so a new
 * route never reaches a partner by accident. `preflight`, the gate and the
 * echoed `Access-Control-Allow-Origin` all read this table, so they cannot
 * disagree.
 *
 * What the origin is NOT: authentication. A script can send any `Origin`.
 * Every write behind the gate is wallet-signed and used once, and the
 * per-caller rate limits stay. An allowed origin only lets that site's
 * pages read the answer in a browser.
 */
import { DEPLOYMENTS } from '@vaipakam/contracts/deployments';
import { parseOriginList } from '@vaipakam/lib/originAllowList';
import { REQUEST_REF_HEADER } from '@vaipakam/lib/requestReference';

/** The route classes a partner origin may be allowed. */
export type RouteClass = 'alert-preferences';

interface RouteClassRow {
  readonly method: 'GET' | 'PUT' | 'POST';
  readonly path: string;
  readonly cls: RouteClass;
}

/**
 * The classed routes, by exact method and path. A route absent here has no
 * class. The `alert-preferences` class is the wallet's own alert settings:
 * the chat link and unlink, the test alert, the alert phrase, the link
 * status, the alert thresholds and the Push readiness read.
 */
export const ROUTE_CLASSES: readonly RouteClassRow[] = [
  { method: 'POST', path: '/link/telegram', cls: 'alert-preferences' },
  { method: 'POST', path: '/unlink/telegram', cls: 'alert-preferences' },
  { method: 'POST', path: '/telegram/test', cls: 'alert-preferences' },
  { method: 'POST', path: '/telegram/phrase', cls: 'alert-preferences' },
  { method: 'GET', path: '/telegram/phrase', cls: 'alert-preferences' },
  { method: 'POST', path: '/telegram/phrase/clear', cls: 'alert-preferences' },
  { method: 'POST', path: '/telegram/status', cls: 'alert-preferences' },
  { method: 'PUT', path: '/thresholds', cls: 'alert-preferences' },
  { method: 'GET', path: '/thresholds/fields', cls: 'alert-preferences' },
  { method: 'GET', path: '/push/status', cls: 'alert-preferences' },
];

/** The classes a `PARTNER_ORIGINS` entry is allowed. */
export const PARTNER_CLASSES: ReadonlySet<RouteClass> = new Set<RouteClass>(['alert-preferences']);

/**
 * The test networks a partner origin may be served on. A chain outside this
 * set, including one this list does not know, counts as a live network, so
 * the rule fails closed when a chain is added.
 */
export const PARTNER_TEST_CHAIN_IDS: ReadonlySet<number> = new Set([
  84532, // Base Sepolia
  421614, // Arbitrum Sepolia
  97, // BNB Testnet
  11155111, // Sepolia
  11155420, // OP Sepolia
  80002, // Polygon Amoy
  31337, // local anvil
]);

/** The class of `method` + `pathname`, or null when the route has none. */
export function routeClassOf(method: string, pathname: string): RouteClass | null {
  const m = method.toUpperCase();
  for (const row of ROUTE_CLASSES) {
    if (row.method === m && row.path === pathname) return row.cls;
  }
  return null;
}

/** Whether a build serving `chainIds` may honour `PARTNER_ORIGINS`: every
 *  chain is a known test network, and there is at least one. */
export function partnerOriginsHonoured(chainIds: Iterable<number>): boolean {
  let any = false;
  for (const id of chainIds) {
    if (!PARTNER_TEST_CHAIN_IDS.has(id)) return false;
    any = true;
  }
  return any;
}

/** The chains this build serves, from its deployments bundle. */
export function servedChainIds(): number[] {
  return Object.keys(DEPLOYMENTS).map(Number);
}

/**
 * The fields the rule reads. Both are plain vars, present identically on the
 * raw and resolved envs, so the maintenance branch (which answers before
 * the env is resolved) reads the same rule (#2252 r3 P1).
 */
export type CorsEnv = { FRONTEND_ORIGIN?: string; PARTNER_ORIGINS?: string };

/** The rule's inputs beyond the env, injectable for tests. */
export interface GateContext {
  readonly chainIds?: readonly number[];
}

/** Whether `origin` may call `method` `pathname`. */
export function originAllowed(
  origin: string | null | undefined,
  method: string,
  pathname: string,
  env: CorsEnv,
  ctx: GateContext = {},
): boolean {
  if (!origin) return false;
  if (parseOriginList(env.FRONTEND_ORIGIN).includes(origin)) return true;
  const cls = routeClassOf(method, pathname);
  if (cls === null || !PARTNER_CLASSES.has(cls)) return false;
  if (!partnerOriginsHonoured(ctx.chainIds ?? servedChainIds())) return false;
  return parseOriginList(env.PARTNER_ORIGINS).includes(origin);
}

/** The gate below the public routes: whether this request's origin may call it. */
export function isAllowedOrigin(req: Request, env: CorsEnv, ctx: GateContext = {}): boolean {
  const url = new URL(req.url);
  return originAllowed(req.headers.get('Origin'), req.method, url.pathname, env, ctx);
}

/**
 * The `Access-Control-Allow-Origin` to echo. The request's own origin when
 * the rule allows it for this route; otherwise the first `FRONTEND_ORIGIN`
 * entry, which a browser on any other page will refuse (the CORS spec
 * requires an exact match), and which keeps a non-browser caller's answer
 * readable for debugging.
 */
export function resolveAllowedOrigin(req: Request, env: CorsEnv, ctx: GateContext = {}): string {
  const origin = req.headers.get('Origin') ?? '';
  if (isAllowedOrigin(req, env, ctx)) return origin;
  return parseOriginList(env.FRONTEND_ORIGIN)[0] ?? '*';
}

/**
 * The answer to a CORS preflight. It asks the same rule for the method the
 * browser is about to send (`Access-Control-Request-Method`), so a partner
 * origin's preflight succeeds exactly where its real request would pass the
 * gate.
 */
export function preflight(req: Request, env: CorsEnv, ctx: GateContext = {}): Response {
  const origin = req.headers.get('Origin') ?? '';
  // A preflight with no requested method is asked as OPTIONS, which has no
  // class, so only `FRONTEND_ORIGIN` passes it (the answer before #4891).
  const method = req.headers.get('Access-Control-Request-Method') || 'OPTIONS';
  const url = new URL(req.url);
  if (!originAllowed(origin, method, url.pathname, env, ctx)) {
    return new Response(null, { status: 403, headers: { Vary: 'Origin' } });
  }
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, PUT, POST, OPTIONS',
      // #3922 — a write carries the app's request reference.
      'Access-Control-Allow-Headers': `Content-Type, ${REQUEST_REF_HEADER}`,
      'Access-Control-Max-Age': '86400',
      Vary: 'Origin',
    },
  });
}
