// apps/keeper/src/pledgeRecordUpkeep.ts
//
// #4399 — the PLEDGE RECORD step, step 8 of `protocolUpkeep`: the keeper's
// backing for an asset's pledged total (PRC-635 to PRC-638).
//
// The Diamond keeps, per collateral asset, the total pledged under live
// collateral liens, and the exposure limit reads it. A release that takes more
// than the total holds is never refused: the total stops at zero and the asset
// is marked SHORT, and from then new loans that add to it are stopped until
// the record is corrected (`PledgeRecordShort`). The correction is a count of
// the live liens anyone may make, in steps (`countPledged(asset, maxLoans)`),
// or governance's own step. This step does two things, each behind its own
// flag:
//
//   1. ALERT (PLEDGE_SHORT_ALERT_ENABLED) — an ops alert for every asset whose
//      total is short, naming it and since when, re-sent every
//      {@link SHORT_ALERT_INTERVAL_SEC} while it stays short and cleared once
//      it is not. Read-only.
//   2. COUNT (PLEDGE_COUNT_ENABLED) — carry on a count already running on an
//      asset (anyone may have started it), and start one on a short asset,
//      {@link COUNT_LOANS_PER_SEND} loan ids a call, while its simulation
//      still runs. A finished count sets the total to the live liens and ends
//      the stop; the next run reads the asset again.
//
// Which assets: every ERC-20 collateral asset the shared indexer has seen on
// a loan on this chain, whatever the loan's status, since an asset can be
// short with no loan open. Each asset's record (`getPledgeRecord`) is read at
// one block. The indexer only nominates: an asset it misses is not alerted or
// counted this run, and a count anyone may run corrects it either way.
//
// The count moves no value; its only effect is to set the total to what the
// live liens hold. Gated by KEEPER_ENABLED + PROTOCOL_UPKEEP_ENABLED and the
// flag of each half. Ships disarmed.

import { type Abi, type Address, type PublicClient } from 'viem';
import { CollateralConcentrationFacetABI } from '@vaipakam/contracts/abis';
import { settledChunkedRead } from './batchRead';
import { boundedCall } from './passReader';
import { shortErr } from './callErrors';
import { priorStageCutoffMs, readCutoffMs } from './runWindow';
import type { StepSender } from './stepSender';

export const PLEDGE_ABI = CollateralConcentrationFacetABI as Abi;

/** Loan ids one `countPledged` call reads. Each costs about three cold storage
 *  reads, so this bounds a call near 7M gas. */
export const COUNT_LOANS_PER_SEND = 1000;
/** A short asset's alert is re-sent this often while it stays short. */
export const SHORT_ALERT_INTERVAL_SEC = 6 * 60 * 60;
const READ_CHUNK = 100;
const ADDRESS = /^0x[0-9a-f]{40}$/;

/** An asset's record as `getPledgeRecord` returns it. */
export interface PledgeState {
  pledged: bigint;
  short: boolean;
  counting: boolean;
  cursor: bigint;
  shortSince: bigint;
  running: bigint;
}

/** What the step reads, signs and alerts with. */
export interface PledgeRecordDeps {
  readClient: PublicClient;
  sendDeadline: number;
  visit: number;
  /** The chain's ERC-20 collateral assets the indexer has seen on a loan. */
  assets: () => Promise<readonly string[]>;
  /** Half 1: post (or keep) the alert for a short asset. Off when absent. */
  alert?: (asset: Address, state: PledgeState) => Promise<void>;
  /** Half 1: clear the alert for an asset no longer short. */
  clear?: (asset: Address) => Promise<void>;
  /** Half 2: the count sends. Off when false. */
  count: boolean;
}

/** What the step did on one chain. */
export interface PledgeRecordReport {
  off: string | null;
  /** Assets read. */
  assets: number;
  /** Short assets: `0x…: since <unix>`. */
  short: string[];
  /** Assets with a count running when read (`0x…@<cursor>`). */
  counting: string[];
  /** Count calls that landed: `0x…: finished` or `0x…: at <cursor>`. */
  counted: string[];
  /** Assets whose record did not come back. */
  unread: number;
}

export function emptyPledgeRecordReport(): PledgeRecordReport {
  return { off: null, assets: 0, short: [], counting: [], counted: [], unread: 0 };
}

/** The step's figures for the run's line. */
export function describePledgeRecord(r: PledgeRecordReport | null): string[] {
  if (r === null) return ['pledge-record=off (PLEDGE_SHORT_ALERT_ENABLED and PLEDGE_COUNT_ENABLED not armed)'];
  if (r.off !== null) return [`pledge-record=not worked (${r.off})`];
  return [
    `pledge-assets=${r.assets}`,
    `pledge-short=${r.short.join('; ') || 'none'}`,
    ...(r.counting.length > 0 ? [`pledge-counting=${r.counting.join(',')}`] : []),
    ...(r.counted.length > 0 ? [`pledge-counted=${r.counted.join('; ')}`] : []),
    ...(r.unread > 0 ? [`pledge-unread=${r.unread} assets`] : []),
  ];
}

/** A `getPledgeRecord` result as a {@link PledgeState}, or null when it does
 *  not have that shape. Pure; exported for tests. */
export function pledgeState(result: unknown): PledgeState | null {
  if (!Array.isArray(result) || result.length < 2) return null;
  const rec = result[1] as Record<string, unknown> | undefined;
  if (rec === undefined || rec === null || typeof rec !== 'object') return null;
  try {
    return {
      pledged: BigInt(result[0] as bigint),
      short: rec.short === true,
      counting: rec.counting === true,
      cursor: BigInt(rec.cursor as bigint),
      shortSince: BigInt(rec.shortSince as bigint),
      running: BigInt(rec.running as bigint),
    };
  } catch {
    return null;
  }
}

/** The text of a short asset's alert. Pure; exported for tests. */
export function shortAlertText(chainId: number, asset: Address, s: PledgeState): string {
  return (
    `[pledge record] chain ${chainId}: the pledged total of ${asset} is SHORT since ${new Date(Number(s.shortSince) * 1000).toISOString()} ` +
    '(a release took more than it held). New loans that add to it are stopped until a count of the live liens ' +
    `(countPledged, anyone may run it) or governance's step corrects it.` +
    (s.counting ? ` A count is running, at loan id ${s.cursor}.` : ' No count is running.')
  );
}

/** One chain's step. Never throws for running out of time. */
export async function upkeepPledgeRecords(chainId: number, diamond: Address, sender: StepSender, deps: PledgeRecordDeps): Promise<PledgeRecordReport> {
  const out = emptyPledgeRecordReport();
  const readCutoff = readCutoffMs(deps.sendDeadline);
  const sourceCutoff = priorStageCutoffMs(readCutoff);

  let assets: Address[];
  try {
    const raw = await boundedCall(sourceCutoff, 'the collateral assets', deps.assets);
    assets = [...new Set(raw.map((a) => a.toLowerCase()))].filter((a) => ADDRESS.test(a)) as Address[];
  } catch (err) {
    sender.noteUnread('pledge-record', `the collateral assets (${shortErr(err)})`);
    out.off = 'the collateral assets were not read';
    return out;
  }
  out.assets = assets.length;
  if (assets.length === 0) return out;

  const reads = await settledChunkedRead(
    deps.readClient,
    assets,
    READ_CHUNK,
    (a) => ({ address: diamond, abi: PLEDGE_ABI, functionName: 'getPledgeRecord', args: [a] }),
    'protocolUpkeep pledge records',
    readCutoff,
    deps.visit,
  );
  const work: Address[] = [];
  for (const a of assets) {
    const x = reads.get(a);
    const s = x?.status === 'success' ? pledgeState(x.result) : null;
    if (s === null) {
      out.unread += 1;
      continue;
    }
    if (s.counting) out.counting.push(`${a}@${s.cursor}`);
    if (s.short) {
      out.short.push(`${a}: since ${s.shortSince}`);
      if (deps.alert) await deps.alert(a, s);
    } else if (deps.clear) {
      await deps.clear(a);
    }
    if (s.short || s.counting) work.push(a);
  }
  if (out.unread > 0) sender.noteUnread('pledge-record', `the pledge record of ${out.unread} asset(s)`);

  if (!deps.count) return out;
  for (const a of work) {
    // A count runs until it finishes; each send carries it COUNT_LOANS_PER_SEND
    // loan ids further, within the step's share of sends.
    for (;;) {
      if (sender.stopped || sender.budgetReached.has('pledge-count')) return out;
      // eslint-disable-next-line no-await-in-loop
      const res = await sender.call('pledge-count', a, 'countPledged', [a, BigInt(COUNT_LOANS_PER_SEND)]);
      if (res !== 'landed') break;
      // eslint-disable-next-line no-await-in-loop
      const after = await readAfter(deps, diamond, a, readCutoff);
      if (after === null) {
        out.counted.push(`${a}: landed, record unread`);
        break;
      }
      if (!after.counting) {
        out.counted.push(`${a}: finished, total ${after.pledged}`);
        break;
      }
      out.counted.push(`${a}: at ${after.cursor}`);
    }
  }
  return out;
}

async function readAfter(deps: PledgeRecordDeps, diamond: Address, asset: Address, cutoff: number): Promise<PledgeState | null> {
  try {
    const r = await boundedCall(cutoff, 'the pledge record', () =>
      deps.readClient.readContract({ address: diamond, abi: PLEDGE_ABI, functionName: 'getPledgeRecord', args: [asset] }),
    );
    return pledgeState(r);
  } catch {
    return null;
  }
}
