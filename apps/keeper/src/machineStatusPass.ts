/**
 * apps/keeper — the lease holder's machine status step (#4795).
 *
 * Armed by OPS_STATUS_ENABLED. Each tick the lease holder:
 *   1. records its own row in `keeper_machine`: holder, the build it runs,
 *      the address it signs with and the updater's last run as this machine
 *      recorded it;
 *   2. reads every machine's row and raises one ops alert per problem
 *      ({@link machineProblems}): a standby that is not ready or has stopped
 *      reporting, an updater that failed or stopped running;
 *   3. clears the alert record of every problem that is gone, so the next
 *      occurrence alerts at once.
 *
 * Read-only on chain: it signs and sends nothing. A failed read or write is
 * logged and retried next tick; it never holds back another pass.
 *
 * A runner that declines the lease records its own row from the tick itself
 * ({@link recordDecline}), before it returns, so an operator sees a second
 * machine running beside the holder.
 */

import { redactedError } from '@vaipakam/lib/errorDescription';
import type { Env } from './env';
import { keeperBuild } from './decisionRecord';
import { resolveKeeperAccount } from './keeper';
import {
  MACHINE_ALERT_INTERVAL_SEC,
  machineProblemKeys,
  machineProblems,
  readMachines,
  readUpdateRecord,
  recordTickRole,
  type MachineRow,
} from './machineStatus';
import { servingText } from './providerNotices';
import { networkHealth } from './providers';
import { resolveOpsAlerts, sendOpsAlert, type OpsAlertOutcome } from './opsAlert';

/** The flag's value as the pass gates read it: `true` or `1` exactly. */
export function opsStatusOn(env: { OPS_STATUS_ENABLED?: string }): boolean {
  return env.OPS_STATUS_ENABLED === 'true' || env.OPS_STATUS_ENABLED === '1';
}

/** Injected for tests; defaults to the real reads, writes and alerts. */
export interface MachineStatusDeps {
  record: typeof recordTickRole;
  read: (db: D1Database) => Promise<MachineRow[]>;
  send: (env: Env, key: string, text: string, intervalSec: number) => Promise<OpsAlertOutcome>;
  clear: (env: Env, keys: readonly string[]) => Promise<void>;
}

const DEFAULT_DEPS: MachineStatusDeps = {
  record: recordTickRole,
  read: readMachines,
  send: (env, key, text, intervalSec) => sendOpsAlert(env, key, text, intervalSec),
  clear: (env, keys) => resolveOpsAlerts(env, keys),
};

/** What one run did, for the log and the tests. */
export interface MachineStatusResult {
  recorded: boolean;
  problems: string[];
  alerted: string[];
}

/** The lease holder's step. `env` is the resolved env; `db` its KEEPER_DB. */
export async function runMachineStatus(
  env: Env,
  db: D1Database,
  runnerId: string,
  nowMs: number,
  deps: MachineStatusDeps = DEFAULT_DEPS,
): Promise<MachineStatusResult> {
  const key = env.KEEPER_PRIVATE_KEY ? resolveKeeperAccount(env.KEEPER_PRIVATE_KEY) : null;
  const signer = key !== null && 'account' in key ? key.account.address : null;
  const recorded = await deps.record(db, {
    runnerId,
    role: 'holder',
    roleNote: null,
    build: keeperBuild(),
    signer,
    providers: servingText(networkHealth()),
    nowMs,
    update: readUpdateRecord(),
  });

  let rows: MachineRow[];
  try {
    rows = await deps.read(db);
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn(`[keeper] machine status not read (${redactedError(err, { stack: false })}); retried next tick`);
    return { recorded, problems: [], alerted: [] };
  }
  const problems = machineProblems(rows, runnerId, nowMs);
  const raised = new Set(problems.map((p) => p.key));
  const alerted: string[] = [];
  for (const p of problems) {
    const outcome = await deps.send(env, p.key, `⚠️ ${p.text}`, MACHINE_ALERT_INTERVAL_SEC);
    if (outcome === 'sent') {
      alerted.push(p.key);
      // Telegram's answer is acceptance, not delivery (#4429).
      // eslint-disable-next-line no-console
      console.warn(`[keeper] machine status: ${p.key} accepted by Telegram`);
    }
  }
  // One batched clear for every problem that is gone (a no-op for a key
  // that was never raised).
  const gone = rows.flatMap((m) => machineProblemKeys(m.runnerId)).filter((k) => !raised.has(k));
  await deps.clear(env, gone);
  if (problems.length > 0) {
    // eslint-disable-next-line no-console
    console.warn(`[keeper] machine status: ${problems.map((p) => p.key).join(', ')}`);
  }
  return { recorded, problems: problems.map((p) => p.key), alerted };
}

/**
 * A runner that declined the lease records so. `reason` is the lease's own
 * decline line, which names the holder by runner id. No signer is written:
 * a declined runner signs nothing.
 */
export async function recordDecline(db: D1Database, runnerId: string, reason: string, nowMs: number): Promise<void> {
  await recordTickRole(db, {
    runnerId,
    role: 'declined',
    roleNote: reason,
    build: keeperBuild(),
    signer: null,
    providers: null,
    nowMs,
    update: readUpdateRecord(),
  });
}
