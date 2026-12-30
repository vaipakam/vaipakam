// apps/keeper/src/priceSilence.ts
//
// #3640 — the PRICE SILENCE pass: the keeper's backing for the three steps
// that let a loan end when one of its assets has lost its price for good.
//
//   noteSilence(asset)     (price guard) records that a source of an asset is
//                          silent, sights it again, or ends the record once
//                          the source answers;
//   confirmSilence(asset)  (price guard) confirms a record that has stood for
//                          its whole wait: 30 days for a source, 180 days for
//                          an asset with no source left to name (defaults);
//   startLastSale(loan)    (Diamond) puts such a loan's collateral on sale at
//                          a price that falls with time, once the source has
//                          ended and the loan is past its grace period.
//
// Until someone calls them, a loan that needs that price can only be repaid:
// its lender waits without an end. All three are permissionless and move no
// value. The contracts decide whether each may run; this pass only finds
// where they are due.
//
// Each run (hourly), per chain with a Diamond:
//
//   1. The guard the Diamond prices through and its live price version.
//   2. The lending and collateral assets of the active ERC-20 loans, from the
//      shared indexer: the record that stands for each, in batches.
//   3. Every NOTE_EVERY_RUNS-th run, a dry run of `noteSilence` per asset. A
//      record must be sighted again within a day or its count starts over, so
//      four looks a day leave room for missed runs; a wait is counted in
//      weeks, so a first note a few hours late is not material.
//   4. Only when some asset has a record or a silence: the loans that hold it,
//      at most LOANS_PER_RUN in rotation, with what each waits for.
//   5. The sends: starts, then confirmations, then notes, each within its own
//      budget and simulated first.
//   6. Operator alerts for each step that landed. A recorded silence is the
//      one that asks for something: a new source for the asset, set before
//      the wait ends, brings the price back and no last sale happens.
//
// A silence the guard can date (the source still answers with an old time) is
// always noted, and so is the next sighting of any record that stands. A new
// record of one it cannot date is made only for an asset that a loan is
// waiting on: many assets never had a source, and a loan opened without prices
// needs none, so a record of those would mean nothing.
//
// The guard takes an undated silence only from a transaction sent straight to
// it, and so says `SilenceNeedsOwnCall` to the batched dry run; the send itself
// is such a transaction.
//
// Gated by KEEPER_ENABLED + PRICE_SILENCE_ENABLED. Ships disarmed.

import { parseEventLogs, type Abi, type Address, type PublicClient, type TransactionReceipt } from 'viem';
import { LastSaleFacetABI, LastSaleViewFacetABI, OracleAdminFacetABI, PriceGuardABI } from '@vaipakam/contracts/abis';
import type { ChainConfig, Env } from './env';
import { getChainConfigs } from './env';
import { buildKeeperContext, passIsArmed, type KeeperContext } from './keeper';
import type { PassTick } from './passSchedule';
import { deadlineClient, PastRunDeadline, settledGroupedRead, type BatchResult } from './batchRead';
import { boundedCall } from './passReader';
import { classify, shortErr } from './callErrors';
import { readCutoffMs, runIndex } from './runWindow';
import { StepSender } from './stepSender';
import { sendOpsAlertDigest, type OpsAlertEntry } from './opsAlert';
import { trackedPairAssets } from './priceCheckpoint';
import { readClient } from './providers';
import { dateOf, daysOf, namedRefusal, type LastSaleStart, type SilenceRecord } from './lastSale';

export const ABI = [
  ...(PriceGuardABI as Abi),
  ...(OracleAdminFacetABI as Abi),
  ...(LastSaleFacetABI as Abi),
  ...(LastSaleViewFacetABI as Abi),
] as Abi;

/** Hourly, in positionUpkeep's slot. */
export const PASS_CADENCE_SEC = 60 * 60;
/** Runs between two rounds of notes: four a day. */
export const NOTE_EVERY_RUNS = 6;
/** Loans asked per chain per run, once an asset is silent. */
export const LOANS_PER_RUN = 200;
/** Calls per batched read. Each one walks an asset's sources, so few at once. */
export const READ_CHUNK = 20;
export const BUDGETS = { start: 10, confirm: 5, note: 10 } as const;
export const MAX_SENDS_PER_RUN = BUDGETS.start + BUDGETS.confirm + BUDGETS.note;
export const RECEIPT_TIMEOUT_MS = 30_000;

const ZERO = /^0x0{40}$/i;

/** Another caller got there first, or the state moved since it was read. */
const RACES: ReadonlySet<string> = new Set([
  'NoSilence',
  'SilenceAlreadyConfirmed',
  'SilenceWaitNotOver',
  'PriceVersionRetired',
  'InvalidLoanStatus',
  'LastResortNotOpen',
  'LastSaleNotNeeded',
  'LastSaleRunning',
  'LastSaleOver',
]);

/** One active loan and the ERC-20 assets it holds. */
export interface SilenceLoan {
  loanId: bigint;
  assets: readonly string[];
}

/** What the dry run of a note says about an asset. */
export type NoteLook = 'due' | 'undated' | 'none' | { unread: string };

/** Read a dry run of `noteSilence`. Pure. */
export function lookOf(r: BatchResult | undefined): NoteLook {
  if (r?.status === 'success') return 'due';
  const c = classify(r?.error);
  if ('unread' in c) return { unread: c.unread };
  if (c.refused === 'NoSilence') return 'none';
  if (c.refused === 'SilenceNeedsOwnCall') return 'undated';
  return { unread: `the guard refuses the look (${c.refused})` };
}

/** Whether the record has stood for its whole wait and nobody confirmed it. Pure. */
export function confirmDue(rec: SilenceRecord): boolean {
  return rec.recordedAt !== 0n && rec.confirmedAt === 0n && rec.countedFor >= BigInt(rec.waitFor);
}

export interface SilenceReport {
  chainId: number;
  skipped?: string;
  guard: Address | null;
  watched: number;
  /** Assets with a record that stands. */
  recorded: string[];
  /** Assets whose undated silence was left unrecorded, since no loan read waits on them. */
  left: string[];
  /** Loans that hold a silent asset, and how many of them were read. */
  loans: { held: number; read: number };
  started: string[];
  confirmed: string[];
  noted: string[];
  /** What landed, for the operators. */
  alerts: OpsAlertEntry[];
  deferred: string[];
  refused: Map<string, string>;
  unread: Map<string, string>;
  stopped: string | null;
}

export interface SilenceDeps {
  /** Deadline-bound client: single reads and simulations. */
  client: PublicClient;
  /** Plain client for the batched reads, which carry the deadline themselves. */
  readClient: PublicClient;
  context: () => KeeperContext | null;
  sendDeadline: number;
  /** Which run this is: what the rotations and the note rounds count by. */
  visit: number;
  /** The nominated assets (indexer). */
  assets: () => Promise<Address[]>;
  /** The active loans that hold any of `assets` (indexer). */
  loans: (assets: readonly string[]) => Promise<SilenceLoan[]>;
}

export async function runPriceSilence(env: Env, tick: PassTick): Promise<void> {
  if (!passIsArmed(env, 'priceSilence', 'PRICE_SILENCE_ENABLED')) return;
  const sendDeadline = tick.deadlineMs;
  const visit = runIndex(tick, PASS_CADENCE_SEC * 1000);
  const chains = getChainConfigs(env).filter((c) => c.diamond);
  await Promise.all(
    chains.map(async (chain: ChainConfig) => {
      try {
        const plain = readClient(chain.providers);
        const client = deadlineClient(plain, sendDeadline);
        const report = await silenceOnce(chain.id, chain.diamond as Address, {
          client,
          readClient: plain,
          context: () => buildKeeperContext(env, chain, client, { notAfterMs: sendDeadline }),
          sendDeadline,
          visit,
          assets: () => trackedPairAssets(env, chain.id),
          loans: (assets) => loansHolding(env, chain.id, assets),
        });
        console.log(describeReport(report));
        await sendOpsAlertDigest(
          env,
          (n) => `Chain ${chain.id}: ${n} change(s) in how loans end without a price`,
          report.alerts,
          'What a last sale is and how to give an asset a new price source: docs/ops/KeeperMachine.md, section 4h.',
          0,
          undefined,
          chain.id,
        );
      } catch (err) {
        console.error(`[keeper] priceSilence chain=${chain.id} failed: ${shortErr(err)}`);
      }
    }),
  );
}

/** The chain's active loans with an ERC-20 lending asset, or ERC-20 collateral,
 *  among `assets` (lower case), each with those of its assets. */
export async function loansHolding(env: Env, chainId: number, assets: readonly string[]): Promise<SilenceLoan[]> {
  const rows = await env.DB.prepare(
    `SELECT loan_id, lower(lending_asset) AS asset FROM loans
       WHERE chain_id = ?1 AND status = 'active' AND asset_type = 0
     UNION
     SELECT loan_id, lower(collateral_asset) FROM loans
       WHERE chain_id = ?1 AND status = 'active' AND asset_type = 0 AND collateral_asset_type = 0
     UNION
     -- A basket loan's collateral is in its legs (#4537).
     SELECT g.holder_id, lower(g.asset) FROM collateral_legs g
       JOIN loans l ON l.chain_id = g.chain_id AND l.loan_id = g.holder_id
       WHERE g.chain_id = ?1 AND g.holder_kind = 'loan' AND l.status = 'active' AND l.asset_type = 0
     ORDER BY 1`,
  )
    .bind(chainId)
    .all<{ loan_id: number | string; asset: string }>();
  const wanted = new Set(assets);
  const byLoan = new Map<string, string[]>();
  for (const r of rows.results ?? []) {
    if (!wanted.has(r.asset)) continue;
    const id = String(r.loan_id);
    const held = byLoan.get(id);
    if (held === undefined) byLoan.set(id, [r.asset]);
    else held.push(r.asset);
  }
  return [...byLoan].map(([id, held]) => ({ loanId: BigInt(id), assets: held }));
}

/** The run's one line for a chain. */
export function describeReport(r: SilenceReport): string {
  const head = `[keeper] priceSilence chain=${r.chainId}`;
  const list = (xs: readonly string[]) => (xs.length > 0 ? xs.join(',') : 'none');
  const map = (m: Map<string, string>) => [...m].map(([k, v]) => `${k}(${v})`).join(',');
  if (r.skipped) return `${head}: not worked this run: ${r.skipped}`;
  return [
    head,
    `guard=${r.guard}`,
    `watched=${r.watched}`,
    `recorded=${list(r.recorded)}`,
    ...(r.loans.held > 0 ? [`loans=${r.loans.read}/${r.loans.held} read`] : []),
    `started=${list(r.started)}`,
    `confirmed=${list(r.confirmed)}`,
    `noted=${list(r.noted)}`,
    ...(r.left.length > 0 ? [`no-loan-waits=${list(r.left)}`] : []),
    ...(r.deferred.length > 0 ? [`next-run=${list(r.deferred)}`] : []),
    ...(r.refused.size > 0 ? [`refused=${map(r.refused)}`] : []),
    ...(r.unread.size > 0 ? [`unread=${map(r.unread)}`] : []),
    ...(r.stopped ? [`stopped=${r.stopped}`] : []),
  ].join(' ');
}

/** What the landed step's own events say to the operators. Pure. */
export function alertsOf(chainId: number, guard: Address, diamond: Address, receipt: Pick<TransactionReceipt, 'logs' | 'transactionHash'> | null): OpsAlertEntry[] {
  if (receipt === null) return [];
  const own = receipt.logs.filter((l) => [guard, diamond].some((a) => a.toLowerCase() === l.address.toLowerCase()));
  const out: OpsAlertEntry[] = [];
  const add = (group: string, id: string, detail: string) =>
    out.push({ key: `priceSilence:${chainId}:${receipt.transactionHash}:${out.length}`, id, detail, group });
  for (const log of parseEventLogs({ abi: ABI, logs: own }) as unknown as { eventName: string; args: Record<string, unknown> }[]) {
    const a = log.args;
    const source = ZERO.test(String(a.source ?? '')) ? 'no source that answers' : `source ${String(a.source)}`;
    switch (log.eventName) {
      case 'SilenceRecorded':
        add(
          'recorded',
          String(a.asset),
          `its price is silent and that is now on record (${source}). In ${daysOf(BigInt(a.waitFor as number))} days, less any outage, loans that need it may go to a last sale. Setting a new price source before then prevents that.`,
        );
        break;
      case 'SilenceCleared':
        add('cleared', String(a.asset), `its price source answers again or the asset has a price; the record of ${dateOf(a.recordedAt as bigint)} has ended (${source}).`);
        break;
      case 'SilenceConfirmed':
        add('confirmed', String(a.asset), `the silence recorded ${dateOf(a.recordedAt as bigint)} is confirmed (${source}): loans past their grace period that need this price may go to a last sale now.`);
        break;
      case 'LastSaleStarted':
        add('started', `loan ${String(a.loanId)}`, `its last sale has started, since ${String(a.silentAsset)} has no price any more. It runs ${daysOf(BigInt(a.saleFor as number))} days, less any outage; unsold, the collateral goes to the lender's side.`);
        break;
      default:
        break;
    }
  }
  return out;
}

/** One chain's run. Exported for tests. */
export async function silenceOnce(chainId: number, diamond: Address, deps: SilenceDeps): Promise<SilenceReport> {
  const sender = new StepSender(
    {
      pass: 'priceSilence',
      abi: ABI,
      maxSends: MAX_SENDS_PER_RUN,
      stepBudgets: BUDGETS,
      receiptTimeoutMs: RECEIPT_TIMEOUT_MS,
      races: RACES,
      pausedRefusal: 'EnforcedPause',
      describe: (s) => (typeof s === 'string' && s.startsWith('0x') ? `asset ${s}` : `loan ${s}`),
      spends: 'the gas',
    },
    { chainId, context: deps.context, sendDeadline: deps.sendDeadline },
  );
  const report: SilenceReport = {
    chainId,
    guard: null,
    watched: 0,
    recorded: [],
    left: [],
    loans: { held: 0, read: 0 },
    started: [],
    confirmed: [],
    noted: [],
    alerts: [],
    deferred: [],
    refused: sender.refused,
    unread: sender.unread,
    stopped: null,
  };
  const cutoff = readCutoffMs(deps.sendDeadline);
  const noting = deps.visit % NOTE_EVERY_RUNS === 0;
  // Which turn a rotation is on. The note rounds count their own: they fall on
  // every NOTE_EVERY_RUNS-th run, where the run's number would repeat itself.
  const round = noting ? deps.visit / NOTE_EVERY_RUNS : deps.visit;
  const turn = <T>(xs: readonly T[], share: number): T[] => {
    const at = xs.length > share ? (round * share) % xs.length : 0;
    return [...xs.slice(at), ...xs.slice(0, at)];
  };
  const batch = <K>(keys: readonly K[], calls: (k: K) => readonly unknown[], label: string) =>
    settledGroupedRead(deps.readClient, keys, READ_CHUNK, calls, `priceSilence ${label}`, cutoff, deps.visit);

  // 1. The guard and its price version.
  let guard: Address;
  let version: readonly [bigint, bigint];
  try {
    const served = await boundedCall(cutoff, 'the chain id', () => deps.client.getChainId());
    if (served !== chainId) return { ...report, skipped: `the RPC configured for chain ${chainId} serves chain ${served}` };
    guard = (await boundedCall(cutoff, 'the price guard', () =>
      deps.client.readContract({ address: diamond, abi: ABI, functionName: 'getPriceGuard' }),
    )) as Address;
    if (ZERO.test(guard)) return { ...report, skipped: 'the Diamond names no price guard' };
    version = (await boundedCall(cutoff, 'the price version', () =>
      deps.client.readContract({ address: guard, abi: ABI, functionName: 'priceVersion' }),
    )) as readonly [bigint, bigint];
  } catch (err) {
    const why = err instanceof PastRunDeadline ? 'the run deadline passed during its first reads' : `its first reads failed (${shortErr(err)})`;
    return { ...report, skipped: why };
  }
  report.guard = guard;
  const ask = (functionName: string, asset: string) => ({ address: guard, abi: ABI, functionName, args: [asset, ...version] });

  // 2 and 3. What is on record for each asset, and what a note would find.
  let assets: Address[];
  try {
    assets = await deps.assets();
  } catch (err) {
    return { ...report, skipped: `the watched assets could not be read from the indexer (${shortErr(err)})` };
  }
  report.watched = assets.length;
  const reads = await batch(assets, (a) => [ask('silenceRecord', a), ...(noting ? [ask('noteSilence', a)] : [])], 'records');
  const records = new Map<string, SilenceRecord>();
  const looks = new Map<string, NoteLook>();
  for (const asset of assets) {
    const [rec, note] = reads.get(asset) ?? [];
    if (rec?.status !== 'success') sender.noteUnread(`record:${asset}`, sayUnread(rec));
    else if ((rec.result as SilenceRecord).recordedAt !== 0n) records.set(asset, rec.result as SilenceRecord);
    if (!noting) continue;
    const look = lookOf(note);
    if (typeof look === 'object') sender.noteUnread(`note:${asset}`, look.unread);
    else if (look !== 'none') looks.set(asset, look);
  }
  report.recorded = [...records.keys()];

  // 4. The loans that hold such an asset, and what each waits for.
  const starts: bigint[] = [];
  const wanted = new Set<string>(records.keys());
  const silent = [...new Set([...records.keys(), ...looks.keys()])];
  if (silent.length > 0) {
    let held: SilenceLoan[] = [];
    try {
      held = await deps.loans(silent);
    } catch (err) {
      sender.noteUnread('loans:indexer', `the loans that hold a silent asset (${shortErr(err)})`);
    }
    const page = turn(held, LOANS_PER_RUN).slice(0, LOANS_PER_RUN);
    const view = (functionName: string, id: bigint) => ({ address: diamond, abi: ABI, functionName, args: [id] });
    const state = await batch(page, (l) => [view('lastSaleStart', l.loanId), view('waitsForPrice', l.loanId)], 'loans');
    report.loans.held = held.length;
    for (const loan of page) {
      const [start, waits] = state.get(loan) ?? [];
      if (start?.status !== 'success' || waits?.status !== 'success') {
        sender.noteUnread(`loan:${loan.loanId}`, sayUnread(start?.status !== 'success' ? start : waits));
        continue;
      }
      report.loans.read += 1;
      const s = start.result as LastSaleStart;
      if (waits.result === true) for (const a of loan.assets) wanted.add(a);
      if (namedRefusal(s.refusal) === null) starts.push(loan.loanId);
    }
  }

  // 5. The sends, each step's own list starting at a point that moves.
  const send = async (step: keyof typeof BUDGETS, subject: string, fn: string, args: readonly unknown[], done: string[], to?: Address) => {
    const res = await sender.call(step, subject, fn, args, 0n, undefined, to);
    if (res === 'landed') {
      done.push(subject);
      report.alerts.push(...alertsOf(chainId, guard, diamond, sender.receipt));
    } else if (res === 'skipped' && (sender.stopped || sender.budgetReached.has(step))) report.deferred.push(`${step}:${subject}`);
  };
  for (const loanId of turn(starts, BUDGETS.start)) {
    // eslint-disable-next-line no-await-in-loop
    await send('start', String(loanId), 'startLastSale', [loanId], report.started);
  }
  for (const asset of turn([...records].filter(([, r]) => confirmDue(r)).map(([a]) => a), BUDGETS.confirm)) {
    // eslint-disable-next-line no-await-in-loop
    await send('confirm', asset, 'confirmSilence', [asset, ...version], report.confirmed, guard);
  }
  const notes = [...looks].filter(([asset, look]) => look === 'due' || wanted.has(asset)).map(([a]) => a);
  report.left = [...looks.keys()].filter((a) => !notes.includes(a));
  for (const asset of turn(notes, BUDGETS.note)) {
    // eslint-disable-next-line no-await-in-loop
    await send('note', asset, 'noteSilence', [asset, ...version], report.noted, guard);
  }
  report.stopped = sender.stopped ? sender.stopReason : null;
  return report;
}

function sayUnread(r: BatchResult | undefined): string {
  const c = classify(r?.error);
  return 'refused' in c ? `the contract refuses the read (${c.refused})` : c.unread;
}
