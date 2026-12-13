// apps/keeper/src/crossCheckReading.ts
//
// #4009 — the CROSS-CHECK READING pass: the keeper's backing for the price
// guard's two cross-check notes, `noteCrossCheckWait(asset)` and
// `noteCrossCheckDivergence(asset)`.
//
// The guard confirms an asset's primary price against a second source (the
// cross-check). A step that needs a counting reading from that source is
// refused while the source is silent. A close-out (a liquidation or a
// time-based default) may still go ahead on the primary alone, but only once
// the silence has been ANNOUNCED on chain and its wait has passed: from one
// wait after the announcement to two waits after it. Nothing announces a
// silence by itself, so without this pass a silent source holds every
// close-out on that asset until a counting reading arrives. A divergence
// (a counting reading that differs from the primary beyond the tolerance) is
// recorded the same way: the guard keeps its start, and its end, only when
// someone notes it.
//
// Both notes are permissionless and move no value. The guard decides whether
// each may be noted now: `crossCheckState(asset)` reports `waitNoteable`
// (a wait note would be recorded) and `diverging`, and the public
// `crossCheckDivergentSince(asset)` says whether a divergence is already on
// record. The pass sends only when a note would change the record:
//
//   - the wait, when `waitNoteable` (the guard refuses it otherwise, and
//     while a silence it already noted still stands);
//   - the divergence, when one is diverging with none on record (its start)
//     or one is on record with none diverging (its end). A held divergence
//     already on record is not noted again: the note would only re-emit the
//     same start.
//
// Each run (every minute: a wait noted a run late opens a run late), per
// chain with a Diamond:
//
//   1. The guard the Diamond prices through (`getPriceGuard`).
//   2. The assets to watch: the lending and collateral assets of the chain's
//      active loans whose two legs are both ERC-20, from the shared indexer
//      (the same nomination the price checkpoint pass uses). Only those loans
//      reach a close-out that reads the cross-check. The indexer only
//      nominates; the guard decides.
//   2b. Per nominated token, its rate binding (`config(RateBinding, token)`,
//      then `rateBindingOf`). A token priced by rate is cross-checked on the
//      binding's underlying asset, never on the token itself, so the
//      underlying is watched in its place; the watched list holds each asset
//      once. A binding that cannot be read is named, never guessed.
//   3. Per asset, at most ASSETS_PER_RUN in rotation: its cross-check state
//      and divergence record. An asset with no source (`feedId` 0) is
//      skipped. A read that fails is named, never guessed.
//   4. The sends above, at most MAX_SENDS_PER_RUN, each simulated first.
//   5. An operator alert (ops bot) for each wait noted, and while an asset
//      diverges (repeated at most every ALERT_REPEAT_SEC), cleared when the
//      divergence ends.
//
// The guard is not the Diamond and is not paused with it, so the notes work
// while the Diamond is paused.
//
// Gated by KEEPER_ENABLED + CROSS_CHECK_READING_ENABLED. Ships disarmed.

import { createPublicClient, http, type Abi, type Address, type Hex, type PublicClient } from 'viem';
import { OracleAdminFacetABI, PriceGuardABI } from '@vaipakam/contracts/abis';
import type { ChainConfig, Env } from './env';
import { getChainConfigs } from './env';
import { buildKeeperContext, passIsArmed, type KeeperContext } from './keeper';
import type { PassTick } from './passSchedule';
import { deadlineClient, PastRunDeadline } from './batchRead';
import { boundedCall } from './passReader';
import { classify, shortErr } from './callErrors';
import { readCutoffMs } from './runWindow';
import { StepSender } from './stepSender';
import { clearOpsAlert } from './db';
import { sendOpsAlert } from './opsAlert';
import { trackedPairAssets } from './priceCheckpoint';

export const ABI = [...(PriceGuardABI as Abi), ...(OracleAdminFacetABI as Abi)] as Abi;

/** Every minute: a silence's wait opens at most a run after it may. */
export const PASS_CADENCE_SEC = 60;
/** Assets read per chain per run; the rest wait for the next run. */
export const ASSETS_PER_RUN = 40;
export const MAX_SENDS_PER_RUN = 4;
export const RECEIPT_TIMEOUT_MS = 30_000;
/** How often a lasting divergence is alerted again. */
export const ALERT_REPEAT_SEC = 6 * 60 * 60;

const ZERO = /^0x0{40}$/i;
const ZERO_ID = /^0x0{64}$/i;

/**
 * `PriceGuardState.Kind.RateBinding`: subject = the token, value = the hash
 * of the rate binding that prices it (0: none). Pinned against the enum's
 * order by the test.
 */
export const RATE_BINDING_KIND = 20;

/** A token as the guard's config subject: `bytes32(uint256(uint160(token)))`. */
export function tokenSubject(token: Address): Hex {
  return `0x${token.slice(2).toLowerCase().padStart(64, '0')}` as Hex;
}

/**
 * One asset the guard actually cross-checks, with the nominated tokens it
 * stands for. A token priced by a rate binding is cross-checked on the
 * binding's underlying asset (the guard's rate read checks the underlying,
 * never the wrapper), so the wrapper is watched through it.
 */
export interface WatchedAsset {
  asset: Address;
  /** Nominated rate-priced tokens this asset was reached through. */
  via: Address[];
}

/**
 * Merges resolved (nominated, checked) pairs into the checked assets, first
 * appearance first, each once. Pure.
 */
export function dedupeWatched(pairs: { nominated: Address; checked: Address }[]): WatchedAsset[] {
  const out: WatchedAsset[] = [];
  const at = new Map<string, WatchedAsset>();
  for (const { nominated, checked } of pairs) {
    const k = checked.toLowerCase();
    let w = at.get(k);
    if (!w) {
      w = { asset: checked, via: [] };
      at.set(k, w);
      out.push(w);
    }
    if (nominated.toLowerCase() !== k && !w.via.some((v) => v.toLowerCase() === nominated.toLowerCase())) {
      w.via.push(nominated);
    }
  }
  return out;
}

/** The part of `CrossCheckState` the pass reads. */
export interface CrossCheckView {
  feedId: Hex;
  needed: boolean;
  readingCounts: boolean;
  diverging: boolean;
  muted: boolean;
  primary: bigint;
  reading: bigint;
  deviationBps: bigint;
  waitNotedAt: bigint;
  waitOpensAt: bigint;
  waitClosesAt: bigint;
  waitNoteable: boolean;
}

/** The view from a decoded `crossCheckState` tuple. Pure. */
export function toCrossCheckView(raw: Record<string, unknown>): CrossCheckView {
  const big = (k: string): bigint => BigInt((raw[k] as bigint | number | undefined) ?? 0);
  return {
    feedId: raw.feedId as Hex,
    needed: Boolean(raw.needed),
    readingCounts: Boolean(raw.readingCounts),
    diverging: Boolean(raw.diverging),
    muted: Boolean(raw.muted),
    primary: big('primary'),
    reading: big('reading'),
    deviationBps: big('deviationBps'),
    waitNotedAt: big('waitNotedAt'),
    waitOpensAt: big('waitOpensAt'),
    waitClosesAt: big('waitClosesAt'),
    waitNoteable: Boolean(raw.waitNoteable),
  };
}

/** What the pass would note for one asset now. Pure. */
export function notesDue(v: CrossCheckView, divergentSince: bigint): { wait: boolean; divergence: 'start' | 'end' | null } {
  if (ZERO_ID.test(v.feedId)) return { wait: false, divergence: null };
  const divergence = v.diverging && divergentSince === 0n ? 'start' : !v.diverging && divergentSince !== 0n ? 'end' : null;
  return { wait: v.waitNoteable, divergence };
}

/** One asset's outcome in a run. */
export interface AssetOutcome {
  asset: Address;
  /** Nominated rate-priced tokens whose cross-check is this asset's. */
  via: Address[];
  view: CrossCheckView | null;
  divergentSince: bigint;
  /** The wait note landed this run. */
  waitNoted: boolean;
  /** The divergence note that landed this run, if any. */
  divergenceNoted: 'start' | 'end' | null;
}

/** One chain's run, as its log line states it. */
export interface CrossCheckReport {
  chainId: number;
  skipped?: string;
  guard: Address | null;
  watched: number;
  outcomes: AssetOutcome[];
  refused: Map<string, string>;
  unread: Map<string, string>;
  stopped: string | null;
}

export interface CrossCheckDeps {
  client: PublicClient;
  context: () => KeeperContext | null;
  sendDeadline: number;
  /** The nominated assets (indexer). */
  assets: () => Promise<Address[]>;
  /** Where this run's rotation starts in the nominated list. */
  startAt?: number;
}

export async function runCrossCheckReading(env: Env, tick: PassTick): Promise<void> {
  if (!passIsArmed(env, 'crossCheckReading', 'CROSS_CHECK_READING_ENABLED')) return;
  const sendDeadline = tick.deadlineMs;
  const chains = getChainConfigs(env).filter((c) => c.diamond);
  const startAt = Math.floor(Date.now() / 1000 / PASS_CADENCE_SEC);
  await Promise.all(
    chains.map(async (chain: ChainConfig) => {
      try {
        const plain = createPublicClient({ transport: http(chain.rpc) }) as PublicClient;
        const client = deadlineClient(plain, sendDeadline);
        const report = await noteOnce(chain.id, chain.diamond as Address, {
          client,
          context: () => buildKeeperContext(env, chain, client, { notAfterMs: sendDeadline }),
          sendDeadline,
          assets: () => trackedPairAssets(env, chain.id),
          startAt,
        });
        console.log(describeReport(report));
        await alertFor(env, report);
      } catch (err) {
        console.error(`[keeper] crossCheckReading chain=${chain.id} failed: ${shortErr(err)}`);
      }
    }),
  );
}

/** The operator alerts a run calls for, per asset. Pure. */
export function alertTexts(r: CrossCheckReport): { key: string; text: string; clear?: string; repeatSec: number }[] {
  const out: { key: string; text: string; clear?: string; repeatSec: number }[] = [];
  for (const o of r.outcomes) {
    const v = o.view;
    if (v === null) continue;
    const via =
      o.via.length > 0 ? ` (it also prices ${o.via.join(', ')}, by rate, so this applies to ${o.via.length === 1 ? 'that token' : 'those tokens'} too)` : '';
    const key = `crossCheckDiverging:${r.chainId}:${o.asset.toLowerCase()}`;
    if (o.waitNoted) {
      out.push({
        key: `crossCheckWait:${r.chainId}:${o.asset.toLowerCase()}`,
        text:
          `Chain ${r.chainId}: the cross-check source holds no counting reading for ${o.asset} (feed ${v.feedId})${via} while a step needs one; ` +
          'the silence is now announced on the price guard, so a close-out may use the primary price alone once its wait has passed, until twice the wait. ' +
          'New borrowing and withdrawals on this asset stay refused until a counting reading arrives.',
        repeatSec: 0,
      });
    }
    if (v.diverging) {
      const since = o.divergentSince !== 0n ? ` since ${new Date(Number(o.divergentSince) * 1000).toISOString()}` : '';
      out.push({
        key,
        text:
          `Chain ${r.chainId}: the cross-check reading for ${o.asset}${via} differs from the primary by ${v.deviationBps} bps${since} ` +
          `(primary ${v.primary}, reading ${v.reading}${v.muted ? ', cross-check muted' : ''}). Steps on this answer are refused while it lasts.`,
        repeatSec: ALERT_REPEAT_SEC,
      });
    } else if (o.divergenceNoted === 'end') {
      out.push({
        key: `crossCheckAgrees:${r.chainId}:${o.asset.toLowerCase()}`,
        text: `Chain ${r.chainId}: the cross-check reading for ${o.asset}${via} agrees with the primary again; the divergence is recorded as ended.`,
        clear: key,
        repeatSec: 0,
      });
    }
  }
  return out;
}

async function alertFor(env: Env, r: CrossCheckReport): Promise<void> {
  for (const a of alertTexts(r)) {
    if (a.clear) await clearOpsAlert(env.KEEPER_DB, a.clear).catch(() => undefined);
    await sendOpsAlert(env, a.key, a.text, a.repeatSec, undefined, r.chainId);
  }
}

/** The run's one line for a chain. */
export function describeReport(r: CrossCheckReport): string {
  const head = `[keeper] crossCheckReading chain=${r.chainId}`;
  const unread = r.unread.size > 0 ? ` unread=${[...r.unread].map(([k, v]) => `${k}(${v})`).join(',')}` : '';
  if (r.skipped) return `${head}: not worked this run: ${r.skipped}${unread}`;
  const read = r.outcomes.filter((o) => o.view !== null);
  const diverging = read.filter((o) => o.view?.diverging).map((o) => o.asset);
  const silent = read.filter((o) => o.view?.needed && !o.view.readingCounts).map((o) => o.asset);
  const noted = r.outcomes.flatMap((o) => [
    ...(o.waitNoted ? [`wait(${o.asset})`] : []),
    ...(o.divergenceNoted ? [`divergence-${o.divergenceNoted}(${o.asset})`] : []),
  ]);
  return [
    head,
    `guard=${r.guard}`,
    `watched=${r.watched}`,
    `read=${read.length}`,
    ...(r.outcomes.some((o) => o.via.length > 0)
      ? [`via=${r.outcomes.filter((o) => o.via.length > 0).map((o) => `${o.asset}<-${o.via.join('+')}`).join(',')}`]
      : []),
    `silent=${silent.length > 0 ? silent.join(',') : 'none'}`,
    `diverging=${diverging.length > 0 ? diverging.join(',') : 'none'}`,
    `noted=${noted.length > 0 ? noted.join(',') : 'none'}`,
    ...(r.refused.size > 0 ? [`refused=${[...r.refused].map(([k, v]) => `${k}(${v})`).join(',')}`] : []),
    ...(unread ? [unread.trim()] : []),
    ...(r.stopped ? [`stopped=${r.stopped}`] : []),
  ].join(' ');
}

/** One chain's run. Exported for tests. */
export async function noteOnce(chainId: number, diamond: Address, deps: CrossCheckDeps): Promise<CrossCheckReport> {
  const sender = new StepSender(
    {
      pass: 'crossCheckReading',
      abi: ABI,
      maxSends: MAX_SENDS_PER_RUN,
      receiptTimeoutMs: RECEIPT_TIMEOUT_MS,
      races: new Set<string>(['CrossCheckWaitNotAllowed']),
      pausedRefusal: 'EnforcedPause',
      describe: () => 'the cross-check record',
      spends: 'the gas',
    },
    { chainId, context: deps.context, sendDeadline: deps.sendDeadline },
  );
  const report: CrossCheckReport = {
    chainId,
    guard: null,
    watched: 0,
    outcomes: [],
    refused: sender.refused,
    unread: sender.unread,
    stopped: null,
  };
  const cutoff = readCutoffMs(deps.sendDeadline);
  const late = 'the run deadline passed during its reads';

  let served: number;
  try {
    served = await boundedCall(cutoff, 'the chain id', () => deps.client.getChainId());
  } catch (err) {
    return { ...report, skipped: err instanceof PastRunDeadline ? late : `the RPC's chain id could not be read (${shortErr(err)})` };
  }
  if (served !== chainId) return { ...report, skipped: `the RPC configured for chain ${chainId} serves chain ${served}` };

  let guard: Address;
  try {
    guard = (await boundedCall(cutoff, 'the price guard', () =>
      deps.client.readContract({ address: diamond, abi: ABI, functionName: 'getPriceGuard' }),
    )) as Address;
  } catch (err) {
    if (err instanceof PastRunDeadline) return { ...report, skipped: late };
    return { ...report, skipped: `the price guard could not be read (${shortErr(err)})` };
  }
  if (ZERO.test(guard)) return { ...report, skipped: 'the Diamond names no price guard' };
  report.guard = guard;

  let nominated: Address[];
  try {
    nominated = await deps.assets();
  } catch (err) {
    return { ...report, skipped: `the watched assets could not be read from the indexer (${shortErr(err)})` };
  }
  report.watched = nominated.length;
  const start = nominated.length > 0 ? (deps.startAt ?? 0) % nominated.length : 0;
  const take = Math.min(ASSETS_PER_RUN, nominated.length);
  const batch = Array.from({ length: take }, (_, i) => nominated[(start + i) % nominated.length]);

  // A rate-priced token is cross-checked on its binding's underlying, so the
  // watched asset is the underlying. A binding that cannot be read is
  // reported, never guessed at: watching the wrapper instead would read a
  // cross-check the guard never applies to its price.
  const pairs: { nominated: Address; checked: Address }[] = [];
  let pastDeadline = false;
  for (const token of batch) {
    try {
      const hash = (await boundedCall(cutoff, 'the rate binding', () =>
        deps.client.readContract({
          address: guard,
          abi: ABI,
          functionName: 'config',
          args: [RATE_BINDING_KIND, tokenSubject(token)],
        }),
      )) as Hex;
      if (ZERO_ID.test(hash)) {
        pairs.push({ nominated: token, checked: token });
        continue;
      }
      const binding = (await boundedCall(cutoff, 'the rate binding', () =>
        deps.client.readContract({ address: guard, abi: ABI, functionName: 'rateBindingOf', args: [hash] }),
      )) as { underlying: Address };
      if (!binding || typeof binding.underlying !== 'string' || ZERO.test(binding.underlying)) {
        sender.noteUnread(`bind:${token}`, `the rate binding ${hash} names no underlying asset`);
        continue;
      }
      pairs.push({ nominated: token, checked: binding.underlying });
    } catch (err) {
      if (err instanceof PastRunDeadline) {
        sender.noteUnread(`bind:${token}`, late);
        pastDeadline = true;
        break;
      }
      const c = classify(err);
      sender.noteUnread(
        `bind:${token}`,
        'refused' in c ? `the guard refuses the rate binding reads (${c.refused})` : `the rate binding could not be read (${c.unread})`,
      );
    }
  }
  const watched = pastDeadline ? [] : dedupeWatched(pairs);

  for (const { asset, via } of watched) {
    const key = `read:${asset}`;
    let view: CrossCheckView;
    let since: bigint;
    try {
      const raw = (await boundedCall(cutoff, 'the cross-check state', () =>
        deps.client.readContract({ address: guard, abi: ABI, functionName: 'crossCheckState', args: [asset] }),
      )) as Record<string, unknown>;
      view = toCrossCheckView(raw);
      since = BigInt(
        (await boundedCall(cutoff, 'the divergence record', () =>
          deps.client.readContract({ address: guard, abi: ABI, functionName: 'crossCheckDivergentSince', args: [asset] }),
        )) as bigint,
      );
    } catch (err) {
      if (err instanceof PastRunDeadline) {
        sender.noteUnread(key, late);
        break;
      }
      const c = classify(err);
      sender.noteUnread(
        key,
        'refused' in c ? `the guard refuses the cross-check reads (${c.refused})` : `the cross-check state could not be read (${c.unread})`,
      );
      continue;
    }
    const outcome: AssetOutcome = { asset, via, view, divergentSince: since, waitNoted: false, divergenceNoted: null };
    report.outcomes.push(outcome);
    const due = notesDue(view, since);
    if (due.wait) {
      const res = await sender.call('wait', asset, 'noteCrossCheckWait', [asset], 0n, undefined, guard);
      outcome.waitNoted = res === 'landed';
    }
    if (due.divergence) {
      const res = await sender.call('divergence', asset, 'noteCrossCheckDivergence', [asset], 0n, undefined, guard);
      if (res === 'landed') {
        outcome.divergenceNoted = due.divergence;
        if (due.divergence === 'start') {
          const block = sender.receipt?.blockNumber;
          const b = block !== undefined ? await deps.client.getBlock({ blockNumber: block }).catch(() => null) : null;
          outcome.divergentSince = b ? BigInt(b.timestamp) : 0n;
        } else {
          outcome.divergentSince = 0n;
        }
      }
    }
  }
  report.stopped = sender.stopped ? sender.stopReason : null;
  return report;
}
