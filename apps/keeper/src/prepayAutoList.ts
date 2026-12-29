// apps/keeper/src/prepayAutoList.ts
//
// #2984, #3334 — the GRACE NFT SALE pass: the keeper's call of the
// permissionless `NFTPrepayAutoListFacet.autoListAtFloorOnGrace`. While a loan
// backed by an NFT is in its grace window, anyone may start the sale of the
// NFT. The platform puts no value on an NFT, so the price starts far above
// what the loan owes and falls by itself to what a repayment owes plus the
// listing buffer, a margin before the grace window ends. The same call later
// brings the sale's marketplace order up to date: the price falls in straight
// pieces, and an order follows one piece. Without a keeper nobody starts the
// sale, the grace window passes unsold, and the lender takes the NFT in kind
// at default even when a buyer existed.
//
// Per chain, per run (every five minutes):
//
//   1. The gate, read from the chain: the sale is switched on and a listing
//      buffer is configured. Otherwise no sale can start, and the run says so.
//      Where only marketplace listings are off, sales still start and run at
//      the platform; a loan whose sale runs already then needs nothing more.
//   2. One window of the active-loan list at one pinned block
//      (`activeLoanWindow.ts`), walked a window per run on a larger book.
//   3. Which of them are in grace, from the contract's own deadlines
//      (`LoanClockFacet.getLoanDeadlines`: the effective due date and grace end,
//      pause credit included), against that block's time. Nothing here
//      re-derives grace arithmetic.
//   4. Which of those the call can apply to, from the loan's own record: it
//      allows prepay listing, its collateral is an NFT and its principal an
//      ERC-20; and the borrower has not opted out (they cancelled a listing
//      during grace, which the contract makes sticky until they re-enable it).
//   5. Up to MAX_ATTEMPTS_PER_RUN of them, successive runs taking successive
//      ones (`pickBatch`), go to the contract: each is simulated on the
//      current state and sent only when the simulation succeeds. The
//      contract is the rule. `NftSaleOrderCurrent` says there is nothing to
//      renew, which is the ordinary answer of a running sale. Its refusals
//      that describe the loan are named on the run's line, and the loan is
//      tried again on a later run. Its refusals that describe the deployment
//      (no executor or conduit configured, this keeper's own address flagged)
//      are the run's refusals, for an operator.
//
// Every landed call is named with what it did, read from its own events: the
// sale it started with the price now and where it ends (`NftSaleStarted`), the
// order it posted or renewed with its ask (`PrepayListingPosted` /
// `PrepayListingUpdated`), or why a started sale has no marketplace order
// (`NftSaleOrderNotPosted`; it is for sale at the platform all the same, and
// the next run asks for the order again). The pass pays only gas, moves no
// value to the keeper, and never chooses a price.
//
// Why every five minutes: the shortest grace in the deploy settings is six
// hours (loans under seven days, #4423; the compiled default and the setter's
// floor are one hour), and a sale that starts late has less time to fall
// through the prices a buyer would pay. Five minutes is a small part of
// either; a slot every hour would leave a short grace without a sale for much
// of its window.
//
// What it does not do: cancel a stale listing after grace (`expiredTeardown`
// does that), buy the NFT or hand in a bid (a buyer's own steps), or default the
// loan (`graceDefault` does that once grace has ended).
//
// Gated by KEEPER_ENABLED + PREPAY_AUTO_LIST_ENABLED. Ships disarmed.

import { decodeEventLog, type Abi, type Address, type Hex, type PublicClient } from 'viem';
import { GraceNftSaleFacetABI, LoanClockFacetABI, LoanFacetABI, NFTPrepayAutoListFacetABI, NFTPrepayListingFacetABI } from '@vaipakam/contracts/abis';
import type { ChainConfig, Env } from './env';
import { getChainConfigs } from './env';
import { buildKeeperContext, passIsArmed, type KeeperContext } from './keeper';
import type { PassTick } from './passSchedule';
import { deadlineClient, PastRunDeadline, settledChunkedRead } from './batchRead';
import { boundedCall } from './passReader';
import { shortErr } from './callErrors';
import { errorOf } from './closeOutRead';
import { emptyLoanWindow, sharedActiveWindow, windowFor, type ScanWindow } from './activeLoanWindow';
import { pickBatch } from './rotate';
import { priorStageCutoffMs, readCutoffMs } from './runWindow';
import { StepSender } from './stepSender';
import { readClient } from './providers';

export const ABI = [
  ...(NFTPrepayAutoListFacetABI as Abi),
  ...(NFTPrepayListingFacetABI as Abi),
  ...(GraceNftSaleFacetABI as Abi),
  ...(LoanFacetABI as Abi),
  ...(LoanClockFacetABI as Abi),
] as Abi;

/** The pass's cadence, in seconds; the scheduler reads it from here. */
export const PASS_CADENCE_SEC = 5 * 60;
/** Open loans looked at per chain per run: a loan's grace may be a few hours,
 *  so the slower cadence must not slow the way round a long list. */
export const LOANS_PER_RUN = windowFor(PASS_CADENCE_SEC);
/** Loans sent to the contract per chain per run: simulated, and sent when the
 *  simulation succeeds. Each costs one simulation, and a send when it lands. */
export const MAX_ATTEMPTS_PER_RUN = 30;
/** Sends per chain per run. */
export const MAX_SENDS_PER_RUN = MAX_ATTEMPTS_PER_RUN;
export const RECEIPT_TIMEOUT_MS = 30_000;
/** Reads per aggregate. */
const READ_CHUNK = 100;

/** `LibVaipakam.AssetType`. */
const ASSET_ERC20 = 0;
const ASSET_ERC721 = 1;
const ASSET_ERC1155 = 2;
/** `LibVaipakam.LoanStatus.Active`. */
const LOAN_ACTIVE = 0;

export const PAUSED_REFUSAL = 'EnforcedPause';
/** The answer of a sale whose marketplace order needs no renewal: nothing is
 *  wrong and nothing is owed. */
export const ORDER_CURRENT = 'NftSaleOrderCurrent';
/** The contract's refusals that describe the loan, not the deployment: named
 *  on the run's line in these words, and tried again on a later run. */
export const LOAN_REFUSALS: ReadonlyMap<string, string> = new Map([
  ['AutoListBorrowerOptedOut', 'the borrower opted out of the sale'],
  ['NftSaleOff', 'the sale was switched off since the scan'],
  ['GraceNotStarted', 'its grace window has not started at the current block'],
  ['GraceExpired', 'its grace window closed since the scan'],
  ['PrepayLoanNotActive', 'no longer active'],
  ['PrepayListingNotAllowed', 'its terms do not allow a prepay listing'],
  ['UnsupportedCollateralForV1', 'its collateral is not an NFT'],
  ['UnsupportedPrincipalForV1', 'its principal is not an ERC-20'],
  ['VaultNotDeployed', 'the borrower has no vault'],
  ['PositionNftsLocked', "the borrower-position holder's account is locked, so a listing could not be filled"],
  ['SiblingParallelSaleListingLive', 'another sale of the same collateral is already live'],
  ['RouteConflict', 'another sale of the same collateral is already live'],
  ['SequencerUnhealthy', 'the network is recovering from a sequencer outage'],
]);

/** What one chain's run reads and signs with. Injected so a run is testable. */
export interface AutoListDeps {
  /** Deadline-bound client: single reads and simulations. */
  client: PublicClient;
  /** Plain client for the batched reads, which carry the deadline themselves. */
  readClient: PublicClient;
  context: () => KeeperContext | null;
  sendDeadline: number;
  /** Which window of the active list and which candidates this run takes. */
  visit: number;
}

/** What a run did on one chain: its log line's figures, and what tests read. */
export interface AutoListReport {
  chainId: number;
  skipped?: string;
  window: ScanWindow | null;
  /** Loans in the window that are in their grace window. */
  inGrace: number;
  /** Sales started, with the price now and where it ends. */
  started: { loanId: bigint; from: bigint; to: bigint }[];
  /** Marketplace orders posted where none was, with the ask. */
  posted: { loanId: bigint; ask: bigint }[];
  /** Marketplace orders that replaced a listing, with the new ask. */
  renewed: { loanId: bigint; ask: bigint }[];
  /** Started sales with no marketplace order yet, and why. */
  withoutOrder: string[];
  /** Running sales that needed nothing. */
  current: bigint[];
  /** Calls that landed whose events were not in the receipt read. */
  landedUnread: bigint[];
  /** Loans in grace the call does not apply to, read before any send: their
   *  terms, their asset types, or the borrower's opt-out. */
  notApplicable: string[];
  /** Loans the contract declined for a reason of the loan's own. */
  declined: string[];
  /** Applicable loans left for a later run by MAX_ATTEMPTS_PER_RUN. */
  deferred: number;
  refused: Map<string, string>;
  unread: Map<string, string>;
  stopped: string | null;
}

export async function runPrepayAutoList(env: Env, tick: PassTick): Promise<void> {
  if (!passIsArmed(env, 'prepayAutoList', 'PREPAY_AUTO_LIST_ENABLED')) return;
  const sendDeadline = tick.deadlineMs;
  const visit = Math.floor((tick.scheduledTimeMs ?? Date.now()) / (PASS_CADENCE_SEC * 1000));
  const chains = getChainConfigs(env).filter((c) => c.diamond);
  // Chains side by side (runWindow.ts, rule 1): each has its own nonce lane.
  await Promise.all(
    chains.map(async (chain: ChainConfig) => {
      try {
        const plain = readClient(chain.providers);
        const client = deadlineClient(plain, sendDeadline);
        const report = await autoListOnce(chain.id, chain.diamond as Address, {
          client,
          readClient: plain,
          context: () => buildKeeperContext(env, chain, client, { notAfterMs: sendDeadline }),
          sendDeadline,
          visit,
        });
        console.log(describeReport(report));
      } catch (err) {
        console.error(`[keeper] prepayAutoList chain=${chain.id} failed: ${shortErr(err)}`);
      }
    }),
  );
}

/** The run's one line for a chain. */
export function describeReport(r: AutoListReport): string {
  if (r.skipped) return `[keeper] prepayAutoList chain=${r.chainId}: not worked this run: ${r.skipped}`;
  const list = (xs: readonly { loanId: bigint; ask: bigint }[]) => xs.map((x) => `${x.loanId}@${x.ask}`).join(',') || 'none';
  const parts = [
    `[keeper] prepayAutoList chain=${r.chainId}`,
    ...(r.window ? [`window=${r.window.index + 1}/${r.window.count} of ${r.window.total} active`] : []),
    `in-grace=${r.inGrace}`,
    `started=${r.started.map((x) => `${x.loanId}@${x.from}->${x.to}`).join(',') || 'none'}`,
    `orders-posted=${list(r.posted)}`,
    `orders-renewed=${list(r.renewed)}`,
    ...(r.withoutOrder.length > 0 ? [`for-sale-at-the-platform-only=${r.withoutOrder.join('; ')}`] : []),
    ...(r.current.length > 0 ? [`current=${r.current.join(',')}`] : []),
    ...(r.landedUnread.length > 0 ? [`landed-events-unread=${r.landedUnread.join(',')}`] : []),
    ...(r.notApplicable.length > 0 ? [`not-applicable=${r.notApplicable.join('; ')}`] : []),
    ...(r.declined.length > 0 ? [`declined=${r.declined.join('; ')}`] : []),
    ...(r.deferred > 0 ? [`deferred=${r.deferred} (taken on later runs)`] : []),
    ...(r.refused.size > 0 ? [`refused=${[...r.refused].map(([k, v]) => `${k}(${v})`).join(',')}`] : []),
    ...(r.unread.size > 0 ? [`unread=${[...r.unread].map(([k, v]) => `${k}(${v})`).join(',')}`] : []),
    ...(r.stopped ? [`stopped=${r.stopped}`] : []),
  ];
  return parts.join(' ');
}

interface LoanDetails {
  status: number;
  assetType: number;
  collateralAssetType: number;
  allowsPrepayListing: boolean;
}

/** One chain's run. Exported for tests. */
export async function autoListOnce(chainId: number, diamond: Address, deps: AutoListDeps): Promise<AutoListReport> {
  const sender = new StepSender(
    {
      pass: 'prepayAutoList',
      abi: ABI,
      maxSends: MAX_SENDS_PER_RUN,
      receiptTimeoutMs: RECEIPT_TIMEOUT_MS,
      races: new Set(),
      pausedRefusal: PAUSED_REFUSAL,
      unrecorded: new Set([ORDER_CURRENT, ...LOAN_REFUSALS.keys()]),
      describe: (s) => `loan ${s}`,
      spends: 'the gas',
    },
    { chainId, context: deps.context, sendDeadline: deps.sendDeadline },
  );
  const report: AutoListReport = {
    chainId,
    window: null,
    inGrace: 0,
    started: [],
    posted: [],
    renewed: [],
    withoutOrder: [],
    current: [],
    landedUnread: [],
    notApplicable: [],
    declined: [],
    deferred: 0,
    refused: sender.refused,
    unread: sender.unread,
    stopped: null,
  };
  // Each read stage stops early enough to leave the stages after it their
  // time (runWindow.ts, rule 3): the per-loan reads by the read cutoff, which
  // reserves the sends' time; the deadline reads a stage reserve before that;
  // the window scan a stage reserve before those.
  const readCutoff = readCutoffMs(deps.sendDeadline);
  const deadlinesCutoff = priorStageCutoffMs(readCutoff);
  const scanCutoff = priorStageCutoffMs(deadlinesCutoff);
  // The scan stage's single calls (the chain id, the gate, the window, its
  // block's time), each stopped at the scan cutoff (`passReader.boundedCall`).
  const scanCall = <T>(what: string, work: () => Promise<T>) => boundedCall(scanCutoff, what, work);
  const read = <T>(functionName: string, args: readonly unknown[] = []) =>
    scanCall(functionName, () => deps.client.readContract({ address: diamond, abi: ABI, functionName, args }) as Promise<T>);
  // Through the keeper's one chunked read, which starts each visit's reads
  // at a point that moves with the window's own visit count, so a cutoff that
  // ends a stage partway never leaves the same tail unread every visit.
  // `undefined` where a read did not come back, in the order of `ids`.
  const many = async (
    functionName: string,
    ids: readonly bigint[],
    label: string,
    at: { blockNumber: bigint; round: number },
    cutoff: number,
  ): Promise<unknown[]> => {
    const res = await settledChunkedRead(
      deps.readClient,
      ids,
      READ_CHUNK,
      (id) => ({ address: diamond, abi: ABI, functionName, args: [id] }),
      `prepayAutoList ${label}`,
      cutoff,
      at.round,
      at.blockNumber,
    );
    return ids.map((id) => {
      const x = res.get(id);
      return x?.status === 'success' ? x.result : undefined;
    });
  };
  try {
    // The RPC must answer for this chain: a deterministic deployment can put
    // a Diamond at the same address on another chain.
    let served: number;
    try {
      served = await scanCall('the chain id', () => deps.client.getChainId());
    } catch (err) {
      if (err instanceof PastRunDeadline) throw err;
      return { ...report, skipped: `the RPC's chain id could not be read (${shortErr(err)})` };
    }
    if (served !== chainId) return { ...report, skipped: `the RPC configured for chain ${chainId} serves chain ${served}` };

    // 0. No open loan: nothing below can apply.
    const empty = await emptyLoanWindow(deps.readClient, diamond, deps.visit, scanCutoff);
    if (empty !== null) return { ...report, window: empty };

    // 1. The gate.
    let saleOn: boolean;
    let ordersOn: boolean;
    let bufferBps: bigint;
    try {
      [saleOn, ordersOn, bufferBps] = await Promise.all([
        read<boolean>('nftSaleEnabled'),
        read<boolean>('getPrepayListingEnabled'),
        read<bigint>('getPrepayListingBufferBps'),
      ]);
    } catch (err) {
      if (err instanceof PastRunDeadline) throw err;
      return { ...report, skipped: `the NFT sale's configuration could not be read (${shortErr(err)})` };
    }
    if (!saleOn) return { ...report, skipped: 'the sale of NFT collateral in grace is switched off on this chain' };
    if (bufferBps === 0n) return { ...report, skipped: 'the listing buffer is not configured on this chain, so the contract has no price for a sale to end at' };

    // 2–3. One window, and which of it is in grace at that block.
    const scan = await sharedActiveWindow(deps.readClient, diamond, deps.visit, scanCutoff, LOANS_PER_RUN);
    report.window = scan.window;
    if (scan.ids.length === 0) return report;
    const at = { blockNumber: scan.blockNumber, round: scan.window.round };
    const now = scan.blockTime;
    const deadlines = await many('getLoanDeadlines', scan.ids, 'deadlines', at, deadlinesCutoff);
    const inGrace: bigint[] = [];
    let deadlinesUnread = 0;
    scan.ids.forEach((id, i) => {
      const d = deadlines[i] as readonly [bigint, bigint, bigint, bigint] | undefined;
      if (d === undefined) {
        deadlinesUnread += 1;
        return;
      }
      const [, , maturity, graceEnd] = d;
      if (maturity <= now && now < graceEnd) inGrace.push(id);
    });
    if (deadlinesUnread > 0) sender.noteUnread('scan', `the deadlines of ${deadlinesUnread} loan(s) in the window`);
    report.inGrace = inGrace.length;
    if (inGrace.length === 0) return report;

    // 4. Which of them the call can apply to, at the same block.
    // Only a chain without marketplace orders needs to know which sales run:
    // elsewhere the contract itself says whether an order is owed.
    const [details, optedOut, sales] = await Promise.all([
      many('getLoanDetails', inGrace, 'details', at, readCutoff),
      many('getPrepayListingAutoListOptedOut', inGrace, 'opt-outs', at, readCutoff),
      ordersOn ? null : many('nftSale', inGrace, 'sales', at, readCutoff),
    ]);
    const applicable: bigint[] = [];
    inGrace.forEach((id, i) => {
      const loan = details[i] as LoanDetails | undefined;
      const out = optedOut[i] as boolean | undefined;
      if (loan === undefined || out === undefined) {
        sender.noteUnread(`autoList:${id}`, 'its loan record or opt-out flag');
        return;
      }
      const why = notApplicable(loan, out);
      if (why !== null) {
        report.notApplicable.push(`loan ${id}: ${why}`);
        return;
      }
      if (sales !== null) {
        const sale = sales[i] as { started: boolean } | undefined;
        if (sale === undefined) {
          sender.noteUnread(`autoList:${id}`, 'whether its sale runs');
          return;
        }
        if (sale.started) {
          report.current.push(id);
          return;
        }
      }
      applicable.push(id);
    });

    // 5. The contract decides.
    // Rotated by this window's own visit count (ScanWindow.round), so each
    // visit to it takes the next batch however many windows the book has.
    const { picked, deferred } = pickBatch(applicable, scan.window.round, MAX_ATTEMPTS_PER_RUN);
    report.deferred = deferred.length;
    for (const id of picked) {
      if (sender.stopped) break;
      // eslint-disable-next-line no-await-in-loop
      const res = await sender.call('autoList', String(id), 'autoListAtFloorOnGrace', [id]);
      if (res === 'landed') {
        const done = saleEvents(diamond, id, sender.receipt?.logs ?? []);
        if (done.started) report.started.push({ loanId: id, ...done.started });
        if (done.order) report[done.order.kind].push({ loanId: id, ask: done.order.ask });
        if (done.noOrder !== null) report.withoutOrder.push(`loan ${id}: ${done.noOrder}`);
        if (!done.started && !done.order) report.landedUnread.push(id);
        continue;
      }
      if (res === ORDER_CURRENT) {
        report.current.push(id);
        continue;
      }
      const words = LOAN_REFUSALS.get(res);
      if (words !== undefined) report.declined.push(`loan ${id}: ${words}`);
    }
  } catch (err) {
    if (!(err instanceof PastRunDeadline)) throw err;
    sender.noteUnread('run', 'the run deadline passed during its reads');
  }
  report.stopped = sender.stopped ? sender.stopReason : null;
  return report;
}

/** Why the call cannot apply to an in-grace loan, from its own record; null
 *  when it can. These mirror the contract's first preconditions only so the
 *  pass does not spend a simulation a run on a loan they rule out for its
 *  whole grace; the contract still decides every loan that passes them. */
export function notApplicable(loan: LoanDetails, optedOut: boolean): string | null {
  if (Number(loan.status) !== LOAN_ACTIVE) return 'no longer active';
  if (!loan.allowsPrepayListing) return 'its terms do not allow a prepay listing';
  const c = Number(loan.collateralAssetType);
  if (c !== ASSET_ERC721 && c !== ASSET_ERC1155) return 'its collateral is not an NFT';
  if (Number(loan.assetType) !== ASSET_ERC20) return 'its principal is not an ERC-20';
  if (optedOut) return 'the borrower opted out of the sale';
  return null;
}

/** What a landed call did, from its receipt. */
export interface SaleEvents {
  started: { from: bigint; to: bigint } | null;
  order: { kind: 'posted' | 'renewed'; ask: bigint } | null;
  /** Why a started sale has no marketplace order; null when it was not said. */
  noOrder: string | null;
}

/** The Diamond's own events of a landed call, for this loan only. */
export function saleEvents(
  diamond: Address,
  loanId: bigint,
  logs: readonly { address: Address; data: Hex; topics: readonly Hex[] }[],
): SaleEvents {
  const out: SaleEvents = { started: null, order: null, noOrder: null };
  for (const log of logs) {
    if (log.address.toLowerCase() !== diamond.toLowerCase()) continue;
    let ev;
    try {
      ev = decodeEventLog({ abi: NFTPrepayAutoListFacetABI as Abi, data: log.data, topics: log.topics as [Hex, ...Hex[]] });
    } catch {
      continue;
    }
    const a = ev.args as unknown as Record<string, unknown>;
    if (a.loanId !== loanId) continue;
    if (ev.eventName === 'NftSaleStarted') out.started = { from: a.startPrice as bigint, to: a.endPrice as bigint };
    if (ev.eventName === 'PrepayListingPosted') out.order = { kind: 'posted', ask: a.askPrice as bigint };
    if (ev.eventName === 'PrepayListingUpdated') out.order = { kind: 'renewed', ask: a.newAskPrice as bigint };
    if (ev.eventName === 'NftSaleOrderNotPosted') out.noOrder = errorOf(a.reason as Hex)?.name ?? `refusal ${a.reason as Hex}`;
  }
  return out;
}
