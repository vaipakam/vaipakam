/**
 * The keeper standby's readiness check (#4795): `keeper-host.mjs --readiness`.
 *
 * Run by `vaipakam-keeper-readiness.timer` on the standby, with the keeper's
 * own env file, while the keeper unit there is stopped. It answers one
 * question: could this machine take over now? Each run it:
 *
 *   - confirms both databases' schemas, as a tick would;
 *   - reads the one-runner lease (never claims or renews it);
 *   - checks the key derives, and to the same address the lease holder
 *     recorded it signs with;
 *   - asks each network's RPC for its chain id;
 *   - reads the updater's own record of its last run;
 *   - compares its arming switches with the ones the keeper last recorded,
 *     so a takeover would not run with a pass the holder has on switched off,
 *     or the reverse;
 *
 * and records ready or not ready, with every reason, in its `keeper_machine`
 * row. The lease holder's tick turns a not-ready or silent standby into an
 * ops alert (`src/machineStatusPass.ts`).
 *
 * This check is also the cross-watch for the primary: when no machine holds
 * the lease (it lapses ten minutes after the last tick), the keeper is
 * running nowhere, and this check raises its own ops alert. It does not start
 * the keeper: a failover is the operator's step (stop the primary first,
 * then start the standby; docs/ops/KeeperMachine.md).
 *
 * It signs nothing, sends nothing to any chain, and writes only its own row
 * and its alert record. Armed by STANDBY_READINESS_ENABLED; disarmed, it says
 * so and exits.
 *
 * `--status` (same env) prints the private operator status: every machine's
 * row and each network's last scan, last accepted send and last skip by name.
 */

import { createSchemaGate, type SchemaCheck } from '@vaipakam/lib/d1SchemaGate';
import { redactedError } from '@vaipakam/lib/errorDescription';
import { getChainConfigs, resolveEnv, type Env } from '../src/env';
import { keeperBuild } from '../src/decisionRecord';
import { keeperFlagOn, resolveKeeperAccount } from '../src/keeper';
import { indexerAdoptedFor } from '../src/keeperEpoch';
import {
  formatOpsStatus,
  readMachines,
  readNetworkStatus,
  readUpdateRecord,
  recordReadiness,
  UPDATE_INTERVAL_MS,
  type LeaseRead,
  type MachineRow,
  type UpdateRecord,
} from '../src/machineStatus';
import { resolveOpsAlert, sendOpsAlert } from '../src/opsAlert';
import { MIN_COUNT_ANSWERS, NONCE_CHECK_RPCS_VAR, readNonceCheckRpcs } from '../src/nonceTakeover';
import { LEASE_NAME } from '../src/runnerLease';
import { switchStates } from '../src/tick';
import { buildHostEnv } from './hostEnv';
import { checkPrivateDb } from './privateDbGate';
import { schemaDeclineLine } from './hostTick';

type Vars = Record<string, string | undefined>;

export const READINESS_FLAG = 'STANDBY_READINESS_ENABLED';
/** The ops alert raised when no machine holds the keeper lease. */
export const LEASE_LAPSED_ALERT_KEY = 'keeper-lease-lapsed';
export const LEASE_LAPSED_ALERT_INTERVAL_SEC = 60 * 60;
/** An updater record older than this reads as stopped (four runs missed). */
export const UPDATE_FRESH_MS = 4 * UPDATE_INTERVAL_MS;
const RPC_TIMEOUT_MS = 10_000;
/**
 * How far back the keeper's own run record is read for the networks it
 * serves. Passes run every tick, so an hour holds every network served now
 * and drops one the keeper stopped serving a while ago.
 */
export const SERVED_WINDOW_MS = 60 * 60_000;

export function readinessArmed(vars: Vars): boolean {
  return vars[READINESS_FLAG] === 'true' || vars[READINESS_FLAG] === '1';
}

/** Everything one run gathered. A figure it could not read is null with a reason. */
export interface ReadinessFacts {
  selfId: string;
  nowMs: number;
  /** Why the schemas are not current, or null. */
  schemaProblem: string | null;
  /** The lease row; null when there is none; a string when it could not be read. */
  lease: LeaseRead;
  keeperEnabled: boolean;
  keyProblem: string | null;
  signer: string | null;
  /** The address the lease holder recorded it signs with, when known. */
  holderSigner: string | null;
  /**
   * Each network this machine has an RPC for: that RPC's problem, and how many
   * of the RPCs a takeover reads nonces from answered for the right chain (its
   * own plus its `NONCE_CHECK_RPCS` entries), with what the others said.
   */
  networks: {
    id: number;
    name: string;
    problem: string | null;
    countAnswers: number;
    checkProblems: string[];
    /**
     * Why the tick's deployment gate would decline this network (the indexer
     * has not settled on the Diamond this build names), or null.
     */
    deploymentProblem: string | null;
  }[];
  /** Why `NONCE_CHECK_RPCS` could not be read, or null. */
  nonceCheckUnread: string | null;
  /**
   * The networks the keeper ran passes on within {@link SERVED_WINDOW_MS}, from
   * its run record; a string when that record could not be read.
   */
  servedNetworks: number[] | string;
  update: UpdateRecord | null;
  /** Arming switches that differ from the keeper's last recorded ones; a string when unread. */
  switchDiff: { name: string; recordedOn: boolean; selfOn: boolean }[] | string;
}

export interface ReadinessVerdict {
  ready: boolean;
  /** One line: every problem, then what is known but not judged. */
  note: string;
  /** True when no machine holds the lease: the keeper runs nowhere. */
  leaseLapsed: boolean;
}

const ago = (ms: number): string => `${Math.max(0, Math.round(ms / 60_000))} min ago`;

/** The rule, pure: ready only when nothing below stands in the way. */
export function assessReadiness(f: ReadinessFacts): ReadinessVerdict {
  const problems: string[] = [];
  const notes: string[] = [];
  if (f.schemaProblem !== null) problems.push(f.schemaProblem);
  let leaseLapsed = false;
  if (typeof f.lease === 'string') {
    problems.push(`lease not read (${f.lease})`);
  } else if (f.lease === null || f.lease.expiresAt <= f.nowMs) {
    leaseLapsed = true;
    notes.push(f.lease === null ? 'no machine has held the lease yet' : `the lease lapsed ${ago(f.nowMs - f.lease.expiresAt)} (last holder "${f.lease.holder}")`);
  } else if (f.lease.holder === f.selfId) {
    notes.push('this machine holds the lease (it is the active keeper, not a standby)');
  } else {
    notes.push(`lease held by "${f.lease.holder}"`);
  }
  if (!f.keeperEnabled) problems.push('KEEPER_ENABLED is off here');
  if (f.keyProblem !== null) problems.push(`signing key ${f.keyProblem}`);
  else if (f.holderSigner === null) notes.push('the holder has recorded no signing address (OPS_STATUS_ENABLED off there?), so the key was not compared');
  else if (f.signer !== null && f.signer.toLowerCase() !== f.holderSigner.toLowerCase()) {
    problems.push(`this key signs as ${f.signer}, the holder signs as ${f.holderSigner}`);
  }
  if (f.networks.length === 0) problems.push('no network has an RPC here');
  for (const n of f.networks) if (n.problem !== null) problems.push(`${n.name} (${n.id}) RPC ${n.problem}`);
  // A takeover whose Diamond is not the indexer's would hold the lease and run
  // no pass at all (keeperEpoch.adoptKeeperDeployments declines the tick).
  for (const n of f.networks) if (n.deploymentProblem !== null) problems.push(`${n.name} (${n.id}): ${n.deploymentProblem}`);
  // A takeover signs nothing on a network until MIN_COUNT_ANSWERS RPCs give
  // the key's nonce counts (nonceTakeover.ts), so fewer is not ready.
  if (f.nonceCheckUnread !== null) problems.push(`${NONCE_CHECK_RPCS_VAR} unreadable: ${f.nonceCheckUnread}`);
  else {
    for (const n of f.networks) {
      if (n.countAnswers < MIN_COUNT_ANSWERS) {
        problems.push(
          `${n.name} (${n.id}): ${n.countAnswers} RPC(s) answer for the nonce takeover, it needs ${MIN_COUNT_ANSWERS}${
            n.checkProblems.length > 0 ? ` (${n.checkProblems.join(', ')})` : ` (add ${NONCE_CHECK_RPCS_VAR} entries)`
          }`,
        );
      }
    }
  }
  if (typeof f.servedNetworks === 'string') notes.push(`networks the keeper serves not compared (${f.servedNetworks})`);
  else {
    const here = new Set(f.networks.map((n) => n.id));
    const missing = f.servedNetworks.filter((id) => !here.has(id));
    if (missing.length > 0) problems.push(`no RPC here for network${missing.length === 1 ? '' : 's'} the keeper serves: ${missing.join(', ')}`);
    if (f.servedNetworks.length === 0) notes.push('the keeper recorded no run in the last hour, so its networks were not compared');
  }
  if (f.update === null) problems.push('no updater record');
  else if (f.update.result !== 'success') problems.push(`updater's last run ended "${f.update.result}" ${ago(f.nowMs - f.update.at)}`);
  else if (f.nowMs - f.update.at > UPDATE_FRESH_MS) problems.push(`updater last finished ${ago(f.nowMs - f.update.at)}`);
  if (typeof f.switchDiff === 'string') notes.push(`switches not compared (${f.switchDiff})`);
  else if (f.switchDiff.length > 0) {
    problems.push(
      `switches differ from the keeper's: ${f.switchDiff.map((d) => `${d.name} ${d.selfOn ? 'on' : 'off'} here, ${d.recordedOn ? 'on' : 'off'} there`).join(', ')}`,
    );
  }
  const note = [problems.length === 0 ? 'ready' : problems.join('; '), ...notes].join('; ');
  return { ready: problems.length === 0, note, leaseLapsed };
}

/** Ask one RPC for its chain id. The reason never names the URL (it carries a key). */
export async function rpcChainProblem(url: string, expected: number, fetchFn: typeof fetch = fetch): Promise<string | null> {
  try {
    const res = await fetchFn(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }),
      signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
    });
    if (!res.ok) return `answered HTTP ${res.status}`;
    const body = (await res.json()) as { result?: unknown };
    if (typeof body.result !== 'string') return 'gave no chain id';
    const got = Number.parseInt(body.result, 16);
    return got === expected ? null : `names chain ${got}`;
  } catch (err) {
    return `did not answer (${err instanceof Error && err.name === 'TimeoutError' ? 'timed out' : 'request failed'})`;
  }
}

export async function readLease(db: D1Database): Promise<ReadinessFacts['lease']> {
  try {
    const row = await db
      .prepare('SELECT holder, expires_at FROM keeper_runner_lease WHERE lease = ?1')
      .bind(LEASE_NAME)
      .first<{ holder: string; expires_at: number }>();
    return row === null ? null : { holder: String(row.holder), expiresAt: Number(row.expires_at) };
  } catch (err) {
    return redactedError(err, { stack: false });
  }
}

export async function readSwitchDiff(db: D1Database, mine: Record<string, boolean>): Promise<ReadinessFacts['switchDiff']> {
  try {
    const r = await db
      .prepare(
        `SELECT name, is_on FROM keeper_switch_history h
         WHERE id = (SELECT MAX(x.id) FROM keeper_switch_history x WHERE x.name = h.name)`,
      )
      .all<{ name: string; is_on: number }>();
    const rows = r.results ?? [];
    if (rows.length === 0) return 'the keeper has recorded no switches';
    const out: { name: string; recordedOn: boolean; selfOn: boolean }[] = [];
    for (const row of rows) {
      const name = String(row.name);
      if (!(name in mine)) continue; // a switch this build does not know
      const recordedOn = Number(row.is_on) === 1;
      if (mine[name] !== recordedOn) out.push({ name, recordedOn, selfOn: mine[name] as boolean });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  } catch (err) {
    return redactedError(err, { stack: false });
  }
}

/**
 * The networks the keeper ran passes on since `sinceMs`, from its run record
 * (`keeper_pass_run.chains`, a comma list). A string when it could not be read.
 */
export async function readServedNetworks(db: D1Database, sinceMs: number): Promise<number[] | string> {
  try {
    const res = await db
      .prepare(`SELECT DISTINCT chains FROM keeper_pass_run WHERE started_at >= ?`)
      .bind(sinceMs)
      .all<{ chains: string | null }>();
    const ids = new Set<number>();
    for (const r of res.results ?? []) {
      for (const part of String(r.chains ?? '').split(',')) {
        const id = Number(part.trim());
        if (part.trim() !== '' && Number.isSafeInteger(id) && id > 0) ids.add(id);
      }
    }
    return [...ids].sort((a, b) => a - b);
  } catch (err) {
    return redactedError(err, { stack: false });
  }
}

/** Injected for tests. */
export interface ReadinessDeps {
  vars: () => Vars;
  log: (line: string) => void;
  fetchFn?: typeof fetch;
  now?: () => number;
  gate?: { check(db: D1Database): Promise<SchemaCheck> };
}

/** Gather the facts for one run from a resolved env. */
export async function gatherReadiness(
  resolved: Env,
  db: { shared: D1Database; priv: D1Database },
  selfId: string,
  nowMs: number,
  deps: Pick<ReadinessDeps, 'fetchFn' | 'gate'>,
): Promise<ReadinessFacts> {
  let schemaProblem: string | null = null;
  const schema = await (deps.gate ?? createSchemaGate()).check(db.shared);
  if (schema.state !== 'current') schemaProblem = schemaDeclineLine(schema).replace(/^\[keeper-host\] /, '');
  const priv = await checkPrivateDb(db.priv);
  if (!priv.ok) schemaProblem = [schemaProblem, priv.line.replace(/^\[keeper-host\] tick declined: /, '')].filter(Boolean).join('; ');

  const lease = await readLease(db.priv);
  const key = resolved.KEEPER_PRIVATE_KEY ? resolveKeeperAccount(resolved.KEEPER_PRIVATE_KEY) : { problem: 'unset' };
  let holderSigner: string | null = null;
  if (lease !== null && typeof lease !== 'string' && lease.holder !== selfId) {
    try {
      const rows: MachineRow[] = await readMachines(db.priv);
      holderSigner = rows.find((m) => m.runnerId === lease.holder)?.signer ?? null;
    } catch {
      holderSigner = null;
    }
  }
  const chains = getChainConfigs(resolved);
  const checks = readNonceCheckRpcs(resolved.NONCE_CHECK_RPCS);
  const networks = await Promise.all(
    chains.map(async (c) => {
      const problem = await rpcChainProblem(c.rpc, c.id, deps.fetchFn);
      const extra = 'rpcs' in checks ? (checks.rpcs.get(c.id) ?? []) : [];
      // Entries are named by position, never by URL: a URL can carry a key.
      const extraProblems = await Promise.all(extra.map((url) => rpcChainProblem(url, c.id, deps.fetchFn)));
      const checkProblems = extraProblems.flatMap((p, i) => (p === null ? [] : [`check RPC ${i + 1} ${p}`]));
      const countAnswers = (problem === null ? 1 : 0) + extraProblems.filter((p) => p === null).length;
      let deploymentProblem: string | null = null;
      try {
        const adopted = await indexerAdoptedFor({ DB: db.shared }, c.id);
        const want = String(c.diamond).toLowerCase();
        if (adopted !== want) {
          deploymentProblem = `this build's Diamond ${want} is not the indexer's (${adopted ?? 'none settled'}); a takeover would decline every tick`;
        }
      } catch (err) {
        deploymentProblem = `the indexer's deployment record was not read (${redactedError(err, { stack: false })})`;
      }
      return { id: c.id, name: c.name, problem, countAnswers, checkProblems, deploymentProblem };
    }),
  );
  return {
    selfId,
    nowMs,
    schemaProblem,
    lease,
    keeperEnabled: keeperFlagOn(resolved),
    keyProblem: 'account' in key ? null : key.problem,
    signer: 'account' in key ? key.account.address : null,
    holderSigner,
    networks,
    nonceCheckUnread: 'unread' in checks ? checks.unread : null,
    servedNetworks: await readServedNetworks(db.priv, nowMs - SERVED_WINDOW_MS),
    update: readUpdateRecord(),
    switchDiff: await readSwitchDiff(db.priv, switchStates(resolved)),
  };
}

/**
 * One readiness run. Returns the process exit code: 0 when a verdict was
 * recorded (ready or not: the row says which), 1 when it could not run.
 */
export async function runReadiness(deps: ReadinessDeps): Promise<number> {
  const vars = deps.vars();
  if (!readinessArmed(vars)) {
    deps.log(`[readiness] ${READINESS_FLAG} is not on; nothing checked`);
    return 0;
  }
  const { env, missingD1, refusedD1 } = buildHostEnv(vars, deps.fetchFn);
  if (refusedD1 !== null || env.DB === undefined || env.KEEPER_DB === undefined) {
    deps.log(`[readiness] cannot run: ${refusedD1 ?? `database not configured (${missingD1.join(', ')} unset)`}`);
    return 1;
  }
  const selfId = env.KEEPER_RUNNER_ID as string;
  const nowMs = (deps.now ?? Date.now)();
  const resolved = await resolveEnv(env);
  const facts = await gatherReadiness(resolved, { shared: env.DB, priv: env.KEEPER_DB }, selfId, nowMs, deps);
  const verdict = assessReadiness(facts);
  deps.log(`[readiness] ${selfId}: ${verdict.ready ? 'READY' : 'NOT READY'}: ${verdict.note}`);
  const recorded = await recordReadiness(env.KEEPER_DB, {
    runnerId: selfId,
    build: keeperBuild(),
    ready: verdict.ready,
    note: verdict.note,
    nowMs,
    update: facts.update,
  });
  if (verdict.leaseLapsed) {
    const outcome = await sendOpsAlert(
      resolved,
      LEASE_LAPSED_ALERT_KEY,
      `🚨 No keeper machine holds the keeper lease (${typeof facts.lease === 'object' && facts.lease !== null ? `last holder "${facts.lease.holder}", lapsed ${ago(nowMs - facts.lease.expiresAt)}` : 'never held'}): the keeper is running nowhere. Standby "${selfId}" is ${verdict.ready ? 'ready' : `NOT ready (${verdict.note})`}. To fail over: confirm the primary's keeper unit is stopped, then start vaipakam-keeper on the standby (docs/ops/KeeperMachine.md).`,
      LEASE_LAPSED_ALERT_INTERVAL_SEC,
      Math.floor(nowMs / 1000),
    );
    // Telegram's answer is acceptance, not delivery (#4429).
    deps.log(`[readiness] lease lapsed: ops alert ${outcome === 'sent' ? 'accepted by Telegram' : outcome}`);
  } else if (typeof facts.lease !== 'string') {
    await resolveOpsAlert(resolved, LEASE_LAPSED_ALERT_KEY);
  }
  return recorded ? 0 : 1;
}

/** `--status`: print the private operator status. 0 on a read, 1 otherwise. */
export async function runStatus(deps: Pick<ReadinessDeps, 'vars' | 'log' | 'fetchFn' | 'now'>): Promise<number> {
  const { env, missingD1 } = buildHostEnv(deps.vars(), deps.fetchFn);
  if (env.KEEPER_DB === undefined) {
    deps.log(`[status] keeper database not configured (${missingD1.join(', ')} unset)`);
    return 1;
  }
  const resolved = await resolveEnv(env);
  try {
    const machines = await readMachines(env.KEEPER_DB);
    const lease = await readLease(env.KEEPER_DB);
    const networks = await readNetworkStatus(env.KEEPER_DB, getChainConfigs(resolved).map((c) => c.id));
    for (const line of formatOpsStatus(machines, lease, networks, (deps.now ?? Date.now)())) deps.log(line);
    return 0;
  } catch (err) {
    deps.log(`[status] could not read the status: ${redactedError(err, { stack: false })}`);
    return 1;
  }
}
