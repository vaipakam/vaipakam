/**
 * #4428 — running a step yourself: a step anyone may take on a loan, which
 * the platform's automatic runner should have taken and has not. A party to
 * the loan may then send it from their own wallet, paying the gas.
 *
 * The review is read in two parts. The quote (what to sell and through
 * which venues) is asked once: it calls outside price sources, and a fresh
 * quote every block would keep moving under the reader. The gate is read
 * at one pinned block, every block while the review is on screen and again
 * just before sending: whether the quote still sits in the range the
 * protocol accepts, the protocol's own dry run of the call, and how that
 * dry run ends (a sale, the fallback, a stamp), with the caller's bonus as
 * the dry run's own record states it. Nothing here is worked out from a
 * formula the protocol does not apply; a figure the dry run did not show
 * is stated as unknown.
 */
import { encodeFunctionData, parseEventLogs, type Abi, type Log, type PublicClient } from 'viem';
import { DefaultedFacetABI, ForcedSaleFacetABI, LoanFacetABI, RepayPeriodicFacetABI, RiskMatchLiquidationFacetABI } from '@vaipakam/contracts/abis';
import {
  FORCED_SALE_KIND,
  forcedSaleQuoteAccepted,
  forcedSaleQuoteAmount,
  noQuoteReason,
  previewCloseOutDetail,
  readForcedSalePlan,
  type CloseOutPreview,
  type ForcedSalePlan,
  type NoQuoteReason,
  type RoutePosture,
} from '@vaipakam/lib/routeBuilder';
import type { AdapterCall } from '@vaipakam/lib/swapRoutes';
import type { OwnStateClient } from '../../chain/ownRail';
import type { CopyAccess, CopyKey } from '../copy/useCopy';
import { refusalFromError, revertArgs } from '../eligibility/refusal';
import { STATUS_ACTIVE } from '../eligibility/repay';
import type { Refusal } from '../eligibility/types';
import { askCloseOut } from '../reads/closeOut';
import { figured, textValue, type Receipt, type ReceiptRow, type ReceiptValue } from '../receipt/types';
import type { LegOutcome } from '../tx/outcome';
import { isRevert } from '../tx/simulate';
import { formatUtc, shortAddress } from '../ui/format';
import { buildRoute, quoteOrigin, readRouteStanding } from './route';
import { overdueAt, type RunStep } from './steps';
import { readSenderBar, senderBarText, type SenderBar } from './sender';

type Hex = `0x${string}`;
type Copy = Pick<CopyAccess, 'text' | 'format'>;

const DEFAULTED = DefaultedFacetABI as Abi;
const PERIODIC = RepayPeriodicFacetABI as Abi;
const FORCED_SALE = ForcedSaleFacetABI as Abi;
const LOAN = LoanFacetABI as Abi;

/** `LibVaipakam.AssetType.ERC20`: a sale exists only between two of them. */
const ERC20 = 0;

/** The loan facts the step is read against. */
export interface RunLoan {
  id: bigint;
  principalAsset: Hex;
  collateralAsset: Hex;
  assetType: number;
  collateralAssetType: number;
}

/** The two steps this part offers (the in-kind finish has its own card). */
export type SaleStep = Extract<RunStep, 'default' | 'settle'>;

/** The protocol's refusal to size a sale. `waitsFor` is the asset whose
 *  usable price (or decimals) the step waits for, where the refusal names
 *  one. */
export interface Unsized {
  refusal: Refusal;
  waitsFor: { what: 'price' | 'decimals'; asset: Hex } | null;
}

/** What the step is sent with. `route` is the venues' answer for a sale;
 *  `none` means no sale is due, so nothing is quoted; `not-offered` is a
 *  loan whose default moves assets this page does not describe (an NFT
 *  rental), and `basket` one with several collateral assets, each sold by its
 *  own plan: neither is sent from here. `refused` is a sale the protocol
 *  would not size now (`unsized` says why), such as one waiting for a price:
 *  nothing about the loan has changed, and it is asked again on each read. */
export interface RunQuote {
  step: SaleStep;
  loanId: bigint;
  /** The collateral the call is told it sells; 0 when no sale is due. */
  sell: bigint;
  calls: readonly AdapterCall[];
  route: 'none' | 'found' | 'not-found' | 'not-swappable' | 'not-offered' | 'basket' | 'refused';
  /** Why the protocol would not size the sale. Set only for `refused`. */
  unsized?: Unsized;
  /** Why no route was found, as the shared builder decides it, and what
   *  this deployment could ask at all. Set only for `not-found`. */
  noQuote?: NoQuoteReason;
  posture?: RoutePosture;
  /** The end of the period a settlement settles, read with the quote
   *  (`nextPeriodCheckpoint`); null for a default. */
  periodEnd: bigint | null;
}

/** How the dry run ended. `stamp` is a period settled with nothing to sell. */
export type RunEnding = CloseOutPreview | 'stamp';

/** What the gate read at one block. */
export interface RunGate {
  block: bigint;
  /** Whether the quote still sits in the range the protocol accepts (true
   *  when nothing is sold), or 'unread'. */
  quoteAccepted: boolean | 'unread';
  /** Whether a sale is due now (a periodic settlement can turn from a stamp
   *  into a sale and back as interest and price move). */
  saleDue: boolean | 'unread';
  /** null when the dry run passes, its refusal when it refuses, 'unread'
   *  when it could not be run. */
  dryRun: Refusal | null | 'unread';
  ending: RunEnding;
  /** The dry run ended the loan (`LoanDefaulted`). */
  defaulted: boolean;
  /** The caller's bonus in the lending asset, from the dry run's own
   *  `ForcedSaleSettled`; 0 when no forced sale ran; null when unknown. */
  bonus: bigint | null;
  /** The handling fee the sale pays the treasury, in the lending asset,
   *  from the dry run's own `ForcedSaleSettled`; 0 when no forced sale
   *  ran; null when unknown. */
  handlingFee: bigint | null;
  /** What the sale is for and what the lender side receives from it, from
   *  the dry run's own `ForcedSaleSettled`: 'none' when no forced sale ran,
   *  null when unknown. A sale may recover less than it is for. */
  recovery: SaleRecovery;
  /** The end of the period a settlement would settle at this block, or
   *  'unread'; null for a default. Another caller's settlement moves it on,
   *  and the call itself is not bound to a period, so a moved period ends
   *  the review. */
  periodEnd: bigint | null | 'unread';
  /** Why the reader's own wallet may not send the step; null when it may. */
  senderBar: SenderBar;
}

export interface RunReview {
  identity: string;
  step: SaleStep;
  loan: RunLoan;
  /** When the step became due and when it counts as overdue (unix seconds). */
  dueAt: number;
  overdueAt: number;
  quote: RunQuote;
  gate: RunGate;
  readAt: number;
}

export function runCall(q: Pick<RunQuote, 'step' | 'loanId' | 'sell' | 'calls'>) {
  return q.step === 'default'
    ? { abi: DEFAULTED, functionName: 'triggerDefault' as const, args: [q.loanId, q.sell, q.calls] as const }
    : { abi: PERIODIC, functionName: 'settlePeriodicInterest' as const, args: [q.loanId, q.sell, q.calls] as const };
}

/** The step's sale plan: a default's as a close-out would read it, a period
 *  settlement's from its ordinary view. 'basket' for a loan with several
 *  collateral assets, whose plan is not one sale. */
async function readSalePlan(c: PublicClient, diamond: Hex, step: SaleStep, loanId: bigint, blockNumber?: bigint): Promise<ForcedSalePlan | 'basket'> {
  if (step === 'settle') return readForcedSalePlan({ client: c, diamond, loanId, kind: FORCED_SALE_KIND.PeriodicSettlement, blockNumber });
  const r = await askCloseOut(c, diamond, 'DefaultSale', loanId, blockNumber);
  return r.view === 'previewBasketSale' ? 'basket' : r.value;
}

/** The refusals that name the asset a close-out waits for: a loan priced at
 *  opening closes only at a usable price. */
const WAITS_FOR: Readonly<Record<string, 'price' | 'decimals'>> = { CloseOutPriceMissing: 'price', TokenDecimalsUnreadable: 'decimals' };

export function unsizedFrom(e: unknown): Unsized {
  const refusal = refusalFromError(e);
  const what = WAITS_FOR[refusal.code];
  const asset = what ? revertArgs(e)?.[0] : undefined;
  return { refusal, waitsFor: what && typeof asset === 'string' ? { what, asset: asset as Hex } : null };
}

/** Whether a plan has a sale due: the time-based default sells when its plan
 *  names an amount; a periodic settlement when its period is short. */
function planSells(step: SaleStep, plan: ForcedSalePlan): boolean {
  return step === 'default' ? forcedSaleQuoteAmount(plan) !== null : plan.debt > 0n;
}

/**
 * The quote: the plan's middle amount and the venues' route for it, as the
 * platform's own runner builds them. Asked once per review.
 */
export async function readRunQuote(own: OwnStateClient, diamond: Hex, loan: RunLoan, step: SaleStep): Promise<RunQuote> {
  if (loan.assetType !== ERC20) {
    // An NFT rental's default revokes the renter and divides the prepaid
    // rent and buffer; this page does not describe that, so it is not sent
    // from here (a rental has no periodic sale either).
    return { step, loanId: loan.id, sell: 0n, calls: [], route: 'not-offered', periodEnd: null };
  }
  const { plan, periodEnd } = await own
    .read(async (c) => ({
      // A refusal is the protocol's answer (it is asked of no other source);
      // a source that could not answer is thrown to the rail.
      plan: await readSalePlan(c, diamond, step, loan.id).catch((e: unknown) => {
        if (isRevert(e)) return unsizedFrom(e);
        throw e;
      }),
      periodEnd: step === 'settle' ? await readPeriodEnd(c, diamond, loan.id) : null,
    }))
    .then((x) => x.value);
  const base = { step, loanId: loan.id, periodEnd };
  if (plan === 'basket') return { ...base, sell: 0n, calls: [], route: 'basket' };
  if ('refusal' in plan) return { ...base, sell: 0n, calls: [], route: 'refused', unsized: plan };
  if (!planSells(step, plan)) return { ...base, sell: 0n, calls: [], route: 'none' };
  const sell = forcedSaleQuoteAmount(plan);
  if (sell === null) return { ...base, sell: 0n, calls: [], route: 'none' };
  if (loan.collateralAssetType !== ERC20) {
    // A default against NFT collateral moves it whole to the lender side and
    // is told it sells nothing; a period's shortfall on one cannot be sold.
    return { ...base, sell: step === 'default' ? 0n : sell, calls: [], route: step === 'default' ? 'none' : 'not-swappable' };
  }
  const sale = await quoteSale(own, diamond, { sellToken: loan.collateralAsset, buyToken: loan.principalAsset, sellAmount: sell });
  return { ...base, sell, ...sale };
}

/** A route quote for one sale, as the platform's own runner builds it:
 *  the venues the protocol lists, asked through this app's access. */
export type SaleQuote =
  | { route: 'found'; calls: readonly AdapterCall[] }
  | { route: 'not-found'; calls: readonly AdapterCall[]; noQuote: NoQuoteReason; posture: RoutePosture };

export async function quoteSale(own: OwnStateClient, diamond: Hex, sale: { sellToken: Hex; buyToken: Hex; sellAmount: bigint }): Promise<SaleQuote> {
  const origin = quoteOrigin();
  const { standing, route } = await own
    .read(async (c) => {
      const standing = await readRouteStanding({ client: c, diamond, chainId: own.chainId, origin });
      const route = await buildRoute({ client: c, chainId: own.chainId, diamond, standing, sale, origin });
      return { standing, route };
    })
    .then((x) => x.value);
  if (route.kind === 'route') return { route: 'found', calls: route.calls };
  return { route: 'not-found', calls: [], noQuote: noQuoteReason(route, standing.read), posture: standing.posture };
}

/** The end of the period a settlement settles now. */
function readPeriodEnd(c: PublicClient, diamond: Hex, loanId: bigint, blockNumber?: bigint): Promise<bigint> {
  return c.readContract({ address: diamond, abi: PERIODIC, functionName: 'nextPeriodCheckpoint', args: [loanId], ...(blockNumber === undefined ? {} : { blockNumber }) }) as Promise<bigint>;
}

type Simulated = { kind: 'ok'; logs: readonly Log[] | null } | { kind: 'reverted'; error: unknown };

/** The call run through the protocol at `block`, with its logs where the
 *  node gives them. A revert is the protocol's answer; any other failure is
 *  thrown, so the rail asks the next source. */
async function simulate(c: PublicClient, diamond: Hex, account: Hex, q: RunQuote, block: bigint): Promise<Simulated> {
  try {
    await c.simulateContract({ address: diamond, ...runCall(q), account, blockNumber: block });
  } catch (e) {
    if (isRevert(e)) return { kind: 'reverted', error: e };
    throw e;
  }
  try {
    const { results } = await c.simulateCalls({ account, blockNumber: block, calls: [{ to: diamond, data: encodeFunctionData(runCall(q)) }] });
    const r = results[0];
    return { kind: 'ok', logs: r && r.status === 'success' && r.logs !== undefined ? (r.logs as unknown as Log[]) : null };
  } catch {
    return { kind: 'ok', logs: null };
  }
}

/** What a forced sale is for (`debt`: the whole balance and late fee for
 *  a default, the period's interest shortfall for a settlement), what it
 *  recovered toward that (gross: the proceeds less the caller's bonus, the
 *  handling fee and the borrower's extra, by the sale's one waterfall), and
 *  what of it reached the lender side (net of the treasury's interest
 *  share, Codex #4448 r8). */
export type SaleRecovery = {
  owed: bigint;
  recovered: bigint;
  lenderPaid: bigint;
  /** What the step cleared of what it was for: for a settlement, the
   *  interest the booking itself counted as settled (`InterestPaymentBooked`
   *  `settled`: what reached the lender side and the treasury, so a token
   *  that delivers short leaves the rest owed, Codex #4448 r9); for a
   *  default, the gross recovery (the loan ends either way). null when the
   *  booking's record was not found. */
  cleared: bigint | null;
} | 'none' | null;

/** What a forced sale left unpaid of what it was for: 0 when it cleared it
 *  all, null when what it cleared is unknown. Never measured on the lender
 *  side's net share, so the treasury's paid share never reads as unpaid. */
export function saleShortfall(r: { owed: bigint; cleared: bigint | null }): bigint | null {
  if (r.cleared === null) return null;
  return r.owed > r.cleared ? r.owed - r.cleared : 0n;
}

/** What a run's `ForcedSaleSettled` for this loan says: the caller's
 *  bonus (0 unless the caller is the one named), the handling fee paid
 *  to the treasury and the lender side's recovery. The figures are 0 (the
 *  recovery 'none') when no forced sale ran, null when the logs were not
 *  given. */
export function saleFromLogs(
  logs: readonly Log[] | null,
  diamond: Hex,
  loanId: bigint,
  account: Hex,
): { bonus: bigint | null; handlingFee: bigint | null; recovery: SaleRecovery } {
  if (logs === null) return { bonus: null, handlingFee: null, recovery: null };
  const own = logs.filter((l) => l.address.toLowerCase() === diamond.toLowerCase());
  const sales = parseEventLogs({ abi: FORCED_SALE, logs: own, eventName: 'ForcedSaleSettled', strict: false }) as unknown as { args: Record<string, unknown> }[];
  const hit = sales.find((e) => BigInt(e.args.loanId as bigint) === loanId);
  if (!hit) return { bonus: 0n, handlingFee: 0n, recovery: 'none' };
  const bonus = String(hit.args.keeper).toLowerCase() === account.toLowerCase() ? BigInt(hit.args.keeperBonus as bigint) : 0n;
  const handlingFee = hit.args.handlingFee === undefined ? null : BigInt(hit.args.handlingFee as bigint);
  const a = hit.args;
  const figures = [a.debt, a.proceeds, a.keeperBonus, a.handlingFee, a.borrowerExtra, a.lenderPaid];
  let recovery: SaleRecovery = null;
  if (figures.every((v) => typeof v === 'bigint')) {
    const [debt, proceeds, keeperBonus, fee, extra, lenderPaid] = figures as bigint[];
    const out = keeperBonus + fee + extra;
    const gross = proceeds > out ? proceeds - out : 0n;
    const recovered = gross < debt ? gross : debt;
    const periodic = Number(a.kind) === PERIODIC_SALE_KIND;
    recovery = { owed: debt, recovered, lenderPaid, cleared: periodic ? settledFromLogs(own, loanId) : recovered };
  }
  return { bonus, handlingFee, recovery };
}

/** `ForcedSaleKind.PeriodicSettlement`'s ordinal in `ForcedSaleSettled.kind`. */
const PERIODIC_SALE_KIND = 0;
/** `LibInterestPayment.SOURCE_PERIODIC_SALE`. */
const SOURCE_PERIODIC_SALE = 0;

/** The interest a periodic sale's own booking counted as settled for this
 *  loan, or null when the record is not among the logs. */
function settledFromLogs(own: readonly Log[], loanId: bigint): bigint | null {
  const booked = parseEventLogs({ abi: PERIODIC, logs: [...own], eventName: 'InterestPaymentBooked', strict: false }) as unknown as { args: Record<string, unknown> }[];
  const hit = booked.find((e) => BigInt(e.args.loanId as bigint) === loanId && Number(e.args.source) === SOURCE_PERIODIC_SALE);
  return hit && typeof hit.args.settled === 'bigint' ? hit.args.settled : null;
}

/** The caller's bonus from a run's logs (see `saleFromLogs`). */
export function bonusFromLogs(logs: readonly Log[] | null, diamond: Hex, loanId: bigint, account: Hex): bigint | null {
  return saleFromLogs(logs, diamond, loanId, account).bonus;
}

/** A source ran the default but could not show how it ends (no
 *  `eth_simulateV1`, or no logs). It carries the gate that source read, so
 *  the next source is tried first and this answer is used only when no
 *  source can show the ending. */
export class EndingUnreadAtSource extends Error {
  readonly gate: RunGate;
  constructor(gate: RunGate) {
    super('this source cannot show how the default ends');
    this.gate = gate;
  }
}

/** The first `EndingUnreadAtSource` among a failed read's errors. */
function endingUnreadIn(e: unknown): RunGate | null {
  if (e instanceof EndingUnreadAtSource) return e.gate;
  if (e instanceof Error && Array.isArray(e.cause)) {
    for (const c of e.cause) {
      const g = endingUnreadIn(c);
      if (g) return g;
    }
  }
  return null;
}

/** The gate at one block, from one source. A source that cannot show a
 *  default's ending passes to the next; only when none can is the ending
 *  stated as unknown. */
export async function readRunGate(own: OwnStateClient, diamond: Hex, quote: RunQuote): Promise<RunGate> {
  try {
    return await readRunGateThrough(own, diamond, quote);
  } catch (e) {
    const gate = endingUnreadIn(e);
    if (gate) return gate;
    throw e;
  }
}

async function readRunGateThrough(own: OwnStateClient, diamond: Hex, quote: RunQuote): Promise<RunGate> {
  const account = own.account;
  return own
    .read(async (c): Promise<RunGate> => {
      const block = await c.getBlockNumber({ cacheTime: 0 });
      let plan: ForcedSalePlan | null = null;
      try {
        const read = await readSalePlan(c, diamond, quote.step, quote.loanId, block);
        plan = read === 'basket' ? null : read;
      } catch (e) {
        if (!isRevert(e)) throw e;
      }
      let periodEnd: bigint | null | 'unread' = null;
      if (quote.step === 'settle') {
        try {
          periodEnd = await readPeriodEnd(c, diamond, quote.loanId, block);
        } catch (e) {
          if (!isRevert(e)) throw e;
          periodEnd = 'unread';
        }
      }
      const saleDue = plan === null ? 'unread' : planSells(quote.step, plan);
      const quoteAccepted = quote.sell === 0n ? true : plan === null ? 'unread' : forcedSaleQuoteAccepted(plan, quote.sell);
      const bar = await readSenderBar(c, diamond, account, block);
      const sim = await simulate(c, diamond, account, quote, block);
      if (sim.kind === 'reverted') {
        return { block, quoteAccepted, saleDue, dryRun: refusalFromError(sim.error), ending: 'unknown', defaulted: false, bonus: null, handlingFee: null, recovery: null, periodEnd, senderBar: bar };
      }
      if (quote.step === 'default') {
        const detail = await previewCloseOutDetail({ client: c, diamond, account, loanId: quote.loanId, sellAmount: quote.sell, calls: quote.calls, blockNumber: block });
        const logs = detail.logs === undefined ? sim.logs : (detail.logs as unknown as Log[]);
        const gate: RunGate = {
          block,
          quoteAccepted,
          saleDue,
          dryRun: null,
          ending: detail.preview,
          defaulted: detail.defaulted,
          ...saleFromLogs(logs, diamond, quote.loanId, account),
          periodEnd,
          senderBar: bar,
        };
        if (detail.preview === 'unknown') throw new EndingUnreadAtSource(gate);
        return gate;
      }
      return {
        block,
        quoteAccepted,
        saleDue,
        dryRun: null,
        ending: quote.sell === 0n ? 'stamp' : sim.logs === null ? 'unknown' : 'sale',
        defaulted: false,
        ...saleFromLogs(sim.logs, diamond, quote.loanId, account),
        periodEnd,
        senderBar: bar,
      };
    })
    .then((x) => x.value);
}

export async function readRunReview(
  own: OwnStateClient,
  diamond: Hex,
  loan: RunLoan,
  step: SaleStep,
  dueAt: number,
  identity: string,
  quote?: RunQuote,
): Promise<RunReview> {
  // A quote the protocol refused to size is asked again: the price it waited
  // for may read now. No venue is asked until it is sized.
  const q = quote !== undefined && quote.route !== 'refused' ? quote : await readRunQuote(own, diamond, loan, step);
  const gate = await readRunGate(own, diamond, q);
  return { identity, step, loan, dueAt, overdueAt: Number(overdueAt(step, BigInt(dueAt))), quote: q, gate, readAt: Date.now() };
}

/** What a re-read found changed, in words, or null. The bonus moves with
 *  the debt every block, so it is shown and not compared. */
export function runChanged(a: RunReview, b: RunReview, copy: Pick<CopyAccess, 'text'>): string | null {
  if (periodMoved(b)) return copy.text('runYourself.changedPeriod');
  if (a.gate.ending !== b.gate.ending || a.gate.defaulted !== b.gate.defaulted) return copy.text('runYourself.changedEnding');
  if (b.gate.quoteAccepted === false) return copy.text('runYourself.changedQuote');
  if (a.gate.saleDue !== b.gate.saleDue && b.gate.saleDue !== 'unread') return copy.text('runYourself.changedQuote');
  return null;
}

/** Whether the period a settlement would settle is no longer the one the
 *  review was quoted for (or could not be read). */
function periodMoved(r: RunReview): boolean {
  return r.step === 'settle' && r.gate.periodEnd !== r.quote.periodEnd;
}

/** Why no route was found, in words: what was asked and what could not be. */
/** Why no route was found, in words, with what the runner may still do. */
export function noRouteWords(q: Pick<RunQuote, 'posture' | 'noQuote'>, text: Copy['text']): string[] {
  if (q.posture === 'no-enabled-venue') return [text('runYourself.noRouteNoVenue')];
  const key = {
    unread: 'runYourself.noRouteUnread',
    unanswered: 'runYourself.noRouteUnanswered',
    'unanswered-partly-reached': 'runYourself.noRouteUnansweredPartly',
    unconfigured: 'runYourself.noRouteUnconfigured',
    unreachable: 'runYourself.noRouteUnreachable',
    'partly-reached': 'runYourself.noRoutePartly',
    declined: 'runYourself.noRouteDeclined',
  } as const;
  return [text(q.noQuote === undefined ? 'runYourself.noRouteUnread' : key[q.noQuote]), text('runYourself.noRouteRunner')];
}

/** Why the protocol would not size the sale, in words. */
function unsizedWords(u: Unsized | undefined, name: (asset: Hex) => string, { text, format }: Copy): string {
  if (u === undefined) return text('runYourself.dryRunUnread');
  if (u.waitsFor === null) return format('runYourself.unsized', { reason: u.refusal.reason });
  return format(u.waitsFor.what === 'price' ? 'runYourself.waitsForPrice' : 'runYourself.waitsForDecimals', { asset: name(u.waitsFor.asset) });
}

/** What stops the run here, in words (empty when nothing does). `name` is
 *  the asset's name as the page shows it. */
export function runBlockers(r: RunReview, copy: Copy, name: (asset: Hex) => string = shortAddress): string[] {
  const { text, format } = copy;
  const q = r.quote;
  const g = r.gate;
  // First: whatever else the review reads, this wallet cannot send it.
  if (g.senderBar) return [senderBarText(g.senderBar, copy)];
  if (q.route === 'not-offered') return [text('runYourself.notOfferedRental')];
  if (q.route === 'basket') return [text('runYourself.notOfferedBasket')];
  if (q.route === 'refused') return [unsizedWords(q.unsized, name, copy)];
  if (q.route === 'not-found') return noRouteWords(q, text);
  if (q.route === 'not-swappable') return [text('runYourself.notSwappable')];
  if (periodMoved(r)) return [text(g.periodEnd === 'unread' ? 'runYourself.dryRunUnread' : 'runYourself.changedPeriod')];
  if (g.quoteAccepted === false || (q.sell > 0n && g.saleDue === false) || (q.sell === 0n && g.saleDue === true && q.step === 'settle'))
    return [text('runYourself.changedQuote')];
  if (g.dryRun === 'unread') return [text('runYourself.dryRunUnread')];
  if (g.dryRun !== null) return [format('runYourself.dryRunRefused', { reason: g.dryRun.reason })];
  if (g.quoteAccepted === 'unread') return [text('runYourself.dryRunUnread')];
  if (q.step === 'default') {
    // The default must end the loan by the route the reader was shown: a
    // dry run that would leave it in the fallback state, that would only
    // record a failed sale (#3538), or whose ending
    // the node did not show, is not sent from here.
    if (g.ending === 'fallback') return [text('runYourself.wouldFallback')];
    if (g.ending === 'deferred') return [text('runYourself.wouldDefer')];
    if (g.ending === 'unknown') return [text('runYourself.endingUnknown')];
    if (!g.defaulted) return [text('runYourself.endingUnknown')];
  }
  return [];
}

export function runReceipt(r: RunReview, amount: (v: bigint, exact?: boolean) => string, copy: Copy): Receipt {
  const { text, format } = copy;
  const fig = (key: CopyKey, vals: Record<string, bigint>) =>
    textValue(figured((x) => format(key, Object.fromEntries(Object.entries(vals).map(([k, v]) => [k, amount(v, x)])))));
  const g = r.gate;
  const id = r.loan.id.toString();
  const stamp = r.step === 'settle' && g.ending === 'stamp';
  const rows: ReceiptRow[] = [
    { label: text('runYourself.rowStep'), value: { kind: 'text', text: text(r.step === 'default' ? 'runYourself.stepDefault' : 'runYourself.stepSettle') }, binding: true },
    { label: text('runYourself.rowWho'), value: { kind: 'text', text: text('runYourself.anyone') }, binding: false },
    { label: text('runYourself.rowDue'), value: { kind: 'time', unixSeconds: r.dueAt }, binding: false },
    ...(r.step === 'settle' && typeof r.quote.periodEnd === 'bigint'
      ? [{ label: text('runYourself.rowPeriod'), value: { kind: 'time' as const, unixSeconds: Number(r.quote.periodEnd) }, binding: false }]
      : []),
    { label: text('runYourself.rowRunner'), value: { kind: 'text', text: format('runYourself.runnerLate', { at: formatUtc(r.overdueAt) }) }, binding: false },
    {
      label: text('runYourself.rowEnding'),
      value: {
        kind: 'text',
        text: text(
          g.ending === 'sale'
            ? r.step === 'default'
              ? 'runYourself.endingSale'
              : 'runYourself.endingPeriodSale'
            : g.ending === 'stamp'
              ? 'runYourself.endingStamp'
              : g.ending === 'other'
                ? 'runYourself.endingInKind'
                : g.ending === 'fallback' || g.ending === 'deferred'
                  ? 'runYourself.endingFallback'
                  : 'runYourself.endingUnread',
        ),
      },
      binding: false,
    },
    ...(r.quote.sell > 0n
      ? [{ label: text('runYourself.rowSell'), value: { kind: 'amount' as const, asset: r.loan.collateralAsset, amount: r.quote.sell }, binding: true }]
      : []),
    { label: text('runYourself.rowGas'), value: { kind: 'text', text: text('runYourself.gasYours') }, binding: false, movesOut: true },
    {
      label: text('runYourself.rowBonus'),
      value:
        g.bonus === null
          ? { kind: 'unknown', why: text('runYourself.bonusUnknown') }
          : g.bonus === 0n
            ? { kind: 'text', text: text('runYourself.bonusNone') }
            : fig('runYourself.bonusValue', { amount: g.bonus }),
      binding: false,
    },
    // A stamp sells nothing, so the treasury takes nothing from it. Any
    // other ending may sell, and a sale pays the treasury first.
    ...(stamp
      ? []
      : [
          {
            label: text('runYourself.rowHandlingFee'),
            value:
              g.handlingFee === null
                ? { kind: 'unknown' as const, why: text('runYourself.handlingFeeUnknown') }
                : g.handlingFee === 0n
                  ? { kind: 'text' as const, text: text('runYourself.handlingFeeNone') }
                  : fig('runYourself.handlingFeeValue', { amount: g.handlingFee }),
            binding: false,
          },
          ...recoveryRows(r, fig, copy),
          {
            label: text('runYourself.rowTreasuryShare'),
            value: { kind: 'unknown' as const, why: text('runYourself.treasuryShareWhy') },
            binding: false,
          },
        ]),
  ];
  return {
    title: format(r.step === 'default' ? 'runYourself.titleDefault' : 'runYourself.titleSettle', { id }),
    rows,
    consequences: [
      text(r.step === 'default' ? 'runYourself.loseDefault' : stamp ? 'runYourself.loseStamp' : 'runYourself.loseSettle'),
      ...(!stamp ? [text('runYourself.loseHandlingFee'), text('runYourself.loseTreasuryShare')] : []),
      ...(!stamp && g.bonus !== null && g.bonus > 0n ? [text('runYourself.loseBonusFirst')] : []),
      ...(!stamp && g.recovery !== null && g.recovery !== 'none' && (saleShortfall(g.recovery) ?? 0n) > 0n
        ? [text(r.step === 'default' ? 'runYourself.loseShortDefault' : 'runYourself.loseShortSettle')]
        : []),
      text(r.step === 'default' ? 'runYourself.loseOthers' : 'runYourself.loseOthersSettle'),
      ...(r.step === 'default' ? [text('runYourself.loseEndingMayDiffer')] : []),
      text('runYourself.loseGasLost'),
    ],
    prompts: 1,
    readAt: r.readAt,
  };
}

/** The lender side's recovery from the sale, and what it leaves unpaid, as
 *  receipt rows. Unknown when the dry run's record was not given; none when
 *  no sale ran. */
function recoveryRows(r: RunReview, fig: (key: CopyKey, vals: Record<string, bigint>) => ReceiptValue, copy: Copy): ReceiptRow[] {
  const { text } = copy;
  const rec = r.gate.recovery;
  if (rec === 'none') return [];
  if (rec === null)
    return [{ label: text('runYourself.rowLenderRecovery'), value: { kind: 'unknown', why: text('runYourself.recoveryUnknown') }, binding: false }];
  const short = saleShortfall(rec);
  return [
    {
      label: text('runYourself.rowLenderRecovery'),
      value: fig('runYourself.recoveryValue', { recovered: rec.recovered, owed: rec.owed, paid: rec.lenderPaid }),
      binding: false,
    },
    {
      label: text('runYourself.rowUnrecovered'),
      value:
        short === null
          ? { kind: 'unknown', why: text('runYourself.clearedUnknown') }
          : short === 0n
            ? { kind: 'text', text: text('runYourself.unrecoveredNone') }
            : fig(r.step === 'default' ? 'runYourself.unrecoveredDefault' : 'runYourself.unrecoveredSettle', { amount: short }),
      binding: false,
    },
  ];
}

/** The receipt's own recovery for this loan, as outcome legs: what the
 *  lender side received and any part left unrecovered. */
function recoveryLegs(step: SaleStep, logs: readonly Log[], diamond: Hex, loanId: bigint, account: Hex, amount: (v: bigint) => string, copy: Copy): LegOutcome[] {
  const rec = saleFromLogs(logs, diamond, loanId, account).recovery;
  if (rec === 'none') return [];
  if (rec === null) return [{ status: 'unknown', label: copy.text('runYourself.legRecovery'), reason: copy.text('runYourself.recoveryUnknown') }];
  const legs: LegOutcome[] = [
    { status: 'done', label: copy.format('runYourself.legRecoveryValue', { recovered: amount(rec.recovered), owed: amount(rec.owed), paid: amount(rec.lenderPaid) }) },
  ];
  const short = saleShortfall(rec);
  if (short === null) legs.push({ status: 'unknown', label: copy.text('runYourself.rowUnrecovered'), reason: copy.text('runYourself.clearedUnknown') });
  else if (short > 0n)
    legs.push({
      status: 'not-done',
      label: copy.format(step === 'default' ? 'runYourself.unrecoveredDefault' : 'runYourself.unrecoveredSettle', { amount: amount(short) }),
      reason: copy.text(step === 'default' ? 'runYourself.loseShortDefault' : 'runYourself.loseShortSettle'), proof: 'stated',
    });
  return legs;
}

type Parsed = { eventName: string; args: Record<string, unknown> };

/** The loan as read at the receipt's block, for telling a whole internal
 *  match from a partial one. */
export interface RunLoanAfter {
  status: number;
  principal: bigint;
}

/** Read the loan at the receipt's block; null when it cannot be read. */
export async function readRunLoanAfter(own: OwnStateClient, diamond: Hex, loanId: bigint, blockNumber: bigint): Promise<RunLoanAfter | null> {
  try {
    return await own
      .read(async (c) => {
        const d = (await c.readContract({ address: diamond, abi: LOAN, functionName: 'getLoanDetails', args: [loanId], blockNumber })) as unknown as {
          status: number | bigint;
          principal: bigint;
        };
        return { status: Number(d.status), principal: BigInt(d.principal) };
      })
      .then((x) => x.value);
  } catch {
    return null;
  }
}

/** The Diamond's own events in a receipt, decoded against `abi`. */
function events(abi: Abi, logs: readonly Log[], diamond: Hex): Parsed[] {
  const own = logs.filter((l) => l.address.toLowerCase() === diamond.toLowerCase());
  return parseEventLogs({ abi, logs: own, strict: false }) as unknown as Parsed[];
}

const MATCH = RiskMatchLiquidationFacetABI as Abi;

/** A failed sale that was recorded and moved nothing. The protocol names no
 *  time (zero) for a part sale, which never opens the fallback. */
function deferredLeg(e: { args: Record<string, unknown> }, id: string, { format }: Pick<CopyAccess, 'format'>): LegOutcome {
  const opensAt = e.args.fallbackOpensAt;
  return typeof opensAt === 'bigint' && opensAt > 0n
    ? { status: 'done', label: format('runYourself.legDeferred', { id, at: formatUtc(opensAt) }) }
    : { status: 'done', label: format('runYourself.legNotSold', { id }) };
}

/**
 * The run's record, from the Diamond's own logs. A successful default call
 * can end other ways than `LoanDefaulted`, each with effects: an internal
 * match settles the loan against another, a failed sale records the
 * failure (the loan stays open) or moves the collateral into the fallback.
 * Each is reported as what it is; a receipt with none of the step's
 * endings is reported as unknown, never as "nothing changed".
 */
export function measureRun(
  r: RunReview,
  logs: readonly Log[],
  diamond: Hex,
  account: Hex,
  amount: (v: bigint) => string,
  copy: Copy,
  after: RunLoanAfter | null,
): LegOutcome[] {
  const { text, format } = copy;
  const id = r.loan.id.toString();
  const loanId = r.loan.id;
  const label = format(r.step === 'default' ? 'runYourself.legDefault' : 'runYourself.legSettle', { id });
  const forLoan = (e: Parsed, key = 'loanId') => e.args[key] !== undefined && BigInt(e.args[key] as bigint) === loanId;
  const deferred = events(FORCED_SALE, logs, diamond).find((e) => e.eventName === 'ForcedSaleFallbackDeferred' && forLoan(e));
  const bonus = bonusFromLogs(logs, diamond, loanId, account);
  const bonusLeg: LegOutcome[] = bonus !== null && bonus > 0n ? [{ status: 'done', label: format('runYourself.legBonus', { amount: amount(bonus) }) }] : [];

  if (r.step === 'default') {
    const own = events(DEFAULTED, logs, diamond);
    if (own.some((e) => e.eventName === 'LoanDefaulted' && forLoan(e)))
      return [{ status: 'done', label }, ...recoveryLegs(r.step, logs, diamond, loanId, account, amount, copy), ...bonusLeg];
    if (own.some((e) => e.eventName === 'LoanFallbackPending' && forLoan(e)))
      return [{ status: 'done', label: format('runYourself.legFallback', { id }) }, { status: 'not-done', label, reason: text('runYourself.notDefaultedFallback'), proof: 'stated' }];
    const matched = events(MATCH, logs, diamond).some(
      (e) => (e.eventName === 'InternalMatchLegSettled' && (forLoan(e) || forLoan(e, 'payingLoanId'))) || (e.eventName === 'InternalMatchExecuted' && (forLoan(e, 'loanIdA') || forLoan(e, 'loanIdB') || forLoan(e, 'loanIdC'))),
    );
    if (matched) {
      // A match can clear all of the debt or only part of it; only the
      // loan as it stands after the receipt says which.
      if (after === null) return [{ status: 'unknown', label: format('runYourself.legMatchedPartUnknown', { id }), reason: text('runYourself.matchAfterUnread') }];
      if (after.status === STATUS_ACTIVE)
        return [
          { status: 'done', label: format('runYourself.legMatchedPart', { id, amount: amount(after.principal) }) },
          { status: 'not-done', label, reason: text('runYourself.notDefaultedMatchedPart'), proof: 'read-back' },
        ];
      // A close can also write principal off: a match that exhausts the
      // collateral before the debt closes the loan with the rest unpaid
      // (Codex #4448 r6). Only the receipt's record of the close says
      // which; without it, full clearance is not claimed.
      const closed = events(MATCH, logs, diamond).find((e) => e.eventName === 'OwedAtInternalMatchRecorded' && forLoan(e));
      const unpaid = closed?.args.principalUnpaid;
      if (typeof unpaid !== 'bigint')
        return [{ status: 'unknown', label: format('runYourself.legMatchedPartUnknown', { id }), reason: text('runYourself.matchCloseUnread') }];
      if (unpaid > 0n)
        return [
          { status: 'done', label: format('runYourself.legMatchedShort', { id, amount: amount(unpaid) }) },
          { status: 'not-done', label, reason: text('runYourself.notDefaultedMatchedShort'), proof: 'stated' },
        ];
      return [{ status: 'done', label: format('runYourself.legMatched', { id }) }, { status: 'not-done', label, reason: text('runYourself.notDefaultedMatched'), proof: 'stated' }];
    }
    if (deferred)
      return [
        deferredLeg(deferred, id, copy),
        { status: 'not-done', label, reason: text('runYourself.notDefaultedDeferred'), proof: 'stated' },
      ];
    return [{ status: 'unknown', label, reason: text('runYourself.endingNotRead') }];
  }

  const settled = events(PERIODIC, logs, diamond).filter(
    (e) => (e.eventName === 'PeriodicInterestSettled' || e.eventName === 'PeriodicInterestAutoLiquidated') && forLoan(e),
  );
  if (settled.length === 0) {
    if (deferred)
      return [
        deferredLeg(deferred, id, copy),
        { status: 'not-done', label, reason: text('runYourself.notSettledDeferred'), proof: 'stated' },
      ];
    return [{ status: 'unknown', label, reason: text('runYourself.endingNotRead') }];
  }
  const legs: LegOutcome[] = [{ status: 'done', label }, ...recoveryLegs(r.step, logs, diamond, loanId, account, amount, copy), ...bonusLeg];
  const ends = settled.map((e) => e.args.periodEndAt).filter((v): v is bigint => typeof v === 'bigint');
  if (r.quote.periodEnd !== null && ends.length > 0 && !ends.includes(r.quote.periodEnd)) {
    legs.push({ status: 'done', label: format('runYourself.legOtherPeriod', { at: formatUtc(Number(ends[0])) }) });
  }
  return legs;
}
