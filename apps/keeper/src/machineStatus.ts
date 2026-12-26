/**
 * apps/keeper — each keeper machine's own row, for the operator (#4795).
 *
 * The keeper runs on one machine at a time (the one-runner lease,
 * `runnerLease.ts`), with a stopped standby beside it. An operator needs to
 * know, without logging in to either: which build each machine runs, whether
 * its updater is working, which one holds the lease, whether the standby
 * could take over now, and when each network was last scanned, last sent to
 * and last skipped on, with the reason by name.
 *
 * Where each figure comes from, so nothing is guessed:
 *
 *   - `keeper_machine` (keeper-private migration 0024), one row per
 *     `KEEPER_RUNNER_ID`:
 *       - the keeper's tick writes the role (lease holder, or declined with
 *         the holder's name), the build, the address it signs with (holder
 *         only) and the tick time ({@link recordTickRole});
 *       - the standby readiness check (`host/readinessHost.ts`) writes the
 *         ready columns ({@link recordReadiness});
 *       - both copy the updater's own record of its last run, which the
 *         update unit writes beside the releases when it finishes
 *         ({@link parseUpdateRecord}).
 *   - The per-network figures are read from the decision record (#3920,
 *     migration 0012) when the status is asked for, never copied
 *     ({@link readNetworkStatus}). There is one runner at a time, so the
 *     record is the lease holder's.
 *
 * Private by design: the row names a runner only by its runner id, never a
 * host name or an address of a machine, and nothing outside the keeper reads
 * it. The public `/health/keeper` stays posture and build only (#4589).
 *
 * Alerts. The lease holder's tick, armed by OPS_STATUS_ENABLED, raises one ops
 * alert per problem it can see in the other rows ({@link machineProblems}): a
 * standby whose readiness check says not ready, or that has stopped
 * reporting, and a machine whose updater failed or stopped running. Each is
 * cleared once its condition is gone. An alert says it was accepted by
 * Telegram, never that it was delivered: Telegram's answer is acceptance only
 * (#4429).
 */

import { redactedError } from '@vaipakam/lib/errorDescription';

/** How often the updater runs (`vaipakam-keeper-update.timer`). */
export const UPDATE_INTERVAL_MS = 5 * 60_000;
/** How often the standby readiness check runs (`vaipakam-keeper-readiness.timer`). */
export const READINESS_INTERVAL_MS = 5 * 60_000;
/** How many intervals may pass before a reporting machine reads as stale. */
export const STALE_INTERVALS = 3;
/** Re-send interval for a standing machine problem. */
export const MACHINE_ALERT_INTERVAL_SEC = 6 * 60 * 60;

/** The updater's own record of its last finished run. */
export interface UpdateRecord {
  /** Unix ms when the run finished. */
  at: number;
  /** systemd's result word for the run: 'success', 'exit-code', 'timeout', ... */
  result: string;
}

/**
 * Parse the line the update unit writes when a run finishes
 * (`ExecStopPost` in `vaipakam-keeper-update.service`):
 * `<unix seconds> <systemd result> <exit status>`. Anything else is null:
 * an unreadable record is reported as unknown, never as a success.
 */
export function parseUpdateRecord(text: string | null | undefined): UpdateRecord | null {
  if (typeof text !== 'string') return null;
  const m = /^\s*(\d{9,11})\s+([a-z-]{1,32})(?:\s+\S{0,16})?\s*$/.exec(text);
  if (m === null) return null;
  return { at: Number(m[1]) * 1000, result: m[2] as string };
}

/**
 * Where the machine host finds the updater's record. A Worker has none, so
 * its rows carry no update figures (said as unknown in the status read).
 */
let updateRecordReader: () => UpdateRecord | null = () => null;

/** The machine host names its reader once, at start-up. */
export function setUpdateRecordReader(read: () => UpdateRecord | null): void {
  updateRecordReader = read;
}

/** The updater's last run as this process can read it, or null. */
export function readUpdateRecord(): UpdateRecord | null {
  try {
    return updateRecordReader();
  } catch {
    return null;
  }
}

/** One machine's row, as stored. */
export interface MachineRow {
  runnerId: string;
  role: 'holder' | 'declined' | null;
  roleNote: string | null;
  build: string | null;
  signer: string | null;
  /** Which provider answered last on each network (`providerNotices.ts`), as of `tickAt`. */
  providers: string | null;
  tickAt: number | null;
  updateAt: number | null;
  updateResult: string | null;
  ready: boolean | null;
  readyNote: string | null;
  readyAt: number | null;
}

/** Bound a free-text field before it is stored. */
function clip(text: string, max = 300): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/**
 * Record what this runner's tick saw: the holder (with the address it signs
 * with) or a decline naming whose lease it is. Never throws: a status row is
 * never a reason to hold back a tick's work.
 */
export async function recordTickRole(
  db: D1Database,
  row: {
    runnerId: string;
    role: 'holder' | 'declined';
    roleNote: string | null;
    build: string;
    signer: string | null;
    /** Null from a runner that declined: it reads no network. */
    providers: string | null;
    nowMs: number;
    update: UpdateRecord | null;
  },
): Promise<boolean> {
  try {
    await db
      .prepare(
        `INSERT INTO keeper_machine (runner_id, role, role_note, build, signer, tick_at, update_at, update_result, providers)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
         ON CONFLICT (runner_id) DO UPDATE SET
           role = excluded.role, role_note = excluded.role_note, build = excluded.build,
           signer = COALESCE(excluded.signer, keeper_machine.signer), tick_at = excluded.tick_at,
           providers = excluded.providers,
           update_at = COALESCE(excluded.update_at, keeper_machine.update_at),
           update_result = COALESCE(excluded.update_result, keeper_machine.update_result)`,
      )
      .bind(
        clip(row.runnerId, 120),
        row.role,
        row.roleNote === null ? null : clip(row.roleNote),
        clip(row.build, 80),
        row.signer === null ? null : row.signer.toLowerCase(),
        row.nowMs,
        row.update?.at ?? null,
        row.update?.result ?? null,
        row.providers === null || row.providers === '' ? null : clip(row.providers, 500),
      )
      .run();
    return true;
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn(`[keeper] machine status not recorded: ${redactedError(err)}`);
    return false;
  }
}

/** Record a readiness check's outcome. Never throws. */
export async function recordReadiness(
  db: D1Database,
  row: { runnerId: string; build: string; ready: boolean; note: string; nowMs: number; update: UpdateRecord | null },
): Promise<boolean> {
  try {
    await db
      .prepare(
        `INSERT INTO keeper_machine (runner_id, build, ready, ready_note, ready_at, update_at, update_result)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT (runner_id) DO UPDATE SET
           build = excluded.build, ready = excluded.ready, ready_note = excluded.ready_note,
           ready_at = excluded.ready_at,
           update_at = COALESCE(excluded.update_at, keeper_machine.update_at),
           update_result = COALESCE(excluded.update_result, keeper_machine.update_result)`,
      )
      .bind(
        clip(row.runnerId, 120),
        clip(row.build, 80),
        row.ready ? 1 : 0,
        clip(row.note, 500),
        row.nowMs,
        row.update?.at ?? null,
        row.update?.result ?? null,
      )
      .run();
    return true;
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn(`[keeper] readiness not recorded: ${redactedError(err)}`);
    return false;
  }
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);

/** Every machine's row. Throws on a failed read: the caller says it could not read. */
export async function readMachines(db: D1Database): Promise<MachineRow[]> {
  const r = await db
    .prepare(
      `SELECT runner_id, role, role_note, build, signer, providers, tick_at, update_at, update_result, ready, ready_note, ready_at
       FROM keeper_machine ORDER BY runner_id`,
    )
    .all<Record<string, unknown>>();
  return (r.results ?? []).map((x) => ({
    runnerId: String(x.runner_id),
    role: x.role === 'holder' || x.role === 'declined' ? x.role : null,
    roleNote: str(x.role_note),
    build: str(x.build),
    signer: str(x.signer),
    providers: str(x.providers),
    tickAt: num(x.tick_at),
    updateAt: num(x.update_at),
    updateResult: str(x.update_result),
    ready: x.ready === 1 ? true : x.ready === 0 ? false : null,
    readyNote: str(x.ready_note),
    readyAt: num(x.ready_at),
  }));
}

/** A problem one machine row shows, with the alert key it is raised under. */
export interface MachineProblem {
  key: string;
  text: string;
}

const minutes = (ms: number): string => `${Math.max(0, Math.round(ms / 60_000))} min`;

/**
 * What the rows show is wrong, by machine. Pure, so the rule is testable:
 *
 *   - a machine whose readiness check reported not ready;
 *   - a machine that has reported readiness before but not for
 *     {@link STALE_INTERVALS} intervals (its check stopped running);
 *   - a machine whose updater's last run did not succeed;
 *   - a machine whose updater has not finished a run for
 *     {@link STALE_INTERVALS} intervals, judged only from a record that is
 *     itself fresh (a stopped standby still writes it through its readiness
 *     check; a row nothing refreshes is the readiness rule's to report).
 *
 * `self` is the lease holder's own runner id: its readiness columns are not
 * judged (a holder need not run the standby check), its updater is.
 */
export function machineProblems(rows: readonly MachineRow[], self: string, nowMs: number): MachineProblem[] {
  const out: MachineProblem[] = [];
  const readyStale = STALE_INTERVALS * READINESS_INTERVAL_MS;
  const updateStale = STALE_INTERVALS * UPDATE_INTERVAL_MS;
  for (const m of rows) {
    if (m.runnerId !== self && m.readyAt !== null) {
      if (nowMs - m.readyAt > readyStale) {
        out.push({
          key: `keeper-machine-silent:${m.runnerId}`,
          text: `Keeper standby "${m.runnerId}" has not reported readiness for ${minutes(nowMs - m.readyAt)} (it checks every ${minutes(READINESS_INTERVAL_MS)}). Its readiness timer or the machine may be down; a failover to it is unproven until it reports again.`,
        });
      } else if (m.ready === false) {
        out.push({
          key: `keeper-machine-not-ready:${m.runnerId}`,
          text: `Keeper standby "${m.runnerId}" is NOT ready to take over: ${m.readyNote ?? 'no reason recorded'}.`,
        });
      }
    }
    if (m.updateAt !== null) {
      const refreshedAt = Math.max(m.tickAt ?? 0, m.readyAt ?? 0);
      const rowFresh = nowMs - refreshedAt <= readyStale;
      if (m.updateResult !== null && m.updateResult !== 'success') {
        out.push({
          key: `keeper-machine-update-failed:${m.runnerId}`,
          text: `Keeper machine "${m.runnerId}": its updater's last run ended "${m.updateResult}" ${minutes(nowMs - m.updateAt)} ago, so it may not be on the latest build. See journalctl -u vaipakam-keeper-update on that machine.`,
        });
      } else if (rowFresh && nowMs - m.updateAt > updateStale) {
        out.push({
          key: `keeper-machine-update-silent:${m.runnerId}`,
          text: `Keeper machine "${m.runnerId}": its updater has not finished a run for ${minutes(nowMs - m.updateAt)} (it runs every ${minutes(UPDATE_INTERVAL_MS)}), so it may not be on the latest build.`,
        });
      }
    }
  }
  return out;
}

/** The keys a machine's problems can be raised under, for clearing. */
export function machineProblemKeys(runnerId: string): string[] {
  return ['silent', 'not-ready', 'update-failed', 'update-silent'].map((k) => `keeper-machine-${k}:${runnerId}`);
}

/** One network's figures from the decision record. */
export interface NetworkStatus {
  chainId: number;
  /** Per pass: the last run that served this network, and the last that finished. */
  passes: { pass: string; lastRunAt: number; lastRunEnded: string; lastDoneAt: number | null }[];
  /** The last transaction the RPC accepted on this network. */
  lastSend: { at: number; pass: string; tx: string } | null;
  /** Per pass: the latest skip or refusal and its reason, by name. */
  skips: { pass: string; step: string; outcome: string; reason: string; at: number }[];
}

/**
 * Read each network's figures from the decision record. The record holds one
 * runner's work at a time (the lease), so these are the lease holder's.
 * Throws on a failed read.
 */
export async function readNetworkStatus(db: D1Database, chainIds: readonly number[]): Promise<NetworkStatus[]> {
  // The latest run and the latest finished run are each read for one
  // network: a pass serving several networks reports each from the runs that
  // included it. The match is on the comma list with its ends closed, so 8453
  // never matches 84532.
  const runsFor = async (chainId: number) => {
    const like = `%,${chainId},%`;
    // One aggregate pass per network: the latest run id and the latest
    // finish per pass, then a join on those ids (linear in the history,
    // never a per-row correlated MAX).
    return db
      .prepare(
        `WITH latest AS (
           SELECT pass, MAX(id) AS id, MAX(CASE WHEN ended = 'done' THEN ended_at END) AS done_at
           FROM keeper_pass_run WHERE (',' || chains || ',') LIKE ? GROUP BY pass)
         SELECT r.pass AS pass, r.ended AS ended, r.ended_at AS ended_at, latest.done_at AS done_at
         FROM latest JOIN keeper_pass_run r ON r.id = latest.id`,
      )
      .bind(like)
      .all<Record<string, unknown>>();
  };
  const runsByChain = new Map<number, Record<string, unknown>[]>();
  for (const chainId of chainIds) runsByChain.set(chainId, (await runsFor(chainId)).results ?? []);
  const sends = await db
    .prepare(
      `SELECT chain_id, pass, tx, MAX(sent_at) AS sent_at FROM keeper_send WHERE answered = 1 GROUP BY chain_id`,
    )
    .all<Record<string, unknown>>();
  const skips = await db
    .prepare(
      `SELECT chain_id, pass, step, outcome, reason, MAX(last_seen) AS last_seen
       FROM keeper_decision_history WHERE outcome IN ('skipped', 'refused')
       GROUP BY chain_id, pass`,
    )
    .all<Record<string, unknown>>();
  return chainIds.map((chainId) => {
    const passes = (runsByChain.get(chainId) ?? [])
      .map((r) => ({
        pass: String(r.pass),
        lastRunAt: num(r.ended_at) ?? 0,
        lastRunEnded: String(r.ended),
        lastDoneAt: num(r.done_at),
      }))
      .sort((a, b) => a.pass.localeCompare(b.pass));
    const s = (sends.results ?? []).find((x) => Number(x.chain_id) === chainId);
    return {
      chainId,
      passes,
      lastSend: s ? { at: num(s.sent_at) ?? 0, pass: String(s.pass), tx: String(s.tx) } : null,
      skips: (skips.results ?? [])
        .filter((x) => Number(x.chain_id) === chainId)
        .map((x) => ({
          pass: String(x.pass),
          step: String(x.step ?? ''),
          outcome: String(x.outcome),
          reason: String(x.reason),
          at: num(x.last_seen) ?? 0,
        }))
        .sort((a, b) => a.pass.localeCompare(b.pass)),
    };
  });
}

const ago = (at: number | null, nowMs: number): string => (at === null ? 'unknown' : `${minutes(nowMs - at)} ago`);

/**
 * The one-runner lease as read for the status: the row, null when no machine
 * has held it, or a string saying why it could not be read.
 */
export type LeaseRead = { holder: string; expiresAt: number } | null | string;

/**
 * The operator's status, as plain lines. Says what it knows and names what it
 * does not; "last scan" is the last run of a pass that served the network,
 * never a claim that any one loan was checked.
 *
 * Who holds the lease NOW comes only from the lease row: a machine row's role
 * is what that machine saw at its last tick, which a stopped primary never
 * updates, so it is printed as such and never as current ownership.
 */
export function formatOpsStatus(
  machines: readonly MachineRow[],
  lease: LeaseRead,
  networks: readonly NetworkStatus[],
  nowMs: number,
): string[] {
  const until = (at: number): string => `${minutes(at - nowMs)} from now`;
  const out: string[] = [
    typeof lease === 'string'
      ? `Keeper lease: not read (${lease})`
      : lease === null
        ? 'Keeper lease: never held; the keeper is running nowhere'
        : lease.expiresAt > nowMs
          ? `Keeper lease: held by "${lease.holder}" (runs out ${until(lease.expiresAt)} unless renewed)`
          : `Keeper lease: LAPSED ${ago(lease.expiresAt, nowMs)} (last holder "${lease.holder}"); the keeper is running nowhere`,
    'Keeper machines:',
  ];
  if (machines.length === 0) out.push('  (no machine has recorded a row; OPS_STATUS_ENABLED / STANDBY_READINESS_ENABLED may be off)');
  for (const m of machines) {
    const role =
      m.role === 'holder'
        ? 'held the lease at its last tick'
        : m.role === 'declined'
          ? `declined at its last tick (${m.roleNote ?? 'lease held elsewhere'})`
          : 'no tick recorded';
    out.push(`  ${m.runnerId}: ${role}; build ${m.build ?? 'unknown'}; last tick ${ago(m.tickAt, nowMs)}`);
    out.push(
      `    updater: ${m.updateAt === null ? 'no record' : `${m.updateResult ?? 'unknown'} ${ago(m.updateAt, nowMs)}`}; readiness: ${
        m.readyAt === null ? 'never checked' : `${m.ready ? 'READY' : 'NOT READY'} ${ago(m.readyAt, nowMs)} (${m.readyNote ?? ''})`
      }`,
    );
    if (m.signer !== null) out.push(`    signs as ${m.signer}`);
    if (m.providers !== null) out.push(`    providers at that tick (network, answered last/of): ${m.providers}`);
  }
  for (const n of networks) {
    out.push(`Network ${n.chainId}:`);
    out.push(`  last accepted send: ${n.lastSend === null ? 'none recorded' : `${ago(n.lastSend.at, nowMs)} by ${n.lastSend.pass} (${n.lastSend.tx})`}`);
    if (n.passes.length === 0) out.push('  no pass run recorded for this network');
    for (const p of n.passes) {
      out.push(`  ${p.pass}: last scan of this network ${ago(p.lastRunAt, nowMs)} (${p.lastRunEnded}); last finished ${ago(p.lastDoneAt, nowMs)}`);
    }
    for (const s of n.skips) {
      out.push(`  last ${s.outcome} in ${s.pass}${s.step ? `/${s.step}` : ''} ${ago(s.at, nowMs)}: ${s.reason}`);
    }
  }
  return out;
}
