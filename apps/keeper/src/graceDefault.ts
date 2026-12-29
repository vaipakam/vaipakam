/**
 * apps/keeper — time-based default pass (#2483).
 *
 * Closes out loans whose grace period has ended by submitting the
 * permissionless `DefaultedFacet.triggerDefault(loanId, adapterCalls)`, so a
 * lender who never opens the app is still closed out and only has to claim.
 * The lender's close-out card (#2474) sends the same transaction; this pass
 * applies the card's rules rather than a second set of its own.
 *
 * Per run — bounded, because the invocation's 50-subrequest allowance is
 * shared by every chain and every pass the tick launches:
 *
 *   1. ONE chain, taking turns by run index. Pin one block and read one
 *      SCAN_WINDOW of its active list at it; a larger book is walked a
 *      window per visit. Swap-and-pop on the active list can skip a loan
 *      mid-pagination when the scan spans blocks — the liquidator's reason
 *      for pinning, and the same here.
 *   2. Batch-read `isLoanDefaultable` at that block. The contract's own view
 *      is the eligibility rule; nothing here re-derives grace arithmetic.
 *      The loans that wait for a price are then set aside (`priceWaits.ts`,
 *      #5020): nothing may close them now, so none takes the run's attempt,
 *      and operators are told once per asset that has no price.
 *   3. MAX_ATTEMPTS_PER_RUN candidates from the window, successive visits
 *      to it starting at successive ones, so a loan that never closes cannot
 *      hold the front of the queue (`pickReady`). All of it is derived from
 *      the scheduled tick, so nothing persists between isolates:
 *        a. Not the liquidator's. A loan that is also under water belongs
 *           to the HF liquidator, wholly — it runs every tick from the same
 *           keeper account, and two passes each deciding whether to close
 *           one loan race two terminal transactions however the decision
 *           is split. This pass does not act on it at all. When the
 *           liquidator finds no route for such a loan and it is past grace,
 *           the liquidator itself sends the in-kind close-out through the
 *           same attempt this pass uses (`attemptCloseOut(..., 'in-kind')`,
 *           #2487), so the loan still has exactly one owner.
 *        b. The sale interlock (#2078): `triggerDefault` does not inspect
 *           sale linkage, so closing a loan after a buyer accepted its
 *           lender-position sale strands the buyer's principal. An accepted
 *           sale, or a sale state the chain does not establish, skips.
 *        c. The try-list. Liquid ERC-20 collateral for an ERC-20 loan is
 *           quoted through the shared route builder for only the
 *           collateral the debt needs: the middle of the range
 *           `previewForcedSale(loanId, TimeBasedDefault)` accepts (#2796).
 *           Anything else sends an empty list and lets the contract take its
 *           in-kind branch, or refuse.
 *        d. The final gate, everything at ONE fresh block: the health
 *           factor still on the side of the line step a judged it on, the
 *           sale state again, the collateral amount the quotes were made
 *           for (#2472), the quoted amount still inside the contract's
 *           range, and the preview.
 *           The shared rule (`judgeCloseOut`) runs the call on
 *           `eth_simulateV1` and reads its logs, because a plain simulation
 *           SUCCEEDS when every route fails, into a recorded failure or,
 *           once the chain's window has opened, into a settlement in kind. A
 *           `sale` is sent, and so is an `other` ending (an illiquid close,
 *           collapsed LTV, internal match, rental). A failed sale is sent
 *           only when the rule allows it (every venue the network lists was
 *           asked in this run and answered, or the hold for a silent one has
 *           ended; no earlier failure is waiting; no accepted sale is held),
 *           and one that would settle in kind only when
 *           GRACE_SETTLE_IN_KIND_ENABLED is on too. One held for a silent
 *           venue is alerted. The preview is in the gate, not before it, so
 *           the route is judged at the block the other reads are.
 *        e. Submit. The receipt is not awaited; the next tick's
 *           `isLoanDefaultable` read is what says whether it landed.
 *
 * Every defaultable loan is named in the log — attempted (with what
 * happened to it), deferred to a later batch, or unread — so `wrangler tail`
 * says why a past-grace loan is still Active.
 *
 * What stays uncovered is the gap between the final gate and inclusion: no
 * read from off-chain closes it. The on-chain guards that would are #2078
 * and #2472.
 *
 * Before its turn, each run looks on EVERY chain for a past-grace sale
 * recorded as failed, and tries those loans again with fresh quotes
 * (`openDeferredSales`): a real sale is attempted before anyone can open the
 * in-kind close (#4537), and the loan is finished once it can (#4960).
 *
 * Gated by KEEPER_ENABLED + GRACE_DEFAULT_ENABLED. The pass moves a
 * borrower's collateral, so it gets its own flag rather than riding the
 * keeper-wide one, and it is dark until that flag is armed. Its settlement
 * in kind has a switch of its own, GRACE_SETTLE_IN_KIND_ENABLED, off by
 * default.
 */

import { getAbiItem, type Abi, type AbiEvent, type Address, type PublicClient } from 'viem';
import { DefaultedFacetABI, ForcedSaleFacetABI } from '@vaipakam/contracts/abis';
import { describeFailure } from '@vaipakam/lib/errorDescription';
import { attemptErrorReason } from './keeperSend';
import type { ChainConfig, Env } from './env';
import { getChainConfigs } from './env';
import { buildKeeperContext, passIsArmed, subStepArmed } from './keeper';
import { deadlineFetch, PastRunDeadline, readPhaseClient, settledChunkedRead } from './batchRead';
import { readCutoffMs } from './runWindow';
import { createSubrequestBudget } from './subrequestBudget';
import { orchestrateServerQuotes } from './serverQuotes';
import type { PassTick } from './passSchedule';
import { attemptGraceDefault, type GraceDefaultDeps, type GraceDefaultOutcome } from './closeOut';
import { LoanSkips } from './loanSkips';
import { saleHolds } from './saleHold';
import { BASKET_EXTRA_REQUESTS, basketRoutes } from './basketSale';
import { reportScan } from './stepStatus';

// The per-loan attempt lives in ./closeOut, shared with the liquidator's
// in-kind fallback (#2487). Re-exported so existing importers keep working.
export {
  attemptGraceDefault,
  LEFT_TO_LIQUIDATOR,
  type GraceDefaultDeps,
  type GraceDefaultOutcome,
  type GraceLoan,
} from './closeOut';
import { rotate } from './rotate';
import { openPriceAlerts, PRICE_WAIT_REQUESTS, readPriceWaits, reportPriceWaits } from './priceWaits';
import { sharedActiveWindow, scanCutoffs, type ScanCutoffs, type ScanWindow } from './activeLoanWindow';
import { readClient } from './providers';

/** Candidates asked whether they wait for a price before one is picked. A run
 *  starts at its own turn's candidate, so a longer list of waiting loans is
 *  walked over successive visits. */
export const WAIT_READS_PER_RUN = 25;

const DEFAULTED_ABI: Abi = DefaultedFacetABI as Abi;

/** The shared active-list window (`activeLoanWindow.ts`): with four
 *  eligibility aggregates on top, a run's scan costs at most eight
 *  subrequests (block, count, pages, aggregates) however large the book. */
export { SCAN_WINDOW, type ScanWindow } from './activeLoanWindow';

/** `isLoanDefaultable` reads per aggregate — the liquidator's HF chunk size,
 *  so one eth_call never grows with the active-loan count. */
const READ_CHUNK = 100;

/** Candidates attempted per run. One attempt costs about eighteen
 *  requests plus two per enabled swap adapter (the roster is read one
 *  adapter at a time) plus the aggregator quotes. The CPU bench measures 35
 *  for a whole run (scan, a quoted route, preview and send) with three
 *  adapters. A longer roster can
 *  push an attempt past {@link SUBREQUEST_BUDGET}; the cap then stops it
 *  before the send. */
export const MAX_ATTEMPTS_PER_RUN = 1;

/** Requests one run may make, all told: the scan, the attempt (its route
 *  build and quotes included) and the send. A HARD cap, enforced on the
 *  run's transport rather than estimated per input: the inputs that drive
 *  cost (chains, the book, governance's adapter roster) are not this pass's
 *  to bound, and three review rounds found three of them. A run that
 *  reaches it stops before sending and says so; the loan is tried again on
 *  a later visit.
 *
 *  What it bounds is THIS pass's share. The invocation's 50 are shared by
 *  every pass due on the tick, and the other passes' requests are not
 *  counted here, so this cap cannot keep the invocation as a whole under
 *  the ceiling; the CPU bench shows several existing passes past it on
 *  their own. One budget per invocation, shared by every due pass, is
 *  #2490. The reads that set a loan waiting for a price aside have their own
 *  part of it, so they never cost the attempt a quote. */
export const SUBREQUEST_BUDGET = 40 + PRICE_WAIT_REQUESTS;

/** The pass's cadence, in ms — the rotation moves one batch per run.
 *  Mirrors `cadenceMinutes` in passSchedule.ts. */
const ROTATION_STEP_MS = 5 * 60_000;

/** LibVaipakam.AssetType.ERC20. */
const ASSET_TYPE_ERC20 = 0;

export async function runGraceDefault(env: Env, tick: PassTick): Promise<void> {
  if (!passIsArmed(env, 'graceDefault', 'GRACE_DEFAULT_ENABLED')) return;
  const chains = getChainConfigs(env).filter((c) => c.diamond);
  if (chains.length === 0) return;

  // The rotation reads the tick's SCHEDULED time, not the clock: a late
  // delivery must not land on the previous run's index and repeat its work
  // (or skip some). Only an invocation that is not a cron tick reads the
  // clock.
  const run = Math.floor((tick.scheduledTimeMs ?? Date.now()) / ROTATION_STEP_MS);

  // ONE chain per run, and a bounded window of its active list: the
  // subrequest allowance is the invocation's — shared by every chain and
  // every pass the tick launches — so neither the number of chains nor the
  // size of a book may grow what one run costs. Chains take turns; on its
  // turn a chain's next window is scanned; within a window, successive
  // visits take successive candidates. Stateless: everything is derived
  // from the run index, so nothing persists between isolates.
  const chain = chains[run % chains.length];
  const visit = Math.floor(run / chains.length);
  let basketArmed: boolean | null = null;
  const observedAt = Math.floor(Date.now() / 1000);
  // First, on EVERY chain, the loans whose sale was just recorded as failed
  // (#4537, Design 2026-12-22). A second recorded failure ten minutes after
  // the first opens the in-kind close, and a chain's ordinary turn can come
  // later than that, so a real sale is tried again here before it can.
  const retried = await Promise.all(
    chains.map(async (c) => {
      try {
        return await retryDeferredSales(env, c, tick.deadlineMs, run);
      } catch (err) {
        console.error(`[keeper] graceDefault chain=${c.id} failed-sale retry failed: ${describeFailure(err)}`);
        return [];
      }
    }),
  );
  try {
    await processChain(env, chain, visit, tick.deadlineMs, retried[run % chains.length], (armed) => {
      basketArmed = armed;
    });
  } catch (err) {
    // Described, never stringified: a viem transport error carries the
    // request URL, and this Worker's RPC URLs carry API keys.
    console.error(`[keeper] graceDefault chain=${chain.id} failed: ${describeFailure(err)}`);
  }
  // After the attempt, so the write never spends its time. Chains take turns,
  // so one is seen once in this many seconds.
  if (basketArmed !== null) {
    await reportScan(env.DB, chain.id, chain.diamond as string, 'basket default', observedAt, basketArmed, null, (ROTATION_STEP_MS / 1000) * chains.length);
  }
}

/** Everything one chain's attempts share: its budgeted client, the read
 *  stages' cutoffs and the attempt's dependencies. Null when this keeper
 *  cannot act on the chain. */
function chainRun(env: Env, chain: ChainConfig, deadlineMs: number) {
  // Every request below goes through this one budget — reads, quotes and
  // the wallet's send alike.
  const budget = createSubrequestBudget(SUBREQUEST_BUDGET);
  const client = readClient(chain.providers, { fetchFn: budget.fetch });
  const ctx = buildKeeperContext(env, chain, client, { notAfterMs: deadlineMs, fetchFn: budget.fetch });
  if (!ctx) return null;
  const keeper = ctx.wallet.account?.address;
  if (!keeper) return null;
  const spent = () => `requests=${budget.spent()}/${budget.limit}`;
  // Each read stage stops early enough to leave the stages after it their
  // time (runWindow.ts, rule 3): the attempt's reads by the read cutoff,
  // which reserves the send's time; the eligibility reads a stage reserve
  // before that; the active-list window a stage reserve before those.
  const readCutoff = readCutoffMs(ctx.notAfterMs);
  const basket = subStepArmed(env, 'graceDefault', 'basket default', 'BASKET_SERVICING_ENABLED')
    ? basketRoutes(env, {
        chainId: chain.id,
        diamond: ctx.diamond,
        keeper,
        fetchFn: budget.fetch,
        onPrepare: () => budget.allow(BASKET_EXTRA_REQUESTS),
      })
    : null;
  const deps: GraceDefaultDeps = {
    client,
    wallet: ctx.wallet,
    diamond: ctx.diamond,
    chainId: chain.id,
    notAfterMs: ctx.notAfterMs,
    readCutoff,
    over: ctx.over,
    settleInKind: subStepArmed(env, 'graceDefault', 'settlement in kind', 'GRACE_SETTLE_IN_KIND_ENABLED'),
    // The route's reads and quotes are the attempt's: none starts past its cutoff.
    buildRoute: (loan, sellAmount, cutoff, reads) =>
      orchestrateServerQuotes(env, readPhaseClient(reads, cutoff), {
        chainId: chain.id,
        diamond: ctx.diamond,
        sellToken: loan.collateralAsset,
        buyToken: loan.principalAsset,
        sellAmount,
        txOrigin: keeper,
        fetchFn: deadlineFetch(budget.fetch, cutoff),
      }),
    basket,
    holds: saleHolds(env, chain.id, ctx.diamond),
  };
  return { budget, client, ctx, deps, readCutoff, spent };
}

type ChainRun = NonNullable<ReturnType<typeof chainRun>>;

/** How far back a failed sale is looked for. Wide enough for ten minutes on
 *  the fastest network served (a quarter-second block needs 2,400), and what
 *  is older is dropped by the time each record states. */
const DEFERRED_LOOKBACK_BLOCKS = 3_000n;
/** Failed sales retried per chain per run. */
export const MAX_RETRIES_PER_RUN = 3;
/** `ForcedSaleKind.TimeBasedDefault`. The other kind with an in-kind close,
 *  the health-factor sale, is retried by the liquidator every minute. */
const TIME_BASED_DEFAULT = 3;
const DEFERRED_EVENT = getAbiItem({ abi: ForcedSaleFacetABI as Abi, name: 'ForcedSaleFallbackDeferred' }) as AbiEvent;

/** Past-grace loans, one-asset and basket alike, whose sale is recorded as
 *  failed. Before the in-kind close opens, a loan is tried again with fresh
 *  quotes, soonest to open first; from the moment the contract gave for the
 *  opening it is finished, not left for its next turn (#4960). The two take
 *  alternate places, and those already open start one further on each run, so
 *  one held for a silent venue keeps no other waiting. Read from the
 *  contract's own event, so a failure anyone recorded counts. A loan the
 *  chain says is no longer defaultable is left out; the attempt itself judges
 *  one that could not be asked. */
export async function openDeferredSales(client: PublicClient, diamond: Address, cutoff: number, run: number): Promise<bigint[]> {
  const head = await client.getBlock({ blockTag: 'latest' });
  if (head.number === null) return [];
  const logs = (await client.getLogs({
    address: diamond,
    event: DEFERRED_EVENT,
    args: { kind: TIME_BASED_DEFAULT },
    fromBlock: head.number > DEFERRED_LOOKBACK_BLOCKS ? head.number - DEFERRED_LOOKBACK_BLOCKS : 0n,
    toBlock: head.number,
  })) as readonly { args: { loanId?: bigint; fallbackOpensAt?: bigint } }[];
  // The later record of a loan replaces the earlier: its window may be new.
  const opensAt = new Map<bigint, bigint>();
  for (const { args } of logs) {
    if (args.loanId !== undefined && args.fallbackOpensAt !== undefined) opensAt.set(args.loanId, args.fallbackOpensAt);
  }
  const recorded = [...opensAt].sort(([, x], [, y]) => (x < y ? -1 : x > y ? 1 : 0));
  const due = await settledChunkedRead(
    client,
    recorded.map(([loanId]) => loanId),
    READ_CHUNK,
    (id) => ({ address: diamond, abi: DEFAULTED_ABI, functionName: 'isLoanDefaultable', args: [id] }),
    'graceDefault failed-sale-retry isLoanDefaultable',
    cutoff,
    run,
    head.number,
  );
  const standing = recorded.filter(([loanId]) => {
    const r = due.get(loanId);
    return !(r?.status === 'success' && r.result === false);
  });
  const ids = (rows: typeof recorded) => rows.map(([loanId]) => loanId);
  const open = rotate(ids(standing.filter(([, at]) => at <= head.timestamp)), run);
  const waiting = ids(standing.filter(([, at]) => at > head.timestamp));
  return Array.from({ length: Math.max(open.length, waiting.length) }, (_, i) => [open[i], waiting[i]])
    .flat()
    .filter((id): id is bigint => id !== undefined);
}

/** Retry one chain's failed sales with fresh quotes. Returns the loans tried,
 *  so the chain's ordinary turn in the same run leaves them alone. */
async function retryDeferredSales(env: Env, chain: ChainConfig, deadlineMs: number, turn: number): Promise<readonly bigint[]> {
  const cutoff = readCutoffMs(deadlineMs);
  const look = readPhaseClient(readClient(chain.providers), cutoff);
  const loans = await openDeferredSales(look, chain.diamond as Address, cutoff, turn);
  if (loans.length === 0) return [];
  const where = `chain=${chain.id} failed-sale-retry`;
  // Asked only when there are more loans than tries: otherwise a loan that
  // waits for a price keeps no other from its try. The ordinary turn reports
  // the assets.
  const waiting =
    loans.length > MAX_RETRIES_PER_RUN
      ? (await readPriceWaits(look, chain.diamond as Address, chain.id, loans.slice(0, WAIT_READS_PER_RUN), [], cutoff)).waiting
      : new Map<bigint, string>();
  logWaiting(where, waiting);
  const { picked, deferred } = pickReady(loans, waiting, MAX_RETRIES_PER_RUN);
  if (deferred.length > 0) {
    console.log(`[keeper] graceDefault ${where} deferred-by-cap loans=${deferred.join(',')}`);
  }
  const tried: bigint[] = [];
  for (const loanId of picked) {
    // A budget of its own each: one loan's quotes never spend another's.
    const run = chainRun(env, chain, deadlineMs);
    if (run === null) return tried;
    // eslint-disable-next-line no-await-in-loop
    await attemptLoans(env, chain, run, [loanId], where);
    tried.push(loanId);
  }
  return tried;
}

async function processChain(
  env: Env,
  chain: ChainConfig,
  visit: number,
  deadlineMs: number,
  /** Loans this run already retried on this chain. */
  retried: readonly bigint[],
  /** Told whether baskets are served, once the scan is read. */
  onScan: (basketArmed: boolean) => void,
): Promise<void> {
  const chainWork = chainRun(env, chain, deadlineMs);
  if (chainWork === null) return;
  const { budget, client, ctx, deps, readCutoff, spent } = chainWork;
  const cutoffs = scanCutoffs(readCutoff);

  let scan: Awaited<ReturnType<typeof findDefaultable>>;
  try {
    scan = await findDefaultable(client, ctx.diamond, chain.id, visit, cutoffs);
  } catch (err) {
    if (err instanceof PastRunDeadline) {
      console.log(`[keeper] graceDefault chain=${chain.id} scan stopped: the active-loan window was not read by its stage cutoff ${spent()}`);
      return;
    }
    if (!budget.exhausted()) throw err;
    console.log(`[keeper] graceDefault chain=${chain.id} scan stopped: ${BUDGET_SPENT} ${spent()}`);
    return;
  }
  const { defaultable, unread, notDue, window } = scan;
  const candidates = defaultable.filter((id) => !retried.includes(id));
  onScan(deps.basket !== null);
  await deps.holds.notDue('default', notDue);
  const where = `chain=${chain.id} window=${window.index + 1}/${window.count} active=${window.total}`;
  if (unread.length > 0) {
    // Unread is not "not defaultable": name them, so a loan missing from the
    // attempts below is not mistaken for one the chain ruled out.
    console.log(`[keeper] graceDefault ${where} eligibility-unread loans=${unread.join(',')}`);
  }

  // This window's visit count, so each visit to it starts one turn later.
  const ordered = rotate(candidates, window.round * MAX_ATTEMPTS_PER_RUN);
  const waits = await readPriceWaits(
    client,
    ctx.diamond,
    chain.id,
    ordered.slice(0, WAIT_READS_PER_RUN),
    await openPriceAlerts(env, chain.id),
    cutoffs.reads,
  );
  logWaiting(where, waits.waiting);
  const report = () => reportPriceWaits(env, chain.id, chain.name, waits, ctx.notAfterMs);
  if (candidates.length === 0) {
    console.log(`[keeper] graceDefault ${where} defaultable=0`);
    await report();
    return;
  }

  const { picked, deferred } = pickReady(ordered, waits.waiting, MAX_ATTEMPTS_PER_RUN);
  if (deferred.length > 0) {
    // Named, not just counted: an operator asking why one loan is still
    // Active must be able to tell "waiting its turn" from "never seen".
    console.log(`[keeper] graceDefault ${where} deferred-by-cap loans=${deferred.join(',')}`);
  }
  const tally = await attemptLoans(env, chain, chainWork, picked, where);
  console.log(`[keeper] graceDefault ${where} defaultable=${candidates.length} waiting=${waits.waiting.size} picked=${picked.length} ${tally} ${spent()}`);
  // Last, so telling operators never takes time from a loan that can close.
  await report();
}

function logWaiting(where: string, waiting: ReadonlyMap<bigint, string>): void {
  if (waiting.size === 0) return;
  console.log(`[keeper] graceDefault ${where} waiting-for-price ${[...waiting].map(([id, why]) => `${id}(${why})`).join('; ')}`);
}

/** The first `width` of `ordered` that do not wait for a price, and the rest
 *  that do not either. `ordered` starts at this visit's turn, so a loan that
 *  can close is attempted within as many visits as there are candidates,
 *  however many others wait. Pure. */
export function pickReady(
  ordered: readonly bigint[],
  waiting: ReadonlyMap<bigint, string>,
  width: number,
): { picked: bigint[]; deferred: bigint[] } {
  const ready = ordered.filter((id) => !waiting.has(id));
  return { picked: ready.slice(0, width), deferred: ready.slice(width) };
}

/** Attempt the loans in order, logging each outcome; returns the counts. */
async function attemptLoans(
  env: Env,
  chain: ChainConfig,
  { budget, ctx, deps, readCutoff }: ChainRun,
  picked: readonly bigint[],
  where: string,
): Promise<string> {
  // Counted per attempt made, not per loan picked (#2572 r7): a run the
  // deadline stops before a picked loan made no attempt on it.
  let attempted = 0;
  let submitted = 0;
  let unconfirmed = 0;
  // #4537 D1: basket skips are kept in the loop and alerted once after it.
  const skips = new LoanSkips('graceDefault', chain.id);
  for (const loanId of picked) {
    // #2572 — past the read cutoff an attempt can read nothing, so it is not
    // started; the remaining loans keep their place for the next run.
    if (Date.now() >= readCutoff) {
      console.log(`[keeper] graceDefault ${where} read cutoff reached; left for the next run loans=${picked.slice(picked.indexOf(loanId)).join(',')}`);
      break;
    }
    let outcome: GraceDefaultOutcome;
    attempted += 1;
    try {
      // eslint-disable-next-line no-await-in-loop
      outcome = await attemptGraceDefault(deps, loanId);
    } catch (err) {
      outcome = { kind: 'skipped', reason: attemptErrorReason(err) };
    }
    // Whatever step the cap interrupted — a read that threw, or a route
    // build that swallowed its failures and came back empty — the attempt
    // was cut short, and that is what the log says. Nothing was sent: the
    // send would have needed a request the budget refused.
    if (budget.exhausted() && outcome.kind === 'skipped') {
      outcome = { kind: 'skipped', reason: BUDGET_SPENT };
    }
    if (outcome.kind === 'submitted') {
      submitted += 1;
      console.log(
        `[keeper] graceDefault chain=${chain.id} loan=${loanId} submitted tx=${outcome.tx} preview=${outcome.preview} calls=${outcome.calls} sell=${outcome.sellAmount}${outcome.basket ? ` basket ${outcome.basket}` : ''}`,
      );
    } else if (outcome.kind === 'unconfirmed') {
      unconfirmed += 1;
      console.log(
        `[keeper] graceDefault chain=${chain.id} loan=${loanId} send-unconfirmed tx=${outcome.tx} preview=${outcome.preview} calls=${outcome.calls} sell=${outcome.sellAmount}${outcome.basket ? ` basket ${outcome.basket}` : ''}: ${outcome.reason} — may or may not have been broadcast; later runs hold while it is pending`,
      );
    } else {
      console.log(
        `[keeper] graceDefault chain=${chain.id} loan=${loanId} skipped: ${outcome.reason}`,
      );
      skips.note(loanId, outcome.reason, outcome.held);
    }
  }
  const alerted = await skips.flush(env, ctx.notAfterMs);
  return `loan-skips=${skips.size}${skips.size > 0 ? `(${alerted})` : ''} attempted=${attempted} submitted=${submitted} unconfirmed=${unconfirmed}`;
}

/** The skip reason for a run the subrequest cap cut short. */
export const BUDGET_SPENT = `subrequest-budget-spent (cap ${SUBREQUEST_BUDGET}; tried again on a later visit)`;

/** Active loans past grace within one SCAN_WINDOW of the active list,
 *  everything read at one pinned block. `visit` picks the window, so
 *  successive visits walk the list and wrap. The window is read by
 *  `cutoffs.window` or not at all (`PastRunDeadline`); the eligibility reads
 *  stop at `cutoffs.reads`, keeping the chunks they finished, and a loan
 *  whose chunk was not read is reported unread. */
export async function findDefaultable(
  client: PublicClient,
  diamond: Address,
  chainId: number,
  visit: number,
  cutoffs: ScanCutoffs,
): Promise<{ defaultable: bigint[]; unread: bigint[]; notDue: bigint[]; window: ScanWindow }> {
  const { ids, blockNumber, window } = await sharedActiveWindow(client, diamond, visit, cutoffs.window);
  // No serial retry: it would cost one subrequest per id, up to SCAN_WINDOW
  // of them, and break the scan's bound. A chunk not read is reported as
  // eligibility-unread and is read again on a later visit, which starts at a
  // different chunk (the window's own visit count).
  const results = await settledChunkedRead(
    client,
    ids,
    READ_CHUNK,
    (id) => ({ address: diamond, abi: DEFAULTED_ABI, functionName: 'isLoanDefaultable', args: [id] }),
    `graceDefault chain=${chainId} isLoanDefaultable`,
    cutoffs.reads,
    window.round,
    blockNumber,
  );
  const defaultable: bigint[] = [];
  const unread: bigint[] = [];
  const notDue: bigint[] = [];
  for (const id of ids) {
    const r = results.get(id);
    if (r?.status !== 'success') unread.push(id);
    else if (r.result === true) defaultable.push(id);
    else notDue.push(id);
  }
  return { defaultable, unread, notDue, window };
}
