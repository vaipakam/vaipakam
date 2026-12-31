/**
 * The two databases of a program on the keeper machine, opened in one place
 * for the keeper, the auto-pause watcher and the safety relayer.
 *
 * Two ways lead to them, and the settings choose:
 *
 *   - the keeper's own database service (`apps/keeper-db`), with its address
 *     and this program's own token. The service holds the program to what it
 *     needs, and the machine then holds no Cloudflare account token at all;
 *   - Cloudflare's D1 HTTP API, with the account, the shared database's id and
 *     an account token. The private database's id is pinned in the build
 *     (`apps/indexer/scripts/lib/d1-workers.mjs`), never read from a setting.
 *
 * The service is used when either of its settings is set. Half of it is
 * refused rather than made up for by the other way: a mistyped setting must
 * not quietly put an account token back in use.
 */
import { PRIVATE_DB_ID } from '../scripts/lib/keeper-databases.mjs';
import { accountEndpoint, isD1Id, openD1Http, type D1HttpEndpoint } from './d1Http';
import { countedDbFetch } from './dbRequests';

/** The settings the machine's programs read that a Worker never sees. */
export const HOST_SETTINGS = {
  accountId: 'CLOUDFLARE_ACCOUNT_ID',
  databaseId: 'D1_DATABASE_ID',
  apiToken: 'CLOUDFLARE_D1_API_TOKEN',
  serviceUrl: 'KEEPER_DB_SERVICE_URL',
  serviceToken: 'KEEPER_DB_SERVICE_TOKEN',
  /** Read by `dbRequests.ts`. */
  requestCount: 'DB_REQUEST_COUNT_ENABLED',
  requestLine: 'DB_REQUEST_ALERT_PER_5_MIN',
} as const;

const ACCOUNT_SETTINGS = [HOST_SETTINGS.accountId, HOST_SETTINGS.databaseId, HOST_SETTINGS.apiToken] as const;

export interface HostDatabases {
  /** The database shared with the indexer and the agent. */
  db?: D1Database;
  /** The keeper's private database. */
  keeperDb?: D1Database;
  /** Why not both are open, or null when they are. Names settings, never a value. */
  problem: string | null;
  /** The way they are reached, for the start line; null when neither is open. */
  route: string | null;
}

/** The service's origin, or null when the setting is no https origin. */
function serviceOrigin(raw: string): string | null {
  try {
    const url = new URL(raw);
    const bare = url.pathname === '/' && url.search === '' && url.hash === '' && url.username === '' && url.password === '';
    return url.protocol === 'https:' && bare ? url.origin : null;
  } catch {
    return null;
  }
}

export function openDatabases(vars: Record<string, string | undefined>, fetchFn?: typeof fetch): HostDatabases {
  const open = (endpoint: D1HttpEndpoint) => openD1Http({ ...endpoint, fetchFn: countedDbFetch(fetchFn) });
  const none = (problem: string): HostDatabases => ({ problem, route: null });

  const url = vars[HOST_SETTINGS.serviceUrl];
  const token = vars[HOST_SETTINGS.serviceToken];
  if (url || token) {
    if (!url || !token) return none(`${url ? HOST_SETTINGS.serviceToken : HOST_SETTINGS.serviceUrl} unset; no database is bound`);
    const origin = serviceOrigin(url);
    if (origin === null) return none(`${HOST_SETTINGS.serviceUrl} is not an https origin; no database is bound`);
    const unused = vars[HOST_SETTINGS.apiToken] ? `; ${HOST_SETTINGS.apiToken} is set and not used, so remove it` : '';
    return {
      db: open({ url: `${origin}/shared/query`, token }),
      keeperDb: open({ url: `${origin}/keeper/query`, token }),
      problem: null,
      route: `the keeper's own database service${unused}`,
    };
  }

  const accountId = vars[HOST_SETTINGS.accountId];
  const databaseId = vars[HOST_SETTINGS.databaseId];
  const apiToken = vars[HOST_SETTINGS.apiToken];
  if (databaseId && databaseId.toLowerCase() === PRIVATE_DB_ID.toLowerCase()) {
    // Both handles would be one database, the barrier gone. Neither is bound.
    return none(`${HOST_SETTINGS.databaseId} names the keeper's private database; no database is bound`);
  }
  for (const k of [HOST_SETTINGS.accountId, HOST_SETTINGS.databaseId]) {
    if (vars[k] && !isD1Id(vars[k])) return none(`${k} is not an id; no database is bound`);
  }
  const missing = ACCOUNT_SETTINGS.filter((k) => !vars[k]);
  const handle = (id: string | undefined) => (accountId && apiToken && id ? open(accountEndpoint({ accountId, databaseId: id, apiToken })) : undefined);
  const db = handle(databaseId);
  return {
    ...(db && { db }),
    // Without the shared id the private database still opens: the lease lives there.
    ...(accountId && apiToken && { keeperDb: handle(PRIVATE_DB_ID) }),
    problem: missing.length > 0 ? `${missing.join(', ')} unset` : null,
    route: missing.length > 0 ? null : "Cloudflare's D1 API",
  };
}

/**
 * What every program says at its start, and in `--check`: the way it reaches
 * its databases, or why it has none. Not fatal: each of its runs declines and
 * says so too. An operator reads this line before revoking the account token
 * (`apps/keeper-db/README.md`), so no program may start without it.
 */
export function databaseStartLine(vars: Record<string, string | undefined>): string {
  const { problem, route } = openDatabases(vars);
  return problem === null ? `databases: ${route}` : `no databases: ${problem}; every run will decline`;
}
