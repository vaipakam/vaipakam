// apps/keeper/src/decisionRecord.ts
//
// The keeper decision record (#3920, TroubleshootingPictureDesign §4.4): the
// records that answer "why did the keeper not act on this loan at that time".
//
//  - A RUN row for every run of every pass, written by the one wrapper every
//    launched pass goes through (`recordedRun`, from `tick.ts`), so no pass can
//    forget it. It says whether the pass's switch was on, how the run ended,
//    what it read and which build ran it. A switched-off pass writes one at
//    most once an hour.
//  - DECISIONS by change, per pass, step and subject (a loan, an offer, a
//    slot, a day): acted, skipped, refused, unread or failed, with the reason.
//    A history row is written only when the outcome or the reason changes;
//    the same decision seen again only counts.
//  - Every SEND, with the pass and the subject that caused it, from the one
//    broadcast path every send takes (`submissionQueue.ts`).
//  - The SWITCH history: each arming switch's name and whether it is on, when
//    the process starts and whenever one changes. Never a value.
//
// How a pass reaches its run without plumbing: the run is held in an
// `AsyncLocalStorage` scope that `recordedRun` opens, so `passIsArmed`, the
// shared sender, the active-loan feed and the broadcast path find the run of
// the pass that called them, whichever pass that is. Outside a run (a test,
// a one-off script) every note is dropped, and says nothing.
//
// Recording never changes what a pass does. Everything is buffered in memory
// for the run and written when the run ends; a write that fails is logged and
// dropped, and the pass's own outcome is unchanged. Unchanged decisions are
// counted in memory and their counts written at most every
// `COUNT_FLUSH_MS`, so a pass that looks at a thousand healthy loans every
// minute writes nothing new and costs almost nothing.
//
// No wallet is stored. Subjects are ids. Any address inside a reason is
// written as "withheld" unless it is one of the network's own contracts in
// the deployment record (`withholdAddresses`); a subject's asset is not known
// here, so it is withheld too, which errs on the side of storing less.

import { AsyncLocalStorage } from 'node:async_hooks';
import { getDeployment } from '@vaipakam/contracts/deployments';
import { redactedError } from '@vaipakam/lib/errorDescription';
import type { KeeperD1 } from './env';

/** The five outcomes a decision can have (§4.4). */
export type DecisionOutcome = 'acted' | 'skipped' | 'refused' | 'unread' | 'failed';

/** How long rows are kept, except the switch history (life of deployment). */
export const DECISION_RETENTION_MS = 180 * 24 * 60 * 60 * 1000;
/** A switched-off pass writes a run row at most this often. */
export const SWITCHED_OFF_ROW_INTERVAL_MS = 60 * 60 * 1000;
/** Unchanged decisions have their counts written at most this often. */
export const COUNT_FLUSH_MS = 10 * 60 * 1000;
/** The prune runs at most this often per process. */
export const PRUNE_INTERVAL_MS = 60 * 60 * 1000;
/** Rows one prune statement deletes, so one prune cannot run long. */
const PRUNE_BATCH = 5_000;
/** The longest reason or failure kept, in characters. */
const REASON_MAX = 400;
/** The most read notes one run row keeps; the rest are counted. */
const READS_MAX = 50;

/** One thing a run read. */
export interface ReadNote {
  /** The network read from. */
  chainId: number;
  /** Which feed (`active-loan window`, `open work queue`, …). */
  feed: string;
  /** How many subjects it gave. */
  count: number;
  /** Where in the feed the read started and stopped, when it is a window. */
  from?: number;
  to?: number;
  /** How large the whole feed was, when known. */
  of?: number;
  /** The block the read was pinned to, when it was. */
  block?: string;
}

export interface Sighting {
  chainId: number;
  diamond: string;
  step: string;
  subject: string;
  outcome: DecisionOutcome;
  reason: string;
  tx: string | null;
  seen: number;
  at: number;
}

export interface SendNote {
  chainId: number;
  diamond: string;
  step: string;
  subject: string;
  attributed: boolean;
  selector: string;
  tx: string;
  answered: boolean;
  at: number;
}

interface RunScope {
  pass: string;
  startedAt: number;
  /** Each runner's own switch as it was judged in this run, by runner name.
   *  A scheduled pass usually is one runner; `positionUpkeep`'s slot runs two
   *  (`fallbackEnd` too), each with its own flag. */
  switches: Map<string, { on: boolean; heldBy: string | null }>;
  reads: ReadNote[];
  readsDropped: number;
  sightings: Sighting[];
  sends: SendNote[];
}

interface SubjectScope {
  chainId: number;
  step: string;
  subject: string;
}

/** The current decision of a key, as this process last knew it. */
interface Current {
  historyId: number;
  outcome: DecisionOutcome;
  reason: string;
  tx: string | null;
  /** Sightings not yet written to the history row. */
  pending: number;
  lastSeen: number;
  flushedAt: number;
}

const runStore = new AsyncLocalStorage<RunScope>();
const subjectStore = new AsyncLocalStorage<SubjectScope>();

/** Process state: what the record writes to, and what it already knows. */
interface ArmedRecord {
  db: KeeperD1;
  /** chain id → its Diamond, lowercase, for the chains the tick served. */
  diamonds: Map<number, string>;
  /** chain id → the network's own contract addresses, lowercase. */
  own: Map<number, Set<string>>;
  chainsLine: string;
  now: () => number;
}

let armed: ArmedRecord | null = null;
let build = 'unknown';
const current = new Map<string, Current>();
/** `chainId|diamond|pass` scopes whose current rows were loaded. */
const loaded = new Set<string>();
/** pass → when its last switched-off row was written (ms), or 0 unknown. */
const lastOffRow = new Map<string, number>();
let lastPruneAt = 0;
let switchState: Map<string, boolean> | null = null;

/**
 * A pass run as chain-only mode journals it (#4850): what `writeRun` would
 * have written, kept on the machine while the keeper database is down and
 * uploaded when it answers again (`chainOnly/journalUpload.ts`).
 */
export interface JournaledRun {
  pass: string;
  chains: string;
  build: string;
  startedAt: number;
  endedAt: number;
  ended: 'done' | 'failed' | 'switched-off';
  failure: string | null;
  sends: SendNote[];
  decisions: Sighting[];
}

/**
 * Where chain-only mode (case B) keeps the record in place of the keeper
 * database: each send the moment it is noted, so a send survives a crash or
 * a reboot before its pass ends, and each finished run with its decisions.
 * Each must make its entry durable before it returns; a throw is said and
 * costs the pass nothing.
 */
export interface JournalSink {
  send(pass: string, send: SendNote): void;
  run(run: JournaledRun): void;
}

/** The journal in place of the keeper database, or null. */
let runSink: JournalSink | null = null;

/**
 * Send every send and every finished run to `sink` instead of the keeper
 * database (chain-only mode, case B), or back to the database with null.
 */
export function setRunSink(sink: JournalSink | null): void {
  runSink = sink;
}

/** Name the build this process runs (the machine host reads it once). */
export function setKeeperBuild(name: string): void {
  const v = name.trim();
  build = v.length > 0 ? v.slice(0, 80) : 'unknown';
}

/** The build this process runs, as run rows name it. */
export function keeperBuild(): string {
  return build;
}

/**
 * Arm the record for this tick: where to write, and which networks (and
 * Diamonds) the tick serves. Called once per tick before any pass launches.
 */
export function armDecisionRecord(
  db: KeeperD1,
  chains: readonly { id: number; diamond: string }[],
  now: () => number = Date.now,
): void {
  const diamonds = new Map<number, string>();
  const own = new Map<number, Set<string>>();
  for (const c of chains) {
    diamonds.set(c.id, c.diamond.toLowerCase());
    own.set(c.id, ownContracts(c.id, c.diamond));
  }
  armed = { db, diamonds, own, chainsLine: chains.map((c) => c.id).join(','), now };
}

/** Forget everything this process knows (tests). */
export function resetDecisionRecordForTest(): void {
  armed = null;
  build = 'unknown';
  current.clear();
  loaded.clear();
  lastOffRow.clear();
  lastPruneAt = 0;
  switchState = null;
  runSink = null;
}

/** Every address the deployment record names for `chainId`, lowercase. */
function ownContracts(chainId: number, diamond: string): Set<string> {
  const out = new Set<string>([diamond.toLowerCase()]);
  const visit = (v: unknown): void => {
    if (typeof v === 'string') {
      if (/^0x[0-9a-fA-F]{40}$/.test(v)) out.add(v.toLowerCase());
    } else if (Array.isArray(v)) {
      for (const x of v) visit(x);
    } else if (v !== null && typeof v === 'object') {
      for (const x of Object.values(v)) visit(x);
    }
  };
  visit(getDeployment(chainId));
  return out;
}

/** An address not preceded or followed by another hex digit (so a 32-byte
 *  hash is never mistaken for one). */
const ADDRESS_RE = /(?<![0-9a-fA-Fx])0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/g;

/**
 * `text` with every address that is not in `own` written as "withheld"
 * (§4.4, "No wallet in a reason"). Mechanical, by shape: whatever the error,
 * skip or failure the text came from.
 */
export function withholdAddresses(text: string, own: ReadonlySet<string>): string {
  return text.replace(ADDRESS_RE, (a) => (own.has(a.toLowerCase()) ? a : 'withheld'));
}

function ownFor(chainId: number | null): ReadonlySet<string> {
  if (armed === null) return new Set();
  if (chainId !== null) return armed.own.get(chainId) ?? new Set();
  const all = new Set<string>();
  for (const s of armed.own.values()) for (const a of s) all.add(a);
  return all;
}

function clean(text: string, chainId: number | null): string {
  return withholdAddresses(text, ownFor(chainId)).slice(0, REASON_MAX);
}

/**
 * Run `fn` as one recorded run of `pass`, and write its run row and its
 * decisions when it ends. `fn`'s outcome is returned or rethrown unchanged;
 * a failure to record is logged and never reaches the pass.
 */
export async function recordedRun(
  pass: string,
  fn: () => Promise<void>,
  onSwitch?: (runner: string, on: boolean) => Promise<void>,
): Promise<void> {
  const rec = armed;
  if (rec === null) return fn();
  const scope: RunScope = {
    pass,
    startedAt: rec.now(),
    switches: new Map(),
    reads: [],
    readsDropped: 0,
    sightings: [],
    sends: [],
  };
  let failure: unknown;
  let failed = false;
  try {
    await runStore.run(scope, fn);
  } catch (err) {
    failed = true;
    failure = err;
  }
  try {
    const sink = runSink;
    if (sink !== null) {
      const failureText = failed ? clean(describeError(failure), null) : null;
      sink.run({
        pass,
        chains: rec.chainsLine,
        build,
        startedAt: scope.startedAt,
        endedAt: rec.now(),
        ended: failed ? 'failed' : runSwitch(scope).state === 'off' ? 'switched-off' : 'done',
        failure: failureText,
        sends: scope.sends,
        decisions: scope.sightings,
      });
    } else {
      await writeRun(rec, scope, failed ? describeError(failure) : null);
    }
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn(`[keeper] ${pass} decision record not written: ${clean(describeError(err), null)}`);
  }
  // #4584 — each switch the run judged, handed on under its own runner's name
  // for the shared posture report. A run that judged none hands on nothing.
  // The callee never throws into the pass; the catch is belt and braces.
  for (const [runner, s] of onSwitch === undefined ? [] : scope.switches) {
    try {
      await onSwitch!(runner, s.on);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.warn(`[keeper] ${runner} posture not reported: ${clean(describeError(err), null)}`);
    }
  }
  if (failed) throw failure;
}

/** A failure as text for the run record and its log line: through the
 *  shared formatter, never the raw message. A viem RPC error puts the request
 *  URL, provider key included, near the start of its message, and the record
 *  is kept for 180 days. Every caller passes the result through `clean()`. */
function describeError(err: unknown): string {
  return redactedError(err, { stack: false });
}

/** `runner`'s own switch, as `passIsArmed` judged it. `heldBy` names what
 *  kept it off (flag names and the form of their values, never a value). */
export function noteSwitch(runner: string, on: boolean, heldBy?: string): void {
  const s = runStore.getStore();
  if (!s) return;
  s.switches.set(runner, { on, heldBy: on ? null : (heldBy ?? null) });
}

/** The run row's switch: on when any runner in the slot was on, off when every
 *  one was held, none when nothing judged a switch. `heldBy` says what held
 *  the runners that were off, each named when the slot has more than one. */
function runSwitch(s: RunScope): { state: 'on' | 'off' | 'none'; heldBy: string | null } {
  const all = [...s.switches];
  const held = all
    .filter(([, w]) => !w.on)
    .map(([runner, w]) => (all.length === 1 ? w.heldBy : `${runner}: ${w.heldBy ?? 'off'}`))
    .filter((x) => x !== null);
  return {
    state: all.length === 0 ? 'none' : all.some(([, w]) => w.on) ? 'on' : 'off',
    heldBy: held.length === 0 ? null : held.join(' | '),
  };
}

/** The network the tick serves whose Diamond is `diamond`, or null. */
export function chainIdForDiamond(diamond: string): number | null {
  if (armed === null) return null;
  const want = diamond.toLowerCase();
  for (const [id, d] of armed.diamonds) if (d === want) return id;
  return null;
}

/** Something the run read: which feed, on which network, how many subjects. */
export function noteRead(note: ReadNote): void {
  const s = runStore.getStore();
  if (!s) return;
  if (s.reads.length >= READS_MAX) {
    s.readsDropped += 1;
    return;
  }
  s.reads.push({ ...note, feed: clean(note.feed, note.chainId) });
}

/**
 * Record a decision about one subject in the current run. `step` names the
 * part of the pass (empty for a one-step pass); `subject` is an id, never a
 * wallet. A decision outside a run, or on a network the tick did not name,
 * is dropped.
 */
export function recordDecision(d: {
  chainId: number;
  step?: string;
  subject: string | number | bigint;
  outcome: DecisionOutcome;
  reason: string;
  tx?: string | null;
}): void {
  const s = runStore.getStore();
  const rec = armed;
  if (!s || rec === null) return;
  const diamond = rec.diamonds.get(d.chainId);
  if (diamond === undefined) return;
  const step = d.step ?? '';
  const subject = clean(String(d.subject), d.chainId);
  const reason = clean(d.reason, d.chainId);
  const tx = d.tx ?? null;
  const at = rec.now();
  // Consecutive identical sightings in one run fold into one.
  const last = s.sightings[s.sightings.length - 1];
  if (
    last &&
    last.chainId === d.chainId &&
    last.step === step &&
    last.subject === subject &&
    last.outcome === d.outcome &&
    last.reason === reason
  ) {
    last.seen += 1;
    last.at = at;
    if (tx !== null) last.tx = tx;
    return;
  }
  s.sightings.push({ chainId: d.chainId, diamond, step, subject, outcome: d.outcome, reason, tx, seen: 1, at });
}

/** Run `fn` with `subject` named as the cause of any send it makes, so the
 *  broadcast path records the send against it. */
export function withSubject<T>(chainId: number, step: string, subject: string | number | bigint, fn: () => Promise<T>): Promise<T> {
  return subjectStore.run({ chainId, step, subject: String(subject) }, fn);
}

/**
 * Record a broadcast: called by the one path every send takes, after the
 * signed bytes went to the RPC (`answered` false when no answer came back).
 * Attributed to the run's pass and, when one was named, its subject.
 */
export function noteSend(chainId: number, tx: string, selector: string, answered: boolean): void {
  const s = runStore.getStore();
  const rec = armed;
  if (!s || rec === null) return;
  const subj = subjectStore.getStore();
  const named = subj !== undefined && subj.chainId === chainId;
  const note: SendNote = {
    chainId,
    diamond: rec.diamonds.get(chainId) ?? '',
    step: named ? subj.step : '',
    subject: named ? clean(subj.subject, chainId) : '',
    attributed: named,
    selector,
    tx,
    answered,
    at: rec.now(),
  };
  s.sends.push(note);
  // #4850 — in chain-only mode the send is journaled now, not when its pass
  // ends, so a crash mid-pass loses no send.
  const sink = runSink;
  if (sink !== null) {
    try {
      sink.send(s.pass, note);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.warn(`[keeper] ${s.pass} send not journaled: ${clean(describeError(err), null)}`);
    }
  }
}

function keyOf(chainId: number, diamond: string, pass: string, step: string, subject: string): string {
  return `${chainId}|${diamond}|${pass}|${step}|${subject}`;
}

async function writeRun(rec: ArmedRecord, s: RunScope, failure: string | null): Promise<void> {
  const endedAt = rec.now();
  const sw = runSwitch(s);
  const ended = failure !== null ? 'failed' : sw.state === 'off' ? 'switched-off' : 'done';
  let writeRow = true;
  if (ended === 'switched-off') {
    let last = lastOffRow.get(s.pass);
    if (last === undefined) {
      const r = await rec.db
        .prepare(`SELECT MAX(started_at) AS t FROM keeper_pass_run WHERE pass = ?1 AND ended = 'switched-off'`)
        .bind(s.pass)
        .first<{ t: number | null }>();
      last = Number(r?.t ?? 0);
    }
    writeRow = s.startedAt - last >= SWITCHED_OFF_ROW_INTERVAL_MS;
    if (writeRow) lastOffRow.set(s.pass, s.startedAt);
    else lastOffRow.set(s.pass, last);
  }
  if (writeRow) {
    const reads = s.readsDropped > 0 ? [...s.reads, { more: s.readsDropped }] : s.reads;
    await rec.db
      .prepare(
        `INSERT INTO keeper_pass_run (pass, chains, switch, held_by, started_at, ended_at, ended, failure, reads, build)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)`,
      )
      .bind(
        s.pass,
        rec.chainsLine,
        sw.state,
        sw.heldBy === null ? null : clean(sw.heldBy, null),
        s.startedAt,
        endedAt,
        ended,
        failure === null ? null : clean(failure, null),
        JSON.stringify(reads),
        build,
      )
      .run();
  }
  if (s.sends.length > 0) {
    await rec.db.batch(
      s.sends.map((n) =>
        rec.db
          .prepare(
            `INSERT INTO keeper_send (chain_id, diamond, pass, step, subject, attributed, selector, tx, answered, sent_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)`,
          )
          .bind(n.chainId, n.diamond, s.pass, n.step, n.subject, n.attributed ? 1 : 0, n.selector, n.tx, n.answered ? 1 : 0, n.at),
      ),
    );
  }
  await writeDecisions(rec, s.pass, s.sightings, endedAt);
  await maybePrune(rec, endedAt);
}

/** Load the current decisions of one (chain, Diamond, pass) once per process. */
async function loadCurrent(rec: ArmedRecord, chainId: number, diamond: string, pass: string): Promise<void> {
  const scope = `${chainId}|${diamond}|${pass}`;
  if (loaded.has(scope)) return;
  const r = await rec.db
    .prepare(
      `SELECT d.step, d.subject, h.id, h.outcome, h.reason, h.tx, h.last_seen
         FROM keeper_decision d JOIN keeper_decision_history h ON h.id = d.history_id
        WHERE d.chain_id = ?1 AND d.diamond = ?2 AND d.pass = ?3`,
    )
    .bind(chainId, diamond, pass)
    .all<{ step: string; subject: string; id: number; outcome: DecisionOutcome; reason: string; tx: string | null; last_seen: number }>();
  for (const row of r.results ?? []) {
    const k = keyOf(chainId, diamond, pass, row.step, row.subject);
    if (!current.has(k)) {
      current.set(k, {
        historyId: row.id,
        outcome: row.outcome,
        reason: row.reason,
        tx: row.tx,
        pending: 0,
        lastSeen: row.last_seen,
        flushedAt: rec.now(),
      });
    }
  }
  loaded.add(scope);
}

function countUpdate(rec: ArmedRecord, c: Current) {
  return rec.db
    .prepare(`UPDATE keeper_decision_history SET seen = seen + ?1, last_seen = ?2, tx = COALESCE(?3, tx) WHERE id = ?4`)
    .bind(c.pending, c.lastSeen, c.tx, c.historyId);
}

async function writeDecisions(rec: ArmedRecord, pass: string, sightings: readonly Sighting[], nowMs: number): Promise<void> {
  for (const g of sightings) {
    // eslint-disable-next-line no-await-in-loop
    await loadCurrent(rec, g.chainId, g.diamond, pass);
    const k = keyOf(g.chainId, g.diamond, pass, g.step, g.subject);
    const c = current.get(k);
    if (c && c.outcome === g.outcome && c.reason === g.reason) {
      c.pending += g.seen;
      c.lastSeen = g.at;
      if (g.tx !== null) c.tx = g.tx;
      continue;
    }
    // A change: close the old stretch with its unwritten count, open a new one.
    if (c && c.pending > 0) {
      // eslint-disable-next-line no-await-in-loop
      await countUpdate(rec, c).run();
    }
    // eslint-disable-next-line no-await-in-loop
    const ins = await rec.db
      .prepare(
        `INSERT INTO keeper_decision_history (chain_id, diamond, pass, step, subject, outcome, reason, tx, since, last_seen, seen)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9, ?10) RETURNING id`,
      )
      .bind(g.chainId, g.diamond, pass, g.step, g.subject, g.outcome, g.reason, g.tx, g.at, g.seen)
      .first<{ id: number }>();
    if (!ins) throw new Error('decision history row not returned');
    // eslint-disable-next-line no-await-in-loop
    await rec.db
      .prepare(
        `INSERT INTO keeper_decision (chain_id, diamond, pass, step, subject, history_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT (chain_id, diamond, pass, step, subject) DO UPDATE SET history_id = excluded.history_id`,
      )
      .bind(g.chainId, g.diamond, pass, g.step, g.subject, ins.id)
      .run();
    current.set(k, { historyId: ins.id, outcome: g.outcome, reason: g.reason, tx: g.tx, pending: 0, lastSeen: g.at, flushedAt: nowMs });
  }
  await flushDecisionCounts(nowMs, false, pass);
}

/**
 * Write the counts of unchanged decisions that have waited `COUNT_FLUSH_MS`
 * (all of them when `force`), optionally only for one pass.
 */
export async function flushDecisionCounts(nowMs: number, force: boolean, pass?: string): Promise<void> {
  const rec = armed;
  if (rec === null) return;
  const due: Current[] = [];
  for (const [k, c] of current) {
    if (c.pending === 0) continue;
    if (pass !== undefined && k.split('|')[2] !== pass) continue;
    if (force || nowMs - c.flushedAt >= COUNT_FLUSH_MS) due.push(c);
  }
  if (due.length === 0) return;
  await rec.db.batch(due.map((c) => countUpdate(rec, c)));
  for (const c of due) {
    c.pending = 0;
    c.flushedAt = nowMs;
  }
}

/**
 * The switch history: each switch's name and whether it is on. The first
 * call in a process writes every switch (`start`); later calls write only
 * the ones that changed (`change`). Values are never seen here, only on/off.
 */
export async function recordSwitches(states: Readonly<Record<string, boolean>>): Promise<void> {
  const rec = armed;
  if (rec === null) return;
  const at = rec.now();
  const kind = switchState === null ? 'start' : 'change';
  const rows = Object.entries(states).filter(([name, on]) => switchState === null || switchState.get(name) !== on);
  if (rows.length > 0) {
    await rec.db.batch(
      rows.map(([name, on]) =>
        rec.db
          .prepare(`INSERT INTO keeper_switch_history (name, is_on, kind, at) VALUES (?1, ?2, ?3, ?4)`)
          .bind(name, on ? 1 : 0, kind, at),
      ),
    );
  }
  switchState = new Map(Object.entries(states));
}

/**
 * Delete runs, decisions and sends older than the retention period, at most
 * once per `PRUNE_INTERVAL_MS`. A current decision whose open stretch is
 * older than the period goes with it. The switch history is kept.
 */
export async function pruneDecisionRecord(db: KeeperD1, nowMs: number): Promise<void> {
  const cutoff = nowMs - DECISION_RETENTION_MS;
  await db.batch([
    db
      .prepare(`DELETE FROM keeper_pass_run WHERE id IN (SELECT id FROM keeper_pass_run WHERE started_at < ?1 LIMIT ${PRUNE_BATCH})`)
      .bind(cutoff),
    db
      .prepare(
        `DELETE FROM keeper_decision WHERE history_id IN
           (SELECT id FROM keeper_decision_history WHERE last_seen < ?1 LIMIT ${PRUNE_BATCH})`,
      )
      .bind(cutoff),
    db
      .prepare(
        `DELETE FROM keeper_decision_history WHERE id IN (SELECT id FROM keeper_decision_history WHERE last_seen < ?1 LIMIT ${PRUNE_BATCH})`,
      )
      .bind(cutoff),
    db.prepare(`DELETE FROM keeper_send WHERE id IN (SELECT id FROM keeper_send WHERE sent_at < ?1 LIMIT ${PRUNE_BATCH})`).bind(cutoff),
  ]);
  // A pruned current decision must not be counted on as if its row existed.
  for (const [k, c] of current) if (c.lastSeen < cutoff) current.delete(k);
}

async function maybePrune(rec: ArmedRecord, nowMs: number): Promise<void> {
  if (nowMs - lastPruneAt < PRUNE_INTERVAL_MS) return;
  lastPruneAt = nowMs;
  await pruneDecisionRecord(rec.db, nowMs);
}
