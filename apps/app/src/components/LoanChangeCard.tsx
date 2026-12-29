/**
 * #4192 — new terms for a running loan, agreed by its two sides.
 *
 * Shown to whoever holds a side of an active ERC-20 loan: where each side's
 * agreement stands, and the steps open to this side: name new terms, agree to
 * the other side's, complete a change both agreed to, take an agreement back.
 *
 * An agreement is signed as the owner's own commitment to its vault, and may
 * change the loan in the same transaction. So the review states, from reads at
 * one block, the loan before and after, every part that would leave the
 * borrower's vault and what pays it, what the lender's side receives, when the
 * agreement counts and ends, and whether the step changes the loan now or only
 * records the agreement. The highest payment is typed by the borrower and never
 * filled in. The confirm reads it all again and refuses when anything the
 * review binds moved.
 *
 * Taking an agreement back is offered whatever else is refused: it moves
 * nothing, asks for no Terms and works while the network is paused.
 */
import { useState, type ReactNode } from 'react';
import { usePublicClient, useWalletClient } from 'wagmi';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BaseError,
  ContractFunctionRevertedError,
  parseEventLogs,
  type Address,
  type Hex,
  type Log,
  type PublicClient,
} from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { LOAN_CHANGE_MAX_STANDING_SECONDS, loanChangeArgs } from '@vaipakam/lib/loanChangeCommitment';
import { copy } from '../content/copy';
import { useActiveChain } from '../chain/useActiveChain';
import { beginFlow } from '../chainOnly/walletReads';
import { useDiamondWrite, useTermsBlockNonExitWrites } from '../contracts/diamond';
import { signLoanChangeProof } from '../contracts/loanChangeProof';
import { creatorVaultAddress, dryRunStateOverride, PREVIEW_PROOF } from '../contracts/offerPostProof';
import { assertPositionNftHeldLive } from '../contracts/preflights';
import { readTxValidUntil } from '../contracts/txDeadline';
import { readRateWarning, refusalText } from '../contracts/useBasketAcceptTerms';
import {
  agreementOf,
  ceilingOf,
  changeMoved,
  changesNow,
  changeStop,
  loanChangeQueryKey,
  otherSide,
  payableNow,
  readChangePreview,
  readChangeReview,
  readyToRun,
  refusalName,
  sameTerms,
  standsOpen,
  useLoanChange,
  type ChangeReview,
  type ChangeSide,
  type ChangeStep,
  type ChangeStop,
  type ChangeTerms,
  type LeastDays,
  type SideAgreement,
} from '../data/loanChange';
import { useReviewConsent } from '../hooks/useReviewConsent';
import { captureTxError } from '../lib/errors';
import { formatBpsAsPercent, formatDateTime, formatExactSpan, formatTokenAmountExact, parseExactUnits } from '../lib/format';
import { freshData } from '../lib/freshData';
import { STAND_DAYS, standFits, typedTerms } from '../lib/loanChangeForm';
import { ConsentWithdrawnNote } from './ConsentWithdrawnNote';
import { simulateNamedStep } from '../contracts/settingsVersion';

type Meta = { decimals: number; symbol: string } | undefined;

const when = (t: bigint): string => formatDateTime(Number(t));
const rateText = (bps: bigint): string => formatBpsAsPercent(Number(bps));

/** The terms in one line: the rate, and the days added. */
export function termsText(t: ChangeTerms): string {
  const c = copy.loanChange;
  return t.addedDays === 0n
    ? c.termsRateOnly(rateText(t.rateBps))
    : c.terms(rateText(t.rateBps), copy.units.durationDay(Number(t.addedDays)));
}

/** Why this loan's due date has to move, and by how many days at least. */
export function leastDaysText(l: LeastDays): string {
  const c = copy.loanChange;
  const days = copy.units.durationDay(Number(l.days));
  if (!l.lateNow) return c.lateByThen(days);
  return l.wait === 0n ? c.lateNow(days) : c.lateNowWaits(days);
}

/** Where one side's agreement stands, as a sentence. */
export function standingText(a: SideAgreement | null): string {
  const c = copy.loanChange;
  if (a === null) return c.standingNone;
  switch (a.standing) {
    case 'waiting':
      return c.standingWaiting(termsText(a), when(a.countsFrom), when(a.until));
    case 'counts':
      return c.standingCounts(termsText(a), when(a.until));
    case 'ended':
      return c.standingEnded;
    default:
      return c.standingUnknown;
  }
}

/** A refusal in this step's own words where the shared text would speak of
 *  the wrong side, and as the contract gave it otherwise. */
export function changeRefusal(data: Hex, side: ChangeSide): string {
  const c = copy.loanChange;
  switch (refusalName(data)) {
    case 'LoanChangeAboveCeiling':
      return side === 'borrower' ? c.stopCeilingYou : c.stopCeilingOther;
    case 'LoanChangeLoanMoved':
      return c.movedLoan;
    default:
      return refusalText(data);
  }
}

export function stopText(stop: ChangeStop, side: ChangeSide, amount: (v: bigint) => string): string {
  const c = copy.loanChange;
  switch (stop.kind) {
    case 'refused':
      return changeRefusal(stop.data, side);
    case 'notReady':
      return c.stopNotReady;
    case 'untilEarly':
      return c.stopUntilEarly(when(stop.from));
    case 'untilLate':
      return c.stopUntilLate;
    case 'ceilingLow':
      return c.stopCeilingLow(amount(stop.total), amount(stop.max));
    case 'ceilingAgreed':
      return side === 'borrower' ? c.stopCeilingYou : c.stopCeilingOther;
    case 'rateUnconfirmed':
      return c.stopRateUnconfirmed;
    case 'funds':
      return side === 'borrower'
        ? c.stopFundsYou(amount(stop.total), amount(stop.pays))
        : c.stopFundsOther(amount(stop.total), amount(stop.pays));
  }
}

/** The review's rows and notes, from its reads alone. */
export function reviewLines(r: ChangeReview, amount: (v: bigint) => string): { rows: [string, string][]; notes: string[] } {
  const c = copy.loanChange;
  const { step: s, preview: p, terms } = r;
  const mine = s.side === 'borrower';
  const now = changesNow(r);
  const rows: [string, string][] = [];
  const notes: string[] = [];
  const move = (from: string, to: string) => (from === to ? c.stays(to) : c.fromTo(from, to));
  rows.push([c.rowSide, mine ? c.sideBorrower : c.sideLender]);
  rows.push([c.rowRate, move(rateText(r.rateNowBps), rateText(terms.rateBps))]);
  rows.push([c.rowDue, p.dueBefore === p.dueAfter ? c.stays(when(p.dueAfter)) : c.fromTo(when(p.dueBefore), when(p.dueAfter))]);
  rows.push([
    c.rowGrace,
    p.graceEndBefore === p.graceEndAfter ? c.stays(when(p.graceEndAfter)) : c.fromTo(when(p.graceEndBefore), when(p.graceEndAfter)),
  ]);
  // Past its due date the contract answers with what is owed now.
  rows.push([p.dueBefore < r.now ? c.rowOwedNow : c.rowOwedBefore, amount(p.owedAtDueBefore)]);
  // Terms that leave the loan late are refused, so there is no such figure.
  if (p.dueAfter > r.now) rows.push([c.rowOwedAfter, amount(p.owedAtDueAfter)]);
  rows.push([c.rowInterest, amount(p.interest)]);
  if (p.lateFee > 0n) rows.push([c.rowLateFee, amount(p.lateFee)]);
  if (terms.addedDays > 0n) rows.push([c.rowOpeningFee, amount(p.openingFee)]);
  rows.push([mine ? c.rowTotalYou : c.rowTotalOther, amount(p.total)]);
  if (mine) {
    const max = ceilingOf(r);
    if (max !== null) rows.push([c.rowMax, amount(max)]);
    const reserve = amount(p.reserve);
    const free = amount(p.free);
    rows.push([
      c.rowPaysFrom,
      p.freeOpens.kind === 'now'
        ? c.paysFrom(reserve, free)
        : p.freeOpens.kind === 'at'
          ? c.paysFromLater(reserve, free, when(p.freeOpens.time))
          : c.paysFromLocked(reserve, free),
    ]);
  } else {
    rows.push([c.rowYouGet, amount(p.lenderShare - p.earlierSellersShare)]);
    if (p.earlierSellersShare > 0n) rows.push([c.rowSellersGet, amount(p.earlierSellersShare)]);
    notes.push(c.noteShare);
  }
  if (s.action === 'agree') {
    const wait = p.wait[s.side];
    rows.push([c.rowCounts, wait === 0n ? c.countsNow : c.countsFrom(when(r.now + wait))]);
    rows.push([c.rowUntil, when(s.until)]);
    if (!now) {
      notes.push(c.noteOtherCompletes);
      if (mine) notes.push(c.noteInterestGrows);
      if (mine && payableNow(p, r.now) < p.total) notes.push(c.noteKeepFunds(amount(p.total)));
    }
    notes.push(c.noteEndsItself);
    if (standsOpen(r.agreements[s.side])) notes.push(c.noteReplaces);
  }
  rows.push([c.rowEffect, now ? c.effectNow : c.effectRecords]);
  notes.push(c.notePrincipal);
  if (!mine) {
    if (terms.rateBps < r.rateNowBps) notes.push(c.noteLenderLess);
    if (terms.addedDays > 0n) notes.push(c.noteLenderLater);
  } else if (p.owedAtDueAfter > p.owedAtDueBefore) notes.push(c.noteBorrowerMore);
  notes.push(c.noteFinal);
  return { rows, notes };
}

/** What a landed step did, from the transaction's own events. */
export function changeOutcome(
  logs: readonly Log[],
  diamond: Address,
  loanId: number,
  amount: (v: bigint) => string,
): string[] {
  const c = copy.loanChange;
  const own = logs.filter((l) => l.address.toLowerCase() === diamond.toLowerCase());
  const events = parseEventLogs({ abi: DIAMOND_ABI_VIEM, logs: own as Log[] }) as unknown as {
    eventName: string;
    args: Record<string, unknown>;
  }[];
  const find = (name: string) => events.find((e) => e.eventName === name && e.args.loanId === BigInt(loanId))?.args;
  if (find('LoanChangeWithdrawn')) return [c.doneWithdrawn];
  const changed = find('LoanTermsChanged');
  if (changed) {
    const terms = {
      rateBps: changed.newRateBps as bigint,
      addedDays: (changed.newDurationDays as bigint) - (changed.oldDurationDays as bigint),
    };
    const drawn = find('ExtendChargeDrawn');
    const lines = [c.doneChanged(termsText(terms))];
    if (drawn) {
      const [reserve, free] = [drawn.fromReserve as bigint, drawn.fromFree as bigint];
      lines.push(c.donePaid(amount(reserve + free), amount(reserve), amount(free)));
    }
    return lines;
  }
  const agreed = find('LoanChangeAgreed');
  return agreed ? [c.doneAgreed(when(BigInt(agreed.countsFrom as bigint)), when(BigInt(agreed.until as bigint)))] : [c.doneUnread];
}

interface FormInput {
  rate: string;
  days: string;
  max: string;
  stand: number | null;
}
const EMPTY: FormInput = { rate: '', days: '', max: '', stand: null };

/** What the reader decides for one agreement. Nothing is chosen or filled in
 *  for them; the figure beside the limit is what the change would take now. */
function ChangeForm({
  loanId,
  side,
  accept,
  rateNowBps,
  least,
  meta,
  diamond,
  chainId,
  client,
  disabled,
  input,
  setInput,
  onReview,
  onBack,
}: {
  loanId: number;
  side: ChangeSide;
  /** The other side's terms to agree to as they are; null to name new ones. */
  accept: ChangeTerms | null;
  rateNowBps: bigint;
  /** The fewest days that leave the loan on time; null = any change does. */
  least: LeastDays | null;
  meta: Meta;
  diamond: Address;
  chainId: number;
  client: PublicClient;
  disabled: boolean;
  /** Kept by the card, so going back from the review loses nothing typed. */
  input: FormInput;
  setInput: (i: FormInput) => void;
  onReview: (step: Omit<ChangeStep & { action: 'agree' }, 'until'>, standDays: number) => void;
  onBack: () => void;
}) {
  const c = copy.loanChange;
  const set = (p: Partial<FormInput>) => setInput({ ...input, ...p });
  const typed = typedTerms(input, rateNowBps, least?.days);
  const terms = accept ?? typed.terms;
  const q = useQuery({
    queryKey: ['loanChangePreview', chainId, loanId, terms?.rateBps.toString(), terms?.addedDays.toString()],
    enabled: terms !== null,
    refetchInterval: 30_000,
    queryFn: async () => readChangePreview({ client, diamond }, loanId, terms!, await client.getBlockNumber({ cacheTime: 0 })),
  });
  const p = terms === null ? undefined : freshData(q);
  const amount = (v: bigint) => (meta ? `${formatTokenAmountExact(v, meta.decimals)} ${meta.symbol}` : copy.claims.row.amountLoadingInline);
  const max = side === 'lender' ? 0n : meta ? parseExactUnits(input.max, meta.decimals) : 'invalid';
  const maxValue = typeof max === 'bigint' && (side === 'lender' || input.max.trim() !== '') ? max : null;
  const maxLow = side === 'borrower' && p !== undefined && maxValue !== null && maxValue < p.total;
  const wait = p?.wait[side];
  const standShort = input.stand !== null && wait !== undefined && !standFits(input.stand, wait);
  const neverFits = wait !== undefined && !STAND_DAYS.some((d) => standFits(d, wait));
  const ok = terms !== null && p !== undefined && p.refusal === null && maxValue !== null && !maxLow && input.stand !== null && !standShort;
  return (
    <div data-testid="loan-change-form">
      {accept ? (
        <p>{c.acceptLead(termsText(accept))}</p>
      ) : (
        <>
          <p className="field-hint">{c.nameLead}</p>
          {least ? (
            <p role="status" data-testid="loan-change-least-days">
              {leastDaysText(least)}
            </p>
          ) : null}
          <label className="field">
            <span className="field-label">{c.rateLabel}</span>
            <input className="input" inputMode="decimal" data-testid="loan-change-rate" value={input.rate} onChange={(e) => set({ rate: e.target.value })} />
          </label>
          <p className="field-hint">{typed.rateError ? c[typed.rateError] : c.rateHint(rateText(rateNowBps))}</p>
          <label className="field">
            <span className="field-label">{c.daysLabel}</span>
            <input className="input" inputMode="numeric" data-testid="loan-change-days" value={input.days} onChange={(e) => set({ days: e.target.value })} />
          </label>
          <p className="field-hint">{typed.daysError ? c.errDays : least === null ? c.daysHint : typed.daysShort && input.days.trim() !== '' ? c.errDaysShort(copy.units.durationDay(Number(least.days))) : c.daysHintLate}</p>
        </>
      )}
      {terms !== null && q.isError ? <p className="field-hint">{c.previewUnread}</p> : null}
      {p?.refusal ? (
        <p className="field-hint" role="status" data-testid="loan-change-refused">
          {changeRefusal(p.refusal, side)}
        </p>
      ) : p ? (
        <p className="field-hint">{c.dueLine(when(p.dueBefore), when(p.dueAfter))}</p>
      ) : null}
      {side === 'borrower' ? (
        <>
          <label className="field">
            <span className="field-label">{c.maxLabel(meta?.symbol ?? '')}</span>
            <input className="input" inputMode="decimal" data-testid="loan-change-max" value={input.max} onChange={(e) => set({ max: e.target.value })} />
          </label>
          <p className="field-hint">
            {p === undefined ? c.maxHintUnread : maxLow ? c.errMaxLow(amount(p.total)) : c.maxHint(amount(p.total))}
          </p>
        </>
      ) : null}
      <fieldset className="field" style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className="field-label">{c.standLabel}</legend>
        <div className="cluster">
          {STAND_DAYS.map((d) => (
            <label key={d}>
              <input type="radio" name={`loan-change-stand-${loanId}`} checked={input.stand === d} onChange={() => set({ stand: d })} data-testid={`loan-change-stand-${d}`} />{' '}
              {copy.units.durationDay(d)}
            </label>
          ))}
        </div>
      </fieldset>
      <p className="field-hint">{standShort && !neverFits ? c.errStandWait : c.standHint}</p>
      {wait !== undefined && wait > 0n ? (
        <p className="field-hint" data-testid="loan-change-wait">
          {neverFits ? c.waitTooLong(formatExactSpan(Number(wait))) : c.waits(formatExactSpan(Number(wait)))}
        </p>
      ) : null}
      <div className="cluster" style={{ marginTop: 12 }}>
        <button type="button" className="btn btn-secondary" onClick={onBack} disabled={disabled}>
          {copy.common.back}
        </button>
        <button
          type="button"
          className="btn btn-primary"
          data-testid="loan-change-review"
          disabled={disabled || !ok}
          onClick={() => ok && onReview({ action: 'agree', side, ...terms, maxPayment: maxValue }, input.stand!)}
        >
          {c.review}
        </button>
      </div>
    </div>
  );
}

type Stage =
  | { kind: 'idle' }
  | { kind: 'form'; side: ChangeSide; accept: ChangeTerms | null }
  | { kind: 'review'; review: ChangeReview; accept: ChangeTerms | null; account: string; chainId: number };

export function LoanChangeCard({
  loanId,
  active,
  isRental,
  holdsBorrower,
  holdsLender,
  meta,
  busy,
  setBusy,
}: {
  loanId: number;
  active: boolean;
  isRental: boolean;
  holdsBorrower: boolean;
  holdsLender: boolean;
  /** The lending asset's decimals and symbol, once read. */
  meta: Meta;
  busy: boolean;
  setBusy: (b: boolean) => void;
}) {
  const c = copy.loanChange;
  const { readChain, walletChain, onSupportedChain, address } = useActiveChain();
  const sameChain = onSupportedChain && walletChain?.chainId === readChain.chainId;
  const client = usePublicClient({ chainId: walletChain?.chainId });
  const { data: walletClient } = useWalletClient();
  const { write } = useDiamondWrite();
  const termsVerdict = useTermsBlockNonExitWrites();
  const queryClient = useQueryClient();
  const sides: ChangeSide[] = [...(holdsBorrower ? (['borrower'] as const) : []), ...(holdsLender ? (['lender'] as const) : [])];
  const shown = active && !isRental && sides.length > 0;
  const q = useLoanChange(loanId, shown);
  const [stage, setStage] = useState<Stage>({ kind: 'idle' });
  const [input, setInput] = useState<FormInput>(EMPTY);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string[]>([]);
  // A review belongs to the wallet, network and position it was read for.
  const review =
    stage.kind === 'review' &&
    stage.account === address &&
    stage.chainId === walletChain?.chainId &&
    sides.includes(stage.review.step.side)
      ? stage.review
      : null;
  const farConsent = useReviewConsent([review, 'far']);
  const consent = useReviewConsent([review, farConsent.given]);

  if (!shown) return null;
  const state = q.data;
  if (state?.kind === 'unsupported' || (state === undefined && !q.isError)) return null;
  const amount = (v: bigint) => (meta ? `${formatTokenAmountExact(v, meta.decimals)} ${meta.symbol}` : copy.claims.row.amountLoadingInline);
  const actionsOff = busy || !sameChain || !address;

  const refresh = () => void queryClient.invalidateQueries({ queryKey: loanChangeQueryKey(readChain.chainId, loanId) });
  const reset = () => {
    setStage({ kind: 'idle' });
    setError(null);
  };
  const openForm = (side: ChangeSide, accept: ChangeTerms | null) => {
    setDone([]);
    setError(null);
    setInput(EMPTY);
    setStage({ kind: 'form', side, accept });
  };
  const accepting = stage.kind === 'idle' ? null : stage.accept;
  const readFar = (asset: Address, days: bigint, bps: bigint) =>
    readRateWarning(client as never, walletChain!.diamondAddress as Address, asset, days, bps);
  const read = (step: ChangeStep) =>
    readChangeReview({ client: client as PublicClient, diamond: walletChain!.diamondAddress as Address }, loanId, step, readFar);

  /** Read the review, and run the step as a call with the signature assumed,
   *  so a refusal the reads do not carry (a pause) is said before signing. */
  async function openReview(make: (now: bigint) => ChangeStep) {
    if (!client || !address || !walletChain) return;
    setBusy(true);
    setError(null);
    setDone([]);
    try {
      const { timestamp } = await client.getBlock({ blockTag: 'latest' });
      const r = await read(make(timestamp));
      if (r === null) {
        setError(c.stopNotReady);
        return;
      }
      const stop = changeStop(r);
      if (stop === null) await dryRun(r);
      setStage({ kind: 'review', review: r, accept: accepting, account: address, chainId: walletChain.chainId });
    } catch (e) {
      setError(captureTxError(e));
    } finally {
      setBusy(false);
    }
  }

  async function dryRun(r: ChangeReview) {
    const owner = address as Address;
    const base = { address: walletChain!.diamondAddress as Address, abi: DIAMOND_ABI_VIEM, account: owner };
    try {
      if (r.step.action === 'run') {
        await client!.simulateContract({ ...base, functionName: 'runLoanChange', args: [BigInt(loanId)] });
      } else {
        await simulateNamedStep(
          client!,
          { functionName: 'agreeLoanChange', args: [...loanChangeArgs(agreementOf(r, true)), PREVIEW_PROOF] },
          { diamond: base.address, account: owner },
          { stateOverride: [...dryRunStateOverride(owner)] },
        );
      }
    } catch (e) {
      // Only the contract's own refusal counts: an endpoint that takes no state
      // override gives no answer, and the signed call is run before it is sent.
      if (e instanceof BaseError && e.walk((x) => x instanceof ContractFunctionRevertedError)) throw e;
    }
  }

  async function confirm(reviewed: ChangeReview) {
    if (!client || !address || !walletChain || !walletClient) return;
    const flow = beginFlow();
    const owner = address as Address;
    const diamond = walletChain.diamondAddress as Address;
    const { step } = reviewed;
    const reopen = (r: ChangeReview, why: string) => {
      setStage({ kind: 'review', review: r, accept: accepting, account: address, chainId: walletChain.chainId });
      setError(why);
    };
    setBusy(true);
    setError(null);
    try {
      const terms = await termsVerdict();
      if (terms !== 'ok') throw new Error(terms === 'unknown' ? copy.errors.termsCheckUnavailable : copy.errors.termsNotAccepted);
      const live = await read(step);
      if (live === null) throw new Error(c.stopNotReady);
      const moved = changeMoved(reviewed, live);
      if (moved !== null) return reopen(live, movedText(moved));
      const stop = changeStop(live);
      if (stop !== null) return reopen(live, stopText(stop, step.side, amount));
      await assertPositionNftHeldLive({
        publicClient: client,
        diamondAddress: diamond,
        tokenId: String(live.positionTokens[step.side]),
        expectedOwner: owner,
      });
      let args: readonly unknown[] = [BigInt(loanId)];
      const functionName = step.action === 'run' ? 'runLoanChange' : 'agreeLoanChange';
      if (step.action === 'agree') {
        const agreement = agreementOf(live, farConsent.given);
        const deadline = await readTxValidUntil(client);
        const vault = await creatorVaultAddress(client, diamond, owner);
        const proof = await signLoanChangeProof({ flow, walletClient, owner, chainId: walletChain.chainId, vault, deadline }, agreement);
        args = [...loanChangeArgs(agreement), proof];
      }
      // The signed call is run before it is sent: what it answers must be what
      // the review said, a change of the loan or a recorded agreement.
      const answer = await simulateNamedStep(client, { functionName, args }, { diamond, account: owner });
      if (step.action === 'agree' && answer !== changesNow(reviewed)) {
        const again = await read(step);
        if (again === null) throw new Error(c.stopNotReady);
        return reopen(again, c.movedWhen);
      }
      const { receipt } = await write(flow, functionName, args);
      setDone(changeOutcome(receipt.logs as Log[], diamond, loanId, amount));
      setStage({ kind: 'idle' });
      void queryClient.invalidateQueries();
    } catch (e) {
      setError(captureTxError(e));
    } finally {
      setBusy(false);
      refresh();
    }
  }

  async function withdraw(side: ChangeSide) {
    if (!client || !address || !walletChain) return;
    const flow = beginFlow();
    const args = [BigInt(loanId), side === 'lender'] as const;
    setBusy(true);
    setError(null);
    setDone([]);
    try {
      await client.simulateContract({
        address: walletChain.diamondAddress,
        abi: DIAMOND_ABI_VIEM,
        functionName: 'withdrawLoanChange',
        args,
        account: address,
      });
      const { receipt } = await write(flow, 'withdrawLoanChange', args);
      setDone(changeOutcome(receipt.logs as Log[], walletChain.diamondAddress as Address, loanId, amount));
      setStage({ kind: 'idle' });
    } catch (e) {
      setError(captureTxError(e));
    } finally {
      setBusy(false);
      refresh();
    }
  }

  let body: ReactNode;
  if (state?.kind !== 'ready') {
    body = <p className="muted">{c.unread}</p>;
  } else if (review) {
    const { rows, notes } = reviewLines(review, amount);
    const stop = changeStop(review);
    const { far, step } = review;
    body = (
      <div data-testid="loan-change-review-panel" data-changes-now={changesNow(review)}>
        <h4>{step.action === 'run' ? c.titleRun : c.titleAgree}</h4>
        <dl className="receipt" style={{ margin: 0 }}>
          {rows.map(([label, value]) => (
            <div key={label} className="receipt-row">
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        <ul>
          {notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
        {stop ? (
          <div className="banner banner-warn" role="status">
            <span className="banner-body" data-testid="loan-change-stop">
              {stopText(stop, step.side, amount)}
            </span>
          </div>
        ) : null}
        {far ? (
          <>
            <p>{(far.above ? c.farAbove : c.farBelow)(rateText(review.terms.rateBps), formatBpsAsPercent(far.averageBps))}</p>
            {step.action === 'agree' ? (
              <label className="cluster" style={{ marginBottom: 12, alignItems: 'flex-start' }}>
                <input
                  type="checkbox"
                  data-testid="loan-change-far"
                  checked={farConsent.given}
                  onChange={(e) => farConsent.set(e.target.checked)}
                />
                <span>{c.farAck(rateText(review.terms.rateBps))}</span>
              </label>
            ) : null}
          </>
        ) : null}
        <label className="cluster" style={{ marginBottom: 12, alignItems: 'flex-start' }}>
          <input
            type="checkbox"
            data-testid="loan-change-consent"
            checked={consent.given}
            onChange={(e) => consent.set(e.target.checked)}
          />
          <span>{step.action === 'run' ? c.consentRun : c.consentAgree}</span>
        </label>
        <ConsentWithdrawnNote consent={consent} />
        <div className="cluster" style={{ marginTop: 12 }}>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              setError(null);
              setStage(step.action === 'run' ? { kind: 'idle' } : { kind: 'form', side: step.side, accept: accepting });
            }}
            disabled={busy}
          >
            {copy.common.back}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            data-testid="loan-change-confirm"
            disabled={
              actionsOff ||
              !walletClient ||
              !meta ||
              stop !== null ||
              !consent.given ||
              (far !== null && step.action === 'agree' && !farConsent.given)
            }
            onClick={() => void confirm(review)}
          >
            {busy ? copy.common.waitingForWallet : step.action === 'run' ? c.run : changesNow(review) ? c.confirmNow : c.confirmAgree}
          </button>
        </div>
      </div>
    );
  } else if (stage.kind === 'form' && sides.includes(stage.side) && client && walletChain && sameChain) {
    body = (
      <ChangeForm
        key={stage.side}
        loanId={loanId}
        side={stage.side}
        accept={stage.accept}
        rateNowBps={state.rateBps}
        least={stage.accept === null ? state.leastDays : null}
        meta={meta}
        diamond={walletChain.diamondAddress as Address}
        chainId={walletChain.chainId}
        client={client as PublicClient}
        disabled={actionsOff}
        input={input}
        setInput={setInput}
        onReview={(step, days) =>
          void openReview((now) => ({ ...step, until: now + standSeconds(days) }))
        }
        onBack={reset}
      />
    );
  } else {
    const { agreements, closed } = state;
    body = (
      <>
        <p className="field-hint">{c.how}</p>
        {(['borrower', 'lender'] as const).map((side) => (
          <p key={side} data-testid={`loan-change-${side}`} data-standing={agreements[side]?.standing ?? 'none'}>
            <strong>{(sides.includes(side) ? c.you : c.them)(side === 'borrower' ? c.sideBorrower : c.sideLender)}</strong>{' '}
            {standingText(agreements[side])}
          </p>
        ))}
        {closed ? (
          <p className="field-hint" data-testid="loan-change-closed">
            {c.closed(refusalText(closed))}
          </p>
        ) : null}
        {sides.map((side) => {
          const other = agreements[otherSide(side)];
          const own = agreements[side];
          const canAccept = standsOpen(other) && !(standsOpen(own) && sameTerms(own, other));
          return (
            <div key={side} className="cluster" style={{ marginTop: 12 }}>
              {closed === null && readyToRun(agreements) ? (
                <button type="button" className="btn btn-primary" data-testid="loan-change-run" disabled={actionsOff} onClick={() => void openReview(() => ({ action: 'run', side }))}>
                  {c.run}
                </button>
              ) : null}
              {closed === null && canAccept ? (
                <button
                  type="button"
                  className="btn btn-primary"
                  data-testid="loan-change-accept"
                  disabled={actionsOff}
                  onClick={() => openForm(side, { rateBps: other.rateBps, addedDays: other.addedDays })}
                >
                  {c.accept}
                </button>
              ) : null}
              {closed === null ? (
                <button
                  type="button"
                  className="btn btn-secondary"
                  data-testid="loan-change-name"
                  disabled={actionsOff}
                  onClick={() => openForm(side, null)}
                >
                  {standsOpen(own) || standsOpen(other) ? c.nameOther : c.name}
                </button>
              ) : null}
              {/* Always offered: an agreement that ended still stands recorded,
                  and taking it back moves nothing. */}
              {own !== null ? (
                <button type="button" className="btn btn-secondary" data-testid="loan-change-withdraw" disabled={actionsOff} onClick={() => void withdraw(side)}>
                  {c.withdraw}
                </button>
              ) : null}
            </div>
          );
        })}
      </>
    );
  }

  return (
    <section className="card" data-testid="loan-change" data-change-state={state?.kind ?? 'unknown'}>
      <h3>{c.title}</h3>
      {body}
      {done.map((l) => (
        <p key={l} role="status" style={{ marginTop: 8 }}>
          {l}
        </p>
      ))}
      {error ? (
        <div className="banner banner-danger" role="alert" style={{ marginTop: 12 }}>
          <span className="banner-body">{error}</span>
        </div>
      ) : null}
    </section>
  );
}

/** A choice of `days`, held inside the longest an agreement may stand. */
function standSeconds(days: number): bigint {
  const s = BigInt(days) * 86_400n;
  return s > LOAN_CHANGE_MAX_STANDING_SECONDS ? LOAN_CHANGE_MAX_STANDING_SECONDS : s;
}

function movedText(moved: NonNullable<ReturnType<typeof changeMoved>>): string {
  const c = copy.loanChange;
  return { loan: c.movedLoan, agreement: c.movedAgreement, figures: c.movedFigures, band: c.movedBand, when: c.movedWhen }[moved];
}
