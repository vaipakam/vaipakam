/**
 * The keeper's raw env, built from process environment variables.
 *
 * On a Worker, Cloudflare delivers `WorkerEnv`: the D1 database as a binding,
 * the store-backed secrets as `{ get() }` bindings, and everything else as a
 * plain string. Here every value arrives as a string, so this builds the same
 * shape and hands it to the same `resolveEnv`, and nothing downstream of the
 * tick knows which host it is on:
 *
 *   - every variable is copied through as a string, which covers the arming
 *     flags and tuning knobs exactly as the Worker receives them. An EMPTY
 *     variable is dropped, so a blank line in the env file means "unset",
 *     as an unbound var does on the Worker. Without this, `KNOB=` would
 *     arrive as `''` and a numeric knob could read it as 0 instead of its
 *     default;
 *   - the keys in `SECRET_BINDING_KEYS` are wrapped as bindings;
 *   - `KEEPER_RUNNER_ID` (the one-runner lease's name for this copy, #2503)
 *     defaults to `host:<host name>` when the env file leaves it unset, so a
 *     machine set up before the setting existed still claims the lease
 *     instead of declining every tick;
 *   - `DB` and `KEEPER_DB` are the two databases the Worker binds, reached
 *     the way the settings choose (`databases.ts`).
 *
 * A database whose settings are missing is left absent, which the tick
 * already treats as a maintenance build: it declines the whole tick, naming
 * the unbound database, rather than running passes against half the state.
 */

import { hostname as osHostname } from 'node:os';
import { SECRET_BINDING_KEYS, type WorkerEnv } from '../src/env';
import { HOST_SETTINGS, openDatabases } from './databases';

/** Names of the host-only settings, so they are not copied into the env. */
const HOST_ONLY = new Set<string>(Object.values(HOST_SETTINGS));

export interface HostEnvResult {
  env: WorkerEnv;
  /** Why not both databases are bound, or null when they are (`databases.ts`). */
  databaseProblem: string | null;
  /** The way they are reached, or null when not both are bound. */
  databaseRoute: string | null;
}

export function buildHostEnv(
  vars: Record<string, string | undefined>,
  fetchFn?: typeof fetch,
  hostname: () => string = osHostname,
): HostEnvResult {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(vars)) {
    if (value === undefined || value === '' || HOST_ONLY.has(key)) continue;
    out[key] = value;
  }
  const secretKeys: readonly string[] = SECRET_BINDING_KEYS;
  for (const key of secretKeys) {
    const value = vars[key];
    if (value === undefined || value === '') {
      delete out[key];
      continue;
    }
    out[key] = { get: async () => value };
  }

  if (out.KEEPER_RUNNER_ID === undefined) out.KEEPER_RUNNER_ID = `host:${hostname()}`;

  const { db, keeperDb, problem, route } = openDatabases(vars, fetchFn);
  if (db) out.DB = db;
  if (keeperDb) out.KEEPER_DB = keeperDb;
  return { env: out as WorkerEnv, databaseProblem: problem, databaseRoute: route };
}
