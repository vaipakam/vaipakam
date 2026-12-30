/**
 * apps/keeper — the exit instruction runner (#3752).
 *
 * The holder of a borrower position may leave an EXIT instruction on a loan
 * (`ExitInstructionSettingsFacet`): when the health factor falls below the
 * holder's level, sell the least collateral that repays the whole debt and
 * close the loan (`runExit`, form CLOSE), or the least that brings the health
 * factor back to the holder's target and keep the loan open (`runReduce`,
 * form REDUCE). Either executor is open to any caller. The caller supplies
 * only the swap routes to try; the amount, the price floor and the settlement
 * are fixed by the loan and the holder's settings, and the caller receives
 * nothing. Unrun, the instruction does nothing, and the loan drifts on to an
 * HF liquidation the holder set the instruction to avoid. This pass is the
 * keeper's backing for both executors. The contract's preview is the rule;
 * nothing here re-derives a level, a size or a floor.
 *
 * Every minute (the instruction exists to act before a liquidation, which
 * runs every minute), on every chain with a Diamond, side by side:
 *
 *   1. One window of the active-loan list (`activeLoanWindow.ts`), and
 *      `previewExit` for each loan in it, at one pinned block, read as the
 *      exit itself would read its prices (`closeOutRead.ts`). A loan is DUE
 *      when the preview says so: an instruction in force, no skip, the health
 *      factor below the level, inside the repayment window and past a
 *      reduction's interval. A loan with an instruction that the contract
 *      would skip now is counted by reason and not sent: the platform-wide
 *      pause, a price or health factor that cannot be read, a locked or
 *      replaced account, a market that is not calm, a price resting on one
 *      source while the holder kept the calm wait, a top-up that must act
 *      first, and the rest of `LibStandingInstructions.SKIP_*`. A pause of the
 *      loan's lending or collateral asset is NOT a reason: the exit is a
 *      pre-set repayment from collateral and opens nothing, so it runs under
 *      an asset pause as the manual repay-with-collateral route does
 *      (#3887). This pass reads no asset pause at all.
 *   2. One send per chain per run. An attempt that sends nothing lets the next
 *      due loan be tried in the same run, up to MAX_ATTEMPTS_PER_RUN, while
 *      the requests and the time for one remain. No send of this keeper's may
 *      still be pending; then at one block the preview again (still due, and
 *      the size and floor the route is quoted for) and the instruction's form
 *      (`borrowingOf` → `getExitInstruction(...).inForce.form`: CLOSE calls
 *      `runExit`, REDUCE calls `runReduce`, which itself closes when the
 *      reduction would retire the whole principal), and the route quoted for
 *      the preview's collateral at the holder's tolerance. Then THE GATE, at
 *      one fresh block taken after the quote: the preview, the form and the
 *      loan once more, and a simulation of the exact call. The contract sizes
 *      the sale itself, so the simulation is also what says the quoted amount
 *      still fits. The simulation is the authority: a run whose routes
 *      all fail reverts, and one the contract would skip at that block emits
 *      its skip and changes nothing, which the simulation's result does not
 *      tell apart from a run, so the preview at the same block is what rules
 *      it out.
 *   3. Submit in the account's submission slot. The receipt is not awaited;
 *      the next run's preview says whether it landed.
 *
 * What stays uncovered is the gap between the gate and inclusion: the size
 * of a close grows with the interest accrued in that gap, and the price can
 * move. A run that no longer fits reverts at inclusion and costs the keeper
 * the gas; the next run quotes it again.
 *
 * A loan under water (health factor below 1) is not left to the liquidator:
 * the holder's instruction is the cheaper close for them (no liquidation
 * bonus), so whichever of the two lands first closes the loan and the other's
 * simulation then refuses it.
 *
 * Gated by KEEPER_ENABLED + EXIT_RUNNER_ENABLED. The pass sells a borrower's
 * collateral on their own instruction, so it gets its own flag and is dark
 * until an owner arms it.
 */

import { encodeFunctionData, type Abi, type Address, type Hex, type PublicClient, type WalletClient } from 'viem';
import { refusalName } from './refusalBytes';
import { BorrowingFacetABI, ExitInstructionFacetABI, ExitInstructionSettingsFacetABI } from '@vaipakam/contracts/abis';
import { isRevert, revertErrorName } from '@vaipakam/lib/contractRevert';
import { describeFailure, summarizeFailure } from '@vaipakam/lib/errorDescription';
import type { ChainConfig, Env } from './env';
import { getChainConfigs } from './env';
import { buildKeeperContext, passIsArmed, subStepArmed, type KeeperContext } from './keeper';
import { deadlineFetch, PastRunDeadline, readPhaseClient } from './batchRead';
import { readCutoffMs } from './runWindow';
import { createSubrequestBudget, type SubrequestBudget } from './subrequestBudget';
import { orchestrateServerQuotes, type ServerOrchestrationResult } from './serverQuotes';
import type { PassTick } from './passSchedule';
import { readActiveWindow, scanCutoffs, type ScanCutoffs, type ScanWindow } from './activeLoanWindow';
import { readLoan, readsBy, type GraceLoan, type Skipped } from './closeOut';
import { basketSkipReason, basketUnreadReason, collateralClass } from './basketGuard';
import { LoanSkips } from './loanSkips';
import { ENDLESS_HOLDS } from './saleHold';
import { BASKET_EXTRA_REQUESTS, basketRoutes, BASKET_SALE_ABI, judgeBasketStep, type BasketRoutes } from './basketSale';
import { reportScan } from './stepStatus';
import { attemptErrorReason, keeperTxPending, sendInSubmissionSlot } from './keeperSend';
import { rotate, walkFrom } from './rotate';
import { ItemTurns, turnsOf } from './itemTurns';
import { readClient } from './providers';
import { gateOf, withAttempt } from './attempt';
import { answeredAsBasket, answerOf, pageAsCloseOut, readAsCloseOut, singleAsset } from './closeOutRead';

export const ABI: Abi = [
  ...(ExitInstructionFacetABI as Abi),
  ...(ExitInstructionSettingsFacetABI as Abi),
  ...(BorrowingFacetABI as Abi),
] as Abi;

/** Every minute: the instruction exists to act before a liquidation. */
export const PASS_CADENCE_SEC = 60;

/** Attempts per chain per run: each is a route build and a simulation, and the
 *  first that sends ends the run ({@link attemptInTurn}). A due loan tried and
 *  still due goes after the others (`itemTurns.ts`), so the ones not taken have
 *  the next runs. */
export const MAX_ATTEMPTS_PER_RUN = 3;

/** What must be left of the run's requests to start another attempt. */
export const ATTEMPT_REQUESTS = 15;

/** Requests one chain's run may make, all told: the grace-default pass's
 *  rule and figure. A run that reaches it stops before sending. */
export const SUBREQUEST_BUDGET = 40;

/** How long the caller's deadline (`validUntil`) runs past the gate block. */
export const VALID_FOR_SEC = 300n;

/** `LibVaipakam.EXIT_FORM_*`. */
export const EXIT_FORM = { None: 0, Close: 1, Reduce: 2 } as const;

/** LibVaipakam.AssetType.ERC20. */
const ASSET_TYPE_ERC20 = 0;

/** `LibStandingInstructions.SKIP_*`, as the run line names them. */
export const SKIP_NAMES: ReadonlyMap<number, string> = new Map([
  [1, 'holder-changed'],
  [2, 'reserve-empty'],
  [3, 'reserve-short'],
  [4, 'loan-busy'],
  [5, 'price-unavailable'],
  [6, 'platform-paused'],
  [7, 'account-locked'],
  [8, 'not-consolidated'],
  [9, 'leg-refused'],
  [10, 'sanctioned'],
  [11, 'not-calm'],
  [12, 'no-checkpoint'],
  [13, 'cannot-cover'],
  [14, 'top-up-first'],
  [15, 'newly-held'],
  [16, 'one-price-source'],
]);

export function skipName(code: number): string {
  return SKIP_NAMES.get(code) ?? `skip-${code}`;
}

export const BUDGET_SPENT = `subrequest-budget-spent (cap ${SUBREQUEST_BUDGET}; tried again on a later run)`;

/** The fields of `previewExit` this pass reads. */
export interface ExitPreview {
  set: boolean;
  due: boolean;
  skip: number;
  form: number;
  healthFactor: bigint;
  collateralToSell: bigint;
  minProceeds: bigint;
  toleranceBps: number;
  /** A basket preview's own refusal, by name: the run would revert so. */
  refused?: string;
}

export function toPreview(raw: unknown): ExitPreview {
  const v = raw as {
    set: boolean;
    due: boolean;
    skip: number | bigint;
    form: number | bigint;
    healthFactor: bigint;
    collateralToSell: bigint;
    minProceeds: bigint;
    toleranceBps: number | bigint;
  };
  return {
    set: v.set,
    due: v.due,
    skip: Number(v.skip),
    form: Number(v.form),
    healthFactor: BigInt(v.healthFactor),
    collateralToSell: BigInt(v.collateralToSell),
    minProceeds: BigInt(v.minProceeds),
    toleranceBps: Number(v.toleranceBps),
  };
}

/** `previewBasketExit`, as the same preview. A basket sells leg by leg, so it
 *  has no single amount or floor (both read 0). */
export function toBasketPreview(raw: unknown): ExitPreview {
  const v = raw as { refusal?: Hex } & Record<string, unknown>;
  const refusal = v.refusal !== undefined && v.refusal !== '0x' ? v.refusal : null;
  return {
    ...toPreview({ ...v, collateralToSell: 0n, minProceeds: 0n }),
    ...(refusal === null ? {} : { refused: refusalName(refusal) ?? refusal.slice(0, 10) }),
  };
}

/** What one window's previews say. Pure. */
export function sortPreviews(ids: readonly bigint[], read: (id: bigint) => ExitPreview | undefined): {
  due: bigint[];
  /** Each due loan's previewed health factor, which orders the attempts. */
  dueHealth: Map<bigint, bigint>;
  set: number;
  skips: Map<string, bigint[]>;
  unread: bigint[];
} {
  const due: bigint[] = [];
  const dueHealth = new Map<bigint, bigint>();
  const skips = new Map<string, bigint[]>();
  const unread: bigint[] = [];
  let set = 0;
  for (const id of ids) {
    const v = read(id);
    if (v === undefined) {
      unread.push(id);
      continue;
    }
    if (!v.set) continue;
    set += 1;
    if (v.due) {
      due.push(id);
      dueHealth.set(id, v.healthFactor);
    }
    else if (v.skip !== 0 || v.refused !== undefined) {
      const k = v.skip !== 0 ? skipName(v.skip) : `refused-${v.refused}`;
      skips.set(k, [...(skips.get(k) ?? []), id]);
    }
  }
  return { due, set, skips, unread, dueHealth };
}

/**
 * The run's attempts, at most `width`: the due loans closest to liquidation
 * first, by previewed health factor, lowest first (BorrowingDesign §5,
 * ExitBeforeLiquidationDesign §4.1). Equal health factors keep the run's
 * rotation, so a capped run does not always serve the same loan among equals.
 * A loan with no health factor read sorts last. `turns` then puts a loan tried
 * lately after those that were not: an exit no route can fill at its holder's
 * tolerance stays due and closest to liquidation, and would otherwise take
 * every run's attempt. Every second attempt goes to the due loan that has
 * waited longest, so no number of exits below it keeps one out.
 */
export function pickDueByHealth(
  due: readonly bigint[],
  healthOf: (id: bigint) => bigint | undefined,
  round: number,
  width: number,
  turns: ItemTurns = new ItemTurns(),
): { picked: bigint[]; deferred: bigint[] } {
  // The rotation the capped batch has always taken (`pickBatch`, rotate.ts).
  const rotated = due.length <= width ? [...due] : rotate(due, round * width);
  const rank = new Map(rotated.map((id, i) => [id, i]));
  const byHealth = [...rotated].sort((a, b) => {
    const ha = healthOf(a);
    const hb = healthOf(b);
    if (ha !== hb) {
      if (ha === undefined) return 1;
      if (hb === undefined) return -1;
      return ha < hb ? -1 : 1;
    }
    return (rank.get(a) ?? 0) - (rank.get(b) ?? 0);
  });
  const ordered = turns.alternate(byHealth, String);
  return { picked: ordered.slice(0, width), deferred: ordered.slice(width) };
}

/** The executor an instruction form calls, or null for no instruction. */
export function executorFor(form: number): 'runExit' | 'runReduce' | null {
  if (form === EXIT_FORM.Close) return 'runExit';
  if (form === EXIT_FORM.Reduce) return 'runReduce';
  return null;
}

/** A skip; `keeperBusy` when an unmined send of the keeper's own stopped it
 *  before the loan was looked at. */
type ExitSkipped = Skipped & { keeperBusy?: true };

/** What happened to one candidate: the log line, and what tests assert. */
export type ExitOutcome =
  | { kind: 'submitted'; tx: string; fn: string; sell: bigint; calls: number; basket?: string }
  | { kind: 'unconfirmed'; tx: string; fn: string; sell: bigint; calls: number; basket?: string; reason: string }
  | ExitSkipped;

/** Everything one loan's attempt needs, injected so the decision is testable
 *  without an RPC. */
export interface ExitDeps {
  client: PublicClient;
  wallet: WalletClient;
  diamond: Address;
  chainId: number;
  notAfterMs: number;
  readCutoff: number;
  /** The client and wallet over an attempt's client (`attempt.ts`). */
  over?: KeeperContext['over'];
  /** Builds the try-list for a sale of `sell` of the collateral at the
   *  holder's tolerance, reading through `reads` (the attempt's client) and
   *  making no request at or after `cutoff`. */
  buildRoute: (loan: GraceLoan, sell: bigint, toleranceBps: number, cutoff: number, reads: PublicClient) => Promise<ServerOrchestrationResult>;
  /** Quotes a basket loan's legs, or null while basket servicing is off. */
  basket: BasketRoutes | null;
}

export async function runExitRunner(env: Env, tick: PassTick): Promise<void> {
  if (!passIsArmed(env, 'exitRunner', 'EXIT_RUNNER_ENABLED')) return;
  const chains = getChainConfigs(env).filter((c) => c.diamond);
  // The tick's SCHEDULED time, not the clock: a late delivery must not repeat
  // or skip a window.
  const visit = Math.floor((tick.scheduledTimeMs ?? Date.now()) / (PASS_CADENCE_SEC * 1000));
  // Chains side by side (runWindow.ts, rule 1): each has its own nonce lane
  // and its own request budget.
  await Promise.all(
    chains.map(async (chain) => {
      let basketArmed: boolean | null = null;
      const observedAt = Math.floor(Date.now() / 1000);
      try {
        await processChain(env, chain, visit, tick.deadlineMs, (armed) => {
          basketArmed = armed;
        });
      } catch (err) {
        // Described, never stringified: a transport error carries the RPC URL.
        console.error(`[keeper] exitRunner chain=${chain.id} failed: ${describeFailure(err)}`);
      }
      // After the attempt, so the write never spends its time.
      if (basketArmed !== null) {
        await reportScan(env.DB, chain.id, chain.diamond as string, 'basket exit', observedAt, basketArmed, null, PASS_CADENCE_SEC);
      }
    }),
  );
}

async function processChain(
  env: Env,
  chain: ChainConfig,
  visit: number,
  deadlineMs: number,
  /** Told whether baskets are served, once the scan is read. */
  onScan: (basketArmed: boolean) => void,
): Promise<void> {
  const budget = createSubrequestBudget(SUBREQUEST_BUDGET);
  const client = readClient(chain.providers, { fetchFn: budget.fetch });
  const ctx = buildKeeperContext(env, chain, client, { notAfterMs: deadlineMs, fetchFn: budget.fetch });
  if (!ctx) return;
  const keeper = ctx.wallet.account?.address;
  if (!keeper) return;
  const spent = () => `requests=${budget.spent()}/${budget.limit}`;
  const readCutoff = readCutoffMs(ctx.notAfterMs);

  let scan: Awaited<ReturnType<typeof findDue>>;
  try {
    scan = await findDue(client, ctx.diamond, chain.id, visit, scanCutoffs(readCutoff));
  } catch (err) {
    if (err instanceof PastRunDeadline) {
      console.log(`[keeper] exitRunner chain=${chain.id} scan stopped: the active-loan window was not read by its stage cutoff ${spent()}`);
      return;
    }
    if (!budget.exhausted()) throw err;
    console.log(`[keeper] exitRunner chain=${chain.id} scan stopped: ${BUDGET_SPENT} ${spent()}`);
    return;
  }
  const { due: allDue, dueHealth, set, skips, unread, baskets, basketUnread, window } = scan;
  const basketDeps = subStepArmed(env, 'exitRunner', 'basket exit', 'BASKET_SERVICING_ENABLED')
    ? basketRoutes(env, {
        chainId: chain.id,
        diamond: ctx.diamond,
        keeper,
        fetchFn: budget.fetch,
        onPrepare: () => budget.allow(BASKET_EXTRA_REQUESTS),
      })
    : null;
  onScan(basketDeps !== null);
  // While baskets are not served, one of theirs must not take an attempt from
  // a loan that can be.
  const due = basketDeps === null ? allDue.filter((id) => !baskets.has(id)) : allDue;
  // #4537 D1: basket skips are kept through the run and alerted once at its end.
  const loanSkips = new LoanSkips('exitRunner', chain.id);
  for (const [id, why] of basketUnread) loanSkips.note(id, basketUnreadReason('exit instruction preview', why));
  if (basketDeps === null) {
    for (const id of allDue) {
      const legs = baskets.has(id) ? basketSkipReason({ kind: 'basket', legs: null }, 'exit instruction run') : null;
      if (legs !== null) loanSkips.note(id, legs);
    }
  }
  const flushBasket = async (): Promise<string> => {
    if (loanSkips.size === 0) return '';
    const alerted = await loanSkips.flush(env, ctx.notAfterMs);
    return ` loan-skips=${loanSkips.size}(${alerted})`;
  };
  const where = `chain=${chain.id} window=${window.index + 1}/${window.count} active=${window.total}`;
  const skipNote = [...skips].map(([k, ids]) => `${k}:${ids.join(',')}`).join(' ');
  const head = `[keeper] exitRunner ${where} with-exit=${set} due=${due.length}${skipNote ? ` contract-skips ${skipNote}` : ''}${unread.length > 0 ? ` preview-unread=${unread.join(',')}` : ''}${basketDeps === null && allDue.length > due.length ? ` baskets-not-served=${allDue.filter((id) => baskets.has(id)).join(',')}` : ''}`;
  if (due.length === 0) {
    console.log(`${head}${await flushBasket()} ${spent()}`);
    return;
  }

  const deps: ExitDeps = {
    client,
    wallet: ctx.wallet,
    diamond: ctx.diamond,
    chainId: chain.id,
    notAfterMs: ctx.notAfterMs,
    readCutoff,
    over: ctx.over,
    buildRoute: (loan, sell, toleranceBps, cutoff, reads) =>
      orchestrateServerQuotes(env, readPhaseClient(reads, cutoff), {
        chainId: chain.id,
        diamond: ctx.diamond,
        sellToken: loan.collateralAsset,
        buyToken: loan.principalAsset,
        sellAmount: sell,
        txOrigin: keeper,
        slippageBps: toleranceBps,
        fetchFn: deadlineFetch(budget.fetch, cutoff),
      }),
    basket: basketDeps,
  };

  const turns = turnsOf('exitRunner', chain.id, ctx.diamond, { everyMs: PASS_CADENCE_SEC * 1000, windows: window.count });
  const { picked, deferred } = pickDueByHealth(due, (id) => dueHealth.get(id), window.round, MAX_ATTEMPTS_PER_RUN, turns);
  const { tried, left } = await attemptInTurn(picked, turns, budget, readCutoff, (loanId) => attemptExit(deps, loanId));
  for (const { loanId, outcome } of tried) if (outcome.kind === 'skipped') loanSkips.note(loanId, outcome.reason, outcome.held);
  const waiting = [...left, ...deferred];
  console.log(
    [
      head,
      ...(waiting.length > 0 ? [`left-for-later-runs=${waiting.join(',')}`] : []),
      tried.map(({ loanId, outcome }) => describeOutcome(loanId, outcome)).join('; '),
      (await flushBasket()).trimStart(),
      spent(),
    ].filter((part) => part !== '').join(' '),
  );
}

/**
 * Try `picked` in order until one attempt sends (or may have sent), the
 * keeper's own unmined send stops the run, or too little is left for another.
 *
 * The first attempt always starts while there is time. A later one starts only
 * with {@link ATTEMPT_REQUESTS} left, and one the run's requests or time cut
 * short all the same keeps its turn: it did not have a whole run to itself.
 */
export async function attemptInTurn(
  picked: readonly bigint[],
  turns: ItemTurns,
  budget: Pick<SubrequestBudget, 'limit' | 'spent' | 'exhausted'>,
  readCutoff: number,
  attempt: (loanId: bigint) => Promise<ExitOutcome>,
): Promise<{ tried: { loanId: bigint; outcome: ExitOutcome }[]; left: bigint[] }> {
  const tried: { loanId: bigint; outcome: ExitOutcome }[] = [];
  for (const [i, loanId] of picked.entries()) {
    const room = Date.now() < readCutoff && (i === 0 || budget.limit - budget.spent() >= ATTEMPT_REQUESTS);
    if (!room) break;
    let outcome: ExitOutcome;
    try {
      // eslint-disable-next-line no-await-in-loop
      outcome = await attempt(loanId);
    } catch (err) {
      outcome = { kind: 'skipped', reason: attemptErrorReason(err) };
    }
    const sent = outcome.kind !== 'skipped';
    // An unmined send of the keeper's own stops the run before the loan is
    // looked at, so the loan keeps its turn.
    const busy = outcome.kind === 'skipped' && outcome.keeperBusy === true;
    const cutShort = !sent && i > 0 && (budget.exhausted() || Date.now() >= readCutoff);
    if (!busy && !cutShort) turns.tried(String(loanId));
    if (!sent && budget.exhausted()) outcome = { kind: 'skipped', reason: BUDGET_SPENT };
    tried.push({ loanId, outcome });
    if (sent || busy) break;
  }
  return { tried, left: picked.slice(tried.length) };
}

export function describeOutcome(loanId: bigint, o: ExitOutcome): string {
  if (o.kind === 'submitted') return `loan=${loanId} submitted ${o.fn} tx=${o.tx} sell=${o.sell} calls=${o.calls}${o.basket ? ` basket ${o.basket}` : ''}`;
  if (o.kind === 'unconfirmed') {
    return `loan=${loanId} send-unconfirmed ${o.fn} tx=${o.tx} sell=${o.sell} calls=${o.calls}${o.basket ? ` basket ${o.basket}` : ''}: ${o.reason} (may or may not have been broadcast; later runs hold while it is pending)`;
  }
  return `loan=${loanId} skipped: ${o.reason}`;
}

/**
 * The window's loans whose exit is due now, everything read at one pinned
 * block. The window is read by `cutoffs.window` or not at all
 * (`PastRunDeadline`); the previews stop at `cutoffs.reads`, and a loan whose
 * chunk was not read is reported unread.
 */
export async function findDue(
  client: PublicClient,
  diamond: Address,
  chainId: number,
  visit: number,
  cutoffs: ScanCutoffs,
): Promise<
  ReturnType<typeof sortPreviews> & {
    /** The window's loans that answered as a basket. */
    baskets: Set<bigint>;
    /** Of those, the ones whose plan was refused, and why. */
    basketUnread: Map<bigint, string>;
    window: ScanWindow;
  }
> {
  const { ids, blockNumber, window } = await readActiveWindow(client, diamond, visit, cutoffs.window);
  // The walk starts elsewhere each run, so a cutoff that ends the reads partway
  // does not leave the same loans unread every time.
  const order = walkFrom(ids, window.round);
  const read = await pageAsCloseOut(
    client,
    diamond,
    order.map((id) => ({ id, kind: 'ExitPlan' })),
    `exitRunner chain=${chainId} exit plans`,
    blockNumber,
    cutoffs.reads,
  );
  // A basket answers through its own preview, in its own shape (#4537).
  const results = new Map(order.map((id, i) => [id, read[i]!]));
  const baskets = new Set(ids.filter((id) => answeredAsBasket(results.get(id)!)));
  const basketUnread = new Map<bigint, string>();
  for (const id of baskets) {
    const r = results.get(id)!;
    if (r.status === 'failure') basketUnread.set(id, summarizeFailure(r.error));
  }
  const sorted = sortPreviews(ids, (id) => {
    const r = results.get(id);
    if (r?.status !== 'success') return undefined;
    return baskets.has(id) ? toBasketPreview(r.result) : toPreview(r.result);
  });
  return { ...sorted, baskets, basketUnread, window };
}

/** One loan: pending send, preview and form, route, then the gate at one fresh
 *  block (preview, form and loan again, simulation), then the send. Never sends when a step cannot establish its
 *  answer, and reads nothing past the run's read cutoff. */
export function attemptExit(deps: ExitDeps, loanId: bigint): Promise<ExitOutcome> {
  return withAttempt(deps, { cutoffMs: deps.readCutoff }, (on) => exitOn(on, loanId));
}

async function exitOn(deps: ExitDeps, loanId: bigint): Promise<ExitOutcome> {
  const judged = await readsBy(deps.readCutoff, deps.client, (reads) => judgeExit(deps, reads, loanId));
  if (judged.kind === 'skipped') return judged;
  const { kind: _judged, data, ...what } = judged;
  const sent = await sendInSubmissionSlot(deps.wallet, deps.chainId, deps.notAfterMs, deps.diamond, data);
  return sent.kind === 'submitted'
    ? { kind: 'submitted', tx: sent.tx, ...what }
    : { kind: 'unconfirmed', tx: sent.tx, ...what, reason: sent.reason };
}

interface JudgedExit {
  kind: 'send';
  data: Hex;
  fn: string;
  sell: bigint;
  /** How many routes the call carries. */
  calls: number;
  basket?: string;
}

async function judgeExit(deps: ExitDeps, client: PublicClient, loanId: bigint): Promise<JudgedExit | ExitSkipped> {
  const { wallet, diamond } = deps;
  const keeper = wallet.account?.address;
  if (!keeper) return { kind: 'skipped', reason: 'no-keeper-account' };

  // A send from an earlier run may still be unmined; the exit then still
  // reads due, and a second run would revert once the first lands.
  const pending = await keeperTxPending(client, keeper, deps.chainId);
  if (pending !== null) return { kind: 'skipped', reason: pending, keeperBusy: true };

  const early = await readDueExit(client, diamond, loanId);
  if (early.kind === 'skipped') return early;
  if (early.kind === 'basket') return judgeBasketExit(deps, client, keeper, early);

  const { collateralToSell: quoted, toleranceBps, minProceeds } = early.preview;
  const route = await deps.buildRoute(early.loan, quoted, toleranceBps, deps.readCutoff, client);
  const routeNote = route.failed.length > 0 ? ` (failed: ${route.failed.join(',')})` : '';
  if (route.calls.length === 0) {
    return { kind: 'skipped', reason: `no-route sell=${quoted} floor=${minProceeds}${routeNote}` };
  }

  // THE FINAL GATE, pinned to one fresh block taken after the quote: the
  // price, the loan and the holder's settings can all have moved while the
  // venues were asked, and a run the contract would now skip succeeds while
  // doing nothing, which its simulation does not show.
  const gate = gateOf(client);
  const late = await readDueExit(gate, diamond, loanId);
  if (late.kind === 'skipped') return { kind: 'skipped', reason: `gate:${late.reason}` };
  if (late.kind === 'basket') return { kind: 'skipped', reason: 'gate:became-a-basket' };
  if (late.fn !== early.fn) return { kind: 'skipped', reason: `gate:form-changed (${early.fn}->${late.fn})` };
  if (late.preview.toleranceBps !== toleranceBps) {
    // The venues were asked for the old floor.
    return { kind: 'skipped', reason: `gate:tolerance-changed (${toleranceBps}->${late.preview.toleranceBps})` };
  }
  // The contract sizes the sale at the block it runs in and hands that amount
  // to the routes. One that takes the amount as it comes still fits; one built
  // for exactly the quoted amount does not once the size has moved, and when
  // no route fits the call reverts here, on the size this block gives.
  const sell = late.preview.collateralToSell;
  const validUntil = late.block.timestamp + VALID_FOR_SEC;
  try {
    await gate.simulateContract({
      address: diamond,
      abi: ABI,
      functionName: late.fn,
      args: [loanId, route.calls, validUntil],
      account: keeper,
      blockNumber: late.block.number,
    });
  } catch (err) {
    const name = revertErrorName(err);
    const why = name ?? (isRevert(err) ? 'reverted' : describeFailure(err));
    return { kind: 'skipped', reason: `gate:simulation ${why} ${late.fn} quoted=${quoted} sell=${sell} calls=${route.calls.length}${routeNote}` };
  }
  return {
    kind: 'send',
    data: encodeFunctionData({ abi: ABI, functionName: late.fn, args: [loanId, route.calls, validUntil] }),
    fn: late.fn,
    sell,
    calls: route.calls.length,
  };
}

/** An exit the contract would run now, and the block that says so. */
interface DueExit {
  kind: 'due';
  block: { number: bigint | undefined; timestamp: bigint };
  preview: ExitPreview;
  loan: GraceLoan;
  fn: 'runExit' | 'runReduce';
}

/** An open basket loan: its own exit preview, and what quoting it needs. */
interface BasketExit {
  kind: 'basket';
  block: { timestamp: bigint };
  preview: ExitPreview;
  loan: { loanId: bigint; principalAsset: Address; legs: readonly Address[] };
}

/** What the loan's exit reads as at one fresh block of `client`, or why it is
 *  not run: read before the quote, and again at the gate after it. */
async function readDueExit(client: PublicClient, diamond: Address, loanId: bigint): Promise<DueExit | BasketExit | Skipped> {
  const block = await client.getBlock({ blockTag: 'latest' });
  const blockNumber = block.number ?? undefined;
  const [plan, borrowingId, [loan, cls]] = await Promise.all([
    readAsCloseOut(client, diamond, [{ id: loanId, kind: 'ExitPlan' }], blockNumber).then(([r]) => r!),
    client.readContract({ address: diamond, abi: ABI, functionName: 'borrowingOf', args: [loanId], blockNumber }) as Promise<bigint>,
    readLoan(client, diamond, loanId, blockNumber).then(async (l) => [l, await collateralClass(client, diamond, loanId, l, blockNumber)] as const),
  ]);
  if (cls.kind === 'unread') return { kind: 'skipped', reason: basketSkipReason(cls, 'exit instruction run')! };
  if (cls.kind === 'basket') {
    return { kind: 'basket', block, preview: toBasketPreview(answerOf(plan)), loan: { loanId, principalAsset: loan.principalAsset, legs: cls.legs } };
  }
  const preview = toPreview(answerOf(singleAsset(loanId, plan)));
  if (!preview.set) return { kind: 'skipped', reason: 'no-instruction (cleared since the scan)' };
  if (!preview.due) return { kind: 'skipped', reason: `not-due${preview.skip !== 0 ? ` (${skipName(preview.skip)})` : ''}` };
  if (preview.collateralToSell === 0n) return { kind: 'skipped', reason: 'sells-nothing' };
  if (loan.collateralAssetType !== ASSET_TYPE_ERC20 || loan.assetType !== ASSET_TYPE_ERC20) {
    // The run sells through a swap, which exists only between two ERC-20s.
    return { kind: 'skipped', reason: 'not-swappable (the exit needs an ERC-20 to ERC-20 sale)' };
  }
  const instruction = (await client.readContract({
    address: diamond,
    abi: ABI,
    functionName: 'getExitInstruction',
    args: [borrowingId],
    blockNumber,
  })) as { inForce: { form: number | bigint } };
  const fn = executorFor(Number(instruction.inForce.form));
  if (fn === null) return { kind: 'skipped', reason: 'no-instruction-in-force' };
  return { kind: 'due', block: { number: blockNumber, timestamp: block.timestamp }, preview, loan, fn };
}

/** A basket loan's exit: judged on its own preview, then by the shared basket
 *  judgement, which ends in the attempt's final gate and sends only a run that
 *  shows `BasketExitRun`. */
async function judgeBasketExit(deps: ExitDeps, client: PublicClient, keeper: Address, exit: BasketExit): Promise<JudgedExit | Skipped> {
  if (deps.basket === null) {
    return { kind: 'skipped', reason: basketSkipReason({ kind: 'basket', legs: exit.loan.legs }, 'exit instruction run')! };
  }
  const v = exit.preview;
  if (!v.set) return { kind: 'skipped', reason: 'no-instruction (cleared since the scan)' };
  if (!v.due) {
    const why = v.skip !== 0 ? skipName(v.skip) : v.refused;
    return { kind: 'skipped', reason: `not-due${why !== undefined ? ` (${why})` : ''}` };
  }
  const single = executorFor(v.form);
  if (single === null) return { kind: 'skipped', reason: 'no-instruction-in-force' };
  const fn = single === 'runExit' ? 'runBasketExit' : 'runBasketReduce';
  const judged = await judgeBasketStep(
    // The run itself checks the holder, the level and the wait, and the
    // judgement runs it at the final block, so there is no rule to ask beside it.
    {
      client,
      keeper,
      diamond: deps.diamond,
      routes: deps.basket,
      readCutoff: deps.readCutoff,
      // An exit never records a failed sale.
      holds: ENDLESS_HOLDS,
      saleHold: async () => null,
      gate: async () => null,
    },
    exit.loan,
    { step: 'exit', fn, validUntil: exit.block.timestamp + VALID_FOR_SEC, toleranceBps: v.toleranceBps },
  );
  if (judged.kind === 'skipped') return judged;
  return { kind: 'send', data: judged.data, fn, sell: 0n, calls: judged.routes, basket: judged.note };
}
