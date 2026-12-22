/**
 * The agent's one origin rule (#4891): `FRONTEND_ORIGIN` reaches every
 * route; `PARTNER_ORIGINS` reaches only the `alert-preferences` class, and
 * only while every chain the build serves is a test network.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  ROUTE_CLASSES,
  isAllowedOrigin,
  originAllowed,
  partnerOriginsHonoured,
  preflight,
  resolveAllowedOrigin,
  routeClassOf,
  servedChainIds,
} from '../src/originGate';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = 'https://app.example';
const PARTNER = 'https://partner.example';
const env = { FRONTEND_ORIGIN: `${APP},https://alt.example`, PARTNER_ORIGINS: PARTNER };
const TESTNETS = { chainIds: [84532, 421614, 97] };

/** Routes outside the class, a sample of what a partner must not reach. */
const UNCLASSED: Array<[string, string]> = [
  ['POST', '/quote/1inch'],
  ['POST', '/support/ticket'],
  ['POST', '/safety-step'],
  ['GET', '/passkey/signup'],
  ['POST', '/diag/record'],
  ['GET', '/thresholds'], // the class lists PUT only
];

const req = (method: string, path: string, origin: string | null, extra: Record<string, string> = {}) =>
  new Request(`https://agent.example${path}`, {
    method,
    headers: { ...(origin ? { Origin: origin } : {}), ...extra },
  });

describe('route classes', () => {
  it('names every alert-preferences route by method and path', () => {
    for (const row of ROUTE_CLASSES) expect(routeClassOf(row.method, row.path)).toBe('alert-preferences');
    expect(routeClassOf('post', '/link/telegram')).toBe('alert-preferences');
    for (const [m, p] of UNCLASSED) expect(routeClassOf(m, p)).toBeNull();
  });
});

describe('originAllowed', () => {
  it('lets the frontend call every route', () => {
    for (const row of ROUTE_CLASSES) expect(originAllowed(APP, row.method, row.path, env, TESTNETS)).toBe(true);
    for (const [m, p] of UNCLASSED) expect(originAllowed(APP, m, p, env, TESTNETS)).toBe(true);
  });

  it('lets a partner call the alert-preferences class only', () => {
    for (const row of ROUTE_CLASSES) expect(originAllowed(PARTNER, row.method, row.path, env, TESTNETS)).toBe(true);
    for (const [m, p] of UNCLASSED) expect(originAllowed(PARTNER, m, p, env, TESTNETS)).toBe(false);
  });

  it('ignores the partner list when the build serves a live or unknown chain', () => {
    for (const chainIds of [[84532, 8453], [1], [84532, 999999], []]) {
      for (const row of ROUTE_CLASSES) {
        expect(originAllowed(PARTNER, row.method, row.path, env, { chainIds })).toBe(false);
        expect(originAllowed(APP, row.method, row.path, env, { chainIds })).toBe(true);
      }
    }
  });

  it('refuses a missing origin and an unlisted one', () => {
    expect(originAllowed(null, 'PUT', '/thresholds', env, TESTNETS)).toBe(false);
    expect(originAllowed('https://other.example', 'PUT', '/thresholds', env, TESTNETS)).toBe(false);
    expect(originAllowed(PARTNER, 'PUT', '/thresholds', { FRONTEND_ORIGIN: APP }, TESTNETS)).toBe(false);
  });
});

describe('partnerOriginsHonoured', () => {
  it('needs at least one chain and every chain a known test network', () => {
    expect(partnerOriginsHonoured([84532, 421614, 97])).toBe(true);
    expect(partnerOriginsHonoured([])).toBe(false);
    expect(partnerOriginsHonoured([84532, 8453])).toBe(false);
    expect(partnerOriginsHonoured([42])).toBe(false);
  });
});

describe('preflight agrees with the gate', () => {
  const cases: Array<[string, string]> = [...ROUTE_CLASSES.map((r) => [r.method, r.path] as [string, string]), ...UNCLASSED];
  for (const origin of [APP, PARTNER, 'https://other.example']) {
    for (const [m, p] of cases) {
      it(`${origin} ${m} ${p}`, () => {
        const pre = preflight(req('OPTIONS', p, origin, { 'Access-Control-Request-Method': m }), env, TESTNETS);
        const allowed = originAllowed(origin, m, p, env, TESTNETS);
        expect(pre.status).toBe(allowed ? 204 : 403);
        expect(pre.headers.get('Vary')).toBe('Origin');
        if (allowed) expect(pre.headers.get('Access-Control-Allow-Origin')).toBe(origin);
        expect(isAllowedOrigin(req(m, p, origin), env, TESTNETS)).toBe(allowed);
      });
    }
  }

  it('asks a preflight with no requested method as frontend-only', () => {
    expect(preflight(req('OPTIONS', '/thresholds', PARTNER), env, TESTNETS).status).toBe(403);
    expect(preflight(req('OPTIONS', '/thresholds', APP), env, TESTNETS).status).toBe(204);
  });
});

describe('resolveAllowedOrigin', () => {
  it('echoes an allowed origin and otherwise names the first frontend entry', () => {
    expect(resolveAllowedOrigin(req('PUT', '/thresholds', PARTNER), env, TESTNETS)).toBe(PARTNER);
    expect(resolveAllowedOrigin(req('POST', '/quote/1inch', PARTNER), env, TESTNETS)).toBe(APP);
    expect(resolveAllowedOrigin(req('POST', '/quote/1inch', 'https://alt.example'), env, TESTNETS)).toBe(
      'https://alt.example',
    );
    expect(resolveAllowedOrigin(req('GET', '/push/status', null), { FRONTEND_ORIGIN: '' }, TESTNETS)).toBe('*');
  });
});

describe('config', () => {
  const wrangler = readFileSync(resolve(HERE, '..', 'wrangler.jsonc'), 'utf8');
  // Lines that set the key, comments excluded.
  const settings = wrangler.split('\n').filter((l) => /^\s*"PARTNER_ORIGINS"\s*:/.test(l));

  it('sets PARTNER_ORIGINS only on a build whose chains are all test networks', () => {
    if (settings.length > 0) expect(partnerOriginsHonoured(servedChainIds())).toBe(true);
  });

  it('sets PARTNER_ORIGINS once, at the top level, and in no named environment', () => {
    expect(settings.length).toBeLessThanOrEqual(1);
    expect(/^\s*"env"\s*:/m.test(wrangler)).toBe(false);
  });

  it('documents the rule in the README', () => {
    const readme = readFileSync(resolve(HERE, '..', 'README.md'), 'utf8');
    expect(readme).toContain('### Which pages may call the agent (#4891)');
    expect(readme).toContain('### What already stops repeated or outdated alerts');
  });
});
