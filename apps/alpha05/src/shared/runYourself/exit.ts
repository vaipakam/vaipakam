/**
 * #4428 part 3 — the borrower's exit instruction, run by the borrower
 * themselves: "sell and repay before liquidation" (#3752).
 *
 *  - `runExit(loanId, adapterCalls, validUntil)` — the close: below the
 *    holder's level, sell the least collateral whose value less the holder's
 *    tolerance repays the whole debt, and end the loan.
 *  - `runReduce(loanId, adapterCalls, validUntil)` — the reduction: sell the
 *    least collateral that brings the health factor up to the target and
 *    keep the loan open, at most once per configured interval.
 *
 * NOT DATED: a health factor below a level has no "due since" on chain, so
 * (the design ruling on #4428 part 2, which covers every condition step) it
 * is offered as soon as the protocol's own preview, asked as a close-out
 * would read it, says a run is due, only to the borrower position holder who
 * owns the instruction, and is never called late. A skip the preview reports is its reason, with no
 * button; a reduction inside its interval says when it may run again.
 *
 * The sale needs a route, so it is quoted once, for the exact amount the
 * preview sells (the call sells the protocol's own figure, so the route must
 * be for that figure). The gate (the preview, the instruction in force and
 * the protocol's dry run) is read at one block, every block while the review
 * is on screen and again right before sending; the caller's deadline is that
 * block's time plus five minutes. The caller is paid nothing: the wallet pays
 * the gas, and what the sale leaves belongs to the borrower position.
 */
import { formatUnits, parseEventLogs, type Abi, type ContractFunctionReturnType, type Log, type PublicClient } from 'viem';
import { BorrowingFacetABI, ExitInstructionFacetABI, ExitInstructionSettingsFacetABI, LoanFacetABI } from '@vaipakam/contracts/abis';
import type { AdapterCall } from '@vaipakam/lib/swapRoutes';
import type { NoQuoteReason, RoutePosture } from '@vaipakam/lib/routeBuilder';
import type { OwnStateClient } from '../../chain/ownRail';
import type settingsTyped from '../abi/typed/ExitInstructionSettingsFacet';
import type { CopyAccess, CopyKey } from '../copy/useCopy';
import { refusalFromError } from '../eligibility/refusal';
import type { Refusal } from '../eligibility/types';
import type { LoanDetails } from '../positions/loanView';
import { ASSET_ERC20, LOAN_STATUS_ACTIVE } from '../positions/model';
import { askCloseOut, closeOutRefusal, type CloseOutReading } from '../reads/closeOut';
import type { Receipt, ReceiptRow } from '../receipt/types';
import { askThrough } from '../tx/simulate';
import { missing, type LegOutcome } from '../tx/outcome';
import { noRouteWords, quoteSale } from './review';
import { parkedLegs, skipText } from './standing';
import { readSenderBar, senderBarText, type SenderBar } from './sender';

type Hex = `0x${string}`;
type Copy = Pick<CopyAccess, 'text' | 'format'>;

const EXIT = ExitInstructionFacetABI as Abi;
const EXIT_SETTINGS = ExitInstructionSettingsFacetABI as Abi;
const BORROWING = BorrowingFacetABI as Abi;
const LOAN = LoanFacetABI as Abi;

/** `LibVaipakam.EXIT_FORM_*`. */
export const EXIT_FORM = { None: 0, Close: 1, Reduce: 2 } as const;

/** `LibStandingInstructions.INSTRUCTION_EXIT`, as its skips are recorded. */
export const INSTRUCTION_EXIT = 4;

/** How long the caller's deadline runs past the gate block (the keeper's
 *  own `VALID_FOR_SEC`). */
export const VALID_FOR_SEC = 300n;

/** The protocol's own preview of a run now: what a single asset's preview
 *  and a basket's both say. */
export interface ExitPreview {
  set: boolean;
  due: boolean;
  skip: number;
  /** The form the run would take: a reduction that would retire the whole
   *  principal closes the loan instead. */
  form: number;
  healthFactor: bigint;
  /** The calm rule's answer: 0 calm, 1 a checkpoint missing, 2 moving. */
  calm: number;
  waitOff: boolean;
  toleranceBps: number;
  /** A reduction's next allowed time (0 when none waits). */
  notBefore: bigint;
  /** The run would rest on one price source: the second one's announced
   *  silence is open. With the wait on, the run skips instead. */
  onePriceSource: boolean;
  /** The one sale the run makes; null for a loan with several collateral
   *  assets, which sells each by its own plan and is not sent from here. */
  sale: ExitSale | null;
  /** Why the run would be refused now, where the preview says so (a basket's
   *  does); null otherwise. */
  refusal: Refusal | null;
}

export interface ExitSale {
  collateralToSell: bigint;
  minProceeds: bigint;
  debtToPay: bigint;
  targetUsed: bigint;
}

/** What one block says about this loan's exit instruction. */
export interface ExitRead {
  loanId: bigint;
  block: bigint;
  /** The block's time; null when it could not be read. */
  chainNow: bigint | null;
  borrowingId: bigint;
  /** The instruction's owner, or null when the loan counts in no borrowing. */
  owner: Hex | null;
  /** The executor's form in force (a waiting change whose time has come is
   *  counted, as the run applies it first). */
  inForceForm: number;
  levelHf: bigint;
  preview: ExitPreview;
  principalAsset: Hex;
  collateralAsset: Hex;
  /** Both sides are ERC-20s: the only loans a sale can close or reduce. */
  swappable: boolean;
  active: boolean;
}

/** The preview by the view the loan's own type picked. */
export function toPreview(r: CloseOutReading<'ExitPlan'>): ExitPreview {
  const { set, due, skip, form, healthFactor, calm, waitOff, toleranceBps, notBefore, onePriceSource } = r.value;
  const both = { set, due, skip, form, healthFactor, calm, waitOff, toleranceBps, notBefore, onePriceSource };
  if (r.view === 'previewBasketExit') {
    const { refusal } = r.value;
    return { ...both, sale: null, refusal: refusal === '0x' ? null : refusalFromError(closeOutRefusal(r.view, refusal)) };
  }
  const { collateralToSell, minProceeds, debtToPay, targetUsed } = r.value;
  return { ...both, sale: { collateralToSell, minProceeds, debtToPay, targetUsed }, refusal: null };
}

/** Reads the preview, the instruction in force, the loan and the block's
 *  time, at one block. */
export async function readExit(c: PublicClient, diamond: Hex, loanId: bigint, blockNumber?: bigint): Promise<ExitRead> {
  const at = blockNumber ?? (await c.getBlockNumber({ cacheTime: 0 }));
  const read = <T>(abi: Abi, functionName: string, args: readonly unknown[]) => c.readContract({ address: diamond, abi, functionName, args, blockNumber: at }) as Promise<T>;
  const [loan, borrowingId, raw, chainNow] = await Promise.all([
    read<LoanDetails>(LOAN, 'getLoanDetails', [loanId]),
    read<bigint>(BORROWING, 'borrowingOf', [loanId]),
    askCloseOut(c, diamond, 'ExitPlan', loanId, at),
    c.getBlock({ blockNumber: at }).then(
      (b) => b.timestamp,
      () => null,
    ),
  ]);
  let owner: Hex | null = null;
  let inForceForm: number = EXIT_FORM.None;
  let levelHf = 0n;
  if (borrowingId !== 0n) {
    const i = await read<ContractFunctionReturnType<typeof settingsTyped, 'view', 'getExitInstruction'>>(EXIT_SETTINGS, 'getExitInstruction', [borrowingId]);
    if (BigInt(i.owner) !== 0n) owner = i.owner;
    inForceForm = i.inForce.form;
    levelHf = i.inForce.levelHf;
  }
  return {
    loanId,
    block: at,
    chainNow,
    borrowingId,
    owner,
    inForceForm,
    levelHf,
    preview: toPreview(raw),
    principalAsset: loan.principalAsset as Hex,
    collateralAsset: loan.collateralAsset as Hex,
    swappable: loan.assetType === ASSET_ERC20 && loan.collateralAssetType === ASSET_ERC20,
    active: loan.status === LOAN_STATUS_ACTIVE,
  };
}

/** What the loan's page shows for the exit instruction now. */
export type ExitOffer =
  /** The preview says a run is due: the button. */
  | { step: 'exit'; form: number }
  /** The preview would skip it: the reason, no button. */
  | { step: 'exitSkipped'; reason: number }
  /** Below the level, but a reduction ran inside its interval. */
  | { step: 'exitWaiting'; notBefore: bigint }
  /** Due, but the loan cannot be sold through a swap. */
  | { step: 'exitNotSwappable' }
  /** Due on a loan with several collateral assets: not sent from here. */
  | { step: 'exitBasket' }
  /** The run would be refused now, with the protocol's reason. */
  | { step: 'exitRefused'; refusal: Refusal };

const same = (a: Hex | null, b: Hex) => a !== null && a.toLowerCase() === b.toLowerCase();

/** The executor the instruction in force calls, or null. */
export function exitFunction(form: number): 'runExit' | 'runReduce' | null {
  if (form === EXIT_FORM.Close) return 'runExit';
  if (form === EXIT_FORM.Reduce) return 'runReduce';
  return null;
}

/** The exit is the borrower's own instruction: offered only to the borrower
 *  position holder who owns the borrowing, and only while it is in force. */
/** #4582 — whether the loan carries a live exit instruction, due or not:
 *  the card then states the runner's posture before the run is due. */
export function exitInstructionSet(r: ExitRead): boolean {
  return r.active && r.preview.set;
}

export function exitOffer(r: ExitRead, who: { account: Hex; borrowerHolder: Hex | null }): ExitOffer | null {
  const v = r.preview;
  if (!v.set || !r.active || exitFunction(r.inForceForm) === null) return null;
  if (!same(who.borrowerHolder, who.account) || !same(r.owner, who.account)) return null;
  if (v.due) {
    if (v.sale === null) return { step: 'exitBasket' };
    if (v.sale.collateralToSell === 0n) return null;
    return r.swappable ? { step: 'exit', form: r.inForceForm } : { step: 'exitNotSwappable' };
  }
  if (v.skip !== 0) return { step: 'exitSkipped', reason: v.skip };
  // As the protocol's own `due`: a figure of zero is no reading to act on.
  const below = v.healthFactor !== 0n && v.healthFactor < r.levelHf;
  if (below && v.refusal !== null) return { step: 'exitRefused', refusal: v.refusal };
  if (below && r.chainNow !== null && v.notBefore > r.chainNow) return { step: 'exitWaiting', notBefore: v.notBefore };
  return null;
}

/** What the one sale takes; 0 where the run is not one sale. */
function exitSells(r: ExitRead): bigint {
  return r.preview.sale?.collateralToSell ?? 0n;
}

/** Whether a fresh read still has the run due, in the form reviewed. */
export function exitStillDue(r: ExitRead, form: number): boolean {
  return r.active && r.preview.set && r.preview.due && exitSells(r) > 0n && r.swappable && r.inForceForm === form;
}

/** The route the run is sent with, for exactly `sell` of the collateral. */
export interface ExitQuote {
  sell: bigint;
  form: number;
  calls: readonly AdapterCall[];
  route: 'found' | 'not-found';
  noQuote?: NoQuoteReason;
  posture?: RoutePosture;
}

/** What a run stands on: the read at one block, the quote, the deadline and
 *  the protocol's dry run with them. */
export interface ExitReview {
  identity: string;
  /** The form the review was opened for. */
  form: number;
  read: ExitRead;
  quote: ExitQuote;
  validUntil: bigint;
  /** null when the dry run passes, its refusal when it refuses, 'unread'
   *  when it could not be run; null too when nothing is due (no dry run). */
  dryRun: Refusal | null | 'unread';
  /** Why the reader's own wallet may not send the run; null when it may. */
  senderBar: SenderBar;
  readAt: number;
}

export function exitCall(r: Pick<ExitReview, 'form' | 'quote' | 'validUntil'> & { read: Pick<ExitRead, 'loanId'> }) {
  return {
    abi: EXIT,
    functionName: r.form === EXIT_FORM.Close ? ('runExit' as const) : ('runReduce' as const),
    args: [r.read.loanId, r.quote.calls, r.validUntil] as const,
  };
}

/**
 * Reads the gate at one block and the protocol's dry run. A route is asked
 * only when none is held for the amount the preview now sells: an earlier
 * quote for the same amount is kept, so the venues are not asked every block.
 */
export async function readExitReview(own: OwnStateClient, diamond: Hex, loanId: bigint, form: number, identity: string, prior: ExitQuote | null): Promise<ExitReview> {
  const { read, bar } = await own
    .read(async (c: PublicClient) => {
      const at = await readExit(c, diamond, loanId);
      return { read: at, bar: await readSenderBar(c, diamond, own.account, at.block) };
    })
    .then((x) => x.value);
  const sell = exitSells(read);
  let quote: ExitQuote;
  // Only a found route is kept: a venue that did not answer is asked again.
  if (prior !== null && prior.route === 'found' && prior.sell === sell && prior.form === form) quote = prior;
  // A wallet that cannot send the run asks no venue for a route.
  else if (bar !== null || !exitStillDue(read, form)) quote = { sell, form, calls: [], route: 'not-found' };
  else {
    const q = await quoteSale(own, diamond, { sellToken: read.collateralAsset, buyToken: read.principalAsset, sellAmount: sell });
    quote = q.route === 'found' ? { sell, form, calls: q.calls, route: 'found' } : { sell, form, calls: [], route: 'not-found', noQuote: q.noQuote, posture: q.posture };
  }
  const validUntil = (read.chainNow ?? BigInt(Math.floor(Date.now() / 1000))) + VALID_FOR_SEC;
  const base = { identity, form, read, quote, validUntil, senderBar: bar, readAt: Date.now() };
  if (bar !== null || !exitStillDue(read, form) || quote.route !== 'found') return { ...base, dryRun: null };
  const dry = await askThrough(own, (c) => c.simulateContract({ address: diamond, ...exitCall(base), account: own.account, blockNumber: read.block }));
  return { ...base, dryRun: dry.kind === 'reverted' ? refusalFromError(dry.error) : dry.kind === 'unreadable' ? 'unread' : null };
}

/** What a re-read found changed, in words, or null. The amount to sell is
 *  not compared: it moves with the price and with interest every second, the
 *  borrower's own instruction bounds it, and the run is sent with a route
 *  quoted for the amount read right before. */
export function exitChanged(a: ExitReview, b: ExitReview, copy: Pick<CopyAccess, 'text'>): string | null {
  if (!exitStillDue(b.read, a.form)) return copy.text('runYourself.exitNoLongerDue');
  if (a.read.preview.form !== b.read.preview.form) return copy.text('runYourself.exitFormChanged');
  return null;
}

/** What stops the run here, in words (empty when nothing does). */
export function exitBlockers(r: ExitReview, copy: Copy): string[] {
  if (!exitStillDue(r.read, r.form)) return [copy.text('runYourself.exitNoLongerDue')];
  if (r.senderBar) return [senderBarText(r.senderBar, copy)];
  if (r.quote.route !== 'found') return noRouteWords(r.quote, copy.text);
  if (r.dryRun === 'unread') return [copy.text('runYourself.dryRunUnread')];
  if (r.dryRun !== null) return [copy.format('runYourself.dryRunRefused', { reason: r.dryRun.reason })];
  return [];
}

/** A health factor (1e18 scale) for reading, to two places. */
export function healthText(hf: bigint): string {
  return Number(formatUnits(hf, 18)).toFixed(2);
}

/** The calm rule's reading now, stated whether or not the wait is on. */
const CALM_NOW: Record<number, CopyKey> = { 0: 'runYourself.calmNowCalm', 1: 'runYourself.calmNowMissing', 2: 'runYourself.calmNowMoving' };

export function exitReceipt(r: ExitReview, copy: Copy): Receipt {
  const { text, format } = copy;
  const v = r.read.preview;
  const sale = v.sale;
  // What the preview plans now, and what the call sent can do. Only runExit
  // always closes: runReduce works its plan out again when it lands, so it may
  // close the loan or leave it open whatever this read planned.
  const closes = v.form === EXIT_FORM.Close;
  const sendsClose = r.form === EXIT_FORM.Close;
  // The sale and its least are the preview at the read block: the run works
  // them out again from the prices when it lands, so neither binds.
  const rows: ReceiptRow[] = [
    { label: text('runYourself.rowStep'), value: { kind: 'text', text: text(closes ? 'runYourself.stepExitClose' : 'runYourself.stepExitReduce') }, binding: sendsClose },
    {
      label: text('runYourself.rowHealth'),
      value: { kind: 'text', text: format('runYourself.healthValue', { now: healthText(v.healthFactor), level: healthText(r.read.levelHf) }) },
      binding: false,
    },
    ...(sale === null
      ? []
      : [
        { label: text('runYourself.rowExitSell'), value: { kind: 'amount' as const, asset: r.read.collateralAsset, amount: sale.collateralToSell }, binding: false },
        { label: text('runYourself.rowExitLeast'), value: { kind: 'amount' as const, asset: r.read.principalAsset, amount: sale.minProceeds }, binding: false },
        { label: text(closes ? 'runYourself.rowExitDebt' : 'runYourself.rowExitRepay'), value: { kind: 'amount' as const, asset: r.read.principalAsset, amount: sale.debtToPay }, binding: false },
      ]),
    { label: text('runYourself.rowTolerance'), value: { kind: 'text', text: format('runYourself.toleranceValue', { pct: (v.toleranceBps / 100).toFixed(2) }) }, binding: false },
  ];
  if (!closes && sale !== null)
    rows.push({
      label: text('runYourself.rowTarget'),
      value: { kind: 'text', text: format('runYourself.targetValue', { hf: healthText(sale.targetUsed) }) },
      binding: false,
    });
  rows.push(
    { label: text('runYourself.rowCalm'), value: { kind: 'text', text: text(v.waitOff ? 'runYourself.calmOff' : 'runYourself.calmOn') }, binding: false },
    { label: text('runYourself.rowCalmNow'), value: { kind: 'text', text: text(CALM_NOW[v.calm] ?? 'runYourself.calmNowUnknown') }, binding: false },
    ...(v.onePriceSource ? [{ label: text('runYourself.rowPriceSource'), value: { kind: 'text' as const, text: text('runYourself.onePriceSource') }, binding: false }] : []),
    { label: text('runYourself.rowWho'), value: { kind: 'text', text: text('runYourself.anyone') }, binding: false },
    { label: text('runYourself.rowBonus'), value: { kind: 'text', text: text('runYourself.bonusNone') }, binding: false },
    { label: text('runYourself.rowGas'), value: { kind: 'text', text: text('runYourself.gasYours') }, binding: false },
  );
  const consequences = [
    text('runYourself.loseExitSale'),
    text(sendsClose ? 'runYourself.loseExitClose' : closes ? 'runYourself.loseExitReduceCloses' : 'runYourself.loseExitReduce'),
    text('runYourself.loseExitDeadline'),
    text('runYourself.loseRunnerFirst'),
    text('runYourself.loseGasLost'),
  ];
  return {
    title: format(sendsClose ? 'runYourself.titleExitClose' : 'runYourself.titleExitReduce', { id: r.read.loanId.toString() }),
    rows,
    consequences,
    prompts: 1,
    readAt: r.readAt,
  };
}

type Parsed = { eventName: string; args: Record<string, unknown> };
const RUN_EVENTS = new Set(['ExitInstructionRun', 'ExitReductionRun', 'StandingInstructionSkipped']);

/** RB-CONFIDENCE — what the run did, from the Diamond's own logs. */
export function measureExit(r: ExitReview, logs: readonly Log[], diamond: Hex, amount: (asset: Hex, v: bigint) => string, copy: Copy): LegOutcome[] {
  const { text, format } = copy;
  const own = logs.filter((l) => l.address.toLowerCase() === diamond.toLowerCase());
  const id = r.read.loanId;
  // Only the run, reduce and skip events name a loan: a pending change the
  // run applies first emits ExitInstructionChangeApplied, which does not.
  const evs = (parseEventLogs({ abi: EXIT, logs: own, strict: false }) as unknown as Parsed[]).filter(
    (e) => RUN_EVENTS.has(e.eventName) && e.args.loanId !== undefined && BigInt(e.args.loanId as bigint) === id,
  );
  const p = r.read.principalAsset;
  const c = r.read.collateralAsset;
  const legs: LegOutcome[] = [];
  for (const e of evs) {
    const a = e.args;
    if (e.eventName === 'ExitInstructionRun') {
      legs.push(
        { status: 'done', label: format('runYourself.legExitClosed', { id: id.toString() }) },
        { status: 'done', label: format('runYourself.legExitSold', { sold: amount(c, BigInt(a.collateralSold as bigint)), proceeds: amount(p, BigInt(a.proceeds as bigint)) }) },
        { status: 'done', label: format('runYourself.legExitDebtPaid', { amount: amount(p, BigInt(a.debtPaid as bigint)) }) },
      );
      if (BigInt(a.surplus as bigint) > 0n) legs.push({ status: 'done', label: format('runYourself.legExitSurplus', { amount: amount(p, BigInt(a.surplus as bigint)) }) });
      if (BigInt(a.collateralReleased as bigint) > 0n)
        legs.push({ status: 'done', label: format('runYourself.legExitReleased', { amount: amount(c, BigInt(a.collateralReleased as bigint)) }) });
    } else if (e.eventName === 'ExitReductionRun') {
      legs.push(
        { status: 'done', label: format('runYourself.legExitSold', { sold: amount(c, BigInt(a.collateralSold as bigint)), proceeds: amount(p, BigInt(a.proceeds as bigint)) }) },
        { status: 'done', label: format('runYourself.legExitRetired', { amount: amount(p, BigInt(a.principalRetired as bigint)) }) },
        { status: 'done', label: format('runYourself.legExitHealth', { before: healthText(BigInt(a.hfBefore as bigint)), after: healthText(BigInt(a.hfAfter as bigint)) }) },
      );
    } else if (e.eventName === 'StandingInstructionSkipped' && Number(a.instruction) === INSTRUCTION_EXIT) {
      legs.push({ status: 'not-done', label: format('runYourself.legSkipped', { id: id.toString() }), reason: skipText(Number(a.reason), copy), proof: 'stated' });
    }
    if (a.onePriceSource === true) legs.push({ status: 'done', label: format('runYourself.legOnePriceSource', { id: id.toString() }) });
  }
  if (legs.length === 0) return [missing(format(r.form === EXIT_FORM.Close ? 'runYourself.titleExitClose' : 'runYourself.titleExitReduce', { id: id.toString() }), text('runYourself.notRun'))];
  return [...legs, ...parkedLegs(own, amount, copy)];
}
