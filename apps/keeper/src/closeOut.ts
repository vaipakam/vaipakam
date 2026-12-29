/**
 * apps/keeper — one loan's `DefaultedFacet.triggerDefault` attempt, shared
 * by the two passes that may send it.
 *
 * ONE OWNER PER LOAN. Both passes sign from the same keeper account, and two
 * passes each deciding for themselves whether to close one loan race two
 * terminal transactions however the decision is split (#2485 r2, r3, r5,
 * r6). So the health-factor line, read again at the final gate's block,
 * decides which pass a loan belongs to, and each role refuses the other's:
 *
 *  - `grace` — the grace-default pass (#2483). A past-grace loan ABOVE the
 *    line: quote a sale of only the collateral its debt needs (#2796, the
 *    contract's `previewForcedSale(loanId, TimeBasedDefault)` range) and
 *    send a `sale`, a `record` (every route failed and the chain only writes
 *    that down; with one real route when every venue declined), or an `other`
 *    ending (an illiquid or rental in-kind close, an internal match). A
 *    settlement in kind, once the chain opens one, is sent only while its own
 *    switch is on.
 *  - `in-kind` — the HF liquidator's no-route fallback (#2487). A past-grace
 *    loan BELOW the line, for which no venue quoted at any size. Sent with
 *    an empty try-list, and only when the preview shows a terminal no-swap
 *    close: `LoanDefaulted` for this loan, no swap event of either kind, no
 *    internal match. That is the contract's in-kind branch for liquid
 *    collateral whose LTV has collapsed, which hands the lender the
 *    collateral itself. Every other ending is the liquidator's ordinary
 *    route, or nobody's yet: a liquid loan whose LTV has not collapsed
 *    reverts `NoEnabledSwapRoute` with an empty list, and the preview says
 *    `unknown`.
 *
 * WHAT A CALL MAY BE SENT AS is the shared library's one rule
 * (`judgeCloseOut` in `@vaipakam/lib/routeBuilder`), asked by both roles here
 * and by the liquidator's full liquidation ({@link judgeFullLiquidation}).
 * No file of this app decides on a fallback ending itself.
 *
 * Everything else is the same for both roles, and lives here once: a send
 * still pending from an earlier run holds this one, the sale interlock
 * (#2078) refuses a loan whose lender position a buyer has accepted, the
 * collateral must not have changed since it was read (#2472), and the
 * preview runs at the same fresh block as the gate's other reads.
 *
 * THE SALE SIZE (#2796). A default that sells takes a `sellAmount`, the
 * collateral the try-list was quoted for, and the contract accepts it only
 * inside the range `previewForcedSale` reports at the settling block. The
 * attempt quotes the middle of that range (`forcedSaleQuoteAmount`, shared
 * with the app), re-reads the range at the gate's block, and refuses a
 * quote that has left it. An empty-list close sells nothing and passes 0,
 * which an in-kind branch ignores.
 *
 * The same kind-3 plan also says whether the default sells at all: it is
 * all zero whenever the contract's one route rule (`LibDefaultRoute`) sends
 * the loan anywhere but the sale route — an unpriced pair (the unpriced
 * fallback), an illiquid or collapsed loan (in kind), a refused one, or one
 * not yet due. Such a loan is sent with 0 and an empty list, and the gate's
 * preview decides: an in-kind or unpriced-fallback close succeeds there, a
 * refused or not-due one reverts and is skipped. A plan whose answer flips
 * between the first read and the gate's (sale to none, or none to sale)
 * means the route moved, and the attempt is skipped. A plan read that
 * reverts (a distrusted price) skips, as the default itself would revert.
 */

import {
  encodeFunctionData,
  type Abi,
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
  zeroAddress,
} from 'viem';
import {
  DefaultedFacetABI,
  DiamondLoupeFacetABI,
  LoanFacetABI,
} from '@vaipakam/contracts/abis';
import { classifyHfReadFailure, hasNoHealthFactorByDesign } from './hfRevert';
import { revertSelector } from './callErrors';
import { readPriceWait, type PriceWait } from './lastSale';
import { describeFailure } from '@vaipakam/lib/errorDescription';
import {
  forcedSaleQuoteAccepted,
  forcedSaleQuoteAmount,
  judgeCloseOut,
  settlementStaysClosed,
  type CloseOutPreview,
  type CloseOutVerdict,
} from '@vaipakam/lib/routeBuilder';
import {
  BOUNDED_LISTING_SELECTOR,
  probeSaleHoldLive,
  saleHoldBlocksSettlement,
  type SaleListingHoldState,
} from '@vaipakam/lib/saleHold';
import type { AdapterCall } from '@vaipakam/lib/swapRoutes';
import { HF_LIQUIDATION_THRESHOLD } from './hfLine';
import { readCloseOutSale, readOneAsCloseOut } from './closeOutRead';
import { heldWithoutRoute, saleHeld, venueHold, type HeldSale, type VenueHold } from './failedSale';
import type { SaleHolds } from './saleHold';
import type { ServerOrchestrationResult } from './serverQuotes';
import { keeperTxPending, sendInSubmissionSlot } from './keeperSend';
import { PastRunDeadline, readPhaseClient, type BatchResult } from './batchRead';
import { boundedCall } from './passReader';
import { positionNftForDiamond } from './positionNft';
import { gateOf, openingHead, withAttempt } from './attempt';
import type { KeeperContext } from './keeper';
import { basketSkipReason, collateralClass } from './basketGuard';
import { judgeBasketStep, type BasketEnding, type BasketRoutes } from './basketSale';

const DEFAULTED_ABI: Abi = DefaultedFacetABI as Abi;
const LOUPE_ABI: Abi = DiamondLoupeFacetABI as Abi;
const LOAN_ABI: Abi = LoanFacetABI as Abi;

/** LibVaipakam.AssetType.ERC20. */
const ASSET_TYPE_ERC20 = 0;

/** Which pass is attempting the close-out; see the module header. */
export type CloseOutRole = 'grace' | 'in-kind';

/** The loan fields an attempt reads. */
export interface GraceLoan {
  assetType: number;
  collateralAssetType: number;
  collateralAsset: Address;
  collateralAmount: bigint;
  principalAsset: Address;
  lenderTokenId: bigint;
}

/** What happened to one candidate — the log line, and what tests assert. */
export type GraceDefaultOutcome =
  // `preview` is the ending the chain showed — `sale` is the only one that
  // swaps — and `calls` is the try-list sent, which an `other` ending (an
  // internal match, an in-kind close) may not use at all.
  // `basket` is what a basket loan's default was judged to do (#4537 D2).
  | { kind: 'submitted'; tx: string; preview: CloseOutPreview; calls: number; sellAmount: bigint; basket?: string }
  // The signed transaction went to the RPC and no answer came back: it may
  // be in the mempool or may never have arrived. `tx` is its hash, computed
  // locally from the signed bytes, so an operator can look it up; the
  // next run's pending-transaction check settles it on-chain either way.
  | {
      kind: 'unconfirmed';
      tx: string;
      preview: CloseOutPreview;
      calls: number;
      sellAmount: bigint;
      basket?: string;
      reason: string;
    }
  | Skipped;

/** An attempt that sends nothing, and why; `held` when it is a due sale
 *  waiting on a venue (`failedSale.ts`). */
export type Skipped = { kind: 'skipped'; reason: string; held?: HeldSale };

/** The skip reason for an attempt whose reads the run's read cutoff ended. */
export const READS_PAST_CUTOFF = 'reads-past-cutoff (the run reached its read cutoff before this attempt finished reading; tried again on a later visit)';

/**
 * An attempt's read phase, stopped at `cutoff` (`runWindow.ts` rule 3): every
 * read before the send, the opening head and the gate's included, either finishes by then or is
 * abandoned, and the attempt sends nothing, so a slow RPC cannot use the time
 * the send needs. The judge reads only through `reads`, which refuses any
 * request past the cutoff, so a judge abandoned there and then let go on by
 * a late answer starts nothing more (#3070 r1). Any other failure is the
 * caller's, as before.
 */
export async function readsBy<T>(
  cutoff: number,
  client: PublicClient,
  judge: (reads: PublicClient) => Promise<T | Skipped>,
): Promise<T | Skipped> {
  try {
    return await boundedCall(cutoff, 'the attempt\'s reads', async () => {
      const reads = readPhaseClient(client, cutoff);
      await openingHead(reads);
      return judge(reads);
    });
  } catch (err) {
    if (err instanceof PastRunDeadline) return { kind: 'skipped', reason: READS_PAST_CUTOFF };
    throw err;
  }
}

/** Everything one loan's attempt needs, injected so the decision is
 *  testable without an RPC. */
export interface GraceDefaultDeps {
  client: PublicClient;
  wallet: WalletClient;
  diamond: Address;
  chainId: number;
  /** The sending pass's run deadline (#2572), enforced at the send's turn. */
  notAfterMs: number;
  /** When the attempt's reads stop (`runWindow.ts` rule 3): the run deadline
   *  less the send reserve (`readCutoffMs`). */
  readCutoff: number;
  /** The client and wallet over an attempt's client (`attempt.ts`). */
  over?: KeeperContext['over'];
  /** Whether the `grace` role may send a settlement in kind once the shared
   *  rule allows one. Off, such a loan is skipped with the reason. */
  settleInKind: boolean;
  /** Builds the try-list for a sale of `sellAmount` of the loan's
   *  collateral, reading through `reads` (the attempt's client) and making no
   *  request (RPC or quote) at or after `cutoff`, its read cutoff. The `in-kind` role never calls it: it sends an
   *  empty list by definition. */
  buildRoute: (loan: GraceLoan, sellAmount: bigint, cutoff: number, reads: PublicClient) => Promise<ServerOrchestrationResult>;
  /** Quotes a basket loan's legs, or null while basket servicing is switched
   *  off, when such a loan is passed over and alerted. */
  basket: BasketRoutes | null;
  /** How long a failing sale has been held for a silent venue. */
  holds: SaleHolds;
}

/** The grace-default pass's attempt: {@link attemptCloseOut} as `grace`. */
export function attemptGraceDefault(
  deps: GraceDefaultDeps,
  loanId: bigint,
): Promise<GraceDefaultOutcome> {
  return attemptCloseOut(deps, loanId, 'grace');
}

/** One loan: interlock, route, preview, final gate, submit. Never sends
 *  when any step cannot establish its answer, and reads nothing past the
 *  run's read cutoff. */
export function attemptCloseOut(
  deps: GraceDefaultDeps,
  loanId: bigint,
  role: CloseOutRole,
): Promise<GraceDefaultOutcome> {
  return withAttempt(deps, { cutoffMs: deps.readCutoff }, (on) => closeOutOn(on, loanId, role));
}

async function closeOutOn(deps: GraceDefaultDeps, loanId: bigint, role: CloseOutRole): Promise<GraceDefaultOutcome> {
  const judged = await readsBy(deps.readCutoff, deps.client, (reads) => decideCloseOut(deps, reads, loanId, role));
  if (judged.kind === 'skipped') return judged;
  const { data, preview, calls, sellAmount, basket } = judged;
  const what = { preview, calls, sellAmount, ...(basket !== undefined ? { basket } : {}) };
  // Prepared, signed and broadcast in the account's submission slot (#2486),
  // so no other pass's send on this chain can take the same nonce. A
  // broadcast whose answer was lost is reported as such, with its hash.
  const sent = await sendInSubmissionSlot(deps.wallet, deps.chainId, deps.notAfterMs, deps.diamond, data);
  return sent.kind === 'submitted'
    ? { kind: 'submitted', tx: sent.tx, ...what }
    : { kind: 'unconfirmed', tx: sent.tx, ...what, reason: sent.reason };
}

/** A close-out the reads found sendable: the call, and what it was judged on. */
interface SendableCloseOut {
  kind: 'send';
  data: Hex;
  preview: CloseOutPreview;
  calls: number;
  sellAmount: bigint;
  basket?: string;
}

/** The attempt's read phase: interlock, route, preview, final gate. Every
 *  read goes through `client`, the cutoff-bound one `readsBy` gives. */
async function decideCloseOut(
  deps: GraceDefaultDeps,
  client: PublicClient,
  loanId: bigint,
  role: CloseOutRole,
): Promise<SendableCloseOut | Skipped> {
  const { wallet, diamond } = deps;
  const keeper = wallet.account?.address;
  if (!keeper) return { kind: 'skipped', reason: 'no-keeper-account' };

  // A send from an earlier run may still be pending — on this loan, or on
  // another pass's. The loan then still reads Active and defaultable, and a
  // second `triggerDefault` would queue behind the first only to revert once
  // it lands. While one is unmined, this run waits.
  const pending = await keeperTxPending(client, keeper, deps.chainId);
  if (pending !== null) return { kind: 'skipped', reason: pending };

  const loan = await readLoan(client, diamond, loanId);

  // The owner rule, first on an early read so a loan that is plainly the
  // other pass's costs nothing more, then again at the gate's block.
  const hf = await hfStanding(client, diamond, loanId);
  if (typeof hf === 'object') return { kind: 'skipped', reason: noStanding(hf) };
  const notOurs = ownerVerdict(role, hf);
  if (notOurs !== null) return { kind: 'skipped', reason: notOurs };

  const sale = await saleVerdict(client, diamond, loanId, loan.lenderTokenId, keeper);
  if (sale !== null) return { kind: 'skipped', reason: sale };

  // #4537: the loan is this role's and its close-out is due. A basket loan
  // names no single collateral to quote or close in kind; its default is the
  // basket one, sized and judged leg by leg (`basketSale.ts`) under the same
  // owner rule and sale interlock.
  const cls = await collateralClass(client, diamond, loanId, loan);
  if (cls.kind === 'basket' && role === 'grace' && deps.basket !== null) {
    const judged = await judgeBasketStep(
      {
        client,
        keeper,
        diamond,
        routes: deps.basket,
        holds: deps.holds,
        readCutoff: deps.readCutoff,
        // The rule below has asked it at the same block.
        saleHold: async () => null,
        gate: async (gate, block) => {
          const [late, sale] = await Promise.all([
            hfStanding(gate, diamond, loanId, block),
            saleVerdict(gate, diamond, loanId, loan.lenderTokenId, keeper, block),
          ]);
          if (typeof late === 'object') return noStanding(late);
          return ownerVerdict(role, late) ?? sale;
        },
      },
      { loanId, principalAsset: loan.principalAsset, legs: cls.legs },
      { step: 'default' },
    );
    if (judged.kind === 'skipped') return judged;
    if (judged.ending === 'in-kind' && judged.afterFailedSale && !deps.settleInKind) {
      return { kind: 'skipped', reason: `${judged.note}: ${SETTLE_IN_KIND_OFF}` };
    }
    return {
      kind: 'send',
      data: judged.data,
      preview: BASKET_PREVIEW[judged.ending],
      calls: judged.routes,
      sellAmount: 0n,
      basket: judged.note,
    };
  }
  const passedOver = basketSkipReason(cls, role === 'grace' ? 'past-grace default' : 'in-kind close');
  if (passedOver !== null) return { kind: 'skipped', reason: passedOver };

  // A swap is possible only between two ERC-20s; every other shape sends
  // the empty list, and the contract takes its in-kind or rental branch or
  // refuses (a liquid ERC-20 needs a route: `NoEnabledSwapRoute`). The
  // in-kind role always sends the empty list: no venue quoted, which is
  // why it is attempting this at all.
  const swappable =
    loan.collateralAssetType === ASSET_TYPE_ERC20 && loan.assetType === ASSET_TYPE_ERC20;
  let calls: readonly AdapterCall[] = [];
  let routeNote = '';
  let sellAmount = 0n;
  // Only a grace attempt on an ERC-20 pair can sell, so only it reads the
  // plan; whether it then sells is the plan's answer.
  const readsPlan = role === 'grace' && swappable;
  let planSells = false;
  let route: ServerOrchestrationResult | null = null;
  if (readsPlan) {
    // The contract sizes the sale; the quote is built for an amount inside
    // the range it accepts. A plan that sells nothing is a default by
    // another route, sent with 0 and the empty list for the gate's preview
    // to judge.
    const plan = await readCloseOutSale(client, diamond, loanId, 'DefaultSale');
    const quoted = forcedSaleQuoteAmount(plan);
    if (quoted !== null) {
      planSells = true;
      sellAmount = quoted;
      route = await deps.buildRoute(loan, sellAmount, deps.readCutoff, client);
      calls = callsOf(route);
      if (route.failed.length > 0) routeNote = ` (failed: ${route.failed.join(',')})`;
    }
  }

  // THE FINAL GATE, pinned to one fresh block: the owner rule, the sale
  // state, the collateral the attempt was judged on AND the preview, judged
  // together. The preview belongs here rather than before the gate: pool
  // liquidity, an adapter or a quote can change in the moments between, and
  // an ending that differs at the block the send is judged against must not
  // be sent on an earlier block's word.
  //
  // The health factor is read again because a price can cross the line
  // while the route is quoted, and a loan that crossed it belongs to the
  // other pass from that moment.
  //
  // An empty list still previews: a liquid loan reverts, an illiquid or
  // collapsed one takes the in-kind branch, and only the chain knows which.
  const venues = venueHold({ loanId, kind: 'default', holds: deps.holds, quotes: route === null ? [] : [route] });
  const gate = gateOf(client);
  const gateBlock = await gate.getBlockNumber({ cacheTime: 0 });
  const saleAtGate = saleVerdict(gate, diamond, loanId, loan.lenderTokenId, keeper, gateBlock);
  const [lateHf, lateSale, live, judged, latePlan] = await Promise.all([
    hfStanding(gate, diamond, loanId, gateBlock),
    saleAtGate,
    readLoan(gate, diamond, loanId, gateBlock),
    judgeCloseOut({
      client: gate,
      diamond,
      account: keeper,
      loanId,
      sellAmount,
      calls,
      blockNumber: gateBlock,
      intent: role === 'grace' ? 'sale-first' : 'no-sale-close',
      notHeard: venues.notHeard,
      silence: venues.silence,
      saleHold: () => saleAtGate,
    }),
    readsPlan
      ? readCloseOutSale(gate, diamond, loanId, 'DefaultSale', gateBlock)
      : Promise.resolve(null),
  ]);
  if (typeof lateHf === 'object') return { kind: 'skipped', reason: `gate:${noStanding(lateHf)}` };
  const lateNotOurs = ownerVerdict(role, lateHf);
  if (lateNotOurs !== null) return { kind: 'skipped', reason: `gate:${lateNotOurs}` };
  if (lateSale !== null) return { kind: 'skipped', reason: `gate:${lateSale}` };
  // For a quoted sale the adapter sells only the quoted amount, so a top-up
  // would land in no one's claim (#2472). For an in-kind close nothing was
  // quoted, but the decision was judged on this collateral, and a changed
  // amount means something moved the loan while it was being judged.
  if ((swappable || role === 'in-kind') && live.collateralAmount !== loan.collateralAmount) {
    return { kind: 'skipped', reason: 'gate:collateral-changed' };
  }

  // The route moved between the reads: a sale became a no-sale default or
  // the reverse, so what was built is the wrong call.
  if (latePlan !== null && (forcedSaleQuoteAmount(latePlan) !== null) !== planSells) {
    return {
      kind: 'skipped',
      reason: `gate:plan-changed (sells ${planSells}->${!planSells})`,
    };
  }
  // The range moves with accrual and price; a quote that has left it would
  // revert `ForcedSaleQuoteOutOfRange`, so it is quoted again next run.
  if (latePlan !== null && planSells && !forcedSaleQuoteAccepted(latePlan, sellAmount)) {
    return {
      kind: 'skipped',
      reason: `gate:quote-out-of-range quoted=${sellAmount} range=[${latePlan.sell},${latePlan.maxSell}]`,
    };
  }

  const { verdict, detail } = judged;
  const step = 'past-grace default';
  const trial = `preview=${detail.preview} calls=${calls.length}${routeNote}`;
  if (FAILING.has(detail.preview)) await venues.saleFailed();
  // A sale due and no route at all: an internal match could still have closed
  // it, and the preview shows none did.
  if (route !== null && calls.length === 0 && detail.preview === 'unknown') {
    return { kind: 'skipped', ...heldWithoutRoute(step, `no venue quoted sell=${sellAmount}${routeNote}`, [route]) };
  }
  // With the switch off, a call that could settle the loan is not sent. One
  // that would only record a failure can still land after the opening time, so
  // it goes only while the chain is known to stay closed. A sale held for a
  // silent venue is no different: its hold would end in no send.
  const failedSale =
    verdict.act === 'send' ? verdict.as === 'in-kind' || verdict.as === 'record' : verdict.act === 'wait' && verdict.lacks === 'venues';
  if (failedSale && !deps.settleInKind && !settlementStaysClosed(judged.gate)) {
    return { kind: 'skipped', reason: `${trial}: ${SETTLE_IN_KIND_OFF}` };
  }
  if (verdict.act !== 'send') return { kind: 'skipped', ...notSent(step, trial, verdict, venues) };
  return {
    kind: 'send',
    data: encodeFunctionData({ abi: DEFAULTED_ABI, functionName: 'triggerDefault', args: [loanId, sellAmount, calls] }),
    preview: detail.preview,
    calls: calls.length,
    sellAmount,
  };
}

/** A basket ending in the words the close-out outcomes use. */
const BASKET_PREVIEW: Record<BasketEnding, CloseOutPreview> = {
  sold: 'sale',
  stamped: 'other',
  deferred: 'deferred',
  'in-kind': 'other',
};

/** Null when the loan is this role's to close; otherwise the reason not to. */
function ownerVerdict(role: CloseOutRole, hf: 'above' | 'under-water' | 'none'): string | null {
  if (role === 'grace') return hf === 'under-water' ? LEFT_TO_LIQUIDATOR : null;
  return hf === 'under-water' ? null : LEFT_TO_GRACE_DEFAULT;
}

/** Why the grace pass left a loan the shared rule would settle in kind. */
export const SETTLE_IN_KIND_OFF = 'this call could settle the loan in kind, and this pass does not send that (GRACE_SETTLE_IN_KIND_ENABLED is not true)';

/** The trials of a sale no route completed. One that could not be read says
 *  nothing of the sale. */
const FAILING: ReadonlySet<CloseOutPreview> = new Set(['deferred', 'fallback']);

/** The routes a close-out of `route`'s sale carries: what the venues quoted,
 *  or one real route when none did, so that a sale nobody would make is tried
 *  and its failure recorded. */
function callsOf(route: Pick<ServerOrchestrationResult, 'calls' | 'bareRoute'>): readonly AdapterCall[] {
  return route.calls.length === 0 && route.bareRoute ? [route.bareRoute] : route.calls;
}

/** The skip for a verdict that sends nothing; one held for a silent venue
 *  carries what operators are told. */
function notSent(
  step: string,
  trial: string,
  verdict: Exclude<CloseOutVerdict, { act: 'send' }>,
  venues: VenueHold,
): { reason: string; held?: HeldSale } {
  if (verdict.act === 'wait' && verdict.lacks === 'venues') {
    return { reason: saleHeld(step, `${trial}: ${verdict.reason}`), held: venues.held() };
  }
  return { reason: `${trial}: ${verdict.reason}` };
}

/** What a full liquidation may do now: send these routes, or not and why. */
export type FullLiquidation =
  | { send: true; preview: CloseOutPreview; calls: readonly AdapterCall[] }
  | { send: false; reason: string; held?: HeldSale };

/**
 * Whether the liquidator may send `triggerLiquidation` for the loan's full
 * sale, and with which routes.
 *
 * The liquidator settles a loan in kind without a switch, but only when the
 * shared rule allows that ending. A loan under water is not held back by a
 * trial run the node could not show while the call is known to only record a
 * failure: whether it reverts is the send's own gas estimate to say. A venue
 * that gave no word holds a failing sale here too, for the shorter time of a
 * loan under its line (`failedSale.ts`).
 */
export async function judgeFullLiquidation(deps: {
  client: PublicClient;
  diamond: Address;
  account: Address;
  loanId: bigint;
  lenderTokenId: bigint;
  sellAmount: bigint;
  route: ServerOrchestrationResult;
  holds: SaleHolds;
}): Promise<FullLiquidation> {
  const { diamond, account, loanId, route, sellAmount } = deps;
  const step = 'health-factor liquidation';
  const calls = callsOf(route);
  if (calls.length === 0) {
    const why = `no venue quoted sell=${sellAmount} (failed: ${route.failed.join(',') || 'none listed'})`;
    return { send: false, ...heldWithoutRoute(step, why, [route]) };
  }
  const venues = venueHold({ loanId, kind: 'liquidation', holds: deps.holds, quotes: [route] });
  const gate = gateOf(deps.client);
  const blockNumber = await gate.getBlockNumber({ cacheTime: 0 });
  const { verdict, detail } = await judgeCloseOut({
    client: gate,
    diamond,
    account,
    loanId,
    step: 'triggerLiquidation',
    sellAmount,
    calls,
    blockNumber,
    intent: 'sale-first',
    notHeard: venues.notHeard,
    silence: venues.silence,
    saleHold: () => saleVerdict(gate, diamond, loanId, deps.lenderTokenId, account, blockNumber),
    sendUnread: true,
  });
  if (FAILING.has(detail.preview)) await venues.saleFailed();
  if (verdict.act === 'send') return { send: true, preview: detail.preview, calls };
  return { send: false, ...notSent(step, `preview=${detail.preview} calls=${calls.length}`, verdict, venues) };
}

export async function readLoan(
  client: PublicClient,
  diamond: Address,
  loanId: bigint,
  blockNumber?: bigint,
): Promise<GraceLoan> {
  return (await client.readContract({
    address: diamond,
    abi: LOAN_ABI,
    functionName: 'getLoanDetails',
    args: [loanId],
    blockNumber,
  })) as GraceLoan;
}

/** Null when the sale state permits a close-out; otherwise the reason not
 *  to send. A probe that throws is a reason too — never a pass. */
export async function saleVerdict(
  client: PublicClient,
  diamond: Address,
  loanId: bigint,
  lenderTokenId: bigint,
  keeper: Address,
  blockNumber?: bigint,
): Promise<string | null> {
  let state: SaleListingHoldState;
  try {
    state = await probeSaleHoldLive(client, positionNftForDiamond(diamond), loanId, lenderTokenId, keeper, blockNumber);
  } catch (err) {
    return `sale-unread:${describeFailure(err)}`;
  }
  if (saleHoldBlocksSettlement(state)) return `sale-${state}`;
  if (state === 'none') return null;
  // A listing stands (live or ended). The classifier's reading of it holds
  // only on a Diamond that routes the bounded-listing lifecycle; a legacy
  // one shares the error names with different meanings.
  try {
    const facet = (await client.readContract({
      address: diamond,
      abi: LOUPE_ABI,
      functionName: 'facetAddress',
      args: [BOUNDED_LISTING_SELECTOR],
      blockNumber,
    })) as Address;
    return facet === zeroAddress ? 'sale-legacy-listing' : null;
  } catch (err) {
    return `sale-unread:${describeFailure(err)}`;
  }
}

/** Where the loan stands against the liquidator's line.
 *
 *  `none`: the loan has no health factor, so no liquidation can take it and
 *  the due-date passes may. That is a loan whose assets were not priced when
 *  it opened, one with no collateral of its own, or one whose price source has
 *  ended and whose default now needs no price (`lastSale.ts`).
 *
 *  `waits`: an asset of it has no price a close-out may use, and the chain
 *  closes it by nothing until that changes. A wait, not a fault.
 *
 *  Read as the liquidation itself would read it (`closeOutRead.ts`), so a price
 *  resting on one source while a close-out may go ahead on it is an answer.
 *
 *  Every other refusal is `unread`: a price the contract does not vouch for
 *  now (stale, diverging, waiting for a cross-check, or no feed, which only a
 *  loan priced when it opened and whose feed was removed since answers) says nothing about which
 *  side of the line the loan is on, so it is never taken as healthy. */
export type HfStanding = 'above' | 'under-water' | 'none' | { unread: string } | { waits: string };

/** Why a loan with no standing to act on is left, in a pass's own line. */
export function noStanding(hf: { unread: string } | { waits: string }): string {
  return 'waits' in hf ? `price-wait: ${hf.waits}` : `hf-unread:${hf.unread}`;
}

/** Where a health read puts the loan, or its refusal, which only what the loan
 *  waits for can place ({@link standingAfterRefusal}). One rule for a single
 *  read and for a batch (`priceWaits.ts`). Pure. */
export function standingOfHealth(r: BatchResult): HfStanding | { refused: unknown } {
  if (r.status === 'success') return (r.result as bigint) < HF_LIQUIDATION_THRESHOLD ? 'under-water' : 'above';
  if (hasNoHealthFactorByDesign(classifyHfReadFailure(r.error))) return 'none';
  // Only a refusal can be a price wait; a read that never ran says nothing.
  return revertSelector(r.error) === undefined ? { unread: describeFailure(r.error) } : { refused: r.error };
}

/** The standing of a loan whose health read was refused, by what it waits
 *  for. Pure. */
export function standingAfterRefusal(refused: unknown, wait: PriceWait | null): HfStanding {
  if (wait === null) return { unread: describeFailure(refused) };
  return wait.closes ? 'none' : { waits: wait.why };
}

export async function hfStanding(
  client: PublicClient,
  diamond: Address,
  loanId: bigint,
  blockNumber?: bigint,
): Promise<HfStanding> {
  const read = await readOneAsCloseOut(client, diamond, { id: loanId, kind: 'HealthFactor' }, blockNumber).then(
    (result): BatchResult => ({ status: 'success', result }),
    (error: unknown): BatchResult => ({ status: 'failure', error }),
  );
  const standing = standingOfHealth(read);
  if (typeof standing !== 'object' || !('refused' in standing)) return standing;
  return standingAfterRefusal(standing.refused, await readPriceWait(client, diamond, loanId, blockNumber));
}

export const LEFT_TO_LIQUIDATOR = 'hf-liquidatable (left to the liquidator)';
export const LEFT_TO_GRACE_DEFAULT = 'hf-above-line (left to the grace-default pass)';
