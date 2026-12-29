/**
 * Phase 7a.4 — autonomous keeper that submits `triggerLiquidation` for
 * any subscribed loan whose on-chain HF crosses 1.0.
 *
 * Invoked from the watcher loop right after the per-loan HF read. The
 * keeper:
 *   1. Reads the loan's collateral / principal asset metadata from
 *      `getLoanDetails`.
 *   2. Fetches quotes from every available DEX venue server-side
 *      (no proxy roundtrip — the keeper sees the API keys directly).
 *   3. Ranks by expected output, packs `AdapterCall[]`.
 *   4. Submits `triggerLiquidation(loanId, sellAmount, calls)` from the
 *      keeper EOA, quoted for only the collateral the debt needs (#2796):
 *      the middle of the range `previewForcedSale` accepts.
 *
 * SAFETY:
 *   - `KEEPER_PRIVATE_KEY` is a Cloudflare secret — never logged.
 *   - The keeper does NOT alter the on-chain `minOutputAmount` floor
 *     (oracle-derived inside the diamond). A bad quote will fail the
 *     adapter's slippage check; LibSwap moves to the next entry.
 *   - In-memory dedupe per cron tick prevents resubmitting the same
 *     loan twice; the diamond's status check would revert anyway, but
 *     this saves an RPC roundtrip + gas griefing.
 *   - If the keeper is disabled (KEEPER_ENABLED unset / false) the
 *     entire path is no-op.
 */

import { resolveSenderPool, senderForLoan, type SenderPool } from './senderPool';
import { isSendDeferred, queuedWallet, reportSendError } from './submissionQueue';
import { attemptErrorReason } from './keeperSend';
import {
  type Abi,
  type Address,
  createWalletClient,
  type PublicClient,
  type WalletClient,
} from 'viem';
import { privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';
import {
  DefaultedFacetABI,
  FlashLoanLiquidatorABI,
  LoanFacetABI,
  RiskFacetABI,
  RiskSplitLiquidationFacetABI,
} from '@vaipakam/contracts/abis';
import { attemptCloseOut, judgeFullLiquidation, readsBy, saleVerdict } from './closeOut';
import { readCutoffMs } from './runWindow';
import { parseLiquidationLoan } from './liquidationLoan';
import { basketSkipReason, collateralClass } from './basketGuard';
import type { LoanSkips } from './loanSkips';
import { judgeBasketStep, LIQUIDATION_FORM, type BasketRoutes } from './basketSale';
import { sendInSubmissionSlot } from './keeperSend';
import { ENDLESS_HOLDS, saleHolds, type SaleHolds } from './saleHold';
import { redactedError } from '@vaipakam/lib/errorDescription';
import {
  forcedSaleQuoteAmount,
  type ForcedSalePlan,
} from '@vaipakam/lib/routeBuilder';
import type { ChainConfig, Env } from './env';
import {
  orchestrateServerQuotes,
  readKeeperRouteStanding,
  type ServerOrchestrationResult,
  type ServerRankedQuote,
} from './serverQuotes';
import { flashLoanRoute } from './flashLoanProviders';
import { discountPathBlocker } from './discountPath';
import {
  liquidatorFunction,
  minProfitForFee,
  planFlashLoanLiquidation,
  readDiscountedLiquidation,
} from './discountedLiquidation';
import { estimateTxFeeWei } from './txFee';
import { noteSwitch } from './decisionRecord';
import { sendSessionOf, sendTransport } from './providers';
import { withAttempt } from './attempt';
import { answerOf, BasketLoan, isBasketPlan, readAsCloseOut, salePlanOf } from './closeOutRead';
import { noteLateBaseline } from './publicSends';

function parsePosIntEnv(v: string | undefined, dflt: number): number {
  if (!v) return dflt;
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) && n > 0 ? n : dflt;
}

/**
 * #2796 — the collateral a full and a split liquidation quote for, from the
 * contract's own plans (`previewForcedSale` kinds HealthFactorLiquidation and
 * HealthFactorSplitLiquidation, read at one block). Each is the middle of the
 * range its kind accepts (`forcedSaleQuoteAmount`); the split's is cut into
 * two legs that sum to it exactly. Null when no full sale is due; a split
 * with no sale due has no total and no legs.
 */
export function liquidationSaleSizes(
  fullPlan: ForcedSalePlan,
  splitPlan: ForcedSalePlan,
): { fullAmount: bigint; splitTotal: bigint | null; halfAmount: bigint; otherHalf: bigint } | null {
  const fullAmount = forcedSaleQuoteAmount(fullPlan);
  if (fullAmount === null) return null;
  const splitTotal = forcedSaleQuoteAmount(splitPlan);
  const halfAmount = (splitTotal ?? 0n) / 2n;
  return { fullAmount, splitTotal, halfAmount, otherHalf: (splitTotal ?? 0n) - halfAmount };
}

/** The least a split-liquidation leg selling `legInput` must deliver (#2724):
 *  its share of the split's floor, rounded up, as the contract sets it
 *  (`ceil(totalFloor × legInput / totalInput)`). `plan` is the split kind's
 *  `previewForcedSale`, whose floor is for `plan.sell`; the floor is linear in
 *  what is sold, so the share is taken at that rate. A pre-check, not the
 *  rule: the contract measures each leg at the recipient and is the judge, and
 *  a refused split falls through to the full liquidation. */
export function splitLegFloor(plan: { floor: bigint; sell: bigint }, legInput: bigint): bigint {
  if (plan.sell === 0n) return 0n;
  return (plan.floor * legInput + plan.sell - 1n) / plan.sell;
}

/** Decide whether splitting the liquidation swap across two distinct
 *  aggregators beats running the full size through a single adapter via
 *  failover. Returns the chosen `{a, b}` leg pair + the projected total + the
 *  bps improvement vs the full-size top-1, or `null` if splitting doesn't help
 *  (no pair of distinct aggregators whose legs each clear their own floor, or
 *  the improvement is below `minImprovementBps` — gas + tx complexity isn't
 *  worth it).
 *
 *  The on-chain split is atomic-revert-on-leg-failure, and since #2724 every
 *  leg must deliver its own share of the floor (a leg below it reverts the
 *  whole split), so a pair is chosen only when EACH leg's quote clears its
 *  share, not merely the two together. Among such pairs the best combined
 *  output wins (usually 0x and 1inch, since each tends to win when the other
 *  doesn't).
 */
export function pickSplitLegs(
  halfQuotes: ServerOrchestrationResult,
  fullQuotes: ServerOrchestrationResult,
  minImprovementBps: number,
  /** Collateral the split sells (both legs) and the full sale sells. Since
   *  #2796 each sale is sized by its own `previewForcedSale` kind, so the
   *  two can differ and their outputs are compared per unit sold. `legs` is
   *  what each leg sells (`a` then `b`), and `splitPlan` the split kind's
   *  preview, whose floor sets each leg's share (`splitLegFloor`). */
  sizes: { split: bigint; full: bigint; legs: readonly [bigint, bigint]; splitPlan: { floor: bigint; sell: bigint } },
): { a: ServerRankedQuote; b: ServerRankedQuote; totalExpected: bigint; gainBps: number } | null {
  if (fullQuotes.ranked.length === 0 || sizes.split === 0n || sizes.full === 0n) return null;
  // AGGREGATOR LEGS ONLY (#2480 r1 `4267324333`). A leg must carry its own
  // slippage bound in its calldata — which aggregator calldata does and a raw
  // UniV3 / mock call does not (`LibSwap.sol`, swapSplit's dev note); the
  // contract's per-leg floor (#2724) bounds what a leg delivers, not how the
  // venue executes it. And two UniV3 adapters during an adapter replacement
  // quote the SAME pools, so their half-size quotes are not independent
  // liquidity — and the same holds for two instances of ONE aggregator (an
  // old and a new 0x adapter during a replacement route to the same venue),
  // so the two legs must be different aggregators, not merely different
  // indexes (#2480 r2).
  const legs = halfQuotes.ranked.filter((q) => q.kind === 'zeroex' || q.kind === 'oneinch');
  if (legs.length < 2) return null;
  const [sizeA, sizeB] = sizes.legs;
  const floorA = splitLegFloor(sizes.splitPlan, sizeA);
  const floorB = splitLegFloor(sizes.splitPlan, sizeB);
  // The best pair from distinct aggregators whose legs each clear their own
  // floor. `ranked` is best-first by expectedOutput.
  let best: { a: ServerRankedQuote; b: ServerRankedQuote; total: bigint } | null = null;
  for (const a of legs) {
    if (a.expectedOutput < floorA) continue;
    for (const b of legs) {
      if (b === a || b.kind === a.kind || b.expectedOutput < floorB) continue;
      const total = a.expectedOutput + b.expectedOutput;
      if (best === null || total > best.total) best = { a, b, total };
    }
  }
  if (best === null) return null;
  const { a, b } = best;
  const totalExpected = best.total;
  const fullTop = fullQuotes.ranked[0].expectedOutput;
  // Output per unit of collateral sold, cross-multiplied so nothing is
  // divided before the comparison: the split's rate is totalExpected /
  // split, the full sale's fullTop / full.
  const splitScaled = totalExpected * sizes.full;
  const fullScaled = fullTop * sizes.split;
  if (fullScaled === 0n || splitScaled <= fullScaled) return null;
  // `gainBps = (splitRate - fullRate) * 10_000 / fullRate`, computed
  // with bigints to avoid Number precision at e18 magnitudes.
  const gainBps = Number(((splitScaled - fullScaled) * 10_000n) / fullScaled);
  if (gainBps < minImprovementBps) return null;
  return { a, b, totalExpected, gainBps };
}

// Diamond ABIs sourced from `@vaipakam/contracts/abis`. The previous
// inline `parseAbi` block hand-typed the full Loan-tuple components
// of `getLoanDetails` — exactly the kind of positional-decode drift
// hazard ReleaseNotes-2026-05-05.md flagged when the watcher's
// `getOfferDetails` tuple silently misaligned after a struct-shape
// change. Importing the compiled-bytecode ABI makes that drift
// structurally impossible: the JSON regenerates from the contract
// source on every deploy via `exportFrontendAbis.sh`.
// `triggerLiquidation` lives on RiskFacet; the higher-LTV-aware
// `triggerLiquidationSplit` was carved out into RiskSplitLiquidationFacet
// (#66 + #633) for EIP-170 headroom. Merge both facet ABIs so viem can
// encode either call against the single Diamond address.
const TRIGGER_ABI = [...RiskFacetABI, ...RiskSplitLiquidationFacetABI];
const LOAN_DETAILS_ABI = LoanFacetABI;  // hosts getLoanDetails

export interface KeeperContext {
  /** Wallet client for the keeper EOA on this chain. */
  wallet: WalletClient;
  /** Public client (read-only) on this chain — same RPC as watcher. */
  client: PublicClient;
  diamond: Address;
  chainId: number;
  /** The run deadline the wallet's queue enforces (#2572), restated here so a
   *  pass's own loops can stop asking for work its sends would be refused. */
  notAfterMs: number;
  /** This context over another client of the chain: an attempt's, so its
   *  reads and its wallet are on one provider (`attempt.ts`, #4921). */
  over?(client: PublicClient): KeeperContext;
}

const ATTEMPTED: Set<string> = new Set();

/** Reset between cron ticks so a permanently-broken loan can be
 *  retried next tick (the diamond will keep reverting, which is the
 *  safe behaviour). Called from `runWatcher` start. */
export function resetKeeperDedupe(): void {
  ATTEMPTED.clear();
}

function dedupeKey(chainId: number, loanId: number): string {
  return `${chainId}:${loanId}`;
}

/**
 * Null when every build for this loan was a no-quote the market gave — each
 * venue asked, each venue's own outcome `declined` — so the
 * in-kind close may be considered; otherwise the reason it may not. A venue
 * that was not heard from might have quoted, and an in-kind close cannot be
 * undone, so anything short of `declined` keeps the loan waiting (#2487 r1).
 */
export function inKindBlocker(
  builds: readonly Pick<ServerOrchestrationResult, 'calls' | 'noQuote' | 'marketDeclined'>[],
): string | null {
  for (const b of builds) {
    if (b.calls.length > 0) return 'another size quoted';
    if (b.noQuote !== 'declined') return `no-quote reason ${b.noQuote ?? 'none'}`;
    // `declined` as worded for readers also covers a quote whose swap
    // target governance has not allowed: a route exists (#2487 r2).
    if (!b.marketDeclined) return 'a venue quoted a swap target its adapter does not allow';
  }
  return builds.length > 0 ? null : 'no builds';
}

/**
 * The liquidator's no-route fallback (#2487): when the loan is past grace,
 * close it in kind through the attempt the grace-default pass uses, in its
 * `in-kind` role. Returns true when a transaction was submitted or may have
 * been broadcast. Every other outcome is logged with its reason.
 */
export async function tryInKindCloseOut(
  chain: Pick<ChainConfig, 'id' | 'name'>,
  ctx: KeeperContext,
  publicClient: PublicClient,
  loanIdBig: bigint,
): Promise<boolean> {
  const defaultable = (await publicClient
    .readContract({
      address: ctx.diamond,
      abi: DefaultedFacetABI,
      functionName: 'isLoanDefaultable',
      args: [loanIdBig],
    })
    .catch(() => null)) as boolean | null;
  if (defaultable !== true) {
    const why = defaultable === null ? 'defaultable-unread' : 'not-past-grace';
    console.log(`[keeper] loan=${loanIdBig} chain=${chain.name} in-kind skipped: ${why}`);
    return false;
  }
  const outcome = await attemptCloseOut(
    {
      client: publicClient,
      wallet: ctx.wallet,
      diamond: ctx.diamond,
      chainId: chain.id,
      notAfterMs: ctx.notAfterMs,
      readCutoff: readCutoffMs(ctx.notAfterMs),
      // This role closes without a sale; settling a failed sale in kind is
      // the grace role's, and its switch says nothing here.
      settleInKind: false,
      // The in-kind role sends an empty list and never builds a route.
      buildRoute: () => Promise.reject(new Error('in-kind close-out builds no route')),
      basket: null,
      holds: ENDLESS_HOLDS,
    },
    loanIdBig,
    'in-kind',
  ).catch((err: unknown) => ({ kind: 'skipped' as const, reason: attemptErrorReason(err) }));
  if (outcome.kind === 'skipped') {
    console.log(`[keeper] loan=${loanIdBig} chain=${chain.name} in-kind skipped: ${outcome.reason}`);
    return false;
  }
  console.log(
    `[keeper] loan=${loanIdBig} chain=${chain.name} in-kind ${outcome.kind === 'submitted' ? 'submitted' : `send-unconfirmed (${outcome.reason})`} tx=${outcome.tx} preview=${outcome.preview}`,
  );
  return true;
}

/**
 * A basket loan's liquidation (#4537 D2). The contract chooses the smallest
 * cure when the loan is above its closing line and before grace ends, and the
 * close otherwise. The call carries quotes for the form the contract names,
 * found by running it (`basketSale.ts`). Whether the loan is under water is the call's own check,
 * run at the block it is judged on. Returns true when a transaction was
 * submitted or may have been broadcast.
 */
async function liquidateBasket(
  chain: Pick<ChainConfig, 'id' | 'name'>,
  ctx: KeeperContext,
  publicClient: PublicClient,
  keeper: Address,
  routes: BasketRoutes,
  skips: LoanSkips | undefined,
  holds: SaleHolds,
  loan: { loanId: bigint; lenderTokenId: bigint; principalAsset: Address; legs: readonly Address[] },
): Promise<boolean> {
  const readCutoff = readCutoffMs(ctx.notAfterMs);
  const at = `[keeper] loan=${loan.loanId} chain=${chain.name} basket-liquidation`;
  const judged = await readsBy(readCutoff, publicClient, (client) =>
    judgeBasketStep(
      {
        client,
        keeper,
        diamond: ctx.diamond,
        routes,
        holds,
        readCutoff,
        gate: async () => null,
        saleHold: (gate, block) => saleVerdict(gate, ctx.diamond, loan.loanId, loan.lenderTokenId, keeper, block),
      },
      loan,
      { step: 'liquidation' },
    ),
  );
  if (judged.kind === 'skipped') {
    console.log(`${at} skipped: ${judged.reason}`);
    skips?.note(loan.loanId, judged.reason, judged.held);
    return false;
  }
  const sent = await sendInSubmissionSlot(ctx.wallet, chain.id, ctx.notAfterMs, ctx.diamond, judged.data);
  console.log(`${at} ${sent.kind === 'submitted' ? 'submitted' : `send-unconfirmed (${sent.reason})`} tx=${sent.tx} routes=${judged.routes} ${judged.note}`);
  return true;
}

/**
 * Try to liquidate `loanId` autonomously. Idempotent within a tick
 * (won't retry the same loan). Returns true on a submitted tx, false
 * on any skip — disabled keeper, no quotes, dedupe hit, RPC error,
 * or revert. Errors are logged but do not propagate to the caller
 * (the watcher must keep iterating other loans).
 */
export async function maybeAutonomousLiquidate(
  env: Env,
  chain: ChainConfig,
  loanIdBig: bigint,
  hfRaw: bigint,
  publicClient: PublicClient,
  /** The liquidator run's deadline (#2572): a send whose turn in the queue
   *  comes after it is refused before broadcast, and the loan is retried by the
   *  next run, from fresh health-factor reads and fresh quotes. */
  notAfterMs: number,
  /** The run's basket skips (#4537), alerted once after its liquidations. */
  skips?: LoanSkips,
  /** Makes the routes for a basket loan's legs, sent from the given account;
   *  absent while basket servicing is switched off. */
  basketRoutesFor?: (keeper: Address) => BasketRoutes,
): Promise<boolean> {
  // Eligibility: keeper enabled, HF actually below 1, dedupe miss.
  if (!isKeeperEnabled(env)) return false;
  if (hfRaw >= 10n ** 18n) return false; // HF >= 1.0 → not liquidatable
  const loanId = Number(loanIdBig);
  const key = dedupeKey(chain.id, loanId);
  if (ATTEMPTED.has(key)) return false;
  ATTEMPTED.add(key);

  const ctx = buildKeeperContext(env, chain, publicClient, {
    notAfterMs,
    sender: liquidationSender(env, chain.id, loanIdBig),
  });
  if (!ctx) return false;
  // One provider from the loan read to the signature (#4921, `attempt.ts`).
  // Each send's gas estimate runs the call on the latest block, and the
  // contract re-checks the health factor, the sizes and the floor there and
  // reverts, so an estimate that passes is the last check of those. The one
  // thing an estimate cannot show is a full liquidation that succeeds by
  // settling the loan in kind, so that one has a gate (`judgeFullLiquidation`).
  return withAttempt(ctx, { cutoffMs: readCutoffMs(notAfterMs) }, (on) =>
    liquidateOn(env, chain, loanIdBig, on, skips, basketRoutesFor),
  );
}

/** Whether `err`, from one route's send, ends the attempt instead of leaving
 *  the next route to be tried: the slot put the send off, the attempt's
 *  provider faulted (which says nothing about the route), or the send was
 *  signed and may have been relayed. */
function endsAttempt(ctx: KeeperContext, err: unknown): boolean {
  return isSendDeferred(err) || sendSessionOf(ctx.wallet).over();
}

/** The liquidation the chain names for a loan, or null when it names none: a
 *  form this build does not know is not acted on. */
export function liquidationFormName(form: number): 'bring-back' | 'close' | null {
  if (form === LIQUIDATION_FORM.bringBack) return 'bring-back';
  return form === LIQUIDATION_FORM.close ? 'close' : null;
}

/** One attempt at a loan's liquidation, reading and sending through `ctx`
 *  alone. {@link maybeAutonomousLiquidate}'s rules on errors apply. */
async function liquidateOn(
  env: Env,
  chain: ChainConfig,
  loanIdBig: bigint,
  ctx: KeeperContext,
  skips?: LoanSkips,
  basketRoutesFor?: (keeper: Address) => BasketRoutes,
): Promise<boolean> {
  const loanId = Number(loanIdBig);
  const publicClient = ctx.client;
  // #4783 — which wallet sends for this loan, by address (never a key).
  console.log(`[keeper] loan=${loanId} chain=${chain.name} sender=${ctx.wallet.account?.address ?? 'unknown'}`);

  try {
    // Read the loan by field name (#2733). A struct this keeper does not recognise is not acted on at all.
    const loan = parseLiquidationLoan(
      await publicClient.readContract({
        address: ctx.diamond,
        abi: LOAN_DETAILS_ABI,
        functionName: 'getLoanDetails',
        args: [loanIdBig],
      }),
    );
    if (!loan) {
      console.log(
        `[keeper] loan=${loanId} chain=${chain.name} skipped: getLoanDetails did not decode to the fields this keeper reads (ABI out of step with the Diamond)`,
      );
      return false;
    }

    // assetType 0 = ERC20 — only liquidate ERC20 loans (NFT rentals
    // never hit the swap path; they default via the time-based route).
    if (loan.assetType !== 0) return false;
    // Status 0 = Active. Anything else (FallbackPending, Repaid,
    // Defaulted, Settled) means the diamond would revert.
    if (loan.status !== 0) return false;

    const holds = saleHolds(env, chain.id, ctx.diamond);
    // #4537: the health factor is below 1, so the liquidation is due. A
    // basket loan names no single collateral to quote: it goes to the basket
    // liquidation, and never to the single-collateral branches below.
    const cls = await collateralClass(publicClient, ctx.diamond, loanIdBig, loan);
    const sender = ctx.wallet.account?.address;
    if (cls.kind === 'basket' && basketRoutesFor !== undefined && sender !== undefined) {
      return await liquidateBasket(chain, ctx, publicClient, sender, basketRoutesFor(sender), skips, holds, {
        loanId: loanIdBig,
        lenderTokenId: loan.lenderTokenId,
        principalAsset: loan.principalAsset,
        legs: cls.legs,
      });
    }
    const basket = basketSkipReason(cls, 'health-factor liquidation');
    if (basket !== null) {
      console.log(`[keeper] loan=${loanId} chain=${chain.name} skipped: ${basket}`);
      skips?.note(loanIdBig, basket);
      return false;
    }

    // #2796 — a full or split liquidation sells only the collateral the
    // debt needs, and the contract accepts a quote only inside the range
    // `previewForcedSale` reports at the settling block (else it reverts
    // `ForcedSaleQuoteOutOfRange`, before broadcast here: `writeContract`
    // estimates first). Both ranges come from one block. A split is its own
    // kind because its legs bear their own charges; its legs' amounts sum
    // into its range. No sale due by the contract's reckoning ends the attempt.
    //
    // The chain also decides what the liquidation does to the loan
    // (`LiquidationFormFacet`): sell a part and bring it back, or close it. Both
    // go out as the same call, and both ranges are already sized to that form,
    // so the keeper works out no fraction of its own.
    const planBlock = await publicClient.getBlockNumber({ cacheTime: 0 });
    const [formAnswer, fullAnswer, splitAnswer] = await readAsCloseOut(
      publicClient,
      ctx.diamond,
      [
        { id: loanIdBig, kind: 'LiquidationForm' },
        { id: loanIdBig, kind: 'LiquidationSale' },
        { id: loanIdBig, kind: 'SplitLiquidationSale' },
      ],
      planBlock,
    );
    // A basket answers with a plan of another shape: this step does not act on it.
    if (isBasketPlan(fullAnswer!)) {
      console.log(`[keeper] loan=${loanId} chain=${chain.name} skip: ${new BasketLoan(loanIdBig).message}`);
      return false;
    }
    const { form } = answerOf(formAnswer!) as { form: number };
    const formName = liquidationFormName(form);
    if (formName === null) {
      console.log(`[keeper] loan=${loanId} chain=${chain.name} skip: no liquidation due (liquidationForm=${form})`);
      return false;
    }
    const fullPlan = salePlanOf(loanIdBig, fullAnswer!);
    const splitPlan = salePlanOf(loanIdBig, splitAnswer!);
    const sizes = liquidationSaleSizes(fullPlan, splitPlan);
    if (sizes === null) {
      console.log(`[keeper] loan=${loanId} chain=${chain.name} skip: no liquidation sale due (previewForcedSale sells nothing)`);
      return false;
    }
    const { fullAmount, splitTotal, halfAmount, otherHalf } = sizes;

    // ONE roster read for this loan's builds — the same moment for the
    // full and the half quotes (#2480 r1). A failed read is left to each
    // build, which reports it.
    const txOrigin = ctx.wallet.account?.address;
    const standing = await readKeeperRouteStanding(
      env,
      publicClient,
      chain.id,
      ctx.diamond,
      txOrigin,
    ).catch(() => undefined);
    // EVERY build for this loan goes through here, so a venue lost from any
    // try-list that may be sent, full or half, is logged, even when a back-up
    // venue makes the route usable. 0x quoting a swap target its adapter is not allowed to call is the
    // runbook's allowlist-rotation signal (#2480 r5, r7).
    const buildRoute = async (
      sellAmount: bigint,
      label: string,
    ): Promise<ServerOrchestrationResult> => {
      const res = await orchestrateServerQuotes(env, publicClient, {
        chainId: chain.id,
        sellToken: loan.collateralAsset,
        buyToken: loan.principalAsset,
        sellAmount,
        diamond: ctx.diamond,
        txOrigin,
      }, standing);
      if (res.calls.length > 0 && res.failed.length > 0) {
        console.log(
          `[keeper] loan=${loanId} chain=${chain.name} route-degraded size=${label} (failed: ${res.failed.join(',')})`,
        );
      }
      return res;
    };
    const [quotes, halfQuotes] = await Promise.all([
      buildRoute(fullAmount, 'full'),
      // No split sale due (its plan sells nothing) → no half quote.
      halfAmount > 0n ? buildRoute(halfAmount, 'half') : Promise.resolve(null),
    ]);
    if (quotes.calls.length === 0) {
      console.log(
        `[keeper] loan=${loanId} chain=${chain.name} no-quotes (failed: ${quotes.failed.join(',')})`,
      );
      // #2487 — if every venue was asked about every size and every one
      // DECLINED, and the loan is also past grace, it is still this pass's
      // (it is under water) and the grace-default pass will not touch it,
      // so the liquidator sends the in-kind close-out itself:
      // `triggerDefault` with an empty list, where the contract's
      // collapsed-LTV branch hands the collateral to the lender. The shared
      // attempt sends only when the preview shows that terminal default,
      // with no swap and no internal match.
      //
      // An empty list is NOT enough on its own (#2487 r1): an unread
      // roster, a venue that did not answer, or one this keeper cannot ask
      // also leaves it empty, and a route might exist there. Only the
      // shared `declined` verdict says the market was asked and said no.
      const blocker = inKindBlocker([
        quotes,
        ...(halfQuotes ? [halfQuotes] : []),
      ]);
      if (blocker === null) {
        if (await tryInKindCloseOut(chain, ctx, publicClient, loanIdBig)) return true;
      } else {
        console.log(`[keeper] loan=${loanId} chain=${chain.name} in-kind not considered: ${blocker}`);
      }
      // Not closed that way: the full liquidation is judged below on what the
      // venues said.
    }

    const account = ctx.wallet.account;
    if (!account) return false;

    // ── Flash-loan / discount-path branch — Phase 3 of
    //    FlashLoanLiquidationPath.md. Slots in AHEAD of split /
    //    atomic because the discount path is the most
    //    capital-efficient option when:
    //      - we have a FlashLoanLiquidator deployed on this chain and
    //        the operator has armed it, AND
    //      - the Diamond's preview says the discounted liquidation can
    //        run (its own switch on, the loan under water, the
    //        collateral tiered and priced), AND
    //      - the exact call, its swap quoted for the previewed seizure,
    //        simulates to a run that keeps at least its own fee (#2697).
    //
    //    If any condition fails, we fall through to the split / atomic
    //    branches. The route closes the loan, so the contract refuses it while
    //    a part sale can bring the loan back, and it is not tried then.
    const flashLoanSubmitted = formName === 'close' && quotes.calls.length > 0 && await tryFlashLoanDiscountedPath({
      env,
      chain,
      ctx,
      publicClient,
      loanId,
      loanIdBig,
    });
    if (flashLoanSubmitted) return true;

    // Split-route decision: when ≥2 distinct-adapter quotes succeeded at
    // the half size AND their combined output per unit sold beats the
    // single-adapter full quote's by `SPLIT_MIN_IMPROVEMENT_BPS` (default
    // 100 = 1%), use
    // `triggerLiquidationSplit`. Below the threshold the gas + tx
    // complexity isn't worth it. The split is atomic-revert-on-leg-
    // failure on-chain, and each leg must deliver its own share of the
    // floor (#2724), so we only invoke it when both legs are
    // independently OK at quote time, each clearing its share.
    const minImprovementBps = parsePosIntEnv(env.SPLIT_MIN_IMPROVEMENT_BPS, 100);
    const split =
      halfQuotes && splitTotal !== null
        ? pickSplitLegs(halfQuotes, quotes, minImprovementBps, { split: splitTotal, full: fullAmount, legs: [halfAmount, otherHalf], splitPlan })
        : null;
    if (split) {
      const splits = [
        { adapterIdx: split.a.call.adapterIdx, splitAmount: halfAmount, data: split.a.call.data },
        { adapterIdx: split.b.call.adapterIdx, splitAmount: otherHalf, data: split.b.call.data },
      ];
      // On ANY split revert, fall THROUGH to the full `triggerLiquidation`.
      try {
        const hash = await ctx.wallet.writeContract({
          address: ctx.diamond,
          abi: TRIGGER_ABI,
          functionName: 'triggerLiquidationSplit',
          args: [loanIdBig, splits],
          account,
          chain: ctx.wallet.chain,
        });
        const improvementBps = (split.gainBps);
        console.log(
          `[keeper] loan=${loanId} chain=${chain.name} submitted-split tx=${hash} form=${formName} via=${split.a.kind}+${split.b.kind} expected=${split.totalExpected} improvement=${improvementBps}bps over single-route`,
        );
        return true;
      } catch (splitErr) {
        // #2572 — a deferral ends the attempt: no later send of it may go out this
        // run. Rethrown to the outer catch, which logs it
        // as a deferral rather than as this route's failure.
        if (endsAttempt(ctx, splitErr)) throw splitErr;
        console.log(
          `[keeper] loan=${loanId} chain=${chain.name} split-reverted (${redactedError(splitErr, { stack: false }).slice(0, 140)}) — falling back to full liquidation`,
        );
        // do NOT return — fall through to the full `triggerLiquidation` below.
      }
    }

    // Default path: failover via `triggerLiquidation`. When no venue quoted
    // the full size, one real route is tried instead, so the failed sale is
    // recorded and the in-kind close can follow. Either way a sale whose
    // routes would all fail is sent only as the shared rule allows, and one
    // held for a silent venue is alerted.
    const verdict = await judgeFullLiquidation({
      client: publicClient,
      diamond: ctx.diamond,
      account: account.address,
      loanId: loanIdBig,
      lenderTokenId: loan.lenderTokenId,
      sellAmount: fullAmount,
      route: quotes,
      holds,
    });
    if (!verdict.send) {
      console.log(`[keeper] loan=${loanId} chain=${chain.name} full liquidation not sent: ${verdict.reason}`);
      skips?.note(loanIdBig, verdict.reason, verdict.held);
      return false;
    }
    const hash = await ctx.wallet.writeContract({
      address: ctx.diamond,
      abi: TRIGGER_ABI,
      functionName: 'triggerLiquidation',
      args: [loanIdBig, fullAmount, verdict.calls],
      account,
      chain: ctx.wallet.chain,
    });
    console.log(
      `[keeper] loan=${loanId} chain=${chain.name} submitted tx=${hash} form=${formName} preview=${verdict.preview} via=${quotes.ranked[0]?.kind ?? 'unquoted'} sell=${fullAmount} expected=${quotes.ranked[0]?.expectedOutput ?? 'none'}`,
    );
    return true;
  } catch (err) {
    // #2572 — a deferral came before broadcast (no nonce spent, nothing
    // sent) and is reported as a deferral. Any other failure here is
    // non-fatal — we logged + dedupe'd, so the watcher won't hammer the same
    // loan in this tick. The most common cause is "another keeper got there
    // first" or "MEV bot front-ran us", both of which are fine — the loan is
    // liquidated.
    reportSendError(`[keeper] loan=${loanId} chain=${chain.name}`, err, `err=${redactedError(err, { stack: false }).slice(0, 250)}`);
    return false;
  }
}

/**
 * Env keys that arm an individual periodic pass, on top of `KEEPER_ENABLED`.
 *
 * A union rather than `string` on purpose. The call sites this replaces each
 * reached their flag through
 * `(env as unknown as Record<string, string | undefined>)[key]` — a cast to
 * reach a field `Env` already declares. That cast bought nothing and cost
 * the compiler's help: a mistyped key compiled cleanly and read `undefined`
 * forever, leaving the pass permanently dark. Which is the same failure this
 * module's logging exists to expose, one layer down.
 */
export const PASS_ARMING_FLAGS = [
  'REWARD_REMIT_ENABLED',
  'REWARD_REMIT_ACK_ENABLED',
  'REWARD_COMMIT_ENABLED',
  'REWARD_SANCTIONS_KEEPER_ENABLED',
  'REWARD_HORIZON_HEARTBEAT_ENABLED',
  'REWARD_DAY_CLOSE_ENABLED',
  'GRACE_DEFAULT_ENABLED',
  'GRACE_SETTLE_IN_KIND_ENABLED',
  'PERIODIC_SETTLE_ENABLED',
  'HELD_RECOMMIT_ENABLED',
  'BASKET_MATCH_ENABLED',
  'BASKET_SERVICING_ENABLED',
  'BASKET_SLOT_FILL_ENABLED',
  'MATCH_BUNDLE_ENABLED',
  'AUTO_EXTEND_ENABLED',
  'REWARD_CLOSE_OUT_ENABLED',
  'REWARD_ZEROED_DAY_ENABLED',
  'REWARD_DELIVERY_CONFLICT_ENABLED',
  'REWARD_RETURN_TRANSPORT_ENABLED',
  'REWARD_REMAINDER_RETURN_ENABLED',
  'REWARD_ENTRY_SETTLE_ENABLED',
  'PROTOCOL_UPKEEP_ENABLED',
  'PREPAY_AUTO_LIST_ENABLED',
  'GRACE_SALE_ENABLED',
  'PROTECTED_ACCOUNT_ENABLED',
  'PROTECTED_LOCK_ENABLED',
  'PROTECTED_ALERTS_ENABLED',
  'STANDIN_REFRESH_ENABLED',
  'POSITION_UPKEEP_ENABLED',
  'REWARD_STAGING_UPKEEP_ENABLED',
  'REWARD_STAGING_UNWIND_ENABLED',
  'EXPIRED_TEARDOWN_ENABLED',
  'VAULT_BEACON_UPKEEP_ENABLED',
  'KEEPER_FEE_BALANCE_ALERT_ENABLED',
  'OPS_STATUS_ENABLED',
  'SANCTIONS_FRESHNESS_ALERT_ENABLED',
  'PRICE_CHANGE_DUE_ALERT_ENABLED',
  'PRICE_CHECKPOINT_ENABLED',
  'RATE_RECORD_ENABLED',
  'RATE_REFERENCE_UPDATE_ENABLED',
  'SEQUENCER_RECORD_ENABLED',
  'CROSS_CHECK_READING_ENABLED',
  'EXIT_RUNNER_ENABLED',
  'STANDING_TOPUP_ENABLED',
  'STANDING_PAYMENTS_ENABLED',
  'FALLBACK_END_ENABLED',
  'FALLBACK_FINISH_ENABLED',
  'PARKED_RELEASE_ENABLED',
  'PRICE_SILENCE_ENABLED',
  'PAUSE_RECORD_ENABLED',
  'PRICE_DAY_FILL_ENABLED',
  'AUTOMATION_NOTICE_ENABLED',
  'TERMS_ALERT_ENABLED',
  'ASSET_RANKINGS_ENABLED',
  'MARKET_DATA_COINGECKO_ENABLED',
  'MARKET_DATA_COINPAPRIKA_ENABLED',
  'MARKET_DATA_DEFILLAMA_ENABLED',
  'LIQUIDITY_TIER_ENABLED',
  'LIQUIDITY_TIER_ALERT_ENABLED',
  'CONFIDENCE_NO_VERDICT_ALERT_ENABLED',
  'PREPAY_SALE_SANCTIONS_SYNC_ENABLED',
  'TIER_PUSH_RETRY_ENABLED',
  'TIER_EXCLUSION_REFRESH_ENABLED',
  'REWARD_INDEX_COMPACT_ENABLED',
  'SANCTIONS_FLAG_REFRESH_ENABLED',
  'PLEDGE_SHORT_ALERT_ENABLED',
  'PLEDGE_COUNT_ENABLED',
  'CLAIM_RUN_ENABLED',
  // Read by a pass for one of its steps: the confidence reading sends
  // (liquidityConfidence) and the liquidator's sender pool (#4783).
  'CONFIDENCE_READING_ENABLED',
  'SENDER_POOL_ENABLED',
] as const;

/** One of {@link PASS_ARMING_FLAGS}. The list is a runtime value so a reader
 *  outside the type system (the deploy rehearsal's arming list, #3894) can
 *  refuse a flag no pass reads, instead of arming nothing under a typo. */
export type PassArmingFlag = (typeof PASS_ARMING_FLAGS)[number];

/**
 * Describe a rejected flag value WITHOUT echoing it.
 *
 * An earlier version printed the raw value quoted, which reads as harmless
 * for a boolean-ish binding and is not. `KEEPER_ENABLED` is `secret_text` on
 * the live Worker, and the whole reason this diagnostic exists is the case
 * where the value is NOT what was intended — a paste error is exactly how a
 * credential ends up in the wrong binding. Echoing it would write that
 * credential into the Worker logs, defeating the binding's no-readback
 * protection precisely in the scenario the diagnostic handles.
 *
 * So the classification is bounded: it names the FORM of the mistake, never
 * the content. Every failure mode #1475 set out to expose survives —
 * surrounding whitespace, wrong case, and a value that is simply not either
 * accepted spelling — and the character count distinguishes a four-letter
 * typo from a pasted key without disclosing which.
 *
 * `caseInsensitive` because the two gates genuinely differ: `KEEPER_ENABLED`
 * accepts `True`, the pass flags do not. Reporting "wrong case" for a value
 * the caller would have accepted would send an operator chasing a non-fault.
 */
export function describeFlagValue(
  raw: string | undefined,
  caseInsensitive: boolean,
): string {
  if (raw === undefined) return 'unset';
  if (raw === '') return 'empty';
  const accepts = (s: string): boolean => {
    const c = caseInsensitive ? s.toLowerCase() : s;
    return c === 'true' || c === '1';
  };
  const trimmed = raw.trim();

  // `false` is the DOCUMENTED way to disable the keeper (README: "Master
  // kill-switch; set to `false`"), so reporting it as `unrecognised (5
  // chars)` told an operator their deliberate shutdown looked like a typo —
  // during a shutdown or restore, which is exactly when a spurious
  // configuration warning is most expensive. An explicitly-off value is a
  // state, not a mistake, and the line should say so.
  //
  // Recognised case-insensitively on BOTH gates even though the pass flags
  // arm case-sensitively. This function only LABELS; it never arms, and the
  // caller has already decided the value is not accepted. `False` means the
  // same thing its author intended whichever flag it sits on.
  if (['false', '0'].includes(trimmed.toLowerCase())) {
    return trimmed === raw
      ? 'off (explicitly disabled)'
      : 'off (explicitly disabled), with surrounding whitespace';
  }
  if (trimmed !== raw) {
    return accepts(trimmed)
      ? 'has surrounding whitespace (otherwise correct — re-enter without it)'
      : `has surrounding whitespace and is unrecognised (${raw.length} chars)`;
  }
  if (!caseInsensitive && accepts(trimmed.toLowerCase())) {
    return 'wrong case — these flags require lowercase `true`';
  }
  return `unrecognised (${raw.length} chars)`;
}

/** `0x` + 32 bytes, hex-encoded. */
const KEEPER_KEY_CHARS = 66;

/**
 * Resolve the signing key to an account, or say — in bounded terms — why it
 * cannot be one.
 *
 * ONE implementation, used by both the gate and the consumer (#1540 r4/r5),
 * because two implementations of "is this key usable" is exactly how a pass
 * comes to announce `start` and then do nothing. `passIsArmed` originally
 * asked only whether the binding was non-empty; a syntax check replaced that
 * and still admitted 32 hex bytes that are not valid scalars — zero, or at
 * or above the secp256k1 order — which `privateKeyToAccount` rejects when
 * each pass builds its context, long after the line claiming it was armed.
 *
 * So the check IS the construction. Anything viem refuses is reported here
 * rather than re-derived: restating secp256k1's bounds in a second place
 * would recreate the divergence this exists to remove, and would go stale
 * the moment viem's validation changed.
 *
 * Cost is one key derivation per gated pass per tick. That is cheap, and
 * being certain the gate and the signer agree is worth more than saving it.
 *
 * The reason never quotes the value. An unusable key is still a key, and
 * this goes to the same log as everything else.
 */
export function resolveKeeperAccount(
  raw: string,
): { account: PrivateKeyAccount } | { problem: string } {
  const trimmed = raw.trim();
  const pk = trimmed.startsWith('0x') ? trimmed : `0x${trimmed}`;
  if (pk.length !== KEEPER_KEY_CHARS) {
    return {
      problem: `malformed (${pk.length} chars, expected ${KEEPER_KEY_CHARS})`,
    };
  }
  if (!/^0x[0-9a-fA-F]{64}$/.test(pk)) {
    return { problem: 'malformed (not hexadecimal)' };
  }
  try {
    return { account: privateKeyToAccount(pk as `0x${string}`) };
  } catch {
    // Right length, right alphabet, still not a key — zero, or at/above the
    // curve order. Deliberately not echoing the error: viem's message can
    // include the value.
    return { problem: 'malformed (not a valid signing key)' };
  }
}

/**
 * EVERY keeper-level reason the pass cannot run — not just the first.
 *
 * Two independent causes hide behind `isKeeperEnabled`: the flag being off,
 * and the signing key being absent. Both are unreadable, so an operator who
 * cannot tell them apart cannot tell which to fix. And they are reported
 * together rather than in sequence: stopping at the first would mean fixing
 * one binding and waiting a tick to discover the next, which is not what
 * "one cycle settles every switch" promises.
 */
function keeperBlockers(env: Env): string[] {
  const blockers: string[] = [];
  if (!keeperFlagOn(env)) {
    blockers.push(`KEEPER_ENABLED ${describeFlagValue(env.KEEPER_ENABLED, true)}`);
  }
  const key = signingKeyProblem(env);
  if (key !== null) blockers.push(`KEEPER_PRIVATE_KEY ${key}`);
  return blockers;
}

/** Whether `KEEPER_ENABLED` reads on (`true` or `1`, any case). */
export function keeperFlagOn(env: Env): boolean {
  const enabled = env.KEEPER_ENABLED;
  return enabled !== undefined && ['true', '1'].includes(enabled.toLowerCase());
}

/**
 * Why the signing key cannot sign (`unset`, or the form of the mistake), or
 * null when it can. Never the value: `resolveKeeperAccount` names only the
 * form. The machine-level ops alert (`signingKeyAlert.ts`, #3119) reads the
 * same answer the pass gate does, so the two cannot disagree.
 */
export function signingKeyProblem(env: Env): string | null {
  if (!env.KEEPER_PRIVATE_KEY) return 'unset';
  const resolved = resolveKeeperAccount(env.KEEPER_PRIVATE_KEY);
  return 'problem' in resolved ? resolved.problem : null;
}

/**
 * Unchanged in behaviour — delegates so the boolean and the reasons cannot
 * drift apart. A future cause added to one is a cause in the other.
 */
export function isKeeperEnabled(env: Env): boolean {
  return keeperBlockers(env).length === 0;
}

/**
 * Gate a periodic pass, and say so — exactly one line per pass per tick,
 * whichever way it goes.
 *
 * WHY (#1475). A pass whose arming flag read false and a pass that ran and
 * found nothing to do used to produce byte-identical output: silence. The
 * arming flags are `secret_text` bindings, so their values cannot be read
 * back from the API or the dashboard either. Between the two there was no
 * way at all to confirm a flag was set correctly — not by readback, not by
 * observation — and a typo (`ture`, a trailing newline) left the pass dark
 * and looking perfectly healthy. For reward remittance and commitment
 * reporting that is the worst case, because a silent stall looks exactly
 * like a quiet period.
 *
 * The skip line names the specific binding that stopped the pass and the FORM
 * of the mistake — never the value itself, for the reason given on
 * `describeFlagValue`. `KEEPER_PRIVATE_KEY` is reported only as present or
 * absent.
 *
 * ALL applicable blockers appear on the one line. Reporting only the first
 * would mean an operator fixes one binding, waits a tick, and discovers the
 * next — which is not what a single-cycle diagnosis is worth having for.
 *
 * One `wrangler tail` cycle resolves every gate on every gated pass.
 */
export function passIsArmed(
  env: Env,
  pass: string,
  flag?: PassArmingFlag,
): boolean {
  const blockers = keeperBlockers(env);
  if (flag !== undefined) {
    // Deliberately NOT lowercased, matching the behaviour this replaces.
    // `KEEPER_ENABLED` accepts `True`; these flags do not. Making them agree
    // would arm a fund-moving pass on a deploy that currently has it off, so
    // the asymmetry is surfaced in the log rather than silently resolved.
    const raw = env[flag];
    if (raw !== 'true' && raw !== '1') {
      blockers.push(`${flag} ${describeFlagValue(raw, false)}`);
    }
  }
  if (blockers.length > 0) {
    console.log(`[keeper] ${pass} skipped: ${blockers.join('; ')}`);
    noteSwitch(pass, false, blockers.join('; '));
    return false;
  }
  console.log(`[keeper] ${pass} start`);
  noteSwitch(pass, true);
  return true;
}

/**
 * Whether a pass's own arming flag reads on (`true` or `1`, exact case), the
 * same rule `passIsArmed` and `subStepArmed` apply, with no log line. For a
 * READ of another pass's posture (#4425: a notice says whether the step it
 * describes is being run), not for gating a pass.
 */
export function flagReadsArmed(raw: string | undefined): boolean {
  return raw === 'true' || raw === '1';
}

/**
 * Whether a sending pass gated on `flag` would run now: the keeper itself is
 * enabled with a usable key, and the flag reads on. Silent, like
 * `flagReadsArmed`.
 */
export function passWouldRun(env: Env, flag: PassArmingFlag): boolean {
  return isKeeperEnabled(env) && flagReadsArmed(env[flag]);
}

/**
 * Whether a SUB-STEP flag inside an already armed pass is on, and say so:
 * the same accepted spellings as {@link passIsArmed} (`true` or `1`,
 * case-sensitive), with one line per run naming the step, the flag and, when
 * it is off, the FORM of the value (never the value, per `describeFlagValue`).
 * A sub-step flag is a `secret_text` binding like a pass's own, so without the
 * line a misspelled flag would leave its step dark looking exactly like a
 * deliberate disarm (Codex #3006). A sub-step flag arms one more step of a
 * running pass, never the pass itself.
 */
export function subStepArmed(env: Env, pass: string, step: string, flag: PassArmingFlag): boolean {
  const raw = env[flag];
  const on = flagReadsArmed(raw);
  console.log(`[keeper] ${pass} ${step}: ${on ? `armed (${flag})` : `off: ${flag} ${describeFlagValue(raw, false)}`}`);
  return on;
}

/** What a pass states when it builds its signing context (#2572). */
export interface KeeperContextOptions {
  /** The pass's run deadline (`PassTick.deadlineMs`), honoured at each send's
   *  turn in the queue: a send whose turn comes after it is refused before
   *  signing (`SendPastDeadline`) and left for the next run. REQUIRED — every
   *  pass has one, and a pass that could omit it is how the liquidator,
   *  matcher and five others came to sign after their run was over. */
  readonly notAfterMs: number;
  /** The fetch the wallet's requests go through — a pass that caps its
   *  requests passes its budget's (see subrequestBudget.ts). */
  readonly fetchFn?: typeof fetch;
  /** #4783 — a sender-pool account to sign with instead of the primary key,
   *  given only by the HF liquidation ({@link liquidationSender}). Absent or
   *  null: the primary key, as for every other pass. */
  readonly sender?: PrivateKeyAccount | null;
}

/**
 * #4783 — the account that sends the HF liquidation of `loanId` on `chain`:
 * its sender-pool wallet when the pool is on, or null for the primary key.
 *
 * One exception keeps one wallet per loan: on a chain where the flash-loan
 * discount path can run (a route exists and `DISCOUNT_PATH_CHAIN_IDS` arms
 * the chain), every liquidation stays on the primary key, because the
 * FlashLoanLiquidator accepts only its one owner, the primary key. Routing
 * the loan's ordinary liquidation to a pool wallet there would put two of the
 * keeper's wallets on one loan.
 */
export function liquidationSender(
  env: Env,
  chainId: number,
  loanId: bigint,
  /** The pool, when the caller has already read it this run. */
  pool: SenderPool = resolveSenderPool(env),
): PrivateKeyAccount | null {
  if (!('missing' in flashLoanRoute(chainId)) && discountPathBlocker(env.DISCOUNT_PATH_CHAIN_IDS, chainId) === null) {
    return null;
  }
  return senderForLoan(pool, loanId);
}

export function buildKeeperContext(
  env: Env,
  chain: ChainConfig,
  publicClient: PublicClient,
  opts: KeeperContextOptions,
): KeeperContext | null {
  const { notAfterMs, fetchFn, sender } = opts;
  if (!env.KEEPER_PRIVATE_KEY) return null;
  // The same call the gate makes, so a key that logged `start` cannot be
  // rejected here, and one rejected here cannot have logged `start`.
  const resolved = resolveKeeperAccount(env.KEEPER_PRIVATE_KEY);
  if ('problem' in resolved) {
    console.error(`[keeper] KEEPER_PRIVATE_KEY ${resolved.problem}`);
    return null;
  }
  // #4783 — a loan's sends go to its pool sender when the pool is on. The
  // primary key must still be usable: it is the decider's key, and a keeper
  // whose primary key is broken sends nothing at all.
  const account = sender ?? resolved.account;
  // Queued (#2486): each signing account's sends on this chain are admitted
  // one at a time with a fresh nonce each, on its own queue.
  const over = (client: PublicClient): KeeperContext => {
    const wallet = queuedWallet(
      createWalletClient({
        account,
        // In an attempt (#4921) the wallet is on the attempt's provider.
        transport: sendTransport(chain.providers, fetchFn ? { fetchFn } : undefined, client),
      }),
      chain.id,
      notAfterMs,
      fetchFn,
    );
    noteLateBaseline(client, chain.id, account.address);
    return { wallet, client, diamond: chain.diamond as Address, chainId: chain.id, notAfterMs, over };
  };
  return over(publicClient);
}

// ─── Flash-loan / discount-path branch (Phase 3) ────────────────────
//
// Wraps the simulation + submission shape so the main decision tree
// in `maybeAutonomousLiquidate` stays readable. Returns `true` when a
// tx was submitted, `false` when the path was skipped (caller falls
// through to partial/split/atomic).

interface FlashLoanBranchArgs {
  env: Env;
  chain: ChainConfig;
  ctx: KeeperContext;
  publicClient: PublicClient;
  loanId: number;
  loanIdBig: bigint;
}

/**
 * Try the flash-loan-funded discount path. Three gates:
 *   1. Per-chain `FlashLoanLiquidator` deployed AND at least one
 *      flash-loan provider configured (Aave V3 / Balancer V2).
 *   2. The operator has armed the chain (`DISCOUNT_PATH_CHAIN_IDS`).
 *   3. The trade (discountedLiquidation.ts): the Diamond's preview says
 *      the liquidation can run, one of the Diamond's swap adapters is
 *      quoted to sell exactly its seizure, and the exact call simulates to a run that keeps at least
 *      its own fee. The Diamond's own discount-path switch is the
 *      preview's `Disabled` status.
 *
 * Returns true iff a tx was submitted. Every skip is logged with its
 * reason, and the caller falls through to the existing decision tree.
 */
async function tryFlashLoanDiscountedPath(
  args: FlashLoanBranchArgs,
): Promise<boolean> {
  const { env, chain, ctx, publicClient, loanId, loanIdBig } = args;

  // Gate 1 — the static route: our FlashLoanLiquidator and a provider on
  // this chain (`flashLoanRoute`, the same reading the start-up posture line
  // makes). Silent per loan, because the posture line already names every
  // armed chain this build has no route on; the bot continues with the
  // legacy branches.
  const resolvedRoute = flashLoanRoute(chain.id);
  if ('missing' in resolvedRoute) return false;
  const { route } = resolvedRoute;

  // Gate 2 — the operator has armed this chain (`DISCOUNT_PATH_CHAIN_IDS`,
  // discountPath.ts, #2633). The Diamond's own discount-path switch is read
  // per loan, as the preview's `Disabled` status (gate 3); this is the
  // operator's separate, affirmative step, so an unnamed chain, an unset
  // setting or one that cannot be read keeps the path inert.
  const blocker = discountPathBlocker(env.DISCOUNT_PATH_CHAIN_IDS, chain.id);
  if (blocker !== null) {
    console.log(`[keeper] loan=${loanId} chain=${chain.name} flash-loan-skip not-armed: ${blocker}`);
    return false;
  }

  // Gate 3 — the trade itself (#2697, discountedLiquidation.ts): the
  // Diamond's preview gives the debt and the seizure, the sale is quoted for
  // exactly that seizure through the Diamond's own swap adapters (#2734: the
  // liquidator sells through no other), with the route builder every forced
  // close uses, and the exact call is estimated, which simulates the whole
  // run. The run must keep at least its own fee, in the principal token's
  // units, or the liquidator reverts it.
  const account = ctx.wallet.account;
  if (!account) return false;
  const diamond = chain.diamond as Address;
  const functionName = liquidatorFunction(route.via);
  const plan = await planFlashLoanLiquidation({
    chainId: chain.id,
    loanId: loanIdBig,
    readPreview: () => readDiscountedLiquidation(publicClient, diamond, loanIdBig),
    quote: async (sellAmount, preview) => {
      const res = await orchestrateServerQuotes(env, publicClient, {
        chainId: chain.id,
        diamond,
        sellToken: preview.collateralAsset,
        buyToken: preview.principalAsset,
        sellAmount,
        txOrigin: account.address,
        seller: route.liquidator,
      });
      if (res.ranked.length === 0 && res.failed.length > 0) {
        console.log(
          `[keeper] loan=${loanId} chain=${chain.name} flash-loan quotes failed: ${res.failed.join(',')}`,
        );
      }
      return res.ranked.map((q) => ({
        kind: q.kind,
        expectedOutput: q.expectedOutput,
        adapter: q.adapter,
        adapterData: q.call.data,
      }));
    },
    estimateFee: (args) =>
      estimateTxFeeWei(publicClient, chain.id, {
        address: route.liquidator,
        abi: FlashLoanLiquidatorABI as Abi,
        functionName,
        args,
        account,
      }),
    minProfit: (principalAsset, feeWei) => minProfitForFee(publicClient, diamond, chain.id, principalAsset, feeWei),
  });
  if (plan.kind === 'skip') {
    console.log(`[keeper] loan=${loanId} chain=${chain.name} flash-loan-skip ${plan.reason}`);
    return false;
  }

  try {
    const hash = await ctx.wallet.writeContract({
      address: route.liquidator,
      abi: FlashLoanLiquidatorABI,
      functionName,
      args: plan.args,
      account,
      chain: ctx.wallet.chain,
    });
    console.log(
      `[keeper] loan=${loanId} chain=${chain.name} submitted-flashloan ` +
        `tx=${hash} via=${route.via} swap=${plan.quote.kind} ` +
        `debt=${plan.preview.debt} sell=${plan.preview.seized} ` +
        `expected=${plan.quote.expectedOutput} minProfit=${plan.minProfit}`,
    );
    return true;
  } catch (err) {
    // #2572 — put off by the slot: rethrown so the caller's outer catch logs one
    // deferral instead of falling through to legacy branches, whose sends must
    // not go out this run either.
    if (endsAttempt(ctx, err)) throw err;
    console.error(
      `[keeper] loan=${loanId} chain=${chain.name} flash-loan-submit-failed ` +
        `err=${redactedError(err, { stack: false }).slice(0, 250)}`,
    );
    // Fall through to legacy branches so the loan still gets
    // liquidated somehow.
    return false;
  }
}

