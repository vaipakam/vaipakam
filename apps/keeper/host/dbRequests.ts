/**
 * How many requests this program sends its databases, written down and watched.
 *
 * Every request the program's database client sends is counted, on either way
 * (`databases.ts`), and with `DB_REQUEST_COUNT_ENABLED=true` one row every five
 * minutes says how many there were and over how long, in the keeper's private
 * database (`keeper_db_requests`). The keeper adds up what the machine's
 * programs last wrote and tells the operator chat when that passes
 * `DB_REQUEST_ALERT_PER_5_MIN`. Off by default; without a line the rows are
 * written and nothing is told.
 *
 * It costs one request per program and five minutes. It is never waited for
 * and holds back no run, and a count that could not be written stays in memory
 * and goes into the next row.
 */
import { redactedError } from '@vaipakam/lib/errorDescription';
import type { Env } from '../src/env';
import { getOpsAlert } from '../src/db';
import { resolveOpsAlert, sendOpsAlert } from '../src/opsAlert';

export type DbProgram = 'keeper' | 'auto-pause' | 'safety-relayer';

const WINDOW_SEC = 300;
/** How far back a program's newest row still counts. */
const FRESH_SEC = 3 * WINDOW_SEC;
const KEEP_SEC = 30 * 86_400;
const ALERT_INTERVAL_SEC = 3_600;
const ALERT_KEY = 'db-requests';

let sent = 0;

/** `fetchFn` (the global one when absent), counting every request it sends. */
export function countedDbFetch(fetchFn?: typeof fetch): typeof fetch {
  return ((input: RequestInfo | URL, init?: RequestInit) => {
    sent += 1;
    return (fetchFn ?? globalThis.fetch)(input, init);
  }) as typeof fetch;
}

type Vars = Record<string, string | undefined>;

export const dbCountOn = (vars: Vars): boolean => vars.DB_REQUEST_COUNT_ENABLED === 'true';

/** The line above which the operators are told: a positive whole number, or null. */
export function dbAlertLine(vars: Vars): number | null {
  const raw = vars.DB_REQUEST_ALERT_PER_5_MIN?.trim();
  return raw && /^[1-9][0-9]{0,8}$/.test(raw) ? Number(raw) : null;
}

interface Row {
  program: string;
  runner: string;
  requests: number;
  seconds: number;
}

/** Requests per five minutes, all programs together, each by its newest row
 *  (the rows come newest first). */
export function perFiveMinutes(rows: readonly Row[]): { total: number; parts: [string, number][] } {
  const newest = new Map<string, Row>();
  for (const r of rows) {
    const key = `${r.program}|${r.runner}`;
    if (!newest.has(key)) newest.set(key, r);
  }
  const by = new Map<string, number>();
  for (const r of newest.values()) by.set(r.program, (by.get(r.program) ?? 0) + (r.requests * WINDOW_SEC) / Math.max(1, r.seconds));
  const parts = [...by].map(([p, n]): [string, number] => [p, Math.round(n)]).sort((a, b) => b[1] - a[1]);
  return { total: parts.reduce((n, [, m]) => n + m, 0), parts };
}

/** One look per call; a call made while the last one still writes does nothing. */
export function createDbRequestWatch(deps: { program: DbProgram; log: (line: string) => void; nowSec?: () => number }) {
  const nowSec = deps.nowSec ?? (() => Math.floor(Date.now() / 1000));
  let since = nowSec();
  let busy = false;
  return async (vars: Vars, runner: string, keeperDb: D1Database | undefined): Promise<void> => {
    const now = nowSec();
    if (busy || !dbCountOn(vars) || keeperDb === undefined || now - since < WINDOW_SEC) return;
    busy = true;
    try {
      // This request belongs to the next row: what is written is `counted`.
      const counted = sent;
      const [, , latest] = await keeperDb.batch<Row>([
        keeperDb
          .prepare('INSERT OR REPLACE INTO keeper_db_requests (program, runner, at, requests, seconds) VALUES (?1, ?2, ?3, ?4, ?5)')
          .bind(deps.program, runner, now, counted, now - since),
        keeperDb.prepare('DELETE FROM keeper_db_requests WHERE at < ?1').bind(now - KEEP_SEC),
        keeperDb.prepare('SELECT program, runner, requests, seconds FROM keeper_db_requests WHERE at > ?1 ORDER BY at DESC').bind(now - FRESH_SEC),
      ]);
      sent -= counted;
      since = now;
      if (deps.program !== 'keeper') return;
      const line = dbAlertLine(vars);
      if (line === null) {
        if (vars.DB_REQUEST_ALERT_PER_5_MIN?.trim()) deps.log('DB_REQUEST_ALERT_PER_5_MIN is not a positive whole number; database requests are counted and nothing is told');
        return;
      }
      const { total, parts } = perFiveMinutes(latest?.results ?? []);
      const env = { TG_OPS_BOT_TOKEN: vars.TG_OPS_BOT_TOKEN, TG_OPS_CHAT_ID: vars.TG_OPS_CHAT_ID, KEEPER_DB: keeperDb } as unknown as Env;
      if (total > line) {
        const who = parts.map(([p, n]) => `${p} ${n}`).join(', ');
        await sendOpsAlert(env, ALERT_KEY, `The keeper machine's programs send their databases ${total} requests in five minutes, above the line of ${line} (${who}).`, ALERT_INTERVAL_SEC, now);
      } else if ((await getOpsAlert(env.KEEPER_DB, ALERT_KEY)) !== null) {
        await resolveOpsAlert(env, ALERT_KEY);
      }
    } catch (err) {
      deps.log(`database requests not written down this time: ${redactedError(err, { stack: false })}`);
    } finally {
      busy = false;
    }
  };
}
