// apps/keeper/src/sanctionsFreshness.ts
//
// #4319 — the SANCTIONS FRESHNESS alert: tells the ops chat when a chain's
// own sanctions record (`SanctionsList`, #2443) has stopped keeping up with
// OFAC, so a stalled adder or a delisting left waiting on the remover cannot
// go unnoticed.
//
// The pass runs every tick (no staggered minute of the hour is free) and
// paces itself: it looks at a chain once per LOOK_INTERVAL_MS, and again
// after RETRY_AFTER_MS when a look could not read the list.
//
// Each look, per chain whose deployment records a `sanctionsList`:
//
//   1. Read the list's record of the publication it was last built from
//      (`listVersion`, `sourcePublicationDate`, `sourceHash`,
//      `lastUpdatedAt`) and what that publication still has outstanding
//      (`pendingAdditions`, `pendingDelistings`), plus the Diamond's
//      `getSanctionsOracle`, to say whether the Diamond screens against this
//      list (on a testnet it is the adder's rehearsal target and does not).
//   2. STALE: the recorded publication is more than STALE_AFTER_DAYS days old
//      (its date of issue, UTC), or the list was never updated. OFAC does not
//      publish on a schedule, so the alert asks the operator to check whether
//      a newer publication exists; it does not claim one does.
//   3. PART APPLIED: the recorded publication still has additions or
//      delistings outstanding, and has had for more than PARTIAL_AFTER_MS.
//      The list does not record when a publication's first batch landed (an
//      adder working under its daily cap updates every day while the
//      publication stays part applied), so the keeper records the first run
//      that saw it part applied (keeper migration 0019) and the age it states
//      is "at least": time before that run, or before a restore emptied the
//      table, is not counted.
//   4. Each condition alerts under its own key, re-sent every
//      ALERT_INTERVAL_SEC while it holds, and one recovery message closes it.
//
// A read that fails is reported in the run line and changes no alert state.
// Read-only: it sends no transaction. Posted unfenced (no chain id to
// `sendOpsAlert`): the list is not part of the Diamond's epoch, and a new
// Diamond must not hide a stale list. Gated by KEEPER_ENABLED +
// SANCTIONS_FRESHNESS_ALERT_ENABLED. Ships disarmed.

import { createPublicClient, http, type Abi, type Address, type Hex, type PublicClient } from 'viem';
import { getDeployment } from '@vaipakam/contracts/deployments';
import { ProfileFacetABI, SanctionsListABI } from '@vaipakam/contracts/abis';
import type { ChainConfig, Env, KeeperD1 } from './env';
import { getChainConfigs } from './env';
import { passIsArmed } from './keeper';
import type { PassTick } from './passSchedule';
import { sendOpsAlert, type OpsAlertOutcome } from './opsAlert';
import { clearOpsAlert, getOpsAlert } from './db';
import { shortErr } from './callErrors';
import { deadlineClient } from './batchRead';

/** A recorded publication older than this many whole days is stale (Raaj,
 *  2026-12-07). */
export const STALE_AFTER_DAYS = 9;
/** A publication part applied for longer than this alerts. */
export const PARTIAL_AFTER_MS = 24 * 3600 * 1000;
/** How often an alert that still holds is re-sent. */
export const ALERT_INTERVAL_SEC = 12 * 3600;

/** How often a chain is looked at; the thresholds are a day and nine days. */
export const LOOK_INTERVAL_MS = 3600 * 1000;
/** How soon a look that could not read the list is tried again. */
export const RETRY_AFTER_MS = 5 * 60 * 1000;

const DAY_MS = 24 * 3600 * 1000;

/** The time of a chain's next look after this outcome. Pure. */
export function nextLookMs(o: { kind: 'unread' | 'read' }, nowMs: number): number {
  return nowMs + (o.kind === 'unread' ? RETRY_AFTER_MS : LOOK_INTERVAL_MS);
}

/** Per chain and list, the time before which the pass does not look again.
 *  Process memory: the keeper machine runs passes in one long-lived process,
 *  and a restart only means one early look. */
const nextLookAt = new Map<string, number>();

/** Forget every chain's next look (tests). */
export function resetSanctionsFreshnessLooks(): void {
  nextLookAt.clear();
}

export const staleKey = (chainId: number): string => `sanctions-stale:${chainId}`;
export const partialKey = (chainId: number): string => `sanctions-partial:${chainId}`;
export const recoveredKey = (chainId: number, kind: 'stale' | 'partial'): string => `sanctions-${kind}-recovered:${chainId}`;

/** What the list records, as read. */
export interface ListReading {
  listVersion: bigint;
  /** `YYYYMMDD`, 0 before the first update. */
  publicationDate: number;
  sourceHash: Hex;
  /** Unix seconds of the last applied batch, 0 before the first. */
  lastUpdatedAt: bigint;
  pendingAdditions: number;
  pendingDelistings: number;
  /** Whether the Diamond's sanctions oracle is this list; null when unread. */
  screened: boolean | null;
}

/** The UTC midnight of a `YYYYMMDD` date, or null when it is not a date. */
export function publicationDayMs(yyyymmdd: number): number | null {
  if (!Number.isInteger(yyyymmdd) || yyyymmdd < 19000101 || yyyymmdd > 99991231) return null;
  const y = Math.floor(yyyymmdd / 10000);
  const m = Math.floor((yyyymmdd % 10000) / 100);
  const d = yyyymmdd % 100;
  const ms = Date.UTC(y, m - 1, d);
  const back = new Date(ms);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== m - 1 || back.getUTCDate() !== d) return null;
  return ms;
}

export interface Assessment {
  /** Whole days since the publication's date of issue; null when the list
   *  was never updated or the date does not parse. */
  ageDays: number | null;
  stale: boolean;
  partial: boolean;
}

/** Pure: the two conditions as of `nowMs`. A never-updated list, or one whose
 *  date cannot be read, counts as stale: its age is unknown, not young. */
export function assess(r: ListReading, nowMs: number): Assessment {
  const dayMs = r.listVersion === 0n ? null : publicationDayMs(r.publicationDate);
  const ageDays = dayMs === null ? null : Math.floor((nowMs - dayMs) / DAY_MS);
  return {
    ageDays,
    stale: ageDays === null || ageDays > STALE_AFTER_DAYS,
    partial: r.listVersion !== 0n && (r.pendingAdditions > 0 || r.pendingDelistings > 0),
  };
}

function formatDate(yyyymmdd: number): string {
  const s = String(yyyymmdd);
  return s.length === 8 ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6)}` : s;
}

function screenLine(r: ListReading): string {
  if (r.screened === true) return 'The Diamond screens against this list.';
  if (r.screened === false) return 'The Diamond does not screen against this list (a rehearsal list, or not yet configured).';
  return 'Whether the Diamond screens against this list could not be read.';
}

export function staleText(chain: Pick<ChainConfig, 'id' | 'name'>, list: Address, r: ListReading, a: Assessment): string {
  const head =
    r.listVersion === 0n
      ? `The sanctions list on ${chain.name} (${chain.id}) has never been updated.`
      : a.ageDays === null
        ? `The sanctions list on ${chain.name} (${chain.id}) records a publication date that cannot be read (${r.publicationDate}), so its age is unknown.`
        : `The sanctions list on ${chain.name} (${chain.id}) was last built from the OFAC publication of ${formatDate(r.publicationDate)}, ${a.ageDays} days ago (alert above ${STALE_AFTER_DAYS} days).`;
  return [
    head,
    `List ${list}, update ${r.listVersion}.`,
    screenLine(r),
    'OFAC does not publish on a schedule: check whether a newer publication exists and, if it does, why the adder has not applied it.',
  ].join('\n');
}

export function partialText(
  chain: Pick<ChainConfig, 'id' | 'name'>,
  list: Address,
  r: ListReading,
  firstSeenMs: number,
  nowMs: number,
): string {
  const hours = Math.floor((nowMs - firstSeenMs) / 3600_000);
  const waiting: string[] = [];
  if (r.pendingAdditions > 0) waiting.push(`${r.pendingAdditions} addition(s) for the adder`);
  if (r.pendingDelistings > 0) waiting.push(`${r.pendingDelistings} delisting(s) for the remover`);
  return [
    `The OFAC publication of ${formatDate(r.publicationDate)} is only part applied to the sanctions list on ${chain.name} (${chain.id}), for at least ${hours} hours.`,
    `Still outstanding: ${waiting.join(' and ')}.`,
    `List ${list}, update ${r.listVersion}. The time counts from this keeper's first run that saw it part applied; any earlier time is not counted.`,
    screenLine(r),
  ].join('\n');
}

/** The keeper's record of when it first saw a publication part applied. */
export interface PartialRecord {
  get(chainId: number, list: Address): Promise<{ publicationDate: number; sourceHash: string; firstSeenMs: number } | null>;
  put(chainId: number, list: Address, publicationDate: number, sourceHash: string, firstSeenMs: number): Promise<void>;
  clear(chainId: number, list: Address): Promise<void>;
}

export function d1PartialRecord(db: KeeperD1): PartialRecord {
  return {
    async get(chainId, list) {
      const row = await db
        .prepare(
          'SELECT publication_date, source_hash, first_seen_partial_at FROM keeper_sanctions_freshness WHERE chain_id = ?1 AND list_address = ?2',
        )
        .bind(chainId, list.toLowerCase())
        .first<{ publication_date: number; source_hash: string; first_seen_partial_at: number }>();
      return row
        ? { publicationDate: Number(row.publication_date), sourceHash: row.source_hash, firstSeenMs: Number(row.first_seen_partial_at) }
        : null;
    },
    async put(chainId, list, publicationDate, sourceHash, firstSeenMs) {
      await db
        .prepare(
          `INSERT INTO keeper_sanctions_freshness (chain_id, list_address, publication_date, source_hash, first_seen_partial_at)
           VALUES (?1, ?2, ?3, ?4, ?5)
           ON CONFLICT (chain_id, list_address) DO UPDATE SET
             publication_date = excluded.publication_date,
             source_hash = excluded.source_hash,
             first_seen_partial_at = excluded.first_seen_partial_at`,
        )
        .bind(chainId, list.toLowerCase(), publicationDate, sourceHash.toLowerCase(), firstSeenMs)
        .run();
    },
    async clear(chainId, list) {
      await db.prepare('DELETE FROM keeper_sanctions_freshness WHERE chain_id = ?1 AND list_address = ?2').bind(chainId, list.toLowerCase()).run();
    },
  };
}

export interface FreshnessDeps {
  read: (chain: ChainConfig, list: Address) => Promise<ListReading>;
  record: PartialRecord;
  send: (env: Env, key: string, text: string, intervalSec: number) => Promise<OpsAlertOutcome>;
  prior: (env: Env, key: string) => Promise<unknown>;
  clear: (env: Env, key: string) => Promise<void>;
  nowMs: () => number;
}

export type ConditionOutcome = 'ok' | 'pending' | `alert:${OpsAlertOutcome}` | `recovered:${OpsAlertOutcome}`;

export type ChainOutcome =
  | { kind: 'unread'; reason: string }
  | { kind: 'read'; reading: ListReading; assessment: Assessment; stale: ConditionOutcome; partial: ConditionOutcome };

/** Close an open alert with one recovery message; the records clear only once
 *  the message is delivered (or there is no channel to deliver it to). */
async function recover(env: Env, deps: FreshnessDeps, openKey: string, doneKey: string, text: string): Promise<ConditionOutcome> {
  if ((await deps.prior(env, openKey)) === null) return 'ok';
  const outcome = await deps.send(env, doneKey, text, 0);
  if (outcome === 'sent' || outcome === 'unconfigured') {
    await deps.clear(env, openKey);
    await deps.clear(env, doneKey);
  }
  return `recovered:${outcome}`;
}

export async function checkChain(env: Env, chain: ChainConfig, list: Address, deps: FreshnessDeps): Promise<ChainOutcome> {
  let reading: ListReading;
  try {
    reading = await deps.read(chain, list);
  } catch (err) {
    return { kind: 'unread', reason: shortErr(err) };
  }
  const now = deps.nowMs();
  const a = assess(reading, now);

  const stale: ConditionOutcome = a.stale
    ? `alert:${await deps.send(env, staleKey(chain.id), staleText(chain, list, reading, a), ALERT_INTERVAL_SEC)}`
    : await recover(
        env,
        deps,
        staleKey(chain.id),
        recoveredKey(chain.id, 'stale'),
        `Recovered: the sanctions list on ${chain.name} (${chain.id}) is built from the OFAC publication of ${formatDate(reading.publicationDate)}, ${a.ageDays} days old. List ${list}, update ${reading.listVersion}.`,
      );

  let partial: ConditionOutcome;
  if (a.partial) {
    const seen = await deps.record.get(chain.id, list);
    const same = seen !== null && seen.publicationDate === reading.publicationDate && seen.sourceHash === reading.sourceHash.toLowerCase();
    let firstSeen = seen?.firstSeenMs ?? now;
    if (!same) {
      firstSeen = now;
      await deps.record.put(chain.id, list, reading.publicationDate, reading.sourceHash, now);
    }
    partial =
      now - firstSeen > PARTIAL_AFTER_MS
        ? `alert:${await deps.send(env, partialKey(chain.id), partialText(chain, list, reading, firstSeen, now), ALERT_INTERVAL_SEC)}`
        : 'pending';
  } else {
    await deps.record.clear(chain.id, list);
    partial = await recover(
      env,
      deps,
      partialKey(chain.id),
      recoveredKey(chain.id, 'partial'),
      `Recovered: the OFAC publication of ${formatDate(reading.publicationDate)} is fully applied to the sanctions list on ${chain.name} (${chain.id}). List ${list}, update ${reading.listVersion}.`,
    );
  }
  return { kind: 'read', reading, assessment: a, stale, partial };
}

export function describeOutcome(chain: Pick<ChainConfig, 'id'>, o: ChainOutcome): string {
  const prefix = `[keeper] sanctionsFreshness chain=${chain.id}`;
  if (o.kind === 'unread') return `${prefix}: list unread (${o.reason}); alert state unchanged`;
  const r = o.reading;
  return `${prefix}: version=${r.listVersion} publication=${r.publicationDate} age=${o.assessment.ageDays === null ? 'unknown' : `${o.assessment.ageDays}d`} pendingAdditions=${r.pendingAdditions} pendingDelistings=${r.pendingDelistings} screened=${r.screened ?? 'unknown'} stale=${o.stale} partial=${o.partial}`;
}

const LIST_ABI = SanctionsListABI as Abi;
const PROFILE_ABI = ProfileFacetABI as Abi;

/** Reads the list's record through one client. */
export async function readList(client: PublicClient, diamond: Address, list: Address): Promise<ListReading> {
  const call = (functionName: string) => client.readContract({ address: list, abi: LIST_ABI, functionName });
  const [listVersion, publicationDate, sourceHash, lastUpdatedAt, pendingAdditions, pendingDelistings] = await Promise.all([
    call('listVersion'),
    call('sourcePublicationDate'),
    call('sourceHash'),
    call('lastUpdatedAt'),
    call('pendingAdditions'),
    call('pendingDelistings'),
  ]);
  let screened: boolean | null = null;
  try {
    const oracle = (await client.readContract({ address: diamond, abi: PROFILE_ABI, functionName: 'getSanctionsOracle' })) as Address;
    screened = oracle.toLowerCase() === list.toLowerCase();
  } catch {
    screened = null;
  }
  return {
    listVersion: BigInt(listVersion as bigint),
    publicationDate: Number(publicationDate),
    sourceHash: sourceHash as Hex,
    lastUpdatedAt: BigInt(lastUpdatedAt as bigint),
    pendingAdditions: Number(pendingAdditions),
    pendingDelistings: Number(pendingDelistings),
    screened,
  };
}

export async function runSanctionsFreshness(env: Env, tick: PassTick): Promise<void> {
  if (!passIsArmed(env, 'sanctionsFreshness', 'SANCTIONS_FRESHNESS_ALERT_ENABLED')) return;
  const deps: FreshnessDeps = {
    read: (chain, list) =>
      readList(deadlineClient(createPublicClient({ transport: http(chain.rpc) }) as PublicClient, tick.deadlineMs), chain.diamond as Address, list),
    record: d1PartialRecord(env.KEEPER_DB),
    send: (e, key, text, interval) => sendOpsAlert(e, key, text, interval),
    prior: (e, key) => getOpsAlert(e.KEEPER_DB, key),
    clear: (e, key) => clearOpsAlert(e.KEEPER_DB, key),
    nowMs: Date.now,
  };
  const chains = getChainConfigs(env).filter((c) => c.diamond && getDeployment(c.id)?.sanctionsList);
  if (chains.length === 0) {
    console.log('[keeper] sanctionsFreshness: no chain records a sanctions list; nothing to check');
    return;
  }
  const now = Date.now();
  await Promise.all(
    chains.map(async (chain) => {
      const list = getDeployment(chain.id)?.sanctionsList as Address;
      const key = `${chain.id}:${list.toLowerCase()}`;
      if ((nextLookAt.get(key) ?? 0) > now) return;
      try {
        const outcome = await checkChain(env, chain, list, deps);
        nextLookAt.set(key, nextLookMs(outcome, now));
        console.log(describeOutcome(chain, outcome));
      } catch (err) {
        nextLookAt.set(key, nextLookMs({ kind: 'unread' }, now));
        console.error(`[keeper] sanctionsFreshness chain=${chain.id} failed: ${shortErr(err)}`);
      }
    }),
  );
}
