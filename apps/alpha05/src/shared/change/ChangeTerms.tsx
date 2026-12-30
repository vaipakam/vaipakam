import { useState } from 'react';
import type { OwnStateClient } from '../../chain/ownRail';
import { LOAN_CHANGE_MAX_STANDING_SECONDS } from '@vaipakam/lib/loanChangeCommitment';
import { useCopy, type CopyKey } from '../copy/useCopy';
import { refusalFromError } from '../eligibility/refusal';
import type { LoanDetails } from '../positions/loanView';
import { parseAmount, parseDays, parseRateBps } from '../post/postModel';
import { tokenAmount, type TokenMetaMap } from '../reads/tokens';
import { useOwnRead } from '../reads/useOwnRead';
import { useStoredValue } from '../tx/txStore';
import { FormField } from '../ui/FormField';
import { Notice } from '../ui/Notice';
import { formatBps, formatUtc } from '../ui/format';
import { useMounted } from '../tx/useReviewRefresh';
import { useWizard } from '../wizard/useWizard';
import { WizardButtons, WizardProgress, WizardStep, type WizardStepDef } from '../wizard/WizardParts';
import { firstOpenProblem } from '../wizard/wizardModel';
import { leastAddedDays, readChangeDue, readChangePreview, type ChangePreview, type ChangeSide, type ChangeTerms } from './read';
import { changeRefusalText, type ChangeStep } from './review';

type Hex = `0x${string}`;
const DAY = 86_400n;
/** Room between an account's wait and the end chosen, so an agreement still
 *  counts for a while once it starts to count. */
const MARGIN = 3_600n;
/** The days an agreement may be left to stand. */
export const STAND_DAYS = [1, 3, 7, 14] as const;

export type ChangeWhat = 'rate' | 'due' | 'both';

/** Everything typed, kept while the reader moves between the steps. Nothing
 *  is chosen or filled in for them. */
export interface ChangeInput {
  what: ChangeWhat | null;
  rate: string;
  days: string;
  max: string;
  stand: number | null;
}

const EMPTY: ChangeInput = { what: null, rate: '', days: '', max: '', stand: null };

const WHATS: readonly { value: ChangeWhat; label: CopyKey }[] = [
  { value: 'rate', label: 'changeTerms.whatRate' },
  { value: 'due', label: 'changeTerms.whatDue' },
  { value: 'both', label: 'changeTerms.whatBoth' },
];

const FULL_STEPS: readonly WizardStepDef[] = [
  { id: 'change-what', name: 'changeTerms.stepWhat' },
  { id: 'change-terms', name: 'changeTerms.stepTerms' },
  { id: 'change-limits', name: 'changeTerms.stepLimits' },
];
/** Agreeing to terms the other side already named: only this side's own
 *  limits are left to decide. */
const ACCEPT_STEPS: readonly WizardStepDef[] = [{ id: 'change-limits', name: 'changeTerms.stepLimits' }];

/** The terms typed, or why there are none yet. */
export function typedTerms(input: Pick<ChangeInput, 'what' | 'rate' | 'days'>, rateNow: bigint): { terms: ChangeTerms | null; rateError: CopyKey | null; daysError: CopyKey | null } {
  const wantsRate = input.what === 'rate' || input.what === 'both';
  const wantsDays = input.what === 'due' || input.what === 'both';
  const rate = wantsRate ? parseRateBps(input.rate) : null;
  // The longest is the protocol's to say; the field only refuses what is not
  // a whole number of days it could be asked about.
  const days = wantsDays ? parseDays(input.days, 100_000) : null;
  const rateError: CopyKey | null =
    rate === null ? null : !rate.ok ? (rate.error === 'high' ? 'changeTerms.errRateHigh' : 'changeTerms.errRate') : rate.value === rateNow ? 'changeTerms.errRateSame' : null;
  const daysError: CopyKey | null = days !== null && !days.ok ? 'changeTerms.errDays' : null;
  if (input.what === null || rateError !== null || daysError !== null) return { terms: null, rateError, daysError };
  return { terms: { rateBps: rate?.ok ? rate.value : rateNow, addedDays: days?.ok ? BigInt(days.value) : 0n }, rateError, daysError };
}

/** Whether standing `days` leaves an agreement that waits `wait` seconds any
 *  time to count. */
export const standFits = (days: number, wait: bigint): boolean => BigInt(days) * DAY >= (wait === 0n ? 0n : wait + MARGIN) && BigInt(days) * DAY <= LOAN_CHANGE_MAX_STANDING_SECONDS;

interface ChangeFormProps {
  flowKey: string;
  identity: string;
  loanId: bigint;
  loan: LoanDetails;
  side: ChangeSide;
  /** The other side's terms to agree to as they are; null to name new ones. */
  accept: ChangeTerms | null;
  own: OwnStateClient;
  diamond: Hex;
  meta: TokenMetaMap | null;
  onReview: (step: ChangeStep) => void;
  onCancel: () => void;
}

/**
 * #4192 — new terms for a running loan, one decision per step (RB-WIZARD):
 * what to change, the new terms, then this side's own limits. The borrower's
 * side types the most that may leave its vault; the figure beside it is what
 * it would be now, and it is never filled in for them.
 */
export function ChangeForm({ flowKey, identity, loanId, loan, side, accept, own, diamond, meta, onReview, onCancel }: ChangeFormProps) {
  const { text, format } = useCopy();
  const [stored, setStored] = useStoredValue<ChangeInput>(`${flowKey}:input`);
  const input = stored ?? EMPTY;
  const set = (p: Partial<ChangeInput>) => setStored({ ...input, ...p });
  const [asked, setAsked] = useState<number>(-1);
  const [opening, setOpening] = useState<string | null>(null);
  const mounted = useMounted();
  const steps = accept === null ? FULL_STEPS : ACCEPT_STEPS;
  const wizard = useWizard({ flowKey, identity, count: steps.length, fresh: stored === null, onCleared: () => setStored(null) });
  // A change has to leave the loan on time, counted from when this side's
  // agreement starts to count: a loan past due, or due before that, needs days.
  const due = useOwnRead(['position', 'changeDue', diamond, loanId.toString()], (c) => readChangeDue(c, diamond, loanId, loan.interestRateBps), { perBlock: true }).data ?? null;
  const least = due === null ? 0n : leastAddedDays(due.dueBefore, due.now + due.wait[side]);
  const what = least > 0n && input.what === 'rate' ? null : input.what;
  const typed = typedTerms({ ...input, what }, loan.interestRateBps);
  const terms = accept ?? typed.terms;
  const decimals = meta?.[loan.principalAsset.toLowerCase()]?.decimals ?? null;
  const amount = (v: bigint) => tokenAmount(v, loan.principalAsset, meta, format);
  const preview = useOwnRead(
    ['position', 'changePreview', diamond, loanId.toString(), terms?.rateBps.toString() ?? '', terms?.addedDays.toString() ?? ''],
    (c) => readChangePreview(c, diamond, loanId, terms!),
    { enabled: terms !== null, perBlock: true },
  );
  const p: ChangePreview | null = terms === null ? null : (preview.data ?? null);
  const wait = p === null ? null : p.wait[side];

  const max = side === 'lender' ? { ok: true as const, value: 0n } : decimals === null ? null : parseAmount(input.max, decimals);
  const maxError =
    max === null
      ? text('changeTerms.errDecimals')
      : !max.ok
        ? text('changeTerms.errMax')
        : side === 'borrower' && p !== null && max.value < p.total
          ? format('changeTerms.errMaxLow', { total: amount(p.total) })
          : null;
  const standError = input.stand === null ? 'changeTerms.errStand' : wait !== null && !standFits(input.stand, wait) ? 'changeTerms.errStandWait' : null;
  const daysShort = terms !== null && terms.addedDays < least;
  const limitsOk = !daysShort && maxError === null && standError === null && p !== null && p.refusal === null;
  const stepOk = accept === null ? [what !== null, typed.terms !== null && !daysShort && (p === null || p.refusal === null), limitsOk] : [limitsOk];
  const limitsIndex = steps.length - 1;
  const shown = (i: number) => asked >= i;

  const review = async () => {
    setAsked(limitsIndex);
    const open = firstOpenProblem(stepOk);
    if (open !== null || terms === null || max === null || !max.ok || input.stand === null) {
      if (open !== null && !wizard.onePage) wizard.goTo(open);
      return;
    }
    setOpening(null);
    try {
      // The end is fixed from the chain's own clock, so a re-read of the
      // review never moves what is signed.
      const { value: block } = await own.read((c) => c.getBlock({ blockTag: 'latest' }));
      if (!mounted.current) return;
      wizard.markReviewed();
      onReview({ action: 'agree', side, ...terms, maxPayment: max.value, until: block.timestamp + BigInt(input.stand) * DAY });
    } catch (e) {
      if (mounted.current) setOpening(refusalFromError(e).reason);
    }
  };
  const submit = () => {
    if (wizard.last) return void review();
    setAsked((a) => Math.max(a, wizard.step));
    if (stepOk[wizard.step]) wizard.next();
  };

  return (
    <form
      className="partial-form"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      data-testid="change-form"
    >
      {wizard.cleared && (
        <Notice tone="info" tier="A">
          {text('wizard.cleared')}
        </Notice>
      )}
      {steps.length > 1 && <WizardProgress wizard={wizard} steps={steps} />}
      {accept === null && (
        <>
          <WizardStep wizard={wizard} index={0} steps={steps} summaryKey="changeTerms.whatSummary" whyKey="changeTerms.whatWhy">
            <fieldset className="choice-group">
              <legend>{text('changeTerms.whatLabel')}</legend>
              {WHATS.filter((w) => least === 0n || w.value !== 'rate').map((w) => (
                <label className="choice" key={w.value}>
                  <input type="radio" name="change-what" checked={what === w.value} onChange={() => set({ what: w.value })} data-testid={`change-what-${w.value}`} />
                  <span>{text(w.label)}</span>
                </label>
              ))}
              {shown(0) && what === null && (
                <p className="tier-a field-error" role="alert">
                  {text('changeTerms.errWhat')}
                </p>
              )}
              {least > 0n && (
                <p className="tier-a" data-testid="change-due-first">
                  {format('changeTerms.dueFirst', { days: least.toString() })}
                </p>
              )}
            </fieldset>
          </WizardStep>
          <WizardStep wizard={wizard} index={1} steps={steps} summaryKey="changeTerms.termsSummary" whyKey="changeTerms.termsWhy">
            {(what === 'rate' || what === 'both') && (
              <FormField
                label={text('changeTerms.rateLabel')}
                hint={format('changeTerms.rateHint', { rate: formatBps(loan.interestRateBps) })}
                error={typed.rateError !== null && (shown(1) || (input.rate !== '' && typed.rateError !== 'changeTerms.errRate')) ? text(typed.rateError) : null}
              >
                {({ id, describedBy, invalid }) => (
                  <input id={id} inputMode="decimal" autoComplete="off" aria-describedby={describedBy} aria-invalid={invalid} value={input.rate} onChange={(e) => set({ rate: e.target.value })} data-testid="change-rate" />
                )}
              </FormField>
            )}
            {(what === 'due' || what === 'both') && (
              <FormField label={text('changeTerms.daysLabel')} hint={p !== null ? format('changeTerms.daysHint', { from: formatUtc(p.dueBefore), to: formatUtc(p.dueAfter) }) : text('changeTerms.daysHintPlain')} error={typed.daysError !== null ? (shown(1) ? text(typed.daysError) : null) : daysShort ? format('changeTerms.errDaysLate', { days: least.toString() }) : null}>
                {({ id, describedBy, invalid }) => (
                  <input id={id} inputMode="numeric" autoComplete="off" aria-describedby={describedBy} aria-invalid={invalid} value={input.days} onChange={(e) => set({ days: e.target.value })} data-testid="change-days" />
                )}
              </FormField>
            )}
          </WizardStep>
        </>
      )}
      <WizardStep wizard={wizard} index={limitsIndex} steps={steps} summaryKey={side === 'borrower' ? 'changeTerms.limitsSummary' : 'changeTerms.limitsSummaryLender'} whyKey={side === 'borrower' ? 'changeTerms.limitsWhy' : 'changeTerms.limitsWhyLender'}>
        {side === 'borrower' && (
          <FormField
            label={text('changeTerms.maxLabel')}
            hint={p !== null ? format('changeTerms.maxHint', { total: amount(p.total) }) : text('changeTerms.maxHintUnread')}
            error={maxError !== null && (shown(limitsIndex) || (input.max !== '' && max !== null && max.ok)) ? maxError : null}
          >
            {({ id, describedBy, invalid }) => (
              <input id={id} inputMode="decimal" autoComplete="off" aria-describedby={describedBy} aria-invalid={invalid} value={input.max} onChange={(e) => set({ max: e.target.value })} data-testid="change-max" />
            )}
          </FormField>
        )}
        <fieldset className="choice-group">
          <legend>{text('changeTerms.standLabel')}</legend>
          {STAND_DAYS.map((d) => {
            const fits = wait === null || standFits(d, wait);
            return (
              <label className="choice" key={d}>
                <input type="radio" name="change-stand" checked={input.stand === d} disabled={!fits && input.stand !== d} onChange={() => set({ stand: d })} data-testid={`change-stand-${d}`} />
                <span>{format(d === 1 ? 'changeTerms.standDay' : 'changeTerms.standDays', { days: String(d) })}</span>
              </label>
            );
          })}
          <p className="tier-b field-hint">{text('changeTerms.standHint')}</p>
          {wait !== null && wait > 0n && (
            <p className="tier-a" data-testid="change-wait">
              {format(STAND_DAYS.some((d) => standFits(d, wait)) ? 'changeTerms.waits' : 'changeTerms.waitsTooLong', { hours: ((wait + 3_599n) / 3_600n).toString() })}
            </p>
          )}
          {shown(limitsIndex) && standError !== null && (
            <p className="tier-a field-error" role="alert">
              {text(standError)}
            </p>
          )}
        </fieldset>
      </WizardStep>
      {terms !== null && p === null && preview.state !== 'failed' && (
        <p className="tier-b" aria-live="polite">
          {text('changeTerms.previewReading')}
        </p>
      )}
      {terms !== null && preview.state === 'failed' && (
        <Notice tone="warn" tier="A">
          {text('changeTerms.previewUnread')}
        </Notice>
      )}
      {accept !== null && daysShort && p?.refusal === null && (
        <Notice tone="danger" tier="A">
          <span data-testid="change-late">{format('changeTerms.errDaysLate', { days: least.toString() })}</span>
        </Notice>
      )}
      {p !== null && p.refusal !== null && (
        <Notice tone="danger" tier="A">
          <span data-testid="change-refused" data-code={p.refusal.code}>
            {changeRefusalText(p.refusal, side, { text })}
          </span>
        </Notice>
      )}
      {opening !== null && (
        <Notice tone="warn" tier="A">
          {format('flow.unreadable', { reason: opening })}
        </Notice>
      )}
      <WizardButtons wizard={wizard} reviewLabel={text('changeTerms.review')} reviewDisabled={false} onBackToReview={() => void review()} cancelLabel={text('flow.cancel')} onCancel={onCancel} />
    </form>
  );
}
