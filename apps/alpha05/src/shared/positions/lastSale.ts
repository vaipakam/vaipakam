/**
 * #3640 — the last sale of a loan whose price has ended.
 *
 * A loan priced at opening is closed out only at a vouched price. When a
 * source of one of its assets stops answering, a record is made; once the
 * record has stood for its whole wait, is confirmed, and the loan is past its
 * grace, anyone may start a sale of the whole collateral at a price that only
 * falls, down to what the loan owes. Anyone may buy it from their own wallet.
 * With no buyer by the end, the ordinary default hands the collateral to the
 * lender's side.
 *
 * Where a loan stands is the protocol's answer (`lastSale`), read whole at
 * one block. The lengths come from the record it reports, never from the
 * settings, which may have changed since.
 */
import { erc20Abi, parseEventLogs, type Abi, type Log, type PublicClient } from 'viem';
import { BasketReduceFacetABI, ForcedSalePreviewFacetABI, LastSaleFacetABI, LastSaleViewFacetABI } from '@vaipakam/contracts/abis';
import { FORCED_SALE_KIND } from '@vaipakam/lib/routeBuilder';
import type { OwnStateClient } from '../../chain/ownRail';
import type { CopyAccess } from '../copy/useCopy';
import { refusalFromData, refusalFromError } from '../eligibility/refusal';
import type { Refusal } from '../eligibility/types';
import { tokenAcceptsApproval } from '../offers/reads';
import { isContractAnswer } from '../reads/answer';
import { readSenderBar, senderBarText, type SenderBar } from '../runYourself/sender';
import { allowanceSteps } from '../tx/approval';
import { missing, type LegOutcome } from '../tx/outcome';
import type { StepReview } from '../tx/ReviewedStepFlow';
import { askThrough } from '../tx/simulate';

type Hex = `0x${string}`;
type Copy = Pick<CopyAccess, 'text' | 'format'>;

const VIEW = LastSaleViewFacetABI as Abi;
export const LAST_SALE = LastSaleFacetABI as Abi;
const ZERO = /^0x0{40}$/;
const MAX_UINT = 2n ** 256n - 1n;

/** `ILastSale.LastSalePhase`, in its own order. */
const PHASES = ['none', 'waiting', 'open', 'onSale', 'inKind'] as const;
export type LastSalePhase = (typeof PHASES)[number];

export interface LastSale {
  phase: LastSalePhase;
  /** The asset whose price the record is about. */
  silentAsset: Hex;
  /** `source`: one of the asset's price sources gives no answer. `asset`: no
   *  price of the asset is vouched for, whatever the reason. */
  recordOf: 'source' | 'asset';
  recordedAt: number;
  /** null until the record is confirmed. */
  confirmedAt: number | null;
  /** Seconds the record has stood (network outages left out), and must. */
  countedFor: number;
  waitFor: number;
  /** null before the sale starts. */
  startedAt: number | null;
  saleFor: number;
  halvings: number;
  /** When the sale ends if nothing stands still from now on; null unless it runs. */
  endsAt: number | null;
  lot: readonly { asset: Hex; amount: bigint }[];
  payAsset: Hex;
  owed: bigint;
  slowFrom: bigint;
  /** null unless the sale runs. */
  priceNow: bigint | null;
  /** Why a purchase, or before the sale its start, would be refused now. */
  refusal: Refusal | null;
  /** The time of the block it was read at. */
  chainNow: number;
}

interface RawView {
  phase: number;
  silentAsset: Hex;
  source: Hex;
  recordedAt: bigint;
  confirmedAt: bigint;
  countedFor: bigint;
  waitFor: number;
  startedAt: bigint;
  saleFor: number;
  halvings: number;
  endsAt: bigint;
  lotAssets: readonly Hex[];
  lots: readonly bigint[];
  payAsset: Hex;
  owed: bigint;
  slowFrom: bigint;
  priceNow: bigint;
  refusal: Hex;
}

const at0 = (v: bigint | number): number | null => (Number(v) === 0 ? null : Number(v));

/** The protocol's answer in this page's words. A phase this build does not
 *  know, or a lot whose two lists disagree, is an unread answer. */
export function lastSaleOf(v: RawView, chainNow: number): LastSale {
  const phase = PHASES[Number(v.phase)];
  if (phase === undefined || v.lotAssets.length !== v.lots.length) throw new Error('the last sale could not be read');
  return {
    phase,
    silentAsset: v.silentAsset,
    recordOf: ZERO.test(v.source) ? 'asset' : 'source',
    recordedAt: Number(v.recordedAt),
    confirmedAt: at0(v.confirmedAt),
    countedFor: Number(v.countedFor),
    waitFor: Number(v.waitFor),
    startedAt: at0(v.startedAt),
    saleFor: Number(v.saleFor),
    halvings: Number(v.halvings),
    endsAt: at0(v.endsAt),
    lot: v.lotAssets.map((asset, i) => ({ asset, amount: v.lots[i]! })),
    payAsset: v.payAsset,
    owed: v.owed,
    slowFrom: v.slowFrom,
    priceNow: phase === 'onSale' ? v.priceNow : null,
    refusal: v.refusal === '0x' ? null : refusalFromData(v.refusal, 0n),
    chainNow,
  };
}

/** Where the loan stands, or null when this network's contracts have no last
 *  sale. Any other refusal is thrown, so it is said to be unread. */
export async function readLastSale(c: PublicClient, diamond: Hex, loanId: bigint, blockNumber?: bigint): Promise<LastSale | null> {
  const at = blockNumber ?? (await c.getBlockNumber({ cacheTime: 0 }));
  const [view, block] = await Promise.all([
    c.readContract({ address: diamond, abi: VIEW, functionName: 'lastSale', args: [loanId], blockNumber: at }).catch((e: unknown) => {
      if (isContractAnswer(e) && refusalFromError(e).code === 'FunctionDoesNotExist') return null;
      throw e;
    }) as Promise<RawView | null>,
    c.getBlock({ blockNumber: at }),
  ]);
  return view === null ? null : lastSaleOf(view, Number(block.timestamp));
}

/** The first moment the sale could start if nothing changes: the record's
 *  wait, then the loan's grace, whichever is later. null once both are over,
 *  or when a needed date is unread. */
export function earliestStart(s: Pick<LastSale, 'confirmedAt' | 'countedFor' | 'waitFor' | 'chainNow'>, graceEnd: bigint | null): number | null {
  if (graceEnd === null) return null;
  const wait = s.confirmedAt === null ? s.chainNow + Math.max(0, s.waitFor - s.countedFor) : s.chainNow;
  const from = Math.max(wait, Number(graceEnd));
  return from > s.chainNow ? from : null;
}

/** Refusals the page already says by the dates it states. */
const SAID_BY_DATES = new Set(['NotDefaultedYet', 'LastResortNotOpen']);

/** A refusal the reader should see beside the state, or null. */
export const statedRefusal = (s: Pick<LastSale, 'refusal'>): Refusal | null => (s.refusal === null || SAID_BY_DATES.has(s.refusal.code) ? null : s.refusal);

/** The price a sale started now would open at: four times the slow part's
 *  base, doubled once for each halving of the first third
 *  (`LibLastSale.priceAt` at the start). */
export function startPrice(s: Pick<LastSale, 'slowFrom' | 'halvings' | 'owed'>): bigint {
  const p = s.slowFrom * 4n * 2n ** BigInt(s.halvings);
  const held = p > MAX_UINT ? MAX_UINT : p;
  return held > s.owed ? held : s.owed;
}

/** Why a default the dates allow would be refused for a price: `price` (one
 *  it needs is missing or not trusted) or `lastSale` (the collateral is on
 *  its last sale). null: no price stops it. */
export type PriceWait = 'price' | 'lastSale' | null;

const PRICE_ERRORS = new Set(['CloseOutPriceMissing', 'TokenDecimalsUnreadable', 'OraclePriceDivergence', 'OracleCrossCheckDivergence', 'GraceSalePriceDistrusted', 'LastSaleNotStarted']);

/** What a refused read of the default's own plan says of its price;
 *  `unread` for a refusal that is about something else. */
export function priceWaitOf(e: unknown): Exclude<PriceWait, null> | 'unread' {
  const code = refusalFromError(e).code;
  if (code === 'LastSaleRunning') return 'lastSale';
  return PRICE_ERRORS.has(code) ? 'price' : 'unread';
}

/** Whether a price stops the default now, asked of the plan the default
 *  itself runs on. A source that could not answer throws. */
export async function readPriceWait(c: PublicClient, diamond: Hex, loanId: bigint, basket: boolean, blockNumber: bigint): Promise<PriceWait | 'unread'> {
  const args = [loanId, FORCED_SALE_KIND.TimeBasedDefault] as const;
  try {
    if (!basket) {
      await c.readContract({ address: diamond, abi: ForcedSalePreviewFacetABI as Abi, functionName: 'previewForcedSale', args, blockNumber });
      return null;
    }
    // A basket's default asks for its last sale first, then for its plan.
    const inKind = await c.readContract({ address: diamond, abi: VIEW, functionName: 'lastResortInKind', args: [loanId], blockNumber });
    if (inKind !== true) await c.readContract({ address: diamond, abi: BasketReduceFacetABI as Abi, functionName: 'previewBasketSale', args, blockNumber });
    return null;
  } catch (e) {
    if (isContractAnswer(e)) return priceWaitOf(e);
    throw e;
  }
}

// ─── The two steps ──────────────────────────────────────────────────────

export type LastSaleStep = 'start' | 'buy';

export interface LastSaleReview extends StepReview {
  loanId: bigint;
  step: LastSaleStep;
  sale: LastSale;
  /** The most the purchase may take: the price at this read. 0 for a start. */
  most: bigint;
  balance: bigint;
  allowance: bigint;
  approvalSteps: number;
  /** Why the reader's own wallet may not buy; null when it may. */
  senderBar: SenderBar;
  /** The protocol's dry run of a start; null when it passes, or for a
   *  purchase, which can be run only once the approval stands. */
  dryRun: Refusal | null | 'unread';
}

/** Names a step on a loan: a review of another is never shown for it. */
export const lastSaleSubject = (loanId: bigint, step: LastSaleStep) => `${loanId}:${step}`;

export function lastSaleCall(r: Pick<LastSaleReview, 'step' | 'loanId' | 'most' | 'sale'>) {
  return r.step === 'start'
    ? { abi: LAST_SALE, functionName: 'startLastSale' as const, args: [r.loanId] as const }
    : { abi: LAST_SALE, functionName: 'buyAtLastSale' as const, args: [r.loanId, r.most, r.sale.lot.map((l) => l.amount)] as const };
}

export async function readLastSaleReview(own: OwnStateClient, diamond: Hex, loanId: bigint, step: LastSaleStep, identity: string): Promise<LastSaleReview> {
  const account = own.account;
  const { sale, senderBar } = await own
    .read(async (c: PublicClient) => {
      const at = await c.getBlockNumber({ cacheTime: 0 });
      const [sale, bar] = await Promise.all([readLastSale(c, diamond, loanId, at), step === 'buy' ? readSenderBar(c, diamond, account, at) : null]);
      if (sale === null) throw new Error('this network has no last sale');
      return { sale, senderBar: bar };
    })
    .then((x) => x.value);
  const base = { identity, subject: lastSaleSubject(loanId, step), loanId, step, sale, senderBar };
  if (step === 'start') {
    let dryRun: LastSaleReview['dryRun'] = null;
    if (sale.phase === 'open') {
      const call = lastSaleCall({ step, loanId, most: 0n, sale });
      const dry = await askThrough(own, (c) => c.simulateContract({ address: diamond, ...call, account }));
      dryRun = dry.kind === 'reverted' ? refusalFromError(dry.error) : dry.kind === 'unreadable' ? 'unread' : null;
    }
    return { ...base, most: 0n, balance: 0n, allowance: 0n, approvalSteps: 0, dryRun, readAt: Date.now() };
  }
  const most = sale.priceNow ?? 0n;
  const token = sale.payAsset;
  const { balance, allowance, steps } =
    sale.phase !== 'onSale'
      ? { balance: 0n, allowance: 0n, steps: 0 }
      : await own
          .read(async (c: PublicClient) => {
            const [balance, allowance] = await Promise.all([
              c.readContract({ address: token, abi: erc20Abi, functionName: 'balanceOf', args: [account] }),
              c.readContract({ address: token, abi: erc20Abi, functionName: 'allowance', args: [account, diamond] }),
            ]);
            const steps = (await allowanceSteps({ accepts: (amount) => tokenAcceptsApproval(c, token, account, diamond, amount) }, allowance, most)).length;
            return { balance, allowance, steps };
          })
          .then((x) => x.value);
  return { ...base, most, balance, allowance, approvalSteps: steps, dryRun: null, readAt: Date.now() };
}

const lotKey = (s: LastSale) => s.lot.map((l) => `${l.asset.toLowerCase()}:${l.amount}`).join(',');

/** What a re-read found changed, in words, or null. The price falls by the
 *  second, so a lower one is restated and asks nothing; a higher one, another
 *  sale or another lot does. */
export function lastSaleChanged(a: LastSaleReview, b: LastSaleReview, copy: Pick<CopyAccess, 'text'>): string | null {
  const { text } = copy;
  if (a.sale.phase !== b.sale.phase || a.sale.startedAt !== b.sale.startedAt || a.sale.recordedAt !== b.sale.recordedAt) return text('lastSale.changedState');
  if (lotKey(a.sale) !== lotKey(b.sale) || a.sale.payAsset.toLowerCase() !== b.sale.payAsset.toLowerCase()) return text('lastSale.changedLot');
  if (b.most > a.most) return text('lastSale.changedPrice');
  if (a.allowance !== b.allowance || a.approvalSteps !== b.approvalSteps) return text('lastSale.changedApproval');
  return null;
}

/** What stops the step here, in words (empty when nothing does). */
export function lastSaleBlockers(r: LastSaleReview, amount: (asset: Hex, v: bigint) => string, copy: Copy): string[] {
  const { text, format } = copy;
  const wanted: LastSalePhase = r.step === 'start' ? 'open' : 'onSale';
  if (r.sale.refusal !== null) return [r.sale.refusal.reason];
  if (r.sale.phase !== wanted) return [text(r.step === 'start' ? 'lastSale.startNotNow' : 'lastSale.buyNotNow')];
  if (r.senderBar !== null) return [senderBarText(r.senderBar, copy)];
  if (r.dryRun === 'unread') return [text('reviewedStep.dryRunUnread')];
  if (r.dryRun !== null) return [format('reviewedStep.dryRunRefused', { reason: r.dryRun.reason })];
  if (r.step === 'buy' && r.balance < r.most) return [format('lastSale.short', { amount: amount(r.sale.payAsset, r.most - r.balance) })];
  return [];
}

export interface Purchase {
  payAsset: Hex;
  paid: bigint;
  received: readonly { asset: Hex; amount: bigint }[];
}

/** This wallet's purchase of the loan's collateral, from the transaction's
 *  own record; null when it holds none. */
export function purchaseFromLogs(logs: readonly Log[], diamond: Hex, loanId: bigint, buyer: Hex): Purchase | null {
  const own = logs.filter((l) => l.address.toLowerCase() === diamond.toLowerCase());
  const events = parseEventLogs({ abi: LAST_SALE, logs: [...own], eventName: 'LastSaleBought' }) as unknown as {
    args: { loanId: bigint; buyer: Hex; payAsset: Hex; paid: bigint; lotAssets: readonly Hex[]; received: readonly bigint[] };
  }[];
  const e = events.find((x) => x.args.loanId === loanId && x.args.buyer.toLowerCase() === buyer.toLowerCase());
  if (!e || e.args.lotAssets.length !== e.args.received.length) return null;
  return { payAsset: e.args.payAsset, paid: e.args.paid, received: e.args.lotAssets.map((asset, i) => ({ asset, amount: e.args.received[i]! })) };
}

export function startedFromLogs(logs: readonly Log[], diamond: Hex, loanId: bigint): boolean {
  const own = logs.filter((l) => l.address.toLowerCase() === diamond.toLowerCase());
  const events = parseEventLogs({ abi: LAST_SALE, logs: [...own], eventName: 'LastSaleStarted' }) as unknown as { args: { loanId: bigint } }[];
  return events.some((e) => e.args.loanId === loanId);
}

export function measureStart(r: LastSaleReview, logs: readonly Log[], diamond: Hex, copy: Copy): LegOutcome[] {
  const label = copy.format('lastSale.legStarted', { id: r.loanId.toString() });
  return [startedFromLogs(logs, diamond, r.loanId) ? { status: 'done', label } : missing(label, copy.text('lastSale.notStarted'))];
}

export function measurePurchase(r: LastSaleReview, bought: Purchase | null, amount: (asset: Hex, v: bigint) => string, copy: Copy): LegOutcome[] {
  const { text, format } = copy;
  const label = format('lastSale.legBought', { id: r.loanId.toString() });
  if (bought === null) return [missing(label, text('lastSale.notBought'))];
  return [
    { status: 'done', label },
    { status: 'done', label: format('lastSale.legPaid', { amount: amount(bought.payAsset, bought.paid) }) },
    ...bought.received.map((x): LegOutcome => ({ status: 'done', label: format('lastSale.legReceived', { amount: amount(x.asset, x.amount) }) })),
  ];
}
