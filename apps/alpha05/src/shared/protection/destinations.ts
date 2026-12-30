/**
 * ACC-41 / #3415 — the protected account's payout destinations: the
 * addresses besides the wallet itself that a protected payout may go to.
 * #3379 B2: the allowlist is the account's VAULT record. Each change is a
 * `VaultProtection` write the wallet sends to its own vault (`protect`, with
 * the direct authorization of the sending key):
 *
 * - `add`: `addAllowlisted(destination)`, by the owner. Refused while the
 *   account is locked or in a new owner's cool-down. It only ASKS: the
 *   destination becomes usable after the account's delay, through `apply`,
 *   unless someone cancels it first.
 * - `cancel`: `cancelAllowlisted(destination)`, by the owner or a secondary
 *   signer, until the request lapses.
 * - `apply`: `applyChange(destinationAdd, destination)`, by the owner, once
 *   the wait is over and no later than the date the vault gives. A request
 *   not applied by then lapses: the vault reports no date for it, and it can
 *   be asked for again at once.
 * - `remove`: `removeAllowlisted(destination)`, by the owner or a secondary
 *   signer, at once. A payout queued to that destination is cancelled by its
 *   release; its assets stay in the vault.
 *
 * The page offers `add` only for an address from the reader's saved book
 * (`shared/address/book.ts`), so a payout destination is always one the
 * reader proved they control or saved, labelled, as an exchange's.
 */
import { parseEventLogs, type Abi, type Log, type PublicClient } from 'viem';
import { AdminFacetABI } from '@vaipakam/contracts/abis';
import { directAuth, protectionCall, VAULT_CHANGE, VAULT_PROTECT_EVENTS_ABI } from '@vaipakam/lib/protectedAccountView';
import type { OwnStateClient } from '../../chain/ownRail';
import type { CopyAccess } from '../copy/useCopy';
import { refusalFromError } from '../eligibility/refusal';
import type { Refusal } from '../eligibility/types';
import { answerOrNull, isContractAnswer } from '../reads/answer';
import { frozenState, readSanctionsPosture, type FrozenState } from '../sanctions/posture';
import { missing, type LegOutcome } from '../tx/outcome';
import { askThrough } from '../tx/simulate';
import { formatSpan, formatUtc } from '../ui/format';
import { readProtectedRecord, VAULT, VAULT_READS } from './payout';
import { PAYOUT, ROW_QUEUED, readQueueRow } from './queue';

type Hex = `0x${string}`;
type Copy = Pick<CopyAccess, 'text' | 'format'>;
const ADMIN = AdminFacetABI as Abi;

export type DestinationAction = 'add' | 'cancel' | 'apply' | 'remove';

/** The `VaultProtection` function each action runs in the vault. */
export const DESTINATION_FUNCTION = {
  add: 'addAllowlisted',
  cancel: 'cancelAllowlisted',
  apply: 'applyChange',
  remove: 'removeAllowlisted',
} as const satisfies Record<DestinationAction, string>;

/** `LibProtectedAccount.MAX_ALLOWLIST`: at most this many destinations,
 *  and at most this many waiting. */
export const MAX_DESTINATIONS = 5;

/** The parts of the account's mode the destination rules read. */
export interface DestinationMode {
  enabled: boolean;
  locked: boolean;
  retired: boolean;
  delaySeconds: number;
  cooldownUntil: number;
  controller: Hex;
}

export interface PendingDestination {
  destination: Hex;
  /** When the wait ends (unix seconds); 0 once the request has lapsed. */
  maturesAt: number;
  /** The last moment it can be made active; 0 once it has lapsed. */
  lapsesAt: number;
}

/** Everything the Protection page and a review read, at one block. */
export interface DestinationFacts {
  account: Hex;
  /** The account's vault, where its allowlist lives; null when it has none
   *  or it was unread. */
  vault: Hex | null;
  /** The mode; 'absent' when this Diamond has no protected-account feature;
   *  null when unread. */
  mode: DestinationMode | 'absent' | null;
  destinations: readonly Hex[] | null;
  pending: readonly PendingDestination[] | null;
  signers: readonly Hex[] | null;
  paused: boolean | null;
  /** Payouts waiting in the queue, by destination (lower-case), queued
   *  rows only; null when the queue was unread. */
  queuedTo: Readonly<Record<string, number>> | null;
  chainNow: number | null;
  readAt: number;
}

export async function readDestinationFacts(c: PublicClient, diamond: Hex, account: Hex): Promise<DestinationFacts> {
  const block = await c.getBlock({ blockTag: 'latest' });
  const at = { blockNumber: block.number };
  const read = <T>(abi: Abi, functionName: string, args: readonly unknown[] = []) =>
    answerOrNull(c.readContract({ address: diamond, abi, functionName, args, ...at }) as Promise<T>);
  const [rec, paused, ids] = await Promise.all([
    readRecordOrAbsent(c, diamond, account, block.number),
    read<boolean>(ADMIN, 'paused'),
    read<readonly bigint[]>(PAYOUT, 'getPendingPayoutIds', [account]),
  ]);
  const record = rec === 'absent' || rec === null ? null : rec;
  const vault = record?.vault ?? null;
  // The vault's own reading of what is pending: its current list (a voided
  // request is not in it) and each entry's two dates, both 0 once it lapsed.
  let pending: PendingDestination[] | null = record === null ? null : [];
  if (vault !== null) {
    const p = await answerOrNull(c.readContract({ address: vault, abi: VAULT_READS, functionName: 'pendingAdditions', ...at }) as Promise<readonly [readonly Hex[], readonly Hex[]]>);
    if (p === null) pending = null;
    else {
      const entries = await Promise.all(
        p[0].map((d) => answerOrNull(c.readContract({ address: vault, abi: VAULT_READS, functionName: 'allowEntry', args: [d], ...at }) as Promise<{ readyAt: bigint | number; lapsesAt: bigint | number; active: boolean }>)),
      );
      pending = entries.some((x) => x === null)
        ? null
        : p[0].flatMap((d, i) => (entries[i]!.active ? [] : [{ destination: d, maturesAt: Number(entries[i]!.readyAt), lapsesAt: Number(entries[i]!.lapsesAt) }]));
    }
  }
  let queuedTo: Record<string, number> | null = null;
  if (ids !== null) {
    const rows = await Promise.all(ids.map((id) => readQueueRow(c, diamond, id, block.number)));
    if (rows.every((r) => r.payout !== null)) {
      queuedTo = {};
      for (const r of rows) {
        if (r.payout!.state !== ROW_QUEUED) continue;
        const k = r.payout!.recipient.toLowerCase();
        queuedTo[k] = (queuedTo[k] ?? 0) + 1;
      }
    }
  }
  const m = record?.record ?? null;
  return {
    account,
    vault,
    mode:
      rec === 'absent'
        ? 'absent'
        : m === null
          ? null
          : {
              enabled: m.enabled,
              locked: m.locked,
              retired: m.retired,
              delaySeconds: m.delaySeconds,
              cooldownUntil: Number(m.cooldownUntil),
              controller: m.controller,
            },
    destinations: record === null ? null : record.allowlist,
    pending,
    signers: record === null ? null : record.signers,
    paused,
    queuedTo,
    chainNow: Number(block.timestamp),
    readAt: Date.now(),
  };
}

/** The account's vault record, 'absent' on a Diamond without the feature,
 *  null when unread. */
async function readRecordOrAbsent(c: PublicClient, diamond: Hex, account: Hex, blockNumber: bigint) {
  try {
    return await readProtectedRecord(c, diamond, account, blockNumber);
  } catch (e) {
    // A failed source is thrown, so the own rail tries the next one.
    if (!isContractAnswer(e)) throw e;
    return refusalFromError(e).code === 'FunctionDoesNotExist' ? ('absent' as const) : null;
  }
}

/** The chain's clock now: the block time at the read plus what has passed. */
export function destinationClock(f: Pick<DestinationFacts, 'chainNow' | 'readAt'>, nowMs: number): number | null {
  return f.chainNow === null ? null : f.chainNow + Math.max(0, Math.floor((nowMs - f.readAt) / 1000));
}

const same = (a: Hex, b: Hex) => a.toLowerCase() === b.toLowerCase();

/** Where a waiting change stands at `now`: still waiting, ready to be put in
 *  force, or lapsed. */
export type PendingState = 'waiting' | 'ready' | 'expired';

/** The one reading of a waiting change's two dates, both of them the vault's
 *  own (0 = it has lapsed). The last moment still counts as ready. */
export function pendingState(p: { maturesAt: number; lapsesAt: number }, now: number): PendingState {
  if (p.lapsesAt === 0 || now > p.lapsesAt) return 'expired';
  return now < p.maturesAt ? 'waiting' : 'ready';
}

/** The requests that have not lapsed: only these hold a waiting place. An
 *  unknown clock counts every one the vault still dates. */
export function aliveRequests<T extends { maturesAt: number; lapsesAt: number }>(pending: readonly T[], now: number | null): T[] {
  return pending.filter((p) => (now === null ? p.lapsesAt !== 0 : pendingState(p, now) !== 'expired'));
}

export interface DestinationReview {
  identity: string;
  action: DestinationAction;
  destination: Hex;
  facts: DestinationFacts;
  /** The destination's own screen (`add` only): a flagged address is refused. */
  screen: FrozenState;
  dryRun: Refusal | null | 'unread';
  readAt: number;
}

/** The vault call that runs `action`: `protect` with the encoded
 *  `VaultProtection` write, authorized directly by the sending wallet. Null when the vault is unknown. */
export function destinationCall(action: DestinationAction, account: Hex, destination: Hex, vault: Hex | null) {
  if (vault === null) return null;
  const fn = DESTINATION_FUNCTION[action];
  const data = protectionCall(fn, [...(action === 'apply' ? [VAULT_CHANGE.destinationAdd] : []), destination, directAuth(account)]);
  return { address: vault, abi: VAULT, functionName: 'protect', args: [data] as const };
}

export async function readDestinationReview(
  own: OwnStateClient,
  diamond: Hex,
  action: DestinationAction,
  destination: Hex,
  identity: string,
  copy: Copy,
): Promise<DestinationReview> {
  const account = own.account;
  const [facts, screen] = await own
    .read(async (c: PublicClient) => {
      const f = await readDestinationFacts(c, diamond, account);
      const s = action === 'add' ? frozenState(await readSanctionsPosture(c, diamond, destination)) : null;
      return [f, s] as const;
    })
    .then((x) => x.value);
  const base: DestinationReview = { identity, action, destination, facts, screen, dryRun: null, readAt: Date.now() };
  if (destinationBlockers(base, copy).length > 0) return base;
  const call = destinationCall(action, account, destination, facts.vault);
  if (call === null) return { ...base, dryRun: 'unread', readAt: Date.now() };
  const dry = await askThrough(own, (c) => c.simulateContract({ ...call, account }));
  return { ...base, dryRun: dry.kind === 'answered' ? null : dry.kind === 'reverted' ? refusalFromError(dry.error) : 'unread', readAt: Date.now() };
}

/** What stops the action, in words (empty when nothing does), most
 *  fundamental first. The viewer is the account itself: this page manages
 *  the connected wallet's own account. */
export function destinationBlockers(r: DestinationReview, copy: Copy): string[] {
  const { text, format } = copy;
  const f = r.facts;
  const m = f.mode;
  if (m === 'absent') return [text('safety.unavailable')];
  if (m !== null) {
    if (m.retired) return [text('safety.retired')];
    if (!m.enabled) return [text('dest.modeOff')];
  }
  const now = destinationClock(f, Date.now());
  const pend = f.pending?.find((p) => same(p.destination, r.destination)) ?? null;
  const listed = f.destinations === null ? null : f.destinations.some((d) => same(d, r.destination));
  const pauseCloses = r.action === 'add' || r.action === 'apply';
  if (pauseCloses && f.paused === true) return [text('dest.paused')];
  if (r.action === 'add') {
    if (same(r.destination, f.account)) return [text('dest.isSelf')];
    if (listed === true) return [text('dest.alreadyListed')];
    if (m !== null && m.locked) return [text('dest.locked')];
    if (m !== null && now !== null && now < m.cooldownUntil) return [format('safety.cooldown', { at: formatUtc(m.cooldownUntil) })];
    if (pend !== null && now !== null && pendingState(pend, now) !== 'expired')
      return [format('dest.alreadyWaiting', { at: formatUtc(pend.maturesAt) })];
    if (f.destinations !== null && f.destinations.length >= MAX_DESTINATIONS) return [format('dest.full', { max: String(MAX_DESTINATIONS) })];
    if (f.pending !== null && aliveRequests(f.pending, now).length >= MAX_DESTINATIONS) return [format('dest.pendingFull', { max: String(MAX_DESTINATIONS) })];
    if (r.screen === 'flagged') return [text('dest.flagged')];
  } else if (r.action === 'cancel') {
    if (f.pending !== null && pend === null) return [text('dest.notWaiting')];
    if (pend !== null && now !== null && pendingState(pend, now) === 'expired') return [text('dest.expired')];
  } else if (r.action === 'apply') {
    if (f.pending !== null && pend === null) return [text('dest.notWaiting')];
    if (m !== null && m.locked) return [text('dest.locked')];
    if (m !== null && now !== null && now < m.cooldownUntil) return [format('safety.cooldown', { at: formatUtc(m.cooldownUntil) })];
    if (pend !== null && now !== null) {
      const s = pendingState(pend, now);
      if (s === 'waiting') return [format('dest.notYet', { at: formatUtc(pend.maturesAt) })];
      if (s === 'expired') return [text('dest.expired')];
    }
    if (f.destinations !== null && f.destinations.length >= MAX_DESTINATIONS) return [format('dest.full', { max: String(MAX_DESTINATIONS) })];
  } else if (listed === false) return [text('dest.notListed')];
  if (r.dryRun !== null && r.dryRun !== 'unread') return [format('safety.dryRunRefused', { reason: r.dryRun.reason })];
  return [];
}

/** What a re-read found changed, in words, or null when nothing the review
 *  states moved. */
export function destinationChanged(a: DestinationReview, b: DestinationReview, copy: Pick<CopyAccess, 'text'>): string | null {
  const { text } = copy;
  const key = (r: DestinationReview) =>
    JSON.stringify([r.facts.mode, r.facts.destinations, r.facts.pending, r.facts.queuedTo?.[r.destination.toLowerCase()] ?? null, r.screen]);
  if (key(a) !== key(b)) return text('dest.changed');
  if (a.facts.paused !== b.facts.paused) return text('repay.changedVerdict');
  if ((a.dryRun === null) !== (b.dryRun === null) || (a.dryRun === 'unread') !== (b.dryRun === 'unread')) return text('repay.changedVerdict');
  return null;
}

type Args = Record<string, unknown>;

/** The action's outcome, from the vault's own logs (the allowlist is its
 *  record) and the Diamond's for any payout a removal cancelled. */
export function measureDestination(r: DestinationReview, logs: readonly Log[], diamond: Hex, copy: Copy): LegOutcome[] {
  const { text, format } = copy;
  const account = r.facts.account.toLowerCase();
  const vault = r.facts.vault?.toLowerCase() ?? null;
  const fromVault =
    vault === null
      ? []
      : (parseEventLogs({ abi: VAULT_PROTECT_EVENTS_ABI, logs: logs.filter((l) => l.address.toLowerCase() === vault), strict: false }) as unknown as { eventName: string; args: Args }[]);
  const fromDiamond = (parseEventLogs({ abi: PAYOUT, logs: logs.filter((l) => l.address.toLowerCase() === diamond.toLowerCase()), strict: false }) as unknown as {
    eventName: string;
    args: Args;
  }[]).filter((e) => String(e.args.account ?? '').toLowerCase() === account);
  const forDest = (name: string) => fromVault.filter((e) => e.eventName === name && String(e.args.destination ?? '').toLowerCase() === r.destination.toLowerCase());
  const address = r.destination;
  if (r.action === 'add') {
    const asked = forDest('AllowlistAddRequested')[0];
    if (!asked) return [missing(text('dest.titleAdd'), text('dest.notRecorded'))];
    return [{ status: 'done', label: format('dest.legAsked', { address, at: formatUtc(BigInt(asked.args.readyAt as bigint)) }) }];
  }
  if (r.action === 'cancel') {
    if (forDest('AllowlistAddCancelled').length === 0) return [missing(text('dest.titleCancel'), text('dest.notRecorded'))];
    return [{ status: 'done', label: format('dest.legCancelled', { address }) }];
  }
  if (r.action === 'apply') {
    if (forDest('AllowlistAdded').length === 0) return [missing(text('dest.titleApply'), text('dest.notRecorded'))];
    return [{ status: 'done', label: format('dest.legAdded', { address }) }];
  }
  if (forDest('AllowlistRemoved').length === 0) return [missing(text('dest.titleRemove'), text('dest.notRecorded'))];
  const legs: LegOutcome[] = [{ status: 'done', label: format('dest.legRemoved', { address }) }];
  const cancelled = fromDiamond.filter((e) => e.eventName === 'PayoutCancelled').length;
  if (cancelled > 0) legs.push({ status: 'done', label: format('safety.legCancelled', { count: String(cancelled) }) });
  return legs;
}

/** The delay in words, for copy that names it. */
export function delayWords(m: DestinationMode | 'absent' | null): string | null {
  return m === null || m === 'absent' ? null : formatSpan(m.delaySeconds);
}
