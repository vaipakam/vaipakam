// apps/keeper/src/graceSale.ts
//
// #3334 — the GRACE SALE pass: the keeper's call of the permissionless
// `GraceSaleFacet.postGraceSaleByAnyone`. While an ERC-20 loan on ERC-20
// collateral is in its grace period, and its terms allow a sale before
// default, anyone may post the loan's grace-period sale order: a limit order,
// signed by the borrower's own vault, that offers part or all of the
// collateral for the lending asset until one second before the grace end. The
// contract sizes the lot and sets the price from the default the loan would
// take now (`GraceSaleQuoteFacet.planGraceSaleByAnyone`); the poster chooses
// neither. Without a keeper nobody posts it, the grace period passes without
// a market attempt, and the default sells or moves the collateral at the end
// instead.
//
// Per chain, per run (every five minutes):
//
//   1. The switch: grace-period sales enabled on this chain, and the one
//      extension every such order must carry (`graceSaleExtension`), both
//      read from the chain. With the switch off nothing can be posted, and
//      the run says so.
//   2. One window of the active-loan list at one pinned block
//      (`activeLoanWindow.ts`), walked a window per run on a larger book.
//   3. Which of them the call can apply to, from the loan's own record: still
//      active, an ERC-20 loan on ERC-20 collateral, and its terms allow a
//      sale before default. These mirror the contract's first checks only so
//      the pass does not ask about NFT loans every run.
//   4. For those, at the same block, the contract's own window
//      (`graceSaleWindow`: due date, grace end, the order's one deadline,
//      the holder's opt-out) and whether an order is already live
//      (`getGraceSale`). A loan in grace, not opted out, with no live order,
//      is a candidate. Nothing here re-derives grace arithmetic.
//   5. Up to MAX_ATTEMPTS_PER_RUN candidates, successive runs taking
//      successive ones (`pickBatch`), go to the contract: each is simulated
//      on the current state and sent only when the simulation succeeds. The
//      order's fields are the ones the contract requires
//      (`LibIntentCommit.requireOrderShape`): no partial fills, one fill, the
//      pre- and post-interaction calls and the extension flag set; Permit2,
//      the epoch manager and WETH unwrapping clear; no named buyer; the
//      expiration exactly the deadline the window reported; a fresh random
//      nonce; and a salt whose low 160 bits are the extension's hash. The
//      contract's refusals that describe the loan (a price it does not trust,
//      a pair not calm, a default it would refuse, another order already live)
//      are named on the run's line, and the loan is tried again on a later
//      run.
//
// Every landed post is named with its order hash, lot and starting price,
// read from its own `GraceSaleOrderPosted` event. The order then has to reach
// the order book resolvers read: the pass hands the order hash to the agent
// (`/keeper/intent/posted`), the one submitter to that book, as the fast path.
// The agent also has a pass of its own over every posted order, whoever posted
// it, which an owner arms. The agent's answer says what became of the order
// (`@vaipakam/lib/graceRelay`), and the run's line says it as it stands:
// acknowledged by the book, pending, failed, ended or unknown, with the reason,
// and that the agent tries again only when its answer says so. None of it
// changes anything on chain.
//
// The pass pays only gas, moves no value to the keeper, and chooses no lot or
// price. Cancelling an order is not its step: the holder may take an order
// down at any time, and a payment or a top-up takes it down on chain.
//
// Gated by KEEPER_ENABLED + GRACE_SALE_ENABLED. Ships disarmed, and stays so
// until the indexer's handler for the order event and the agent's pass that
// submits posted orders both exist.

import {
  decodeEventLog,
  keccak256,
  type Abi,
  type Address,
  type Hex,
  type PublicClient,
} from 'viem';
import { GraceSaleFacetABI, GraceSaleQuoteFacetABI, LoanFacetABI } from '@vaipakam/contracts/abis';
import { GRACE_STANDING_BLOCKS, parseGraceHandoff, type GraceHandoff } from '@vaipakam/lib/graceRelay';
import type { ChainConfig, Env } from './env';
import { getChainConfigs } from './env';
import { readClient } from './providers';
import { buildKeeperContext, passIsArmed, type KeeperContext } from './keeper';
import type { PassTick } from './passSchedule';
import { deadlineClient, PastRunDeadline, settledChunkedRead } from './batchRead';
import { boundedCall } from './passReader';
import { shortErr } from './callErrors';
import { emptyLoanWindow, sharedActiveWindow, windowFor, type ScanWindow } from './activeLoanWindow';
import { pickBatch } from './rotate';
import { priorStageCutoffMs, readCutoffMs } from './runWindow';
import { StepSender } from './stepSender';
import { agentPostOf, AgentRequestFailed, type AgentPost } from './agentClient';

export const ABI = [
  ...(GraceSaleFacetABI as Abi),
  ...(GraceSaleQuoteFacetABI as Abi),
  ...(LoanFacetABI as Abi),
] as Abi;

/** The pass's cadence, in seconds; the scheduler reads it from here. */
export const PASS_CADENCE_SEC = 5 * 60;
/** Open loans looked at per chain per run: a loan's grace may be a few hours,
 *  so the slower cadence must not slow the way round a long list. */
export const LOANS_PER_RUN = windowFor(PASS_CADENCE_SEC);
/** Loans sent to the contract per chain per run: simulated, and sent when the
 *  simulation succeeds. */
export const MAX_ATTEMPTS_PER_RUN = 20;
/** Sends per chain per run. */
export const MAX_SENDS_PER_RUN = MAX_ATTEMPTS_PER_RUN;
export const RECEIPT_TIMEOUT_MS = 30_000;
/** Reads per aggregate. */
const READ_CHUNK = 100;

/** `LibVaipakam.AssetType.ERC20`. */
const ASSET_ERC20 = 0;
/** `LibVaipakam.LoanStatus.Active`. */
const LOAN_ACTIVE = 0;

/** The agent's keeper route that takes a posted order's hash. */
export const HANDOFF_PATH = '/keeper/intent/posted';
/** The order kind the hand-off names. */
export const HANDOFF_KIND = 'grace_sale';

// 1inch limit order protocol v4 makerTraits (`LibIntentCommit`'s flags).
const NO_PARTIAL_FILLS = 1n << 255n;
const PRE_INTERACTION_CALL = 1n << 252n;
const POST_INTERACTION_CALL = 1n << 251n;
const HAS_EXTENSION = 1n << 249n;
const EXPIRATION_OFFSET = 80n;
const NONCE_OFFSET = 120n;
const UINT40_MASK = (1n << 40n) - 1n;
const UINT160_MASK = (1n << 160n) - 1n;
/** The salt's high bits: random, so two orders never share a hash. */
const SALT_RANDOM_BITS = 96n;

export const PAUSED_REFUSAL = 'EnforcedPause';
/** The contract's refusals that describe the loan, not the deployment: named
 *  on the run's line in these words, and tried again on a later run. */
export const LOAN_REFUSALS: ReadonlyMap<string, string> = new Map([
  ['GraceSaleNotInGrace', 'not in its grace period at the current block'],
  ['GraceSaleOptedOut', 'the holder opted out of a sale by anyone'],
  ['GraceSaleNotAllowed', 'its terms do not allow a sale before default'],
  ['GraceSaleUnsupportedLoan', 'not an ERC-20 loan on ERC-20 collateral'],
  ['InvalidLoanStatus', 'no longer active'],
  ['GraceSaleDefaultRefused', 'the default would be refused now, so no order is posted'],
  ['GraceSaleNothingToSell', 'nothing of its collateral is left to sell, or it has no value in the lent asset'],
  ['GraceSalePriceDistrusted', 'a price it needs is missing or not trusted now'],
  ['GraceSalePairNotCalm', 'the pair moved too far against the last hourly checkpoints'],
  ['GraceSaleSequencerRecovering', 'the network is recovering from a sequencer outage'],
  ['IntentAlreadyCommitted', 'another order is already live on the loan'],
  ['IntentOrderHashAlreadyInUse', 'the order hash is taken; a fresh salt is drawn next run'],
  ['IntentMakerTraitsMismatch', 'the order fields did not match at the current block (a moved grace end, or a nonce the vault used); rebuilt next run'],
]);

/** A random draw of `bits` bits. Injected so a run is testable. */
export type RandomBits = (bits: bigint) => bigint;

/** What the agent answered for one order, or why its answer is not known. */
export type HandoffOutcome = GraceHandoff | { status: 'unknown'; reason: string };

/** Hands a posted order to the agent and says what became of it. Never
 *  throws. */
export type OrderHandoff = (chainId: number, diamond: Address, posted: PostedOrder) => Promise<HandoffOutcome>;

/** What one chain's run reads and signs with. Injected so a run is testable. */
export interface GraceSaleDeps {
  /** Deadline-bound client: single reads and simulations. */
  client: PublicClient;
  /** Plain client for the batched reads, which carry the deadline themselves. */
  readClient: PublicClient;
  context: () => KeeperContext | null;
  sendDeadline: number;
  /** Which window of the active list and which candidates this run takes. */
  visit: number;
  random: RandomBits;
  /** The agent hand-off, or why there is none (the agent not configured). */
  handoff: OrderHandoff | { unavailable: string };
}

/** One landed post, from its own event. */
export interface PostedOrder {
  loanId: bigint;
  orderHash: Hex;
  lot: bigint;
  /** The lot's guarded value it falls from; 0 when it sits at the floor. */
  startPrice: bigint;
  endTime: bigint;
  route: number;
  sizing: number;
  txHash: Hex;
}

/** What a run did on one chain: its log line's figures, and what tests read. */
export interface GraceSaleReport {
  chainId: number;
  skipped?: string;
  window: ScanWindow | null;
  /** Loans in the window the call can apply to by their record. */
  applicable: number;
  /** Of those, loans in grace with no live order and no opt-out. */
  candidates: number;
  posted: PostedOrder[];
  /** Posts that landed whose event was not in the receipt read. */
  landedUnread: bigint[];
  /** Loans in grace that already carry a live order. */
  live: bigint[];
  /** Loans in grace whose holder opted out. */
  optedOut: bigint[];
  /** Loans the contract declined for a reason of the loan's own. */
  declined: string[];
  /** Candidates left for a later run by MAX_ATTEMPTS_PER_RUN. */
  deferred: number;
  /** What became of each order handed to the agent. */
  handoffs: { orderHash: Hex; outcome: HandoffOutcome }[];
  /** Why no hand-off was tried this run, when none could be. */
  handoffUnavailable: string | null;
  refused: Map<string, string>;
  unread: Map<string, string>;
  stopped: string | null;
}

export async function runGraceSale(env: Env, tick: PassTick): Promise<void> {
  if (!passIsArmed(env, 'graceSale', 'GRACE_SALE_ENABLED')) return;
  const sendDeadline = tick.deadlineMs;
  const visit = Math.floor((tick.scheduledTimeMs ?? Date.now()) / (PASS_CADENCE_SEC * 1000));
  const chains = getChainConfigs(env).filter((c) => c.diamond);
  const post = agentPostOf(env);
  const handoff: GraceSaleDeps['handoff'] = post
    ? agentHandoff(post)
    : { unavailable: 'the agent is not configured (AGENT_ORIGIN or KEEPER_AGENT_TOKEN unset), so whether a posted order reaches the book is not known here' };
  // Chains side by side (runWindow.ts, rule 1): each has its own nonce lane.
  await Promise.all(
    chains.map(async (chain: ChainConfig) => {
      try {
        const plain = readClient(chain.providers);
        const client = deadlineClient(plain, sendDeadline);
        const report = await graceSaleOnce(chain.id, chain.diamond as Address, {
          client,
          readClient: plain,
          context: () => buildKeeperContext(env, chain, client, { notAfterMs: sendDeadline }),
          sendDeadline,
          visit,
          random: cryptoRandomBits,
          handoff,
        });
        console.log(describeReport(report));
      } catch (err) {
        console.error(`[keeper] graceSale chain=${chain.id} failed: ${shortErr(err)}`);
      }
    }),
  );
}

/** The agent hand-off over the keeper route. A request that failed or a body
 *  that is not the agent's answer leaves the order's state unknown: the agent
 *  may or may not have it. */
export function agentHandoff(post: AgentPost): OrderHandoff {
  return async (chainId, diamond, o) => {
    try {
      const body = await post(HANDOFF_PATH, chainId, diamond, {
        kind: HANDOFF_KIND,
        loanId: o.loanId.toString(),
        orderHash: o.orderHash,
        txHash: o.txHash,
      });
      return parseGraceHandoff(body, o.orderHash) ?? { status: 'unknown', reason: 'the agent answered in another form' };
    } catch (err) {
      // The error's typed fields, not its message: the message carries the
      // agent's own reply text, which a log line must not repeat.
      if (err instanceof AgentRequestFailed) {
        return { status: 'unknown', reason: `agent ${HANDOFF_PATH} ${err.status === 0 ? 'unanswered' : `answered ${err.status}`}` };
      }
      return { status: 'unknown', reason: shortErr(err) };
    }
  };
}

/** `bits` random bits from the platform's CSPRNG. */
export function cryptoRandomBits(bits: bigint): bigint {
  const bytes = new Uint8Array(Number((bits + 7n) / 8n));
  crypto.getRandomValues(bytes);
  let v = 0n;
  for (const b of bytes) v = (v << 8n) | BigInt(b);
  return v & ((1n << bits) - 1n);
}

/** The order fields `postGraceSaleByAnyone` requires for `deadline` and
 *  `extension`, with a fresh nonce and salt. Exported for tests. */
export function orderFields(deadline: bigint, extension: Hex, random: RandomBits): { salt: bigint; makerTraits: bigint } {
  const makerTraits =
    NO_PARTIAL_FILLS |
    PRE_INTERACTION_CALL |
    POST_INTERACTION_CALL |
    HAS_EXTENSION |
    ((random(40n) & UINT40_MASK) << NONCE_OFFSET) |
    ((deadline & UINT40_MASK) << EXPIRATION_OFFSET);
  const salt = ((random(SALT_RANDOM_BITS) & ((1n << SALT_RANDOM_BITS) - 1n)) << 160n) | (BigInt(keccak256(extension)) & UINT160_MASK);
  return { salt, makerTraits };
}

/** The words the line uses for each status, in the order it states them. */
const HANDOFF_WORDS = [
  ['acknowledged', 'book-acknowledged'],
  ['sent', 'book-pending'],
  ['failed', 'book-failed'],
  ['ended', 'order-ended'],
  ['unknown', 'book-unknown'],
] as const satisfies readonly (readonly [HandoffOutcome['status'], string])[];

/** Why an order is where it is, and what happens next, by the agent's answer. */
function handoffNote(o: HandoffOutcome): string {
  if (o.status === 'unknown') return `(${o.reason})`;
  if (o.status === 'acknowledged' || o.status === 'ended') return '';
  // A code, by its form: the answer's text is never repeated as it came.
  const reason = o.lastError === null ? 'no answer from the book yet' : /^[a-z0-9_]{1,40}$/.test(o.lastError) ? o.lastError : 'a reason of another form';
  const standing = (GRACE_STANDING_BLOCKS as readonly string[]).includes(o.lastError ?? '');
  return `(${reason}${standing ? ', needs an operator' : ''}; ${o.willRetry ? 'the agent sends it again' : 'nothing sends it again by itself'})`;
}

/** Each status some order has, with those orders. */
function describeHandoffs(handoffs: GraceSaleReport['handoffs']): string[] {
  return HANDOFF_WORDS.flatMap(([status, words]) => {
    const those = handoffs.filter((h) => h.outcome.status === status);
    return those.length > 0 ? [`${words}=${those.map((h) => `${h.orderHash}${handoffNote(h.outcome)}`).join(',')}`] : [];
  });
}

/** `LibDefaultRoute.Route`, in order: what the default would do after an
 *  order posted by anyone. */
const DEFAULT_ROUTES = ['sale', 'in-kind', 'refused', 'last-resort'] as const;

/** The route an order was posted under, in words; a number this list does not
 *  know is shown as it is. */
export function routeName(route: number): string {
  return DEFAULT_ROUTES[route] ?? `unknown(${route})`;
}

/** The run's one line for a chain. */
export function describeReport(r: GraceSaleReport): string {
  if (r.skipped) return `[keeper] graceSale chain=${r.chainId}: not worked this run: ${r.skipped}`;
  const posted = r.posted.map((p) => `${p.loanId}(order=${p.orderHash} lot=${p.lot} start=${p.startPrice} route=${routeName(p.route)} sizing=${p.sizing})`).join(',') || 'none';
  const parts = [
    `[keeper] graceSale chain=${r.chainId}`,
    ...(r.window ? [`window=${r.window.index + 1}/${r.window.count} of ${r.window.total} active`] : []),
    `applicable=${r.applicable}`,
    `candidates=${r.candidates}`,
    `posted=${posted}`,
    ...(r.landedUnread.length > 0 ? [`landed-order-unread=${r.landedUnread.join(',')}`] : []),
    ...(r.live.length > 0 ? [`order-live=${r.live.join(',')}`] : []),
    ...(r.optedOut.length > 0 ? [`opted-out=${r.optedOut.join(',')}`] : []),
    ...(r.declined.length > 0 ? [`declined=${r.declined.join('; ')}`] : []),
    ...(r.deferred > 0 ? [`deferred=${r.deferred} (taken on later runs)`] : []),
    ...describeHandoffs(r.handoffs),
    ...(r.handoffUnavailable && r.posted.length > 0 ? [`handoff-unavailable=${r.handoffUnavailable}`] : []),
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

/** Why the call cannot apply to a loan, from its own record; null when it
 *  can. These mirror the contract's first checks only so the pass does not
 *  spend reads every run on loans they rule out for good; the contract
 *  still decides every loan that passes them. */
export function notApplicable(loan: LoanDetails): string | null {
  if (Number(loan.status) !== LOAN_ACTIVE) return 'no longer active';
  if (Number(loan.assetType) !== ASSET_ERC20 || Number(loan.collateralAssetType) !== ASSET_ERC20) {
    return 'not an ERC-20 loan on ERC-20 collateral';
  }
  if (!loan.allowsPrepayListing) return 'its terms do not allow a sale before default';
  return null;
}

/** One chain's run. Exported for tests. */
export async function graceSaleOnce(chainId: number, diamond: Address, deps: GraceSaleDeps): Promise<GraceSaleReport> {
  const sender = new StepSender(
    {
      pass: 'graceSale',
      abi: ABI,
      maxSends: MAX_SENDS_PER_RUN,
      receiptTimeoutMs: RECEIPT_TIMEOUT_MS,
      races: new Set(),
      pausedRefusal: PAUSED_REFUSAL,
      unrecorded: new Set(LOAN_REFUSALS.keys()),
      describe: (s) => `loan ${s}`,
      spends: 'the gas',
    },
    { chainId, context: deps.context, sendDeadline: deps.sendDeadline },
  );
  const report: GraceSaleReport = {
    chainId,
    window: null,
    applicable: 0,
    candidates: 0,
    posted: [],
    landedUnread: [],
    live: [],
    optedOut: [],
    declined: [],
    deferred: 0,
    handoffs: [],
    handoffUnavailable: 'unavailable' in deps.handoff ? deps.handoff.unavailable : null,
    refused: sender.refused,
    unread: sender.unread,
    stopped: null,
  };
  // Each read stage stops early enough to leave the stages after it their
  // time (runWindow.ts, rule 3): the per-loan grace reads by the read cutoff,
  // which reserves the sends' time; the loan records a stage reserve before
  // that; the window scan a stage reserve before those.
  const readCutoff = readCutoffMs(deps.sendDeadline);
  const detailsCutoff = priorStageCutoffMs(readCutoff);
  const scanCutoff = priorStageCutoffMs(detailsCutoff);
  const scanCall = <T>(what: string, work: () => Promise<T>) => boundedCall(scanCutoff, what, work);
  const read = <T>(functionName: string, args: readonly unknown[] = []) =>
    scanCall(functionName, () => deps.client.readContract({ address: diamond, abi: ABI, functionName, args }) as Promise<T>);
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
      `graceSale ${label}`,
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

    // 1. The switch and the extension.
    let enabled: boolean;
    let extension: Hex;
    try {
      [enabled, extension] = await Promise.all([read<boolean>('graceSaleEnabled'), read<Hex>('graceSaleExtension')]);
    } catch (err) {
      if (err instanceof PastRunDeadline) throw err;
      return { ...report, skipped: `the grace-sale switch or extension could not be read (${shortErr(err)})` };
    }
    if (!enabled) return { ...report, skipped: 'grace-period sales are switched off on this chain, so no order can be posted' };

    // 2. One window, and the time of its block.
    const scan = await sharedActiveWindow(deps.readClient, diamond, deps.visit, scanCutoff, LOANS_PER_RUN);
    report.window = scan.window;
    if (scan.ids.length === 0) return report;
    const at = { blockNumber: scan.blockNumber, round: scan.window.round };
    const now = scan.blockTime;

    // 3. Which loans the call can apply to by their record.
    const details = await many('getLoanDetails', scan.ids, 'details', at, detailsCutoff);
    const applicable: bigint[] = [];
    let detailsUnread = 0;
    scan.ids.forEach((id, i) => {
      const loan = details[i] as LoanDetails | undefined;
      if (loan === undefined) detailsUnread += 1;
      else if (notApplicable(loan) === null) applicable.push(id);
    });
    if (detailsUnread > 0) sender.noteUnread('scan', `the loan records of ${detailsUnread} loan(s) in the window`);
    report.applicable = applicable.length;
    if (applicable.length === 0) return report;

    // 4. The contract's window and any live order, at the same block.
    const [windows, views] = await Promise.all([
      many('graceSaleWindow', applicable, 'windows', at, readCutoff),
      many('getGraceSale', applicable, 'orders', at, readCutoff),
    ]);
    const candidates: { id: bigint; deadline: bigint }[] = [];
    applicable.forEach((id, i) => {
      const w = windows[i] as readonly [bigint, bigint, bigint, boolean, boolean, bigint] | undefined;
      const v = views[i] as { live: boolean } | undefined;
      if (w === undefined || v === undefined) {
        sender.noteUnread(`graceSale:${id}`, 'its grace window or live order');
        return;
      }
      const [dueAt, graceEnd, deadline, , optedOut] = w;
      if (!(dueAt < now && now < graceEnd)) return;
      if (v.live) report.live.push(id);
      else if (optedOut) report.optedOut.push(id);
      else candidates.push({ id, deadline });
    });
    report.candidates = candidates.length;

    // 5. The contract decides.
    const { picked, deferred } = pickBatch(candidates, scan.window.round, MAX_ATTEMPTS_PER_RUN);
    report.deferred = deferred.length;
    for (const { id, deadline } of picked) {
      if (sender.stopped) break;
      const { salt, makerTraits } = orderFields(deadline, extension, deps.random);
      // eslint-disable-next-line no-await-in-loop
      const res = await sender.call('graceSale', String(id), 'postGraceSaleByAnyone', [id, salt, makerTraits, extension]);
      if (res === 'landed') {
        const receipt = sender.receipt;
        const ev = receipt ? postedEvent(diamond, id, receipt.transactionHash, receipt.logs) : null;
        if (ev === null) {
          report.landedUnread.push(id);
          continue;
        }
        report.posted.push(ev);
        if (!('unavailable' in deps.handoff)) {
          // eslint-disable-next-line no-await-in-loop
          report.handoffs.push({ orderHash: ev.orderHash, outcome: await deps.handoff(chainId, diamond, ev) });
        }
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

/** The order a landed post made, from its receipt's `GraceSaleOrderPosted`. */
export function postedEvent(
  diamond: Address,
  loanId: bigint,
  txHash: Hex,
  logs: readonly { address: Address; data: Hex; topics: readonly Hex[] }[],
): PostedOrder | null {
  for (const log of logs) {
    if (log.address.toLowerCase() !== diamond.toLowerCase()) continue;
    let ev;
    try {
      ev = decodeEventLog({ abi: GraceSaleFacetABI as Abi, data: log.data, topics: log.topics as [Hex, ...Hex[]] });
    } catch {
      continue;
    }
    if (ev.eventName !== 'GraceSaleOrderPosted') continue;
    const a = ev.args as unknown as Record<string, unknown>;
    if (a.loanId !== loanId || a.byAnyone !== true) continue;
    return {
      loanId,
      orderHash: a.orderHash as Hex,
      lot: a.lot as bigint,
      startPrice: a.startPrice as bigint,
      endTime: BigInt(a.endTime as bigint | number),
      route: Number(a.route),
      sizing: Number(a.sizing),
      txHash,
    };
  }
  return null;
}
