// apps/keeper/src/positionLockUpkeep.ts
//
// #5066 — the POSITION LOCK step, step 10 of `protocolUpkeep`: the keeper's
// calls of `PositionNFT.executeUnlock(holder)` and
// `PositionNFT.executeLockDelay(holder)`.
//
// A holder may lock its position tokens, with a waiting time of its own
// choosing before an unlock takes effect. It asks for the unlock, or for a
// shorter waiting time, and once the wait is over anyone may apply it. The
// contract decides whether the wait is over, and what is applied is exactly
// what the holder asked for; the keeper chooses nothing. Until the unlock is
// applied the holder's tokens cannot move, so a holder who does not come back
// for the second transaction waits for one. No value moves.
//
// Per chain, per run:
//
//   1. WHO IS WAITING — the contract's own two lists (`pendingUnlocks`,
//      `pendingDelayChanges`), a page of each, with each request's time. When
//      a list is longer than a page, the page moves on each run and wraps.
//   2. WHO IS DUE — the requests whose time has come by the chain's own clock,
//      the longest waiting first. A holder whose account has protected mode
//      (the Diamond's `isProtectionOn`) is left out and counted: loosening a
//      protected account's settings is for its owner to finish. A holder whose
//      protection could not be read is left for the next run.
//   3. APPLY — each due request, simulated first and sent, within each list's
//      own share of the pass's sends. A shorter wait and an unlock keep
//      separate shares, so a long list of one never holds up the other. A
//      request another caller applied, or the holder withdrew, first is a race.
//      What was applied is read from the contract's own event.
//
// Gated by KEEPER_ENABLED + PROTOCOL_UPKEEP_ENABLED + POSITION_UNLOCK_ENABLED.
// Ships disarmed.

import { decodeEventLog, type Abi, type Address, type Hex, type PublicClient } from 'viem';
import { PositionNFTABI, ProtectedAccountFacetABI } from '@vaipakam/contracts/abis';
import { boundedCall } from './passReader';
import { settledChunkedRead } from './batchRead';
import { shortErr } from './callErrors';
import { priorStageCutoffMs, readCutoffMs } from './runWindow';
import type { StepSender } from './stepSender';

const FUNCTIONS = new Set([
  'pendingUnlockCount',
  'pendingUnlocks',
  'pendingDelayChangeCount',
  'pendingDelayChanges',
  'executeUnlock',
  'executeLockDelay',
]);
const EVENTS = new Set(['HolderUnlocked', 'LockDelaySet']);

/** The part of the PositionNFT this step reads, calls and decodes. Only that
 *  part, since the pass's one ABI also carries the Diamond's functions. */
export const POSITION_LOCK_ABI = (PositionNFTABI as Abi).filter(
  (x) => x.type === 'error' || (x.type === 'function' && FUNCTIONS.has(x.name)) || (x.type === 'event' && EVENTS.has(x.name)),
) as Abi;

/** The Diamond's one answer on whether an account is protected. */
const PROTECTION_ABI = (ProtectedAccountFacetABI as Abi).filter((x) => x.type === 'function' && x.name === 'isProtectionOn') as Abi;

/** Refusals that mean the request was applied or withdrawn first. */
export const POSITION_LOCK_RACES = ['NoUnlockPending', 'NoDelayChange'] as const;

/** Holders one page of a list carries. */
export const POSITION_LOCK_PAGE = 200;

/** Protection reads batched into one call. */
const PROTECTION_CHUNK = 100;

/** The two lists, and how each is read and applied. */
const LISTS = [
  { step: 'position-unlock', count: 'pendingUnlockCount', page: 'pendingUnlocks', timeAt: 1, apply: 'executeUnlock', event: 'HolderUnlocked', what: 'the pending unlocks' },
  { step: 'position-delay', count: 'pendingDelayChangeCount', page: 'pendingDelayChanges', timeAt: 2, apply: 'executeLockDelay', event: 'LockDelaySet', what: 'the pending shorter waits' },
] as const;

export interface PositionLockDeps {
  /** The Diamond, which says whether a holder's account is protected. */
  diamond: Address;
  /** Plain client; every read here carries its own cutoff. */
  readClient: PublicClient;
  sendDeadline: number;
  /** Which run this is: where a list longer than a page is read from. */
  visit: number;
}

/** What the step did with one list. */
export interface LockListReport {
  /** Requests the contract holds, or null when the list was not read. */
  pending: number | null;
  /** Requests on the page read, and those whose time has come that this step may apply. */
  read: number;
  due: number;
  /** Requests whose time has come, left to the owner of a protected account. */
  ownerOnly: number;
  /** Holders whose request was applied, confirmed by the contract's event. */
  applied: string[];
  /** Landed, and the receipt showed no such event. */
  landedUnread: string[];
}

export interface PositionLockReport {
  /** Why it did nothing this run, when it did nothing. */
  off: string | null;
  unlocks: LockListReport;
  delays: LockListReport;
}

const emptyList = (): LockListReport => ({ pending: null, read: 0, due: 0, ownerOnly: 0, applied: [], landedUnread: [] });

export function emptyPositionLockReport(): PositionLockReport {
  return { off: null, unlocks: emptyList(), delays: emptyList() };
}

/** The step's figures for the run's line. */
export function describePositionLock(r: PositionLockReport | null): string[] {
  if (r === null) return ['position-unlock=off (POSITION_UNLOCK_ENABLED not armed)'];
  if (r.off !== null) return [`position-unlock=not worked (${r.off})`];
  const one = (name: string, l: LockListReport) => [
    l.pending === null ? `${name}=unread` : `${name}=${l.pending} waiting${l.read < l.pending ? ` (${l.read} read)` : ''}, ${l.due} due, applied ${l.applied.join(',') || 'none'}`,
    ...(l.ownerOnly > 0 ? [`${name}-left-to-owner=${l.ownerOnly} (protected accounts)`] : []),
    ...(l.landedUnread.length > 0 ? [`${name}-event-unread=${l.landedUnread.join(',')}`] : []),
  ];
  return [...one('position-unlock', r.unlocks), ...one('position-delay', r.delays)];
}

/** Where a run's page of a list of `count` starts. Pure. */
export function pageOffset(count: number, visit: number): number {
  if (count <= POSITION_LOCK_PAGE) return 0;
  const pages = Math.ceil(count / POSITION_LOCK_PAGE);
  return (((visit % pages) + pages) % pages) * POSITION_LOCK_PAGE;
}

/** Whether `logs` carry `event` for `holder` from the position NFT. Pure. */
export function appliedEvent(nft: Address, event: string, holder: string, logs: readonly { address: Address; data: Hex; topics: readonly Hex[] }[]): boolean {
  return logs.some((log) => {
    if (log.address.toLowerCase() !== nft.toLowerCase()) return false;
    try {
      const ev = decodeEventLog({ abi: POSITION_LOCK_ABI, data: log.data, topics: log.topics as [Hex, ...Hex[]] });
      return ev.eventName === event && String((ev.args as unknown as Record<string, unknown>).holder).toLowerCase() === holder;
    } catch {
      return false;
    }
  });
}

/** One chain's step. */
export async function applyPositionLocks(nft: Address, sender: StepSender, deps: PositionLockDeps): Promise<PositionLockReport> {
  const out = emptyPositionLockReport();
  const protectionCutoff = readCutoffMs(deps.sendDeadline);
  const pageCutoff = priorStageCutoffMs(protectionCutoff);
  const countCutoff = priorStageCutoffMs(pageCutoff);
  const read = (functionName: string, args: readonly unknown[] = []) => deps.readClient.readContract({ address: nft, abi: POSITION_LOCK_ABI, functionName, args });

  let now: bigint;
  try {
    now = (await boundedCall(countCutoff, "the chain's clock", () => deps.readClient.getBlock())).timestamp;
  } catch (err) {
    sender.noteUnread('position-unlock', `the chain's clock (${shortErr(err)})`);
    out.off = "the chain's clock was not read";
    return out;
  }

  // Both lists are read before anything is sent; each fails on its own.
  const due = await Promise.all(
    LISTS.map(async (list, i) => {
      const report = i === 0 ? out.unlocks : out.delays;
      try {
        const count = Number((await boundedCall(countCutoff, list.what, () => read(list.count))) as bigint);
        const page = count === 0 ? null : ((await boundedCall(pageCutoff, list.what, () => read(list.page, [BigInt(pageOffset(count, deps.visit)), BigInt(POSITION_LOCK_PAGE)]))) as readonly (readonly unknown[])[]);
        const holders = (page?.[0] ?? []) as readonly string[];
        const times = (page?.[list.timeAt] ?? []) as readonly bigint[];
        const matured = holders
          .map((h, k) => ({ holder: h.toLowerCase(), at: BigInt(times[k]!) }))
          .filter((x) => x.at !== 0n && x.at <= now)
          .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
        report.pending = count;
        report.read = holders.length;
        const protection = await settledChunkedRead(
          deps.readClient,
          matured,
          PROTECTION_CHUNK,
          (x) => ({ address: deps.diamond, abi: PROTECTION_ABI, functionName: 'isProtectionOn', args: [x.holder] }),
          `${list.step} isProtectionOn`,
          protectionCutoff,
          deps.visit,
        );
        // Only a plain "not protected" lets a request through.
        const says = (x: (typeof matured)[number]) => {
          const r = protection.get(x);
          return r?.status === 'success' ? r.result : null;
        };
        const ready = matured.filter((x) => says(x) === false);
        report.ownerOnly = matured.filter((x) => says(x) === true).length;
        const unread = matured.length - ready.length - report.ownerOnly;
        if (unread > 0) sender.noteUnread(list.step, `whether ${unread} holder(s) of ${list.what} are protected`);
        report.due = ready.length;
        return ready;
      } catch (err) {
        sender.noteUnread(list.step, `${list.what} (${shortErr(err)})`);
        return [];
      }
    }),
  );

  for (const [i, list] of LISTS.entries()) {
    const report = i === 0 ? out.unlocks : out.delays;
    for (const { holder } of due[i]!) {
      if (sender.stopped || sender.budgetReached.has(list.step)) break;
      // eslint-disable-next-line no-await-in-loop
      const res = await sender.call(list.step, holder, list.apply, [holder], 0n, undefined, nft);
      if (res !== 'landed') continue;
      if (appliedEvent(nft, list.event, holder, (sender.receipt?.logs ?? []) as never)) report.applied.push(holder);
      else report.landedUnread.push(holder);
    }
  }
  return out;
}
