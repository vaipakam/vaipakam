/**
 * apps/keeper — autonomous liquidator pass.
 *
 * Splits the liquidation responsibility out of `runWatcher` (which is
 * now subscription-driven notifications only) into its own
 * comprehensive scan: every cron tick, per chain, **iterate ALL active
 * loans** — not just the subscribed-user subset the notification pass
 * walks — and submit `triggerLiquidation` for every one whose HF has
 * crossed 1.0. Pre-split (before this file), the keeper only ever
 * liquidated loans owned by users who had set up Telegram/Push
 * thresholds; a loan whose owner hadn't subscribed never got an HF
 * check and never got an autonomous liquidation attempt, relying on
 * third-party MEV bots to take the loss-share. That's a real gap as
 * the depth-tiered-LTV ramp raises borrow ceilings — a thinner
 * cushion at liquidation means the Vaipakam keeper needs to be the
 * one that catches every loan, not occasionally.
 *
 * Per tick, per chain:
 *   1. `getActiveLoansCount` (O(1)); short-circuit when zero.
 *   2. Page `getActiveLoansPaginated` for the full loan id list.
 *   3. **Batch-read `calculateHealthFactor` via Multicall3** — one
 *      eth_call per page of ids instead of N sequential eth_calls.
 *      Cuts the per-chain HF scan from `N × RPC_RTT` to one or two
 *      RPC roundtrips even on busy chains. Loans already seen to be
 *      illiquid are left out: they have no health factor and never
 *      gain one (#2579).
 *   4. Filter loans with `hf < 1e18` (autonomously liquidatable),
 *      sort ascending by HF — the most at-risk goes first when the
 *      per-tick submit cap is hit, so a thinner cushion still gets
 *      first claim on the keeper's gas budget.
 *   5. Attempt `triggerLiquidation` (via `maybeAutonomousLiquidate`)
 *      up to the submit cap (`LIQ_MAX_SUBMITS_PER_TICK`, default 12). Losing the race to another
 *      keeper / MEV bot reverts the second tx — fine; the loan is
 *      liquidated either way.
 *
 * Gating: `isKeeperEnabled` only — same as the matcher / liquidity-
 * confidence relay. The watcher's notification pass stays unconditional.
 */

import { turnsOf } from './itemTurns';
import { type Abi, type Address } from 'viem';
import { basketUnreadReason } from './basketGuard';
import { LoanSkips } from './loanSkips';
import { observeSaleHolds } from './saleHold';
import { basketRoutes } from './basketSale';
import { reportScan } from './stepStatus';
import { summarizeFailure } from '@vaipakam/lib/errorDescription';
import { classifyHfReadFailure, hasNoHealthFactorByDesign } from './hfRevert';
import { MetricsFacetABI } from '@vaipakam/contracts/abis';
import type { ChainConfig, Env } from './env';
import type { PassTick } from './passSchedule';
import { UnreadThisRun } from './batchRead';
import { answeredAsBasket, pageAsCloseOut } from './closeOutRead';
import { HF_LIQUIDATION_THRESHOLD } from './hfLine';
import { getChainConfigs } from './env';
import { resolveSenderPool } from './senderPool';
import { readCutoffMs, runIndex } from './runWindow';
import { pagedWalk } from './rotate';
import { liquidationSender, maybeAutonomousLiquidate, passIsArmed, resetKeeperDedupe, subStepArmed } from './keeper';
import { recordHfBandNotifications, type HfReading } from './hfBandNotifications';
import { redactedError } from '@vaipakam/lib/errorDescription';
import { readClient } from './providers';

const METRICS_ABI: Abi = MetricsFacetABI as Abi;

/** Every tick: autonomous liquidation is protocol safety. */
export const PASS_CADENCE_SEC = 60;
/** Pagination size for `getActiveLoansPaginated`. */
const SCAN_PAGE = 200n;
/** Default cap on `triggerLiquidation` submissions per tick per chain —
 *  bounds the keeper's gas spend so a sudden cluster of underwater loans
 *  can't burn the whole allowance in one cron pass. #4783: the operator may
 *  change it with `LIQ_MAX_SUBMITS_PER_TICK`, within
 *  {@link MAX_LIQUIDATIONS_PER_TICK_CEILING}. */
export const DEFAULT_LIQUIDATIONS_PER_TICK = 12;
/** #4783 — the most liquidations ONE signing wallet sends in a run. Kept at
 *  the single-wallet figure the keeper has always used, below the nonces a
 *  lease takeover fills (`MAX_TAKEOVER_FILLS`, 16), so a successor can always
 *  reconcile what one wallet's run left unmined. A higher chain-wide cap is
 *  reached only by spreading loans over the sender pool. */
export const PER_WALLET_LIQUIDATIONS_PER_TICK = DEFAULT_LIQUIDATIONS_PER_TICK;
/** The highest cap the setting may give. Above it the keeper uses the
 *  ceiling and says so: one run's sends are still bounded whatever is set. */
export const MAX_LIQUIDATIONS_PER_TICK_CEILING = 100;

/**
 * #4783 — the per-chain, per-tick submit cap from `LIQ_MAX_SUBMITS_PER_TICK`.
 * Unset is the default; a value that is not a positive whole number is the
 * default; one above the ceiling is the ceiling. Each of the last two comes
 * with a note the run logs. Pure.
 */
export function liquidationSubmitCap(raw: string | undefined): { cap: number; note?: string } {
  const text = (raw ?? '').trim();
  if (text === '') return { cap: DEFAULT_LIQUIDATIONS_PER_TICK };
  if (!/^\d+$/.test(text) || Number(text) === 0) {
    return {
      cap: DEFAULT_LIQUIDATIONS_PER_TICK,
      note: `LIQ_MAX_SUBMITS_PER_TICK is not a positive whole number, so the default ${DEFAULT_LIQUIDATIONS_PER_TICK} is used`,
    };
  }
  const n = Number(text);
  if (n > MAX_LIQUIDATIONS_PER_TICK_CEILING) {
    return {
      cap: MAX_LIQUIDATIONS_PER_TICK_CEILING,
      note: `LIQ_MAX_SUBMITS_PER_TICK is above ${MAX_LIQUIDATIONS_PER_TICK_CEILING}, so ${MAX_LIQUIDATIONS_PER_TICK_CEILING} is used`,
    };
  }
  return { cap: n };
}
/** HF below which the loan is autonomously liquidatable on-chain. Defined
 *  in `hfLine.ts`, which every pass that must agree on it imports. */
export { HF_LIQUIDATION_THRESHOLD } from './hfLine';

/**
 * Active loans known to revert `IlliquidLoanNoRiskMath`, per chain and
 * Diamond (#2579).
 *
 * Such a loan has no health factor and never will: `calculateHealthFactor`
 * refuses it from the liquidity of its two assets as STAMPED on the loan when
 * it opened (`collateralLiquidity` / `principalLiquidity`), and nothing writes
 * those stamps afterwards. So reading it again every tick only spends a read
 * on an answer already known, and the scan leaves it out once it is known.
 *
 * KNOWN MEANS FINAL (#2579 r1). The scan reads the latest block, which a
 * reorg can replace, and with it the loan that owned an id: the id can then
 * belong to a liquid loan. Skipping it on the strength of the orphaned
 * reading would hide that loan from liquidation for as long as the process
 * lives. So an id is remembered only once the chain's FINALIZED block also
 * says it is illiquid ({@link rememberIlliquidAtFinality}). A finalized
 * loan record cannot be replaced, and its stamps cannot change, so the fact
 * then holds for the life of the loan. Until then the loan is read every tick
 * like any other.
 *
 * Keyed by Diamond as well as chain because loan ids restart on a fresh
 * Diamond. Pruned to the active list whenever the whole list was read
 * (including an empty one), so a closed loan is forgotten. A restart forgets
 * everything, and the first scan after it learns the set again with one read
 * per illiquid loan. A zero-collateral rental (`InvalidLoan`) is NOT
 * remembered: it, too, has no health factor, but its reason is the loan's
 * current collateral amount rather than a stamp, so it is read each tick.
 */
const knownIlliquid = new Map<string, Set<bigint>>();

function knownIlliquidLoans(chainId: number, diamond: Address): Set<bigint> {
  const key = `${chainId}:${diamond.toLowerCase()}`;
  let set = knownIlliquid.get(key);
  if (set === undefined) {
    set = new Set();
    knownIlliquid.set(key, set);
  }
  return set;
}

export async function runLiquidator(env: Env, tick: PassTick): Promise<void> {
  if (!passIsArmed(env, 'liquidator')) return;
  // Reset the in-isolate dedupe set so a previously-attempted loan can
  // be retried this tick. Lived in `runWatcher` pre-split; lives here
  // now because this pass owns the liquidation surface.
  resetKeeperDedupe();
  // Two phases (Codex #1300 r1+r2): EVERY chain's scan + liquidation
  // submits complete first; the derived HF-band inbox writes (#1213 PR
  // 2b) run only after the whole liquidation sweep. The chain loop is
  // serial, so a D1 stall inside an earlier chain's band pass would
  // otherwise delay LATER chains' scans and submits — notification
  // storage must never sit anywhere on the liquidation critical path.
  //
  // Chains run side by side (#2572 r5, `runWindow.ts` rule 1): one deadline
  // covers the pass, so in series a slow chain would spend the window of every
  // chain after it. Each chain has its own RPC and its own nonce lane.
  const bandQueue: { chain: ChainConfig; scan: ChainScan }[] = [];
  const run = runIndex(tick, PASS_CADENCE_SEC * 1000);
  // One line a run, not one per chain or loan.
  const basketServicing = subStepArmed(env, 'liquidator', 'basket liquidation', 'BASKET_SERVICING_ENABLED');
  await Promise.all(
    getChainConfigs(env).map(async (chain) => {
      try {
        const scan = await liquidatePassForChain(env, chain, tick.deadlineMs, run, basketServicing);
        bandQueue.push({ chain, scan });
      } catch (err) {
        console.error(
          `[keeper] runLiquidator chain=${chain.name} err=${redactedError(err, { stack: false }).slice(0, 250)}`,
        );
      }
    }),
  );
  // #4537: the basket liquidation's own public row, from a scan that got
  // through the book, off the liquidation path like the bands.
  const observedAt = Math.floor(Date.now() / 1000);
  await Promise.all(
    bandQueue
      .filter(({ chain, scan }) => scan.complete && chain.diamond)
      .map(({ chain }) => reportScan(env.DB, chain.id, chain.diamond as string, 'basket liquidation', observedAt, basketServicing, null, 60)),
  );
  for (const { chain, scan } of bandQueue) {
    await hfBandPass(env, chain, scan.readings);
  }
}

/** What one chain's scan leaves for the second phase: every successful HF
 *  reading. */
interface ChainScan {
  readings: HfReading[];
  /** Whether the whole active list was read. */
  complete: boolean;
}

/** Scan + submit for one chain. Returns EVERY successful HF reading
 *  (empty on the early-exit paths) so `runLiquidator`'s second phase
 *  can run the HF-band inbox pass after ALL chains' submits — a
 *  zero-readings return still gets a prune-only band pass (Codex
 *  #1300 r1: the last at-risk loan closing is exactly when the active
 *  set goes empty). */
async function liquidatePassForChain(
  env: Env,
  chain: ChainConfig,
  /** This run's deadline (#2572): no liquidation is signed after it. */
  deadlineMs: number,
  /** This run's index ({@link runIndex}), which picks the page the scan starts at. */
  run = 0,
  /** Whether this keeper serves basket loans (`BASKET_SERVICING_ENABLED`). */
  basketServicing = false,
): Promise<ChainScan> {
  // The scan stops here, leaving the liquidations it found time to be sent
  // (#2572 r5, `runWindow.ts` rule 3). A scan cut short acts on what it read
  // and is not reported complete.
  const readCutoff = readCutoffMs(deadlineMs);
  const client = readClient(chain.providers);
  const diamond = chain.diamond as Address;

  // PIN THE WHOLE SCAN TO ONE BLOCK (Codex #1924 r20).
  //
  // `activeLoanIdsList` is maintained by swap-and-pop
  // (`LibMetricsHooks._removeFromActiveLoanList`): removing an entry moves the
  // LAST id into the freed slot. So if a loan on an earlier page closes while
  // we are paging, the tail loan moves backwards — behind the cursor — and is
  // never returned by any page. Every read succeeds, `pagesComplete` stays
  // true, and a still-active loan is silently missing from the scan. Reading
  // a mutable list across several calls does not produce a snapshot, however
  // healthy each individual call looks.
  //
  // One `eth_blockNumber` per chain per tick buys a consistent view for the
  // count, every page, and every HF read. It is an I/O wait rather than CPU,
  // so it does not work against #1896's budget.
  let pinnedBlock: bigint;
  try {
    pinnedBlock = await client.getBlockNumber();
  } catch (err) {
    console.error(
      `[keeper] liquidator chain=${chain.name} getBlockNumber failed: ${redactedError(err, { stack: false }).slice(0, 200)}`,
    );
    return { readings: [], complete: false };
  }

  let total: bigint;
  try {
    total = (await client.readContract({
      address: diamond,
      abi: METRICS_ABI,
      functionName: 'getActiveLoansCount',
      blockNumber: pinnedBlock,
    })) as bigint;
  } catch (err) {
    console.error(
      `[keeper] liquidator chain=${chain.name} getActiveLoansCount failed: ${redactedError(err, { stack: false }).slice(0, 200)}`,
    );
    return { readings: [], complete: false };
  }
  if (total === 0n) {
    // A healthy chain with nothing to do STILL emits completion (Codex #1924
    // r18). The stand-down checklist counts one line per resolved chain, so
    // suppressing it here would make a perfectly good chain indistinguishable
    // from an unscanned one and strand manual coverage indefinitely. The
    // count-read FAILURE above stays silent on purpose — that one genuinely
    // did not scan.
    // No active loan, so nothing remembered can still be active.
    knownIlliquidLoans(chain.id, diamond).clear();
    logScanComplete(chain, 0, 0, 0, 0);
    return { readings: [], complete: true };
  }

  // Page the loan-id list.
  const ids: bigint[] = [];
  // A page failure breaks pagination but leaves earlier pages in `ids`, so
  // the scan continues over a PARTIAL loan set. That must not be reported as
  // complete: the loans in the pages never fetched were never checked, and
  // the stand-down checklist would let manual coverage stop over them
  // (Codex #1924 r18). Tracked explicitly rather than inferred from
  // `ids.length`, which is non-empty in exactly this case.
  let pagesComplete = true;
  // Loans in an order that starts at a loan that moves each run (#2572 r5/r7,
  // rule 2, `pagedWalk`), so a scan the cutoff stops early, in the paging or
  // in the HF reads below, still reaches every loan over successive runs. A
  // start that moved a page at a time left a page's tail unreached whenever a
  // run stopped inside its first page. Every page is read at the pinned
  // block, so the order does not change what a full scan sees.
  for (const { cursor: off, limit } of pagedWalk(total, SCAN_PAGE, run)) {
    if (Date.now() >= readCutoff) {
      console.log(
        `[keeper] liquidator chain=${chain.name} read cutoff reached during paging; acting on ${ids.length} loan(s) read, the rest next run`,
      );
      pagesComplete = false;
      break;
    }
    let page: readonly bigint[];
    try {
      page = (await client.readContract({
        address: diamond,
        abi: METRICS_ABI,
        functionName: 'getActiveLoansPaginated',
        args: [off, limit],
        blockNumber: pinnedBlock,
      })) as readonly bigint[];
    } catch (err) {
      console.error(
        `[keeper] liquidator chain=${chain.name} page off=${off} failed: ${redactedError(err, { stack: false }).slice(0, 200)}`,
      );
      pagesComplete = false;
      break;
    }
    if (page.length === 0) continue;
    ids.push(...page);
  }
  // Loans with no health factor by design are left out of the reads once
  // they are known to have none (#2579). See `knownIlliquidLoans`.
  const illiquid = knownIlliquidLoans(chain.id, diamond);
  if (pagesComplete) {
    // The whole active list was read, so a remembered id missing from it has
    // closed. Forget it, which keeps the memory the size of the live book.
    const active = new Set(ids);
    for (const id of illiquid) if (!active.has(id)) illiquid.delete(id);
  }
  if (ids.length === 0) {
    if (pagesComplete) logScanComplete(chain, 0, 0, 0, 0);
    return { readings: [], complete: pagesComplete };
  }
  const candidates = ids.filter((id) => !illiquid.has(id));

  // Every health factor is read as a liquidation would read it
  // (`closeOutRead.ts`), so a loan is not passed over while its price rests
  // on one source and a liquidation of it can go ahead.
  //
  // EVERY successful reading is kept (`readings`), not just the
  // liquidatable subset: the HF-band inbox pass (#1213 PR 2b) reuses
  // the full-book scan to detect 1.5/1.2/1.05 band crossings. Illiquid
  // loans revert `IlliquidLoanNoRiskMath` and land in the failure
  // bucket — exactly the design split (calendar rows cover them).
  const readings: HfReading[] = [];
  // Loans in the scan that have no health factor by design: the remembered
  // illiquid ones skipped above, plus any read this run that reverted for that
  // reason. Stated on the completion line so it accounts for every active loan.
  let noHealthFactor = ids.length - candidates.length;
  // Loans whose HF could not be evaluated for a reason that is NOT the
  // by-design illiquid revert. A short `readings` alone does not mean a gap —
  // illiquid loans revert `IlliquidLoanNoRiskMath` and are meant to land in
  // the failure bucket (calendar rows cover them). But an RPC-level failure
  // on a multicall entry, or in the serial fallback, means a RISK-BEARING
  // loan went unevaluated, and the completion marker must not claim the chain
  // was scanned (Codex #1924 r19).
  let unevaluated = 0;
  // #4537 D1: basket skips are kept through the run and alerted once at its end.
  const skips = new LoanSkips('liquidator', chain.id);
  // Read illiquid at the scan's block but not yet known to be so at finality.
  const seenIlliquid: bigint[] = [];
  // `pageAsCloseOut` owns the page size and what a page that failed becomes.
  const results = await pageAsCloseOut(
    client,
    diamond,
    candidates.map((id) => ({ id, kind: 'HealthFactor' })),
    `liquidator chain=${chain.name} health factors`,
    pinnedBlock,
    readCutoff,
  );
  let left = 0;
  candidates.forEach((id, j) => {
    const r = results[j]!;
    const basket = answeredAsBasket(r);
    if (r.status === 'success' && typeof r.result === 'bigint') {
      readings.push(basket ? { id, hf: r.result, basket } : { id, hf: r.result });
      return;
    }
    // Not reached before the cutoff: unread rather than failed, so not counted
    // as unevaluated; the scan is simply not complete, and the moving walk
    // start reaches these later.
    if (r.error instanceof UnreadThisRun) {
      left += 1;
      return;
    }
    if (basket) {
      // A basket with a leg the contract cannot price has no health figure.
      // It is borrowed against, so that is a gap in the watch, never a loan
      // with no risk, and it is alerted as one.
      skips.note(id, basketUnreadReason('health-factor watch', summarizeFailure(r.error)));
      unevaluated += 1;
      return;
    }
    const kind = classifyHfReadFailure(r.error);
    if (kind === 'illiquid') seenIlliquid.push(id);
    // Illiquid, or a zero-collateral rental: no health factor by design,
    // so its absence from `readings` is the design working. Only the rest
    // is a gap in the scan.
    if (hasNoHealthFactorByDesign(kind)) noHealthFactor += 1;
    else unevaluated += 1;
  });
  if (left > 0) {
    pagesComplete = false;
    console.log(`[keeper] liquidator chain=${chain.name} read cutoff reached during HF reads; ${left} loan(s) left for the next run`);
  }
  if (unevaluated > 0) {
    console.error(
      `[keeper] liquidator chain=${chain.name} ${unevaluated}/${ids.length} loan(s) unevaluated (HF read failed${skips.size > 0 ? `; ${skips.size} of them basket loans whose health could not be read` : ''}) — scan incomplete`,
    );
  }
  // #4960: this run read the network, so the holds on failing sales count the
  // time and drop the loans no longer due. After the liquidations, like the
  // rest of the bookkeeping below.
  const seenAt = Math.floor(Date.now() / 1000);
  const observeHolds = async () => {
    if (readings.length + noHealthFactor === 0) return;
    await observeSaleHolds(env, chain.id, diamond, seenAt, {
      active: pagesComplete ? new Set(ids) : null,
      healthy: readings.filter((r) => r.hf >= HF_LIQUIDATION_THRESHOLD).map((r) => r.id),
    });
  };
  // Sent after the liquidations, like the rest of the bookkeeping below.
  const flushBasket = async () => {
    if (skips.size === 0) return;
    const alerted = await skips.flush(env, deadlineMs);
    console.log(`[keeper] liquidator chain=${chain.name} loan-skips=${skips.size} alert=${alerted}`);
  };
  // Remembering what this run saw is bookkeeping, so it runs AFTER the
  // liquidations, never between the scan and them (#2579 r2): a slow
  // finality read must not spend the time reserved for sending. Past the run's
  // deadline it is skipped, and the loans are simply read again next run.
  const remember = () =>
    rememberIlliquidAtFinality(client, chain, diamond, seenIlliquid, illiquid, deadlineMs);

  const atRisk = readings.filter((r) => r.hf < HF_LIQUIDATION_THRESHOLD);
  if (atRisk.length === 0) {
    if (pagesComplete && unevaluated === 0) logScanComplete(chain, readings.length, 0, 0, noHealthFactor);
    await flushBasket();
    await observeHolds();
    await remember();
    return { readings, complete: pagesComplete };
  }
  // Lowest HF first — the keeper's gas budget goes to the most-at-risk
  // loans first when the submit cap is hit. A loan tried lately and still at
  // risk (no route sells it, or its send did not fix it) goes after those not
  // tried yet (`itemTurns.ts`): its quotes take the run's time as well, and
  // the loans above it would otherwise get no attempt while it stays lowest.
  // Every second attempt goes to the loan that has waited longest.
  const turns = turnsOf('liquidator', chain.id, diamond, { everyMs: PASS_CADENCE_SEC * 1000, windows: 1 });
  const walk = turns.alternate(
    atRisk.sort((a, b) => (a.hf < b.hf ? -1 : 1)),
    (r) => r.id.toString(),
  );

  const { cap: submitCap, note: capNote } = liquidationSubmitCap(env.LIQ_MAX_SUBMITS_PER_TICK);
  if (capNote) console.warn(`[keeper] liquidator chain=${chain.name} ${capNote}`);
  // #4783 — each signing wallet sends at most PER_WALLET_LIQUIDATIONS_PER_TICK
  // a run, whatever the chain-wide cap: what one wallet leaves unmined must
  // stay within what a lease takeover fills (MAX_TAKEOVER_FILLS). A loan whose
  // wallet is full is left for the next run; the walk goes on to loans on
  // other wallets.
  const pool = resolveSenderPool(env);
  const perWallet = new Map<string, number>();
  const walletFull = new Set<string>();
  let submits = 0;
  for (const r of walk) {
    if (submits >= submitCap) {
      console.log(
        `[keeper] liquidator chain=${chain.name} submit cap reached (${submitCap})`,
      );
      break;
    }
    // #2572 — past the run's deadline, every send would be refused at its
    // turn anyway; stop asking for quotes and leave the rest, which keep
    // their turn, to the next run's fresh reads.
    if (Date.now() >= deadlineMs) {
      console.log(
        `[keeper] liquidator chain=${chain.name} run deadline reached; ${walk.length - walk.indexOf(r)} at-risk loan(s) left for the next run`,
      );
      break;
    }
    const wallet = liquidationSender(env, chain.id, r.id, pool)?.address ?? 'primary';
    if ((perWallet.get(wallet) ?? 0) >= PER_WALLET_LIQUIDATIONS_PER_TICK) {
      if (!walletFull.has(wallet)) {
        walletFull.add(wallet);
        console.log(
          `[keeper] liquidator chain=${chain.name} sender=${wallet} per-wallet cap reached (${PER_WALLET_LIQUIDATIONS_PER_TICK}); its loans wait for the next run`,
        );
      }
      continue;
    }
    turns.tried(r.id.toString());
    const submitted = await maybeAutonomousLiquidate(env, chain, r.id, r.hf, client, deadlineMs, skips,
      basketServicing ? (keeper) => basketRoutes(env, { chainId: chain.id, diamond, keeper }) : undefined);
    if (submitted) {
      submits += 1;
      perWallet.set(wallet, (perWallet.get(wallet) ?? 0) + 1);
    }
  }
  if (pagesComplete && unevaluated === 0) {
    logScanComplete(chain, readings.length, atRisk.length, submits, noHealthFactor);
  }
  await flushBasket();
  await observeHolds();
  await remember();
  return { readings, complete: pagesComplete };
}

/**
 * Adds to `memory` the loans in `seen` that the chain's FINALIZED block also
 * says are illiquid (#2579 r1; see {@link knownIlliquid} for why only final
 * facts are kept).
 *
 * One block read and one batched health-factor read, and only for loans the
 * scan has just seen revert illiquid and does not yet remember, so it costs a
 * read per illiquid loan once per process rather than every tick. A loan opened
 * after the finalized block reverts `InvalidLoan` there and is not remembered;
 * it is confirmed on a later run. Any failure here remembers nothing, which
 * only means the loan is read again next run.
 *
 * Bounded (#2579 r2): it starts no request past `deadline`, and a rejected
 * batch is not retried loan by loan, so it costs at most one block read and
 * one batch per chunk however the RPC behaves.
 */
async function rememberIlliquidAtFinality(
  client: ReturnType<typeof readClient>,
  chain: ChainConfig,
  diamond: Address,
  seen: readonly bigint[],
  memory: Set<bigint>,
  deadline: number,
): Promise<void> {
  if (seen.length === 0 || Date.now() >= deadline) return;
  let finalized: bigint;
  try {
    const block = await client.getBlock({ blockTag: 'finalized' });
    if (block.number === null) return;
    finalized = block.number;
  } catch (err) {
    console.log(
      `[keeper] liquidator chain=${chain.name} finalized block unavailable; ${seen.length} illiquid loan(s) stay in the scan: ${redactedError(err, { stack: false }).slice(0, 200)}`,
    );
    return;
  }
  const results = await pageAsCloseOut(
    client,
    diamond,
    seen.map((id) => ({ id, kind: 'HealthFactor' })),
    `liquidator chain=${chain.name} finality check`,
    finalized,
    deadline,
  );
  seen.forEach((id, j) => {
    const r = results[j]!;
    if (r.status === 'failure' && classifyHfReadFailure(r.error) === 'illiquid') memory.add(id);
  });
}

/**
 * #1896 — POSITIVE evidence that this chain was actually scanned.
 *
 * Every other line this pass emits on the unhappy paths is a FAILURE marker,
 * and the failures are caught at four different depths — `getActiveLoansCount`,
 * a page fetch, a multicall chunk, and `runLiquidator`'s own per-chain catch.
 * Each returns or breaks, the pass finishes normally, and `timedPass` logs
 * `done in Nms` regardless. So "the tick looked clean" was never checkable by
 * absence: an operator would have to know the complete set of failure strings,
 * and that set grows silently whenever a new failure path is added. Three
 * successive attempts to write the stand-down condition as a list of markers
 * NOT to see were each incomplete (Codex #1924 r15, r16, r17).
 *
 * This line inverts it. One per chain, emitted only where the scan genuinely
 * completed, so the check becomes "count these against the resolved chain set"
 * — the same shape as the per-tick `chains resolved:` line, and verifiable
 * without knowing anything about how the pass can fail.
 */
function logScanComplete(
  chain: ChainConfig,
  scanned: number,
  atRisk: number,
  submitted: number,
  /** Active loans with no health factor by design (illiquid, or a
   *  zero-collateral rental), so `scanned + noHealthFactor` is the whole book. */
  noHealthFactor: number,
): void {
  // eslint-disable-next-line no-console
  console.log(
    `[keeper] liquidator chain=${chain.name} scan complete: scanned=${scanned} atRisk=${atRisk} submitted=${submitted} noHealthFactor=${noHealthFactor}`,
  );
}

/** Fail-open wrapper around the band pass — belt-and-braces on top of
 *  the module's own catch, so no failure shape can escape into the
 *  liquidator's per-chain error handling. */
async function hfBandPass(
  env: Env,
  chain: ChainConfig,
  readings: HfReading[],
): Promise<void> {
  try {
    // Both bindings, by name: band state is keeper-private (KEEPER_DB),
    // the inbox rows and the loans it resolves are shared (DB) — #2450.
    await recordHfBandNotifications(
      env,
      chain.id,
      chain.diamond,
      readings,
      Math.floor(Date.now() / 1000),
    );
  } catch (err) {
    console.error(
      `[keeper] hf-band pass chain=${chain.name} failed (fail-open): ${redactedError(err, { stack: false }).slice(0, 200)}`,
    );
  }
}
