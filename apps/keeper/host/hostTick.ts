/**
 * One machine-hosted tick: build the env, confirm the schema, run the tick.
 *
 * SCHEMA. On Cloudflare the keeper's deploy reads whether the shared database
 * records every migration the build carries and publishes either way
 * (#2409, #3115); the Worker's `scheduled` handler declines every tick. A
 * machine has no deploy step: pulling new code and restarting IS the
 * release. So each tick first asks the database the same question, with the
 * shared gate and the shared database's migration list
 * (`@vaipakam/lib/d1SchemaGate`, #2410 — the list the keeper's deploy already
 * reports against), and declines by name while any migration is missing. It
 * resumes by itself once the indexer has applied them. The gate
 * caches only `current`, so the steady-state cost is one read per process.
 */

import { createSchemaGate, type SchemaCheck } from '@vaipakam/lib/d1SchemaGate';
import type { WorkerEnv } from '../src/env';
import { claimRunnerLease } from '../src/runnerLease';
import { runKeeperTick } from '../src/tick';
import { reportRequestCounts } from '../src/requestCounts';
import { buildHostEnv } from './hostEnv';
import { createDbRequestWatch } from './dbRequests';
import { createPrivateDbGate, type PrivateDbCheck } from './privateDbGate';
import { createChainOnlyHost } from './chainOnlyHost';
import { createProviderWatch } from './providerWatch';
import type { GoodTick } from '../src/chainOnly/goodTick';

type Launch = (passName: string, run: () => Promise<void>) => void;

export interface HostTickDeps {
  /** The process environment, read on every tick. */
  vars: () => Record<string, string | undefined>;
  log: (line: string) => void;
  /** Injected for tests; defaults to a gate over the shared database's list. */
  gate?: { check(db: D1Database): Promise<SchemaCheck> };
  /** Injected for tests; defaults to the keeper-private schema gate. */
  privateGate?: { check(priv: D1Database): Promise<PrivateDbCheck> };
  /** Injected for tests; defaults to the shared tick. */
  runTick?: (env: WorkerEnv, scheduledTimeMs: number, launch: Launch, onGoodTick?: (good: GoodTick) => Promise<void>) => Promise<void>;
  /** Injected for tests; defaults to the machine's chain-only step (#4850),
   *  which runs the normal path unchanged while the mode is off. */
  chainOnly?: ReturnType<typeof createChainOnlyHost>;
  /** Injected for tests; defaults to the machine's watch over its providers (#4921). */
  providerWatch?: ReturnType<typeof createProviderWatch>;
  /** Injected for tests; defaults to the global `fetch`. */
  fetchFn?: typeof fetch;
}

export function schemaDeclineLine(check: Exclude<SchemaCheck, { state: 'current' }>): string {
  if (check.state === 'unknown') {
    return '[keeper-host] tick declined: could not read d1_migrations to confirm the schema; retrying next tick';
  }
  return `[keeper-host] tick declined: D1 migration(s) ${check.missing.join(', ')} not applied; the indexer's deploy applies them, and ticks resume once it has`;
}

export function createHostTick(deps: HostTickDeps) {
  const gate = deps.gate ?? createSchemaGate();
  const privateGate = deps.privateGate ?? createPrivateDbGate();
  const runTick = deps.runTick ?? runKeeperTick;
  const chainOnly = deps.chainOnly ?? createChainOnlyHost({ log: deps.log });
  const providerWatch = deps.providerWatch ?? createProviderWatch({ log: (l) => deps.log(`[keeper-host] ${l}`) });
  const requestWatch = createDbRequestWatch({ program: 'keeper', log: (l) => deps.log(`[keeper-host] ${l}`) });
  return async (scheduledTimeMs: number, launch: Launch): Promise<void> => {
    // Rebuilt per tick, as a Worker resolves its bindings per invocation.
    const vars = deps.vars();
    const { env } = buildHostEnv(vars, deps.fetchFn);
    // What each job spent of the providers' request quota, once an hour, in
    // either mode (requestCounts.ts).
    reportRequestCounts((l) => deps.log(`[keeper-host] ${l}`));
    // #4921 — what the last ticks learned of the providers, in either mode and
    // whatever the databases answer. Never awaited: it holds back no pass.
    void providerWatch(env);
    // How many requests the databases are sent; never awaited either.
    void requestWatch(vars, String(env.KEEPER_RUNNER_ID), env.KEEPER_DB);
    // #4850 — the chain-only step decides first; it calls back into the
    // ordinary path below when the tick is a normal one.
    await chainOnly(env, scheduledTimeMs, launch, async (onGoodTick, schemaOk, tracked) => {
      // With no database the shared tick declines as a maintenance build.
      if (env.DB !== undefined) {
        const schema = await gate.check(env.DB);
        if (schema.state !== 'current') {
          deps.log(schemaDeclineLine(schema));
          return;
        }
        // #2450 — the keeper's private database: its migrations
        // (host/privateDbGate.ts). Without `KEEPER_DB` the shared tick declines
        // by itself, naming the unbound database.
        if (env.KEEPER_DB !== undefined) {
          const priv = await privateGate.check(env.KEEPER_DB);
          if (!priv.ok) {
            deps.log(priv.line);
            return;
          }
          schemaOk();
        }
      }
      await runTick(env, scheduledTimeMs, tracked, onGoodTick);
    });
  };
}

/**
 * Renews the one-runner lease on a minute the scheduler skipped because the
 * previous tick is still running (#2503). Renewal only: a claim by a runner
 * that does not already hold the lease is the same statement, so this can
 * never take the lease from another runner, and a decline is logged rather
 * than acted on (the next tick that starts declines by itself).
 */
export function createHostLeaseRenewal(deps: Pick<HostTickDeps, 'vars' | 'log' | 'fetchFn'>) {
  return async (): Promise<void> => {
    const { env } = buildHostEnv(deps.vars(), deps.fetchFn);
    // #1722 — the lease lives in the keeper's private database.
    if (env.KEEPER_DB === undefined) return;
    const lease = await claimRunnerLease(env.KEEPER_DB, env.KEEPER_RUNNER_ID);
    if (!lease.held) deps.log(`[keeper-host] lease not renewed during a long tick: ${lease.reason}`);
  };
}
