/**
 * Chain-only mode (#4850): the decision, once per tick, of whether the keeper
 * runs normally, runs in chain-only mode (case A or B), or holds.
 *
 * Pure: every input is passed in, and the result is the next state plus the
 * operator alerts to send. The host (`host/chainOnlyHost.ts`) probes the two
 * databases, reads the local record and the stay file, and acts on the result.
 *
 * The rule (design note 2026-12-21, Security conditions 1, 4, 8):
 *
 *   A. Shared database down by a transport fault, keeper database answering:
 *      the lease, nonce records and private-send records work as normal; the
 *      epoch fence is held by the record, which must name this runner, this
 *      build and every configured Diamond. Entered on the first such tick.
 *   B. Keeper database down by a transport fault (shared answering or not):
 *      entered only when ALL hold: the faults have run unbroken for a full
 *      lease TTL on the monotonic clock; the record names this runner, this
 *      build and every configured Diamond; and the record's last lease
 *      renewal was under one TTL old when the faults began. A stay already
 *      recorded on this machine (a restart mid-stay) continues on the next
 *      transport fault without waiting again.
 *   Any refusal (4xx, auth, a statement error) from either database holds the
 *   keeper and never enters or continues the mode. The flag off, a database
 *   answering again, or the cap reached ends the stay.
 */
import type { DbObservation, FaultRun } from './faultRun';
import { faultRunLength, nextFaultRun } from './faultRun';
import type { RecordVerdict } from './record';

/** Hours a stay may last by default, and the bounds an operator may set. */
export const DEFAULT_MAX_HOURS = 24;
export const MIN_MAX_HOURS = 1;
export const MAX_MAX_HOURS = 72;
/** How often a stay repeats its alert. */
export const STAY_ALERT_INTERVAL_MS = 6 * 60 * 60_000;

export type ChainOnlyCase = 'A' | 'B';

/** A stay in the mode, as the host persists it (`chain-only-stay.json`). */
export interface Stay {
  case: ChainOnlyCase;
  runnerId: string;
  build: string;
  /** Wall-clock ms the stay began. */
  enteredAt: number;
  /** Wall-clock ms the last stay alert was sent. */
  lastAlertAt: number;
  /** True once the cap was reached: nothing more is sent this stay. */
  capped: boolean;
}

/** The controller's memory between ticks (the stay is also on disk). */
export interface ControllerState {
  /** Unbroken transport faults of the keeper database. */
  keeperFaults: FaultRun | null;
  stay: Stay | null;
  /** Monotonic ms the stay began in this process, when it did. */
  enteredMono: number | null;
}

export const INITIAL_STATE: ControllerState = { keeperFaults: null, stay: null, enteredMono: null };

export interface TickInput {
  armed: boolean;
  /** CHAIN_ONLY_MAX_HOURS as read, or null when malformed. */
  maxHours: number | null;
  shared: DbObservation;
  keeper: DbObservation;
  record: RecordVerdict;
  runnerId: string;
  build: string;
  nowMono: number;
  nowWall: number;
  leaseTtlMs: number;
}

/** What the host does this tick. */
export type TickAction =
  /** Run the normal tick (both databases answer, or the mode is off). */
  | { kind: 'normal' }
  /** Run the chain-only tick for this case. */
  | { kind: 'chain-only'; case: ChainOnlyCase }
  /** Send nothing; say why. */
  | { kind: 'hold'; reason: string };

export interface TickResult {
  state: ControllerState;
  action: TickAction;
  /** Operator alerts to send now: entry, every 6 h, cap, exit. */
  alerts: string[];
  /** True when a stay ended this tick, so its journal is uploaded before the normal passes run. */
  stayEnded: boolean;
}

/** Read CHAIN_ONLY_MAX_HOURS: the default when unset, null when malformed or out of bounds. */
export function readMaxHours(raw: string | undefined): number | null {
  if (raw === undefined || raw.trim() === '') return DEFAULT_MAX_HOURS;
  const t = raw.trim();
  if (!/^[0-9]+$/.test(t)) return null;
  const n = Number(t);
  return n >= MIN_MAX_HOURS && n <= MAX_MAX_HOURS ? n : null;
}

function elapsed(state: ControllerState, nowMono: number, nowWall: number): number {
  const stay = state.stay!;
  const wall = nowWall - stay.enteredAt;
  const mono = state.enteredMono === null ? 0 : nowMono - state.enteredMono;
  return Math.max(wall, mono);
}

function exit(state: ControllerState, why: string, action: TickAction): TickResult {
  const stay = state.stay;
  return {
    state: { keeperFaults: state.keeperFaults, stay: null, enteredMono: null },
    action,
    alerts: stay ? [`Keeper chain-only mode (case ${stay.case}) ended: ${why}.`] : [],
    stayEnded: stay !== null,
  };
}

/** One tick's decision. Pure. */
export function decideTick(prev: ControllerState, x: TickInput): TickResult {
  const keeperFaults = nextFaultRun(prev.keeperFaults, x.keeper, x.nowMono, x.nowWall);
  const state: ControllerState = { ...prev, keeperFaults };
  // A stay from another runner or build is not ours to continue.
  if (state.stay && (state.stay.runnerId !== x.runnerId || state.stay.build !== x.build)) {
    state.stay = null;
    state.enteredMono = null;
  }

  const normalNow = x.shared.kind === 'answered' && x.keeper.kind === 'answered';
  if (!x.armed) return exit(state, 'the mode was disarmed', normalNow ? { kind: 'normal' } : { kind: 'hold', reason: 'a database is unreachable and chain-only mode is not armed' });
  if (normalNow) return exit(state, 'both databases answer again', { kind: 'normal' });
  if (x.keeper.kind === 'refused') return exit(state, 'the keeper database refused a request', { kind: 'hold', reason: 'the keeper database refused a request; a refusal is never an outage, so nothing is sent' });
  if (x.shared.kind === 'refused') return exit(state, 'the shared database refused a request', { kind: 'hold', reason: 'the shared database refused a request; a refusal is never an outage, so nothing is sent' });
  if (x.maxHours === null) return exit(state, 'CHAIN_ONLY_MAX_HOURS is malformed', { kind: 'hold', reason: `CHAIN_ONLY_MAX_HOURS must be a whole number from ${MIN_MAX_HOURS} to ${MAX_MAX_HOURS}` });
  if (!x.record.ok) return exit(state, `the local record permits no stay (${x.record.reason})`, { kind: 'hold', reason: `chain-only mode cannot start: ${x.record.reason}` });

  const want: ChainOnlyCase = x.keeper.kind === 'transport' ? 'B' : 'A';
  const alerts: string[] = [];

  // A stay of the other case ends; the new one must earn its own entry.
  if (state.stay && state.stay.case !== want) {
    alerts.push(`Keeper chain-only mode (case ${state.stay.case}) ended: the outage changed to case ${want}.`);
    state.stay = null;
    state.enteredMono = null;
  }

  if (state.stay === null) {
    if (want === 'B') {
      const run = faultRunLength(keeperFaults);
      if (run < x.leaseTtlMs) {
        return { state, action: { kind: 'hold', reason: `the keeper database has not answered for ${Math.floor(run / 1000)} s; chain-only mode needs ${x.leaseTtlMs / 1000} s of unbroken transport faults` }, alerts, stayEnded: alerts.length > 0 };
      }
      const renewalAge = keeperFaults!.startedWall - x.record.record.leaseRenewedAt;
      if (!(renewalAge >= 0 && renewalAge < x.leaseTtlMs)) {
        return { state, action: { kind: 'hold', reason: 'this runner did not hold a fresh lease when the keeper database stopped answering, so it does not enter chain-only mode' }, alerts, stayEnded: alerts.length > 0 };
      }
    }
    state.stay = { case: want, runnerId: x.runnerId, build: x.build, enteredAt: x.nowWall, lastAlertAt: x.nowWall, capped: false };
    state.enteredMono = x.nowMono;
    alerts.push(`Keeper chain-only mode (case ${want}) started: the ${want === 'A' ? 'shared' : 'keeper'} database is unreachable.`);
    return { state, action: { kind: 'chain-only', case: want }, alerts, stayEnded: false };
  }

  // Continuing a stay (possibly one recorded before a restart).
  if (state.enteredMono === null) state.enteredMono = x.nowMono;
  const stay = { ...state.stay };
  state.stay = stay;
  if (!stay.capped && elapsed(state, x.nowMono, x.nowWall) >= x.maxHours * 60 * 60_000) {
    stay.capped = true;
    stay.lastAlertAt = x.nowWall;
    alerts.push(`Keeper chain-only mode (case ${stay.case}) reached its ${x.maxHours} h cap: it sends nothing more until a database answers again.`);
  } else if (x.nowWall - stay.lastAlertAt >= STAY_ALERT_INTERVAL_MS || x.nowWall < stay.lastAlertAt) {
    stay.lastAlertAt = x.nowWall;
    alerts.push(`Keeper chain-only mode (case ${stay.case}) is still running${stay.capped ? ', capped, sending nothing' : ''}.`);
  }
  if (stay.capped) return { state, action: { kind: 'hold', reason: 'the chain-only stay reached its cap' }, alerts, stayEnded: false };
  return { state, action: { kind: 'chain-only', case: stay.case }, alerts, stayEnded: false };
}
