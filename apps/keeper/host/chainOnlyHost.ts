/**
 * Chain-only mode (#4850) on the machine: the step in front of every tick.
 *
 * Off (`CHAIN_ONLY_MODE_ENABLED` not `true`), with no stay on disk and no
 * journal waiting, it costs nothing and the tick runs as before. Armed, each
 * tick:
 *
 *   1. asks both databases `SELECT 1` and classifies any failure as an outage
 *      (no answer, or a 5xx) or a refusal (`src/chainOnly/faultRun.ts`);
 *   2. reads and checks the local record of the last good tick
 *      (`src/chainOnly/record.ts`);
 *   3. lets the pure controller decide (`src/chainOnly/controller.ts`) and
 *      keeps its stay on disk, so a restart mid-stay neither resets the cap
 *      nor the spend;
 *   4. posts the controller's alerts straight to the ops chat (the usual ops
 *      alert keeps its rate rows in the keeper database, which may be the one
 *      that is down), and journals them;
 *   5. runs the chain-only tick, or holds and says why, or runs the normal
 *      tick — and before a normal tick after a stay, uploads the journal; a
 *      failed upload holds that tick, so the normal passes never run ahead of
 *      what the stay did.
 *
 * A normal tick that reaches its passes refreshes the record
 * (`runKeeperTick`'s good-tick hook), only while the mode is armed.
 */
import type { KeeperDbName } from '@vaipakam/lib/keeperDbPolicy';
import { classifyDbFailure, type DbObservation } from '../src/chainOnly/faultRun';
import { decideTick, INITIAL_STATE, readMaxHours, type ChainOnlyCase, type ControllerState, type Stay } from '../src/chainOnly/controller';
import { buildRecord, validateRecord, type RecordVerdict } from '../src/chainOnly/record';
import { ChainOnlySpend, DEFAULT_SENDS_PER_HOUR, DEFAULT_SENDS_PER_MODE, readSendCount } from '../src/chainOnly/spendCap';
import { modeEntry, parseJournalEntry, runEntry, sendEntry, uploadJournal, type JournalEntry } from '../src/chainOnly/journal';
import { pausedSales } from '../src/chainOnly/allowedPasses';
import { runChainOnlyTick, type ChainOnlyTickOutcome } from '../src/chainOnly/chainOnlyTick';
import type { GoodTick } from '../src/chainOnly/goodTick';
import { configuredDiamonds } from '../src/epochFence';
import { getChainConfigs, resolveEnv, type WorkerEnv } from '../src/env';
import { keeperBuild } from '../src/decisionRecord';
import { LEASE_TTL_MS } from '../src/runnerLease';
import { readSubmissionRoutes } from '../src/submissionRoute';
import { parseChainIdList } from '../src/chainIdList';
import { postToTelegram } from '../src/opsAlert';
import { ChainOnlyStore, DEFAULT_STATE_DIR, RECORD_FILE, STAY_FILE } from './chainOnlyStore';

/** The spend of the current stay is kept here beside the stay. */
export const SPEND_FILE = 'spend.json';

type Launch = (passName: string, run: () => Promise<void>) => void;

/**
 * Runs the normal tick (schema gates, then `runKeeperTick`), handing it the
 * good-tick hook when there is one; it calls `schemaOk` once its gates pass.
 * It launches its passes through `launch`, which the host tracks, so a mode
 * change waits for the passes of the mode it leaves.
 */
export type RunNormal = (
  onGoodTick: ((good: GoodTick) => Promise<void>) | undefined,
  schemaOk: () => void,
  launch: Launch,
) => Promise<void>;

export interface ChainOnlyHostDeps {
  log: (line: string) => void;
  /** Injected for tests. */
  store?: ChainOnlyStore;
  /** Injected for tests; defaults to a Telegram post with the ops bot. */
  post?: (env: WorkerEnv, line: string) => Promise<void>;
  /** Injected for tests; defaults to the chain-only tick. */
  runChainOnly?: typeof runChainOnlyTick;
  nowWall?: () => number;
  nowMono?: () => number;
}

/** `true` or `1`, like every pass arming flag, and as the switch history records it. */
export function chainOnlyArmed(env: WorkerEnv): boolean {
  return env.CHAIN_ONLY_MODE_ENABLED === 'true' || env.CHAIN_ONLY_MODE_ENABLED === '1';
}

/**
 * How long the tick's database probe waits for an answer. The probe runs
 * before any pass of the minute, and a chain-only pass's deadline counts from
 * the scheduled minute, so the probe must leave the passes most of it (the
 * liquidator stops paging ten seconds before its deadline). A database that
 * has not answered by then is no answer for this tick: its state is unknown.
 */
export const PROBE_TIMEOUT_MS = 5_000;

/** Ask one database for `SELECT 1`, and say how it answered within {@link PROBE_TIMEOUT_MS}. */
export async function probeDb(db: D1Database | undefined, name: KeeperDbName, timeoutMs: number = PROBE_TIMEOUT_MS): Promise<DbObservation> {
  if (db === undefined) return { kind: 'refused' };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<DbObservation>((resolve) => {
    timer = setTimeout(() => resolve({ kind: 'transport' }), timeoutMs);
  });
  const asked = (async (): Promise<DbObservation> => {
    try {
      await db.prepare('SELECT 1').first();
      return { kind: 'answered' };
    } catch (err) {
      return { kind: classifyDbFailure(err, name) };
    }
  })();
  try {
    return await Promise.race([asked, timedOut]);
  } finally {
    clearTimeout(timer);
  }
}

/** The stay as read from disk, or null when absent or not a stay. */
function parseStay(raw: unknown): Stay | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const s = raw as Record<string, unknown>;
  if (s.case !== 'A' && s.case !== 'B') return null;
  if (typeof s.runnerId !== 'string' || typeof s.build !== 'string') return null;
  if (!Number.isSafeInteger(s.enteredAt) || !Number.isSafeInteger(s.lastAlertAt) || typeof s.capped !== 'boolean') return null;
  return { case: s.case, runnerId: s.runnerId, build: s.build, enteredAt: s.enteredAt as number, lastAlertAt: s.lastAlertAt as number, capped: s.capped };
}

/** Alerts already posted, by text, so a line repeated within ten minutes is posted once. */
const REPEAT_ALERT_MS = 10 * 60_000;

export function createChainOnlyHost(deps: ChainOnlyHostDeps) {
  const nowWall = deps.nowWall ?? Date.now;
  const nowMono = deps.nowMono ?? (() => performance.now());
  let store = deps.store;
  const storeFor = (env: WorkerEnv): ChainOnlyStore => {
    store ??= new ChainOnlyStore(env.CHAIN_ONLY_STATE_DIR?.trim() || DEFAULT_STATE_DIR);
    return store;
  };
  const runChainOnly = deps.runChainOnly ?? runChainOnlyTick;
  const posted = new Map<string, number>();

  let state: ControllerState | null = null;
  // Every pass this host launched that is still running, and the mode it was
  // launched in (normal, or chain-only case A or B). A tick that would change
  // the mode waits until they all finish: a normal pass carries the normal
  // lease fence, epoch fence and decision record, which chain-only mode
  // replaces process-wide, and a chain-only pass's journal and sink belong to
  // the stay it started in. Holding is the safe side: while a pass of the old
  // mode runs, nothing of the new mode is launched.
  type Mode = 'normal' | ChainOnlyCase;
  const running = new Set<Promise<void>>();
  let runningMode: Mode | null = null;
  const trackLaunch =
    (launch: Launch, mode: Mode): Launch =>
    (passName, run) =>
      launch(passName, () => {
        runningMode = mode;
        const p = run();
        running.add(p);
        void p.finally(() => running.delete(p)).catch(() => undefined);
        return p;
      });
  /** True (and said) when passes of another mode still run. */
  const heldForMode = (mode: Mode): boolean => {
    if (running.size === 0 || runningMode === mode) return false;
    const was = runningMode === 'normal' ? 'normal' : `chain-only case ${runningMode}`;
    const next = mode === 'normal' ? 'normal' : `chain-only case ${mode}`;
    deps.log(`[keeper-host] tick held: ${running.size} ${was} pass(es) are still running; the keeper moves to ${next} only once they finish`);
    return true;
  };
  let spend: ChainOnlySpend | null = null;
  // When the normal path last confirmed the schema, for the record.
  let schemaOkStamp = 0;

  // The mode's alerts never hold a tick (Codex #4853 r6): the line is logged
  // and its post started at once, and the caller goes on without waiting for
  // Telegram, so a slow or dead Telegram never eats the protective passes'
  // discovery window. The post logs its own outcome.
  const post = (env: WorkerEnv, line: string): Promise<void> => {
    void deliver(env, line);
    return Promise.resolve();
  };
  const deliver = async (env: WorkerEnv, line: string): Promise<void> => {
    const at = nowWall();
    const last = posted.get(line);
    if (last !== undefined && at - last < REPEAT_ALERT_MS && at >= last) return;
    posted.set(line, at);
    deps.log(`[keeper-host] ${line}`);
    try {
      if (deps.post) await deps.post(env, line);
      else {
        const token = env.TG_OPS_BOT_TOKEN?.trim();
        const chat = env.TG_OPS_CHAT_ID?.trim();
        if (!token || !chat) {
          deps.log('[keeper-host] chain-only alert not posted: TG_OPS_BOT_TOKEN or TG_OPS_CHAT_ID is not set');
          return;
        }
        const ok = await postToTelegram(token, chat, line);
        if (!ok) deps.log('[keeper-host] chain-only alert not accepted by Telegram');
      }
    } catch {
      // The poster logs its own failure without the token; the line itself is in the log above.
      deps.log('[keeper-host] chain-only alert post failed');
    }
  };

  /** The controller state, with the stay read back from disk the first time. */
  const loadState = (s: ChainOnlyStore): ControllerState => {
    if (state !== null) return state;
    const read = s.readJson(STAY_FILE);
    const stay = read.state === 'read' ? parseStay(read.value) : null;
    if (read.state === 'unreadable') deps.log(`[keeper-host] chain-only stay not restored: ${read.reason}`);
    state = { ...INITIAL_STATE, stay };
    return state;
  };

  /** The journal's entries, and how many lines could not be read. */
  const readJournal = (s: ChainOnlyStore): { entries: JournalEntry[]; unreadable: number } => {
    const entries: JournalEntry[] = [];
    let unreadable = 0;
    for (const line of s.readJournal()) {
      const e = line.ok ? parseJournalEntry(line.entry) : null;
      if (e === null) unreadable += 1;
      else entries.push(e);
    }
    return { entries, unreadable };
  };

  /** Upload the journal before a normal tick; true when the tick may run. */
  const uploadBeforeNormal = async (env: WorkerEnv, s: ChainOnlyStore): Promise<boolean> => {
    let journal: { entries: JournalEntry[]; unreadable: number };
    try {
      journal = readJournal(s);
    } catch (err) {
      deps.log(`[keeper-host] tick held: the chain-only journal could not be read (${(err as NodeJS.ErrnoException)?.code ?? 'error'})`);
      return false;
    }
    if (journal.entries.length === 0 && journal.unreadable === 0) return true;
    if (env.KEEPER_DB === undefined) return false;
    try {
      const rows = await uploadJournal(env.KEEPER_DB, journal.entries, nowWall());
      s.archiveJournal(nowWall());
      deps.log(`[keeper-host] chain-only journal uploaded: ${journal.entries.length} entries (${rows} rows)`);
      if (journal.unreadable > 0) {
        await post(env, `Keeper chain-only journal: ${journal.unreadable} line(s) could not be read and were not uploaded; they are kept in the archived journal on the machine.`);
      }
      return true;
    } catch (err) {
      deps.log(`[keeper-host] tick held: the chain-only journal could not be uploaded yet (${err instanceof Error ? err.name : 'error'}); the normal passes wait for it`);
      return false;
    }
  };

  /** The good-tick hook: refresh the record. Throws to the tick, which logs it. */
  const goodTickHook = (env: WorkerEnv, s: ChainOnlyStore, schemaOkAt: number) => async (good: GoodTick): Promise<void> => {
    const at = nowWall();
    const privateSends = await good.unminedPrivateSends();
    s.writeJson(
      RECORD_FILE,
      buildRecord({
        runnerId: good.runnerId,
        build: keeperBuild(),
        nowMs: at,
        leaseRenewedAt: good.leaseRenewedAt,
        leaseAcquiredAt: good.leaseAcquiredAt,
        schemaOkAt,
        diamonds: good.diamonds,
        privateSends,
        takeoverPending: good.takeoverPending,
      }),
    );
  };

  /**
   * One tick. `runNormal` runs the ordinary path; `schemaOkAt` is read after
   * it, from `markSchemaOk`, which the normal path calls once its gates pass.
   */
  return async function tick(
    env: WorkerEnv,
    scheduledTimeMs: number,
    launch: Launch,
    runNormal: RunNormal,
  ): Promise<void> {
    const armed = chainOnlyArmed(env);
    const s = storeFor(env);
    if (!armed && state === null) {
      // The cheap path: nothing armed, nothing left from a stay.
      let pending = false;
      try {
        pending = s.readJson(STAY_FILE).state !== 'absent' || s.readJournal().length > 0;
      } catch {
        pending = true;
      }
      if (!pending) {
        if (heldForMode('normal')) return;
        await runNormal(undefined, () => undefined, trackLaunch(launch, 'normal'));
        return;
      }
    }

    const prev = loadState(s);
    const [shared, keeper] = await Promise.all([probeDb(env.DB, 'shared'), probeDb(env.KEEPER_DB, 'keeper')]);
    const runnerId = env.KEEPER_RUNNER_ID?.trim() ?? '';
    const build = keeperBuild();

    let record: RecordVerdict = { ok: false, reason: 'the mode is not armed' };
    let chainIds: number[] = [];
    let resolved: Awaited<ReturnType<typeof resolveEnv>> | null = null;
    if (armed && !(shared.kind === 'answered' && keeper.kind === 'answered')) {
      const read = s.readJson(RECORD_FILE);
      if (read.state === 'absent') record = { ok: false, reason: 'there is no local record of a good tick' };
      else if (read.state === 'unreadable') record = { ok: false, reason: read.reason };
      else {
        resolved = await resolveEnv(env);
        const chains = getChainConfigs(resolved);
        chainIds = chains.map((c) => c.id);
        record = validateRecord(read.value, { runnerId, build, diamonds: configuredDiamonds(chains) });
      }
    }

    const decided = decideTick(prev, {
      armed,
      maxHours: readMaxHours(env.CHAIN_ONLY_MAX_HOURS),
      shared,
      keeper,
      record,
      runnerId,
      build,
      nowMono: nowMono(),
      nowWall: nowWall(),
      leaseTtlMs: LEASE_TTL_MS,
    });
    state = decided.state;

    // Keep the stay (and so the cap) on disk; a stay that ended takes its spend with it.
    const stay = decided.state.stay;
    try {
      if (stay) s.writeJson(STAY_FILE, stay);
      else {
        s.remove(STAY_FILE);
        s.remove(SPEND_FILE);
        spend = null;
      }
    } catch (err) {
      deps.log(`[keeper-host] tick held: the chain-only stay could not be kept on disk (${(err as NodeJS.ErrnoException)?.code ?? 'error'})`);
      return;
    }

    const caseForJournal = stay?.case ?? prev.stay?.case;
    for (const line of decided.alerts) {
      if (caseForJournal) {
        try {
          s.appendJournal(modeEntry(caseForJournal, runnerId, build, line, nowWall()));
        } catch {
          deps.log('[keeper-host] a chain-only mode line could not be journaled');
        }
      }
      await post(env, line);
    }

    const action = decided.action;
    if (action.kind !== 'hold' && heldForMode(action.kind === 'normal' ? 'normal' : action.case)) return;
    if (action.kind === 'hold') {
      deps.log(`[keeper-host] tick held: ${action.reason}`);
      return;
    }

    if (action.kind === 'normal') {
      if (!(await uploadBeforeNormal(env, s))) return;
      await runNormal(
        armed ? (good) => goodTickHook(env, s, schemaOkStamp)(good) : undefined,
        () => {
          schemaOkStamp = nowWall();
        },
        trackLaunch(launch, 'normal'),
      );
      return;
    }

    // A chain-only tick. The spend of this stay, restored from disk after a restart.
    const perHour = readSendCount(env.CHAIN_ONLY_SENDS_PER_HOUR, DEFAULT_SENDS_PER_HOUR);
    const perMode = readSendCount(env.CHAIN_ONLY_SENDS_PER_MODE, DEFAULT_SENDS_PER_MODE);
    if (perHour === null || perMode === null) {
      deps.log('[keeper-host] tick held: CHAIN_ONLY_SENDS_PER_HOUR and CHAIN_ONLY_SENDS_PER_MODE must be whole numbers from 1 to 10000');
      return;
    }
    const persist = (snap: unknown) => s.writeJson(SPEND_FILE, snap);
    if (spend === null) {
      const read = s.readJson(SPEND_FILE);
      if (read.state === 'unreadable') {
        deps.log(`[keeper-host] tick held: the chain-only spend could not be read (${read.reason}); a spend it cannot read is never taken as zero`);
        return;
      }
      spend =
        read.state === 'read'
          ? ChainOnlySpend.restore(read.value, perHour, perMode, persist)
          : new ChainOnlySpend(perHour, perMode, persist);
      if (spend === null) {
        deps.log('[keeper-host] tick held: the chain-only spend on disk is malformed; a spend it cannot read is never taken as zero');
        return;
      }
    }

    if (!record.ok) return; // decideTick never chooses chain-only without a record; kept for the type.
    const c = action.case;

    // Case B pauses sales where the network sends them privately with no
    // public fallback. Say which with the stay's own alerts (entry and every
    // six hours), so it is never a silence and never a repeat every tick.
    if (c === 'B' && resolved !== null && decided.alerts.length > 0) {
      const routes = readSubmissionRoutes(resolved.PRIVATE_TX_RPCS, resolved.PRIVATE_TX_FALLBACK_CHAIN_IDS, resolved.PRIVATE_TX_PUBLIC_AFTER_SECONDS);
      const fallback = parseChainIdList('PRIVATE_TX_FALLBACK_CHAIN_IDS', resolved.PRIVATE_TX_FALLBACK_CHAIN_IDS);
      if ('routes' in routes && 'chains' in fallback) {
        const paused = pausedSales(chainIds, new Set(routes.routes.keys()), new Set(fallback.chains));
        for (const [id, names] of paused) {
          await post(env, `Keeper chain-only mode (case B): on network ${id} these sale steps are paused while the keeper database is down: ${names.join(', ')}.`);
        }
      }
    }

    const live = spend;
    const stayEnteredAt = stay!.enteredAt;
    const outcome: ChainOnlyTickOutcome = await runChainOnly(env, scheduledTimeMs, trackLaunch(launch, c), {
      case: c,
      record: record.record,
      spend: live,
      // This stay, not merely this case: a pass that outlives its stay (the
      // databases came back, then failed again) is fenced off for good, so a
      // later stay's spend never counts its sends and never has two writers.
      stayActive: () => {
        const now = state?.stay;
        return now !== null && now !== undefined && now.case === c && now.enteredAt === stayEnteredAt && !now.capped;
      },
      journalRun: (run) => s.appendJournal(runEntry(c, runnerId, run, nowWall())),
      journalSend: (pass, send) => s.appendJournal(sendEntry(c, runnerId, build, pass, send)),
      alert: (line) => post(env, line),
      now: nowWall,
    });
    if ('declined' in outcome) deps.log(`[keeper-host] chain-only tick (case ${c}) declined: ${outcome.declined}`);
    else deps.log(`[keeper-host] chain-only tick (case ${c}): ran ${outcome.ran.join(', ') || 'nothing'}; skipped ${outcome.skipped.join(', ') || 'nothing'}`);
  };
}
