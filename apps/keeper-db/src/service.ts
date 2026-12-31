/**
 * `POST /shared/query` and `POST /keeper/query`: run one statement, or one
 * batch, on that database for one of the keeper machine's programs.
 *
 * What one request goes through, in order, and what each refusal is:
 *
 *   1. The route names a database (404), with POST (405).
 *   2. The bearer token names the program (401). Nothing of the body is read
 *      before this.
 *   3. The body is read up to the cap (413) and has the shape below (400).
 *   4. Every statement is checked against `@vaipakam/lib/keeperDbPolicy` for
 *      that program and database (403). One refused statement refuses the
 *      whole batch, before any of it runs.
 *   5. The statements run on the binding. A database that cannot take more
 *      work now answers 429, a fault that passes answers 503, and a statement
 *      the database refused, or any other failure, answers 400.
 *
 * The body is `{ sql, params }` or `{ batch: [{ sql, params }, …] }` and the
 * answer `{ success, result, errors }`, the shapes of Cloudflare's own D1 HTTP
 * API, so the keeper's one client (`apps/keeper/host/d1Http.ts`) reads both.
 * The keeper treats a 5xx as an outage and every 4xx as a refusal, but for a
 * 429 from the shared database (`src/chainOnly/faultRun.ts`), so an unknown
 * failure must never be answered as a 5xx here.
 *
 * A refusal says what was refused, never the bound values.
 */
import { bearerMatches } from '@vaipakam/lib/bearerAuth';
import { redactedError } from '@vaipakam/lib/errorDescription';
import {
  KEEPER_DB_CALLERS,
  KEEPER_DB_MAX_BODY_BYTES,
  refusalFor,
  type KeeperDbCaller,
  type KeeperDbName,
} from '@vaipakam/lib/keeperDbPolicy';
import { readJsonBody } from '@vaipakam/lib/requestBody';
import { TOKEN_OF, type Env } from './env';

/** A shorter token is treated as not set. */
export const MIN_TOKEN_LENGTH = 32;

const ROUTES: Readonly<Record<string, KeeperDbName>> = { '/shared/query': 'shared', '/keeper/query': 'keeper' };

type Param = string | number | null;
interface Statement {
  sql: string;
  params: Param[];
}

function answer(status: number, body: { result: unknown[] } | { error: string }): Response {
  const payload =
    'error' in body
      ? { success: false, result: [], errors: [{ message: body.error }] }
      : { success: true, result: body.result, errors: [] };
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

/** The program whose token this is, or null. Every token is compared, so the
 *  time taken does not say which one came close. */
async function callerOf(req: Request, env: Env): Promise<KeeperDbCaller | null> {
  const header = req.headers.get('authorization');
  const matches = await Promise.all(
    KEEPER_DB_CALLERS.map((c) => {
      const token = env[TOKEN_OF[c]];
      return bearerMatches(header, token !== undefined && token.length >= MIN_TOKEN_LENGTH ? token : undefined);
    }),
  );
  const found = KEEPER_DB_CALLERS.filter((_, i) => matches[i]);
  // Two programs set to one token would give one the other's rights.
  return found.length === 1 ? found[0]! : null;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function statementOf(raw: unknown): Statement | null {
  if (!isRecord(raw) || typeof raw.sql !== 'string') return null;
  const params = raw.params ?? [];
  if (!Array.isArray(params)) return null;
  const plain = params.every((p) => p === null || typeof p === 'string' || (typeof p === 'number' && Number.isFinite(p)));
  return plain ? { sql: raw.sql, params: params as Param[] } : null;
}

/** The statements of a body, and whether they came as a batch, or null. */
function statementsOf(body: unknown): { statements: Statement[]; batch: boolean } | null {
  if (!isRecord(body)) return null;
  const batch = 'batch' in body;
  if (batch && ('sql' in body || !Array.isArray(body.batch) || body.batch.length === 0)) return null;
  const statements = (batch ? (body.batch as unknown[]) : [body]).map(statementOf);
  return statements.some((s) => s === null) ? null : { statements: statements as Statement[], batch };
}

/** D1's own words for "too much at once". */
const TOO_MUCH = /overloaded|too many requests|exceeded its (?:cpu|memory) limit/i;
/** D1's own words for a fault that passes by itself. */
const PASSING = /network connection lost|object to be reset|transient issue|replica (?:was )?disconnected|code was updated|storage operation exceeded timeout/i;

/** The status that tells the keeper what kind of failure `message` is. */
export function statusOfFailure(message: string): 400 | 429 | 503 {
  if (TOO_MUCH.test(message)) return 429;
  return PASSING.test(message) ? 503 : 400;
}

export async function handleRequest(req: Request, env: Env): Promise<Response> {
  const name = ROUTES[new URL(req.url).pathname];
  if (name === undefined) return answer(404, { error: 'not found' });
  if (req.method !== 'POST') return answer(405, { error: 'method not allowed' });
  const caller = await callerOf(req, env);
  if (caller === null) return answer(401, { error: 'unauthorized' });
  try {
    return await runFor(caller, name, req, env);
  } catch (err) {
    // Whatever is not foreseen is a refusal, never a 5xx: see the file header.
    console.warn(`[keeper-db] ${caller} on ${name}: ${redactedError(err)}`);
    return answer(400, { error: 'the request could not be handled' });
  }
}

/** Steps 3 to 5, for a program already known. */
async function runFor(caller: KeeperDbCaller, name: KeeperDbName, req: Request, env: Env): Promise<Response> {
  const read = await readJsonBody(req, KEEPER_DB_MAX_BODY_BYTES);
  if (!read.ok) return answer(read.status, { error: read.error });
  const body = statementsOf(read.value);
  if (body === null) return answer(400, { error: 'not a statement or a batch of statements' });
  for (const s of body.statements) {
    const why = refusalFor(caller, name, s.sql);
    if (why !== null) {
      console.warn(`[keeper-db] refused ${caller} on ${name}: ${why}`);
      return answer(403, { error: `not allowed for ${caller} on ${name}: ${why}` });
    }
  }

  const db = name === 'shared' ? env.DB : env.KEEPER_DB;
  // Nothing the keeper does heals a missing binding, so it is no outage.
  if (db === undefined) return answer(400, { error: `the ${name} database is not bound` });
  try {
    const prepared = body.statements.map((s) => db.prepare(s.sql).bind(...s.params));
    const results = body.batch ? await db.batch(prepared) : [await prepared[0]!.all()];
    return answer(200, { result: results.map((r) => ({ results: r.results ?? [], success: r.success, meta: r.meta ?? {} })) });
  } catch (err) {
    const message = redactedError(err, { stack: false });
    const status = statusOfFailure(message);
    console.warn(`[keeper-db] ${caller} on ${name}: ${status} ${message}`);
    return answer(status, { error: message });
  }
}
