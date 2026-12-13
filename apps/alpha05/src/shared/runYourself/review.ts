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
import { DefaultedFacetABI, ForcedSaleFacetABI, RepayPeriodicFacetABI } from '@vaipakam/contracts/abis';
import {
  FORCED_SALE_KIND,
  forcedSaleQuoteAccepted,
  forcedSaleQuoteAmount,
  previewCloseOutDetail,
  readForcedSalePlan,
  type CloseOutPreview,
  type ForcedSalePlan,
} from '@vaipakam/lib/routeBuilder';
import type { AdapterCall } from '@vaipakam/lib/swapRoutes';
import type { OwnStateClient } from '../../chain/ownRail';
import type { CopyAccess } from '../copy/useCopy';
import { refusalFromError } from '../eligibility/refusal';
import type { Refusal } from '../eligibility/types';
import type { Receipt, ReceiptRow } from '../receipt/types';
import type { LegOutcome } from '../tx/outcome';
import { isRevert } from '../tx/simulate';
import { formatUtc } from '../ui/format';
import { buildRoute, quoteOrigin, readRouteStanding } from './route';
import { overdueAt, type RunStep } from './steps';

type Hex = `0x${string}`;
type Copy = Pick<CopyAccess, 'text' | 'format'>;

const DEFAULTED = DefaultedFacetABI as Abi;
const PERIODIC = RepayPeriodicFacetABI as Abi;
const FORCED_SALE = ForcedSaleFacetABI as Abi;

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

/** What the step is sent with. `route` is the venues' answer for a sale;
 *  `none` means no sale is due, so nothing is quoted. */
export interface RunQuote {
  step: SaleStep;
  loanId: bigint;
  /** The collateral the call is told it sells; 0 when no sale is due. */
  sell: bigint;
  calls: readonly AdapterCall[];
  route: 'none' | 'found' | 'not-found' | 'not-swappable';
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

/** The forced-sale kind each step sells under. */
function saleKind(step: SaleStep) {
  return step === 'default' ? FORCED_SALE_KIND.TimeBasedDefault : FORCED_SALE_KIND.PeriodicSettlement;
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
  const base = { step, loanId: loan.id };
  const plan = await own.read((c) => readForcedSalePlan({ client: c, diamond, loanId: loan.id, kind: saleKind(step) })).then((x) => x.value);
  if (!planSells(step, plan)) return { ...base, sell: 0n, calls: [], route: 'none' };
  const sell = forcedSaleQuoteAmount(plan);
  if (sell === null) return { ...base, sell: 0n, calls: [], route: 'none' };
  if (loan.assetType !== ERC20 || loan.collateralAssetType !== ERC20) {
    // A default of a loan with a non-ERC-20 leg settles in kind and is told
    // it sells nothing; a period's shortfall on one cannot be sold at all.
    return { ...base, sell: step === 'default' ? 0n : sell, calls: [], route: step === 'default' ? 'none' : 'not-swappable' };
  }
  const origin = quoteOrigin();
  const route = await own
    .read(async (c) => {
      const standing = await readRouteStanding({ client: c, diamond, chainId: own.chainId, origin });
      return buildRoute({
        client: c,
        chainId: own.chainId,
        diamond,
        standing,
        sale: { sellToken: loan.collateralAsset, buyToken: loan.principalAsset, sellAmount: sell },
        origin,
      });
    })
    .then((x) => x.value);
  return route.kind === 'route' ? { ...base, sell, calls: route.calls, route: 'found' } : { ...base, sell, calls: [], route: 'not-found' };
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

/** The caller's bonus from a run's logs: the `ForcedSaleSettled` this
 *  caller is named in, 0 when no forced sale ran, null when the logs were
 *  not given. */
export function bonusFromLogs(logs: readonly Log[] | null, diamond: Hex, loanId: bigint, account: Hex): bigint | null {
  if (logs === null) return null;
  const own = logs.filter((l) => l.address.toLowerCase() === diamond.toLowerCase());
  const sales = parseEventLogs({ abi: FORCED_SALE, logs: own, eventName: 'ForcedSaleSettled', strict: false }) as unknown as { args: Record<string, unknown> }[];
  const hit = sales.find((e) => BigInt(e.args.loanId as bigint) === loanId);
  if (!hit) return 0n;
  return String(hit.args.keeper).toLowerCase() === account.toLowerCase() ? BigInt(hit.args.keeperBonus as bigint) : 0n;
}

/** The gate at one block, from one source. */
export async function readRunGate(own: OwnStateClient, diamond: Hex, quote: RunQuote): Promise<RunGate> {
  const account = own.account;
  return own
    .read(async (c): Promise<RunGate> => {
      const block = await c.getBlockNumber({ cacheTime: 0 });
      let plan: ForcedSalePlan | null = null;
      try {
        plan = await readForcedSalePlan({ client: c, diamond, loanId: quote.loanId, kind: saleKind(quote.step), blockNumber: block });
      } catch (e) {
        if (!isRevert(e)) throw e;
      }
      const saleDue = plan === null ? 'unread' : planSells(quote.step, plan);
      const quoteAccepted = quote.sell === 0n ? true : plan === null ? 'unread' : forcedSaleQuoteAccepted(plan, quote.sell);
      const sim = await simulate(c, diamond, account, quote, block);
      if (sim.kind === 'reverted') {
        return { block, quoteAccepted, saleDue, dryRun: refusalFromError(sim.error), ending: 'unknown', defaulted: false, bonus: null };
      }
      if (quote.step === 'default') {
        const detail = await previewCloseOutDetail({ client: c, diamond, account, loanId: quote.loanId, sellAmount: quote.sell, calls: quote.calls, blockNumber: block });
        const logs = detail.logs === undefined ? sim.logs : (detail.logs as unknown as Log[]);
        return {
          block,
          quoteAccepted,
          saleDue,
          dryRun: null,
          ending: detail.preview,
          defaulted: detail.defaulted,
          bonus: bonusFromLogs(logs, diamond, quote.loanId, account),
        };
      }
      return {
        block,
        quoteAccepted,
        saleDue,
        dryRun: null,
        ending: quote.sell === 0n ? 'stamp' : sim.logs === null ? 'unknown' : 'sale',
        defaulted: false,
        bonus: bonusFromLogs(sim.logs, diamond, quote.loanId, account),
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
  const q = quote ?? (await readRunQuote(own, diamond, loan, step));
  const gate = await readRunGate(own, diamond, q);
  return { identity, step, loan, dueAt, overdueAt: Number(overdueAt(step, BigInt(dueAt))), quote: q, gate, readAt: Date.now() };
}

/** What a re-read found changed, in words, or null. The bonus moves with
 *  the debt every block, so it is shown and not compared. */
export function runChanged(a: RunReview, b: RunReview, copy: Pick<CopyAccess, 'text'>): string | null {
  if (a.gate.ending !== b.gate.ending || a.gate.defaulted !== b.gate.defaulted) return copy.text('runYourself.changedEnding');
  if (b.gate.quoteAccepted === false) return copy.text('runYourself.changedQuote');
  if (a.gate.saleDue !== b.gate.saleDue && b.gate.saleDue !== 'unread') return copy.text('runYourself.changedQuote');
  return null;
}

/** What stops the run here, in words (empty when nothing does). */
export function runBlockers(r: RunReview, copy: Copy): string[] {
  const { text, format } = copy;
  const q = r.quote;
  const g = r.gate;
  if (q.route === 'not-found') return [text('runYourself.noRoute')];
  if (q.route === 'not-swappable') return [text('runYourself.notSwappable')];
  if (g.quoteAccepted === false || (q.sell > 0n && g.saleDue === false) || (q.sell === 0n && g.saleDue === true && q.step === 'settle'))
    return [text('runYourself.changedQuote')];
  if (g.dryRun === 'unread') return [text('runYourself.dryRunUnread')];
  if (g.dryRun !== null) return [format('runYourself.dryRunRefused', { reason: g.dryRun.reason })];
  if (g.quoteAccepted === 'unread') return [text('runYourself.dryRunUnread')];
  if (q.step === 'default') {
    // The default must end the loan by the route the reader was shown: a
    // dry run that would leave it in the fallback state, or whose ending
    // the node did not show, is not sent from here.
    if (g.ending === 'fallback') return [text('runYourself.wouldFallback')];
    if (g.ending === 'unknown') return [text('runYourself.endingUnknown')];
    if (!g.defaulted) return [text('runYourself.endingUnknown')];
  }
  return [];
}

export function runReceipt(r: RunReview, amount: (v: bigint) => string, copy: Copy): Receipt {
  const { text, format } = copy;
  const g = r.gate;
  const id = r.loan.id.toString();
  const rows: ReceiptRow[] = [
    { label: text('runYourself.rowStep'), value: { kind: 'text', text: text(r.step === 'default' ? 'runYourself.stepDefault' : 'runYourself.stepSettle') }, binding: true },
    { label: text('runYourself.rowWho'), value: { kind: 'text', text: text('runYourself.anyone') }, binding: false },
    { label: text('runYourself.rowDue'), value: { kind: 'time', unixSeconds: r.dueAt }, binding: false },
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
                : g.ending === 'fallback'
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
            : { kind: 'text', text: format('runYourself.bonusValue', { amount: amount(g.bonus) }) },
      binding: false,
    },
  ];
  return {
    title: format(r.step === 'default' ? 'runYourself.titleDefault' : 'runYourself.titleSettle', { id }),
    rows,
    consequences: [
      text(r.step === 'default' ? 'runYourself.loseDefault' : 'runYourself.loseSettle'),
      ...(g.bonus !== null && g.bonus > 0n ? [text('runYourself.loseBonusFirst')] : []),
      text('runYourself.loseOthers'),
      text('runYourself.loseGasLost'),
    ],
    prompts: 1,
    readAt: r.readAt,
  };
}

/** The run's record, from the Diamond's own logs. */
export function measureRun(r: RunReview, logs: readonly Log[], diamond: Hex, account: Hex, amount: (v: bigint) => string, copy: Copy): LegOutcome[] {
  const { text, format } = copy;
  const id = r.loan.id.toString();
  const own = logs.filter((l) => l.address.toLowerCase() === diamond.toLowerCase());
  const label = format(r.step === 'default' ? 'runYourself.legDefault' : 'runYourself.legSettle', { id });
  const done =
    r.step === 'default'
      ? (parseEventLogs({ abi: DEFAULTED, logs: own, eventName: 'LoanDefaulted', strict: false }) as unknown as { args: Record<string, unknown> }[]).some(
          (e) => BigInt(e.args.loanId as bigint) === r.loan.id,
        )
      : (parseEventLogs({ abi: PERIODIC, logs: own, strict: false }) as unknown as { eventName: string; args: Record<string, unknown> }[]).some(
          (e) => (e.eventName === 'PeriodicInterestSettled' || e.eventName === 'PeriodicInterestAutoLiquidated') && BigInt(e.args.loanId as bigint) === r.loan.id,
        );
  if (!done) return [{ status: 'not-done', label, reason: text('runYourself.notDone') }];
  const bonus = bonusFromLogs(logs, diamond, r.loan.id, account);
  const legs: LegOutcome[] = [{ status: 'done', label }];
  if (bonus !== null && bonus > 0n) legs.push({ status: 'done', label: format('runYourself.legBonus', { amount: amount(bonus) }) });
  return legs;
}
