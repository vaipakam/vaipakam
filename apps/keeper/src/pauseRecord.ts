// apps/keeper/src/pauseRecord.ts
//
// #4230 — the PAUSE RECORD pass: compares the record of the platform's manual
// pauses (`PauseRecord`) with the platform's own pause log, brings the record
// into step, and alerts the ops chat while the two differ.
//
// The vaults read that record before a withdrawal skips the withdrawal limit
// as an escape. The platform tells the record of every manual pause and
// unpause in the same transaction; a note that failed does not stop the pause,
// so somebody has to look afterwards. `note()` is open to anyone, takes no
// value from its caller and keeps the record's own time: a pause noted late
// only opens the vaults' escape later.
//
// Each look, per chain, at ONE block:
//
//   1. The record the CURRENT vault code reads (vault beacon → implementation
//      → `LIMIT` → `PAUSES`), and the one the protocol registry tells the
//      platform to notify. No record in either: the network predates it.
//   2. What the record holds (`recorded()`), the platform it reads, and what
//      the platform answers it (`escapePause`), asked once as anybody and once
//      in the record's own name, since an answer may depend on who asks.
//   3. The platform's pause log: its length, its last {@link LOG_TAIL}
//      intervals, and the total paused time.
//   4. {@link compare}: every difference, by kind. Each kind is alerted under
//      its own key, again once a day while it lasts, and cleared by the first
//      look that finds it gone. Too much recorded time stays for good, so
//      that one is alerted again only once it has grown.
//   5. When the record is behind the platform's answer: `note()`, simulated
//      first, then sent. A pause is noted only while nothing in the look
//      speaks against the pause the platform reports NOW ({@link withheld}):
//      noting one opens the vaults' escape later, so the keeper never does it
//      for a pause the platform's own log does not have. "No pause" is always
//      noted: it only closes.
//   6. A pause the RECORD holds that the log doesn't have never holds a note
//      back: while it is on record the escape is closed anyway, and a real
//      pause counts only from its note. But the note replaces it, and no later
//      look can see it. So it is alerted BEFORE the note, and this pass never
//      clears that alert.
//
// State is read rather than the two contracts' events: the record's total and
// the time it first saw a pause carry everything its events do, a pause that
// began and ended between two looks included, and the result of a failed note
// (`PauseNotRecorded`) is a record that is behind. So a look needs no cursor,
// and one after an outage misses nothing.
//
// A read that fails is never taken for zero or for "no pause": the look is
// given up, tried again soon, and alerted once none has succeeded for
// BLIND_ALERT_MS. A read the contract itself refuses is said as that.
//
// Every staggered minute of the hour is taken, so the pass is on every tick
// and paces itself: a chain is looked at once an hour. The shortest escape
// period is 7 days, so an hour is early for either use.
//
// Gated by KEEPER_ENABLED + PAUSE_RECORD_ENABLED. Ships disarmed.

import { keccak256, toBytes, type Abi, type Address, type PublicClient } from 'viem';
import {
  AdminFacetABI,
  OracleAdminFacetABI,
  PauseRecordABI,
  ProtocolRegistryABI,
  VaipakamVaultImplementationABI,
  VaultBeaconABI,
  VaultFactoryFacetABI,
  VaultLimitABI,
  VaultPayoutFacetABI,
} from '@vaipakam/contracts/abis';
import type { ChainConfig, Env } from './env';
import { getChainConfigs } from './env';
import { buildKeeperContext, passIsArmed, type KeeperContext } from './keeper';
import type { PassTick } from './passSchedule';
import { batchedRead, deadlineClient, PastRunDeadline } from './batchRead';
import { boundedCall } from './passReader';
import { classify, shortErr } from './callErrors';
import { readCutoffMs } from './runWindow';
import { StepSender } from './stepSender';
import { getOpsAlertsSentAt, listOpsAlertKeys } from './db';
import { resolveOpsAlerts, sendOpsAlert } from './opsAlert';
import { readClient } from './providers';

/** What the record itself can be asked, and refuse with. */
export const RECORD_ABI = PauseRecordABI as Abi;

/** Every tick: the pass paces itself ({@link nextLookMs}). */
export const PASS_CADENCE_SEC = 60;
export const LOOK_INTERVAL_MS = 60 * 60_000;
/** After a look that could not be finished. */
export const RETRY_INTERVAL_MS = 5 * 60_000;
/** No finished look for this long: the comparison itself is reported. */
export const BLIND_ALERT_MS = 3 * 60 * 60_000;
export const MAX_SENDS_PER_RUN = 1;
export const RECEIPT_TIMEOUT_MS = 30_000;
/** A difference that lasts is alerted again once a day. */
export const ALERT_REPEAT_SEC = 24 * 60 * 60;

/** `RegistryKeys.PAUSE_RECORD`. */
export const PAUSE_RECORD_KEY = keccak256(toBytes('vaipakam.registry.pauseRecord'));

const DAY = 86_400n;
/** `LibPausable.MIN_ESCAPE_GRACE` / `MAX_ESCAPE_GRACE`: an escape opens this
 *  long after its pause began, by the platform's code. */
export const MIN_ESCAPE_GRACE = 7n * DAY;
export const MAX_ESCAPE_GRACE = 10n * DAY;
/** `LibPausable.OPEN_END`: the interval of a manual pause still in force. */
export const OPEN_END = 2n ** 64n - 1n;
/** How much more paused time the record may hold than the log, for each pause
 *  on the log: an end noted late counts until it was noted. */
export const LATE_NOTE_ALLOWANCE = 2n * 60n * 60n;

/** How many of the log's last intervals a look reads. The keeper looks once an
 *  hour and automatic pauses are at least an hour apart, so a pause the record
 *  still holds is among them unless nobody has noted anything for a day. */
export const LOG_TAIL = 32n;

const ZERO: Address = '0x0000000000000000000000000000000000000000';
const isZero = (a: string): boolean => /^0x0{40}$/i.test(a);
const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** `escapePause()`, or why the platform refused it. */
export type PauseAnswer = { opensAt: bigint; number: bigint } | { refused: string };

/** One interval of the platform's pause log. */
export interface PauseInterval {
  start: bigint;
  end: bigint;
}

/** One network's two records of its pauses, all read at one block. */
export interface PauseSnapshot {
  diamond: Address;
  /** The record compared: the one the vault code reads, or the registry's
   *  while the vault code reads none. */
  record: Address;
  /** The record the current vault code reads; null when it reads none. */
  vaultRecord: Address | null;
  /** The record the platform notifies; the zero address when none is named. */
  notified: Address;
  /** The block's time. */
  now: bigint;
  /** The platform the record reads. */
  platform: Address;
  recorded: { opensAt: bigint; number: bigint; since: bigint; total: bigint };
  /** What the platform answers the record, and anybody else. */
  toRecord: PauseAnswer;
  toAnyone: PauseAnswer;
  /** The pause log: how many intervals, and the last {@link LOG_TAIL} of them,
   *  oldest first. */
  intervals: bigint;
  log: readonly PauseInterval[];
  /** `pausedSecondsAt(now)`: automatic windows and the pause before launch
   *  included, so the record can only hold less. */
  pausedSeconds: bigint;
}

export const FINDING_KINDS = ['platform', 'pointer', 'answers', 'behind', 'heldNotInLog', 'notInLog', 'hidden', 'excess'] as const;
export type FindingKind = (typeof FINDING_KINDS)[number];
export interface Finding {
  kind: FindingKind;
  text: string;
  /** `excess` only: by how many seconds. */
  by?: bigint;
}

const at = (t: bigint): string => (t <= 8_640_000_000_000n ? new Date(Number(t) * 1000).toISOString() : `time ${t}`);
const said = (a: PauseAnswer): string =>
  'refused' in a ? `a refusal (${a.refused})` : a.opensAt === 0n ? 'no pause' : `pause ${a.number}, whose escape opens ${at(a.opensAt)}`;
const hours = (s: bigint): string => `${(Number(s) / 3600).toFixed(1)} hours`;

/** An answer as the record would store it: no pause has no number. */
const stored = (a: PauseAnswer): PauseAnswer => ('refused' in a || a.opensAt !== 0n ? a : { opensAt: 0n, number: 0n });

/** Whether an escape opening at `opensAt` can belong to a pause beginning at
 *  `start`: the escape periods the platform's code allows. */
const periodFits = (opensAt: bigint, start: bigint): boolean => opensAt >= start + MIN_ESCAPE_GRACE && opensAt <= start + MAX_ESCAPE_GRACE;

/** Whether the pause the record holds is this one of the log: the opening time
 *  fits its start, and the record saw it while it was in force. */
const heldFits = (held: { opensAt: bigint; since: bigint }, i: PauseInterval): boolean =>
  periodFits(held.opensAt, i.start) && held.since >= i.start && held.since <= i.end;

/** Every difference between the record and the platform. Pure. */
export function compare(s: PauseSnapshot): Finding[] {
  const out: Finding[] = [];
  // One finding for each kind: the alert is one for each kind too.
  const add = (kind: FindingKind, text: string): void => {
    const f = out.find((o) => o.kind === kind);
    if (f === undefined) out.push({ kind, text });
    else f.text += `; and ${text}`;
  };
  const toRecord = stored(s.toRecord);
  const toAnyone = stored(s.toAnyone);

  if (!same(s.platform, s.diamond)) add('platform', `the record ${s.record} reads the platform ${s.platform}, not ${s.diamond}`);
  if (s.vaultRecord !== null && !same(s.vaultRecord, s.notified)) {
    add(
      'pointer',
      `the vaults read the record ${s.vaultRecord}, but the platform notifies ${isZero(s.notified) ? 'none' : s.notified}, so a pause reaches the vaults' record only by an outside call`,
    );
  }

  if ('refused' in toRecord) {
    add('answers', `the platform refuses the record's question (${toRecord.refused}), so the record cannot be brought into step`);
  } else if ('refused' in toAnyone || toAnyone.opensAt !== toRecord.opensAt || toAnyone.number !== toRecord.number) {
    add('answers', `the platform answers the record with ${said(toRecord)}, and anybody else with ${said(toAnyone)}`);
  }

  const inStep = !('refused' in toRecord) && toRecord.opensAt === s.recorded.opensAt && toRecord.number === s.recorded.number;
  if (!('refused' in toRecord) && !inStep) {
    add('behind', `the record holds ${said(s.recorded)}, and the platform answers it with ${said(toRecord)}`);
  }

  // The pause the RECORD holds, whatever the platform answers now: it must be
  // one of the log's, or the vaults' escape rests on a pause nobody can show.
  const rec = s.recorded;
  if (rec.opensAt !== 0n && !s.log.some((i) => heldFits(rec, i))) {
    add(
      'heldNotInLog',
      `the record holds ${said(rec)}, first seen ${at(rec.since)}, and ${s.log.length === 0 ? 'the pause log is empty' : `none of the pause log's last ${s.log.length} interval(s) fits it`}`,
    );
  }
  // The pause the platform answers the record with must be the one in force.
  const last = s.log.at(-1);
  const open = last !== undefined && last.end === OPEN_END ? last : null;
  if (!('refused' in toRecord)) {
    if (toRecord.opensAt === 0n) {
      // The first interval is the pause every deployment begins with. Alone
      // and open, it means the network has not launched, and no escape opens.
      if (open !== null && s.intervals >= 2n) {
        add('hidden', `the pause log shows a manual pause in force since ${at(open.start)}, but the platform tells the record there is none, so the vaults' escape would not open`);
      }
    } else if (open === null) {
      add('notInLog', `the platform answers with ${said(toRecord)}, but its pause log shows no manual pause in force`);
    } else if (!periodFits(toRecord.opensAt, open.start)) {
      add('notInLog', `the platform answers with ${said(toRecord)}, but its pause log has that pause beginning ${at(open.start)}: no escape period fits the two`);
    }
  }

  const held = s.recorded.total + (s.recorded.opensAt === 0n ? 0n : s.now - s.recorded.since);
  const allowed = LATE_NOTE_ALLOWANCE * (s.intervals === 0n ? 1n : s.intervals);
  const by = held - s.pausedSeconds - allowed;
  if (by > 0n) {
    out.push({
      kind: 'excess',
      by,
      text: `the record holds ${hours(held)} of manual pauses, more than all ${hours(s.pausedSeconds)} of pauses on the platform's log: it was told of a pause the log doesn't have, or an end was noted late`,
    });
  }
  return out;
}

/** Findings that speak against the pause the platform reports now. What the
 *  record holds (`heldNotInLog`) is not one: see the header, step 6. */
const AGAINST_A_PAUSE: ReadonlySet<FindingKind> = new Set(['notInLog', 'answers', 'platform']);

/** Why `note()` is not sent for a record that is behind, or null when it is.
 *  Pure. */
export function withheld(s: PauseSnapshot, findings: readonly Finding[]): string | null {
  // "No pause" only ends what the record holds: always noted.
  if ('refused' in s.toRecord || s.toRecord.opensAt === 0n) return null;
  const against = [...new Set(findings.map((f) => f.kind).filter((k) => AGAINST_A_PAUSE.has(k)))];
  return against.length === 0 ? null : `the platform reports a pause, and this look also found ${against.join(', ')}`;
}

/** One chain's look, as its log line states it. */
export interface PauseRecordReport {
  chainId: number;
  /** The network has no record: nothing to compare, and not a fault. */
  absent?: string;
  /** The look could not be finished. */
  missed?: string;
  snapshot: PauseSnapshot | null;
  findings: Finding[];
  /** What became of the `note()` a record that is behind calls for. */
  note: string | null;
  refused: Map<string, string>;
  unread: Map<string, string>;
}

export interface PauseRecordDeps {
  client: PublicClient;
  context: () => KeeperContext | null;
  sendDeadline: number;
  /** Told of a recorded pause the log doesn't have, before any `note()`
   *  replaces it. */
  tellHeld: (r: PauseRecordReport, f: Finding) => Promise<void>;
}

/** A contract's own refusal of a read this comparison cannot do without. */
class ReadRefused extends Error {
  /** `why` is this pass's own words: the read and the decoded name of its refusal. */
  constructor(readonly why: string) {
    super(why);
  }
}

type Call = { address: Address; abi: Abi; functionName: string; args?: readonly unknown[] };

/** The comparison's reads. Returns the reason when the network has no record. */
export async function readSnapshot(client: PublicClient, diamond: Address, cutoffMs: number): Promise<PauseSnapshot | { absent: string }> {
  const block = await boundedCall(cutoffMs, 'the head block', () => client.getBlock({ blockTag: 'latest' }));
  const blockNumber = block.number as bigint;

  /** Several reads in one request; each entry's value, or the contract's refusal. */
  const together = async (what: string, calls: readonly Call[]): Promise<({ ok: unknown } | { refused: string })[]> => {
    const res = await boundedCall(cutoffMs, what, () => batchedRead(client, calls, `pauseRecord ${what}`, blockNumber, 'unread'));
    return res.map((r, i) => {
      if (r.status === 'success') return { ok: r.result };
      const c = classify(r.error);
      if ('unread' in c) throw new Error(`${calls[i]!.functionName} could not be read (${c.unread})`);
      return { refused: c.refused };
    });
  };
  const need = <T>(name: string, r: { ok: unknown } | { refused: string }): T => {
    if ('refused' in r) throw new ReadRefused(`${name} is refused (${r.refused})`);
    return r.ok as T;
  };
  /** An address read that a contract from before the record refuses. */
  const orZero = (r: { ok: unknown } | { refused: string }): Address => ('refused' in r ? ZERO : (r.ok as Address));

  const onDiamond = (abi: unknown, functionName: string, args: readonly unknown[] = []): Call => ({ address: diamond, abi: abi as Abi, functionName, args });
  const [b0, r0, l0] = await together('the vault beacon, the registry and the log length', [
    onDiamond(VaultFactoryFacetABI, 'getVaultBeacon'),
    onDiamond(OracleAdminFacetABI, 'getProtocolRegistry'),
    onDiamond(AdminFacetABI, 'getPauseIntervals', [0n, 0n]),
  ]);
  const beacon = need<Address>('getVaultBeacon', b0!);
  const registry = need<Address>('getProtocolRegistry', r0!);
  const intervals = need<readonly [unknown, bigint]>('getPauseIntervals', l0!)[1];
  if (isZero(beacon)) return { absent: 'the Diamond has no vault beacon set' };

  const [i1, p1] = await together('the vault code and the registry pointer', [
    { address: beacon, abi: VaultBeaconABI as Abi, functionName: 'implementation' },
    ...(isZero(registry) ? [] : [{ address: registry, abi: ProtocolRegistryABI as Abi, functionName: 'pointer', args: [PAUSE_RECORD_KEY] }]),
  ]);
  const code = need<Address>('implementation', i1!);
  const notified = p1 === undefined ? ZERO : orZero(p1);

  const limit = orZero((await together("the vault code's withdrawal limit", [{ address: code, abi: VaipakamVaultImplementationABI as Abi, functionName: 'LIMIT' }]))[0]!);
  const vaultRecord = isZero(limit)
    ? null
    : need<Address>('PAUSES', (await together("the limit's pause record", [{ address: limit, abi: VaultLimitABI as Abi, functionName: 'PAUSES' }]))[0]!);
  const record = vaultRecord ?? notified;
  if (isZero(record)) return { absent: 'neither the vault code nor the registry names a pause record' };

  const answer = (r: { ok: unknown } | { refused: string }): PauseAnswer => {
    if ('refused' in r) return r;
    const [opensAt, number] = r.ok as readonly [bigint, bigint];
    return { opensAt, number };
  };
  const tailLength = intervals < LOG_TAIL ? intervals : LOG_TAIL;
  const [rec, plat, anyone, secs, tail] = await together('the record and the pause log', [
    { address: record, abi: RECORD_ABI, functionName: 'recorded' },
    { address: record, abi: RECORD_ABI, functionName: 'PLATFORM' },
    onDiamond(VaultPayoutFacetABI, 'escapePause'),
    onDiamond(AdminFacetABI, 'pausedSecondsAt', [block.timestamp]),
    ...(intervals === 0n ? [] : [onDiamond(AdminFacetABI, 'getPauseIntervals', [intervals - tailLength, tailLength])]),
  ]);
  // Asked in the record's own name: the platform may answer another caller
  // differently, and this is the answer the record would store.
  const toRecord = await boundedCall(cutoffMs, "the platform's answer to the record", () =>
    client
      .readContract({ address: diamond, abi: VaultPayoutFacetABI as Abi, functionName: 'escapePause', account: record, blockNumber })
      .then(
        (ok) => answer({ ok }),
        (err: unknown) => {
          const c = classify(err);
          if ('unread' in c) throw err;
          return answer(c);
        },
      ),
  );
  const [opensAt, number, since, total] = need<readonly [bigint, bigint, bigint, bigint]>('recorded', rec!);
  const log = tail === undefined ? [] : need<readonly [readonly PauseInterval[], bigint]>('getPauseIntervals', tail)[0];
  if (BigInt(log.length) !== tailLength) throw new Error(`the pause log's last ${tailLength} interval(s) came back as ${log.length}`);
  return {
    diamond,
    record,
    vaultRecord,
    notified,
    now: block.timestamp,
    platform: need<Address>('PLATFORM', plat!),
    recorded: { opensAt, number, since, total },
    toRecord,
    toAnyone: answer(anyone!),
    intervals,
    log: log.map(({ start, end }) => ({ start, end })),
    pausedSeconds: need<bigint>('pausedSecondsAt', secs!),
  };
}

/** One chain's look. Exported for tests. */
export async function compareOnce(chainId: number, diamond: Address, deps: PauseRecordDeps): Promise<PauseRecordReport> {
  const sender = new StepSender(
    {
      pass: 'pauseRecord',
      abi: RECORD_ABI,
      maxSends: MAX_SENDS_PER_RUN,
      receiptTimeoutMs: RECEIPT_TIMEOUT_MS,
      races: new Set<string>(),
      pausedRefusal: 'EnforcedPause',
      describe: () => 'the pause record',
      spends: 'the gas',
    },
    { chainId, context: deps.context, sendDeadline: deps.sendDeadline },
  );
  const report: PauseRecordReport = { chainId, snapshot: null, findings: [], note: null, refused: sender.refused, unread: sender.unread };
  const cutoff = readCutoffMs(deps.sendDeadline);
  try {
    const served = await boundedCall(cutoff, 'the chain id', () => deps.client.getChainId());
    if (served !== chainId) return { ...report, missed: `the RPC configured for chain ${chainId} serves chain ${served}` };
    const s = await readSnapshot(deps.client, diamond, cutoff);
    if ('absent' in s) return { ...report, absent: s.absent };
    report.snapshot = s;
  } catch (err) {
    if (err instanceof PastRunDeadline) return { ...report, missed: 'the run deadline passed during its reads' };
    return { ...report, missed: err instanceof ReadRefused ? err.why : shortErr(err) };
  }
  report.findings = compare(report.snapshot);
  const held = report.findings.find((f) => f.kind === 'heldNotInLog');
  if (held !== undefined) await deps.tellHeld(report, held);

  if (report.findings.some((f) => f.kind === 'behind')) {
    const why = withheld(report.snapshot, report.findings);
    if (why !== null) {
      report.note = `the keeper did not send note(): ${why}. Settle that first; nobody should call note() before`;
      return report;
    }
    const res = await sender.call('note', String(chainId), 'note', [], 0n, undefined, report.snapshot.record);
    report.note =
      res === 'landed'
        ? 'the keeper has brought it into step'
        : res === 'skipped'
          ? `the keeper has not brought it into step yet (${sender.stopReason || 'not sent this run'})`
          : `the record refuses to be brought into step (${res})`;
  }
  return report;
}

export const alertKey = (kind: FindingKind | 'blind', chainId: number): string => `pauseRecord:${kind}:${chainId}`;

/** The ops chat's words for one finding. */
export function alertText(r: PauseRecordReport, f: Finding): string {
  const tail = f.kind === 'behind' && r.note !== null ? ` ${r.note.charAt(0).toUpperCase()}${r.note.slice(1)}.` : '';
  return `Chain ${r.chainId}, pause record: ${f.text}.${tail} See KeeperMachine.md §4g.`;
}

/** The run's one line for a chain. */
export function describeReport(r: PauseRecordReport): string {
  const head = `[keeper] pauseRecord chain=${r.chainId}`;
  if (r.absent !== undefined) return `${head}: nothing to compare: ${r.absent}`;
  if (r.missed !== undefined) return `${head}: not compared this run: ${r.missed}`;
  const s = r.snapshot!;
  return [
    head,
    `record=${s.record}`,
    `pause=${s.recorded.opensAt === 0n ? 'none' : `${s.recorded.number} since ${s.recorded.since}`}`,
    `log=${s.intervals} interval(s)`,
    r.findings.length === 0 ? 'in-step' : `differs=${r.findings.map((f) => f.kind).join(',')}`,
    ...(r.note !== null ? [`note=${r.note}`] : []),
    ...(r.unread.size > 0 ? [`unread=${[...r.unread].map(([k, v]) => `${k}(${v})`).join(',')}`] : []),
  ].join(' ');
}

/** Alerts of a recorded pause the log doesn't have that were not delivered.
 *  Kept in memory and tried again at each look: the note that follows takes
 *  the pause off the record, so no later look finds it. */
const owed = new Map<string, { chainId: number; text: string }>();

async function sendHeld(env: Env, key: string, chainId: number, text: string): Promise<void> {
  const sent = await sendOpsAlert(env, key, text, ALERT_REPEAT_SEC, undefined, chainId);
  if (sent === 'failed' || sent === 'refused') owed.set(key, { chainId, text });
  else owed.delete(key);
}

/** Alert a recorded pause the log doesn't have, under a key of its own for
 *  each such pause. Nothing here clears it: the note that replaces the pause
 *  settles nothing. */
export async function tellHeld(env: Env, r: PauseRecordReport, f: Finding): Promise<void> {
  const { opensAt, number, since } = r.snapshot!.recorded;
  console.warn(`[keeper] pauseRecord chain=${r.chainId} ${f.kind}: ${f.text}`);
  const text = `${alertText(r, f)} The next note() replaces this pause on the record ${r.snapshot!.record}, and later looks no longer see it. This alert is not cleared by itself.`;
  await sendHeld(env, `${alertKey(f.kind, r.chainId)}:${number}-${opensAt}-${since}`, r.chainId, text);
}

/** Too much recorded time stays on the record for good, so it is alerted once
 *  for each amount: again only when it has grown past the most told, and at
 *  most once a day. The amount told is part of the alert's key, so a restart
 *  remembers it. */
async function tellExcess(env: Env, r: PauseRecordReport, f: Finding | undefined): Promise<void> {
  const prefix = `${alertKey('excess', r.chainId)}:`;
  let keys: string[] = [];
  let sentAt = 0;
  try {
    keys = await listOpsAlertKeys(env.KEEPER_DB, prefix);
    sentAt = Math.max(0, ...(await getOpsAlertsSentAt(env.KEEPER_DB, keys)).values());
  } catch (err) {
    // Unread: told again rather than not told.
    console.error(`[keeper] pauseRecord chain=${r.chainId} what was told of excess time is unread: ${shortErr(err)}`);
  }
  if (f === undefined) return resolveOpsAlerts(env, keys);
  const told = keys.map((k) => BigInt(k.slice(prefix.length))).reduce((a, b) => (a > b ? a : b), 0n);
  if (f.by! <= told || Date.now() / 1000 - sentAt < ALERT_REPEAT_SEC) return;
  const sent = await sendOpsAlert(env, `${prefix}${f.by}`, alertText(r, f), ALERT_REPEAT_SEC, undefined, r.chainId);
  if (sent === 'sent') await resolveOpsAlerts(env, keys);
}

/** Alert what a look found, and clear what it found gone. A recorded pause the
 *  log doesn't have is {@link tellHeld}'s: told before the note, never cleared. */
export async function tell(env: Env, r: PauseRecordReport): Promise<void> {
  const found = new Set(r.findings.map((f) => f.kind));
  await resolveOpsAlerts(env, [...FINDING_KINDS.filter((k) => k !== 'excess' && k !== 'heldNotInLog' && !found.has(k)), 'blind' as const].map((k) => alertKey(k, r.chainId)));
  for (const [key, o] of owed) if (o.chainId === r.chainId) await sendHeld(env, key, o.chainId, o.text);
  for (const f of r.findings) {
    if (f.kind === 'heldNotInLog') continue;
    console.warn(`[keeper] pauseRecord chain=${r.chainId} ${f.kind}: ${f.text}`);
    if (f.kind !== 'excess') await sendOpsAlert(env, alertKey(f.kind, r.chainId), alertText(r, f), ALERT_REPEAT_SEC, undefined, r.chainId);
  }
  await tellExcess(env, r, r.findings.find((f) => f.kind === 'excess'));
}

/** When a chain is next looked at, and since when no look has been finished.
 *  Kept in memory: a restart only looks sooner. */
export interface Pace {
  next: number;
  blindSince: number | null;
}
const paces = new Map<string, Pace>();

/** The pace after a look at `nowMs`. Pure. */
export function paceAfter(prev: Pace | undefined, missed: boolean, nowMs: number): Pace {
  return missed
    ? { next: nowMs + RETRY_INTERVAL_MS, blindSince: prev?.blindSince ?? nowMs }
    : { next: nowMs + LOOK_INTERVAL_MS, blindSince: null };
}

export async function runPauseRecord(env: Env, tick: PassTick): Promise<void> {
  if (!passIsArmed(env, 'pauseRecord', 'PAUSE_RECORD_ENABLED')) return;
  const sendDeadline = tick.deadlineMs;
  const nowMs = tick.scheduledTimeMs ?? Date.now();
  const chains = getChainConfigs(env).filter((c) => c.diamond);
  await Promise.all(
    chains.map(async (chain: ChainConfig) => {
      const diamond = chain.diamond as Address;
      const id = `${chain.id}:${diamond.toLowerCase()}`;
      const prev = paces.get(id);
      if (prev !== undefined && nowMs < prev.next) return;
      let report: PauseRecordReport;
      try {
        const client = deadlineClient(readClient(chain.providers), sendDeadline);
        report = await compareOnce(chain.id, diamond, {
          client,
          context: () => buildKeeperContext(env, chain, client, { notAfterMs: sendDeadline }),
          sendDeadline,
          tellHeld: (r, f) => tellHeld(env, r, f),
        });
      } catch (err) {
        report = { chainId: chain.id, missed: shortErr(err), snapshot: null, findings: [], note: null, refused: new Map(), unread: new Map() };
      }
      const pace = paceAfter(prev, report.missed !== undefined, nowMs);
      paces.set(id, pace);
      console.log(describeReport(report));
      if (report.missed === undefined) {
        await tell(env, report);
      } else if (nowMs - pace.blindSince! >= BLIND_ALERT_MS) {
        await sendOpsAlert(
          env,
          alertKey('blind', chain.id),
          `Chain ${chain.id}, pause record: it has not been compared with the platform's pause log since ${new Date(pace.blindSince!).toISOString()} (${report.missed}). A difference would go unseen until it can be read again.`,
          ALERT_REPEAT_SEC,
          undefined,
          chain.id,
        );
      }
    }),
  );
}
