import { useState } from 'react';
import type { Abi } from 'viem';
import type { OwnStateClient } from '../../chain/ownRail';
import type { SupportedChain } from '../../chain/chains';
import { useMode } from '../../app/ModeContext';
import { useCopy } from '../copy/useCopy';
import { readMaxDurationDays } from '../post/postReview';
import { readWalletFunds } from '../offers/reads';
import { assetName, tokenAmount, type TokenMetaMap } from '../reads/tokens';
import { useOwnRead } from '../reads/useOwnRead';
import { useStoredValue } from '../tx/txStore';
import { useNow } from '../ui/useNow';
import { FormField } from '../ui/FormField';
import {
  autoLendDraft,
  BALANCE,
  DEFAULT_AUTOLEND_INPUT,
  FIRST_SLOT,
  localToday,
  daysUntil,
  parseAutoLend,
  type AutoLendDraft,
  type AutoLendError,
  type AutoLendField,
  type AutoLendInput,
} from './autoLend';
import { loadRemembered, openingPreset, readPresetFacts, readRollRunner, saveRemembered, type LendPreset } from './preset';
import { useWorldRail } from '../reads/world/WorldRailContext';
import { parseDays, parseRateBps } from '../post/postModel';
import { formatBps } from '../ui/format';
import { linkedFloor, parseMargin, readTermRates } from './pricing';
import { PresetChoices } from './PresetChoices';

type Hex = `0x${string}`;

/** The store key the Lend page's Auto-lend setup lives under (the typed
 *  form, the draft, the review and its tracker). */
export const AUTOLEND_KEY = 'lend.autolend';
export const AUTOLEND_BALANCE_CHOICE_KEY = `${AUTOLEND_KEY}:shared-balance-pair`;

interface AutoLendFormProps {
  chain: SupportedChain;
  own: OwnStateClient;
  lending: Hex;
  collateral: Hex;
  meta: TokenMetaMap | null;
  onReview: (draft: AutoLendDraft) => void;
  onCancel: () => void;
  /** Where the typed form is kept (the Lend page's by default). */
  flowKey?: string;
  /** A change of an Auto-lend already on the pair, in its slot: the form
   *  opens on its recorded limits (`initial`), and adding money is optional. */
  change?: { initial: AutoLendInput; slot: number };
  /** #4100 — a new setup on a pair whose Auto-lend is stopped: the limits
   *  the protocol still records for it, which the form opens on (the money
   *  is never prefilled). */
  prefill?: AutoLendInput;
  initialEnd?: string;
  /** #4100 — the stopped record a start again restores keeps fills to the
   *  services the lender allowed: the instant market's switches are off. */
  prefillSolverOnly?: boolean;
  /** #3761 — the one link from the form to a one-time offer (a new setup). */
  onOneTime?: () => void;
}

/**
 * #3624 — the lender types the Auto-lend limits: the amount funded now, the
 * lowest rate, the loan-to-value ceiling, the longest term, an optional end
 * date and whether pro-rata borrowers are taken; in Advanced, the most lent
 * out at once and the smallest loan. Every figure is parsed exactly (more
 * decimals than the token has are refused, never rounded); the longest term
 * is checked against the network's live maximum. The typed form is kept,
 * so a navigation away or a review closed to change a figure keeps it.
 */
export function AutoLendForm({ chain, own, lending, collateral, meta, onReview, onCancel, flowKey = AUTOLEND_KEY, change, prefill, initialEnd, prefillSolverOnly = false, onOneTime }: AutoLendFormProps) {
  const { text, format } = useCopy();
  const { isAdvanced } = useMode();
  const isChange = change !== undefined;
  // #3761 — the lender's last choices on this device, else the pre-selected.
  const [remembered] = useState(() => (isChange ? null : loadRemembered(chain.chainId, own.account)));
  const [stored, setStored] = useStoredValue<AutoLendInput>(`${flowKey}:input`);
  const opening = isChange ? undefined : prefill;
  // #4100 — a change, or a start again over a stopped record, replaces a
  // record in place: money may be added or not, and a limit left empty keeps
  // the recorded one (the review reads that record as its base).
  const replaces = isChange || opening !== undefined;
  const input = stored ?? change?.initial ?? opening ?? { ...DEFAULT_AUTOLEND_INPUT, ...(initialEnd && { setPeriod: true, lendUntil: initialEnd, byDateOnly: true }), proRata: remembered?.preset.proRata ?? DEFAULT_AUTOLEND_INPUT.proRata };
  const set = (patch: Partial<AutoLendInput>) => setStored({ ...input, ...patch });
  const [touched, setTouched] = useState<Partial<Record<AutoLendField, boolean>>>({});
  const [asked, setAsked] = useState(false);
  const show = (f: AutoLendField) => touched[f] === true || asked;
  const leave = (f: AutoLendField) => setTouched((t) => ({ ...t, [f]: true }));

  const diamond = chain.diamondAddress;
  const [balanceChoice, setBalanceChoice] = useStoredValue<string>(AUTOLEND_BALANCE_CHOICE_KEY);
  const pairKey = `${chain.chainId}:${own.account}:${lending}:${collateral}`.toLowerCase();
  const useExisting = !replaces && balanceChoice === pairKey;
  const shared = useOwnRead(['autolend', 'shared-balance', lending.toLowerCase()], async (c) =>
    c.readContract({ address: diamond, abi: BALANCE as Abi, functionName: 'getLendingBalance', args: [own.account, lending] }) as Promise<bigint>,
    { enabled: !replaces },
  );
  const world = useWorldRail();
  const reads = useOwnRead(['autolend', 'form', lending.toLowerCase()], async (c) => {
    const [maxDays, funds] = await Promise.all([readMaxDurationDays(c, diamond), readWalletFunds(c, lending, own.account, diamond)]);
    return { maxDays: Number(maxDays), balance: funds.balance };
  });
  const factsRead = useOwnRead(
    ['autolend', 'preset', lending.toLowerCase(), collateral.toLowerCase()],
    async (c) => readPresetFacts(c, diamond, own.account, lending, collateral, FIRST_SLOT, await readRollRunner(world.indexerFor(chain.chainId), chain.chainId, diamond)),
    { enabled: !isChange },
  );
  const facts = factsRead.data;
  const [storedPreset, setPreset] = useStoredValue<LendPreset>(`${flowKey}:preset`);
  const preset: LendPreset = { ...(storedPreset ?? openingPreset(remembered?.preset ?? null, facts?.relend ?? null, facts?.roll ?? null)), proRata: input.proRata };
  const decimals = meta?.[lending.toLowerCase()]?.decimals ?? null;
  const symbol = assetName(lending, meta);
  const maxDays = reads.data?.maxDays ?? null;
  const now = useNow();
  const today = localToday(new Date(now));
  const dateOnly = input.setPeriod && input.byDateOnly && !replaces;
  const days = dateOnly ? daysUntil(input.lendUntil, now, maxDays ?? 0) : input.days;
  const sharedBalance = shared.state === 'ready' && shared.error === null ? shared.data : null;
  const sharedAvailable = sharedBalance !== null && sharedBalance > 0n;
  const parsed = decimals !== null && maxDays !== null && (!useExisting || sharedAvailable)
    ? parseAutoLend({ ...input, days }, decimals, maxDays, isAdvanced, today, replaces, useExisting ? sharedBalance : null)
    : null;
  const mode = input.pricingMode ?? (replaces ? 'keep' : 'fixed');
  const term = parseDays(days, maxDays ?? 0);
  const duration = term.ok ? term.value : 0;
  const margin = parseMargin(input.margin ?? '0');
  const minimum = parseRateBps(input.rate);
  const floor = minimum.ok ? minimum.value : minimum.error === 'zero' ? 0n : null;
  const rates = useOwnRead(['autolend', 'termRates', lending, duration],
    c => readTermRates(c, diamond, lending, duration), { enabled: mode === 'market' && duration > 0 });
  const unavailable = mode === 'market' && duration > 0 &&
    (rates.error !== null || !rates.data?.some(r => r.bps !== null));
  const errors = parsed && !parsed.ok ? parsed.errors : {};
  // #3379 B3 part 2c-3a — money added is signed with the renewal terms the
  // balance will stand under; the owner types the limit (never pre-filled).
  // A change that adds nothing signs nothing, so it asks for none.
  const adds = !replaces || !/^\s*0*\.?0*\s*$/.test(input.amount);
  const renews = !/^\s*0*\.?0*\s*$/.test(input.renewCeiling ?? '');

  const errorText = (field: AutoLendField, e: AutoLendError | undefined): string | null => {
    if (e === undefined || !show(field)) return null;
    if (field === 'margin') return text('autoLend.marginError');
    const percent = field === 'rate' || field === 'ltv';
    switch (e) {
      case 'empty':
        return text(percent ? 'autoLend.errPercentEmpty' : 'autoLend.errEmpty');
      case 'invalid':
        return text(field === 'days' ? 'autoLend.errDays' : 'autoLend.errInvalid');
      case 'zero':
        return text(percent ? 'autoLend.errPercentZero' : field === 'days' ? 'autoLend.errDays' : 'autoLend.errZero');
      case 'decimals':
        return percent ? text('autoLend.errPercentDecimals') : format('autoLend.errDecimals', { symbol, decimals: String(decimals ?? 0) });
      case 'high':
        return field === 'days' ? format('autoLend.errDaysHigh', { max: String(maxDays ?? '') }) : text('autoLend.errPercentHigh');
      case 'date':
        return text('autoLend.errDate');
      case 'past':
        return text('autoLend.errPast');
      case 'aboveExposure':
        return text('autoLend.errAboveExposure');
    }
  };

  const confirm = () => {
    setAsked(true);
    if (!parsed || !parsed.ok || unavailable) return;
    if (isChange) {
      onReview(autoLendDraft(lending, collateral, parsed.parsed, true, change.slot));
      return;
    }
    saveRemembered(chain.chainId, own.account, { runs: 'keep', preset });
    onReview(autoLendDraft(lending, collateral, parsed.parsed, false, FIRST_SLOT, preset));
  };

  const field = (f: AutoLendField, label: string, hint: string, value: string, onChange: (v: string) => void, mode: 'decimal' | 'numeric' = 'decimal') => (
    <FormField label={label} hint={hint} error={errorText(f, errors[f])}>
      {({ id, describedBy, invalid }) => (
        <input
          id={id}
          inputMode={mode}
          autoComplete="off"
          aria-describedby={describedBy}
          aria-invalid={invalid}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onBlur={() => leave(f)}
          data-testid={`autolend-${f}`}
        />
      )}
    </FormField>
  );

  return (
    <form
      className="offer-form autolend-form"
      aria-labelledby="autolend-form-title"
      data-testid="autolend-form"
      onSubmit={(e) => {
        e.preventDefault();
        confirm();
      }}
    >
      <h3 id="autolend-form-title">{text(!isChange ? 'autoLend.formTitle' : 'autoLend.changeTitle')}</h3>
      {isChange && <p className="tier-b">{text('autoLend.changeLead')}</p>}
      {opening !== undefined && stored === null && (
        <p className="tier-b" data-testid="autolend-prefilled">
          {text('autoLend.prefillLead')}
        </p>
      )}
      {!replaces && (sharedAvailable || useExisting) && (
        <div className="field field-check">
          <label>
            <input type="checkbox" checked={useExisting} onChange={(e) => setBalanceChoice(e.target.checked ? pairKey : null)} />
            <span>{text('autoLend.useSharedBalance')}</span>
          </label>
          {sharedAvailable && (
            <p className="tier-a field-hint">
              {format('autoLend.sharedBalanceAvailable', { amount: tokenAmount(sharedBalance, lending, meta, format) })}
            </p>
          )}
          {useExisting && sharedBalance === 0n && <p className="tier-a field-hint">{text('autoLend.sharedBalanceEmpty')}</p>}
          {useExisting && shared.state === 'reading' && <p className="tier-b field-hint">{text('autoLend.sharedBalanceReading')}</p>}
        </div>
      )}
      {!replaces && shared.error !== null && (
        <div className="field" role="status">
          <p className="tier-a field-hint">{text('autoLend.sharedBalanceUnavailable')}</p>
          <button type="button" className="btn" disabled={shared.refreshing} onClick={shared.refetch}>
            {text('autoLend.sharedBalanceRetry')}
          </button>
        </div>
      )}
      {!useExisting && field(
        'amount',
        format(replaces ? 'autoLend.addAmountLabel' : 'autoLend.amountLabel', { symbol }),
        reads.data
          ? format(replaces ? 'autoLend.addAmountHint' : 'autoLend.amountHint', { have: tokenAmount(reads.data.balance, lending, meta, format) })
          : text(replaces ? 'autoLend.addAmountHintPlain' : 'autoLend.amountHintPlain'),
        input.amount,
        (v) => set({ amount: v }),
      )}
      <div className="field">
        <label htmlFor="autolend-pricing">{text('autoLend.pricing')}</label>
        <select id="autolend-pricing" data-testid="autolend-pricing" value={mode}
          onChange={e => set({ pricingMode: e.target.value as AutoLendInput['pricingMode'] })}>
          {replaces && <option value="keep">{text('autoLend.keepPricing')}</option>}
          <option value="fixed">{text('autoLend.fixedPricing')}</option>
          <option value="market">{text('autoLend.marketPricing')}</option>
        </select>
      </div>
      {field('rate', text('autoLend.rateLabel'), text(mode === 'market' ? 'autoLend.marketHint' : mode === 'keep' ? 'autoLend.keepHint' : 'autoLend.rateHint'), input.rate, (v) => set({ rate: v }))}
      {mode === 'market' && <>
        {field('margin', text('autoLend.marginLabel'), text('autoLend.marginHint'), input.margin ?? '0', v => set({ margin: v }))}
        <div className="field" role="status" data-testid="autolend-reference">
          <strong>{text('autoLend.referenceTitle')}</strong>
          {duration > 0 && (rates.error ? <p>{text('autoLend.readFailed')}</p> : !rates.data ? <p>{text('autoLend.readingRates')}</p> :
            rates.data.map(({ term, bps }) => <p key={term}>
              {format('autoLend.termQuote', { days: String(term), rate: bps === null ? text('autoLend.noRate') : formatBps(bps) + '%' })}
              {bps !== null && margin !== null && floor !== null && ' · ' + format('autoLend.todayFloor', { rate: formatBps(linkedFloor(bps, margin, floor)) })}
            </p>))}
          <small>{text('autoLend.marketWait')}</small>
          {unavailable && rates.state !== 'reading' && <p>{text('autoLend.pickFixed')}</p>}
        </div>
      </>}
      {field('ltv', text('autoLend.ltvLabel'), text('autoLend.ltvHint'), input.ltv, (v) => set({ ltv: v }))}
      <div className="field field-check">
        <label>
          <input type="checkbox" checked={input.setPeriod} onChange={(e) => set({ setPeriod: e.target.checked, byDateOnly: !replaces && !isAdvanced && input.days === DEFAULT_AUTOLEND_INPUT.days })} data-testid="autolend-setPeriod" />
          <span>{text('autoLend.setPeriodLabel')}</span>
        </label>
        <p className="tier-a field-hint" data-testid="autolend-setPeriod-hint">
          {text(input.setPeriod ? 'autoLend.setPeriodHint' : 'autoLend.noEndHint')}
        </p>
      </div>
      {input.setPeriod && (
        <FormField label={text('autoLend.untilLabel')} hint={text('autoLend.untilHint')} error={errorText('lendUntil', errors.lendUntil) ?? (dateOnly && input.lendUntil && maxDays && !days ? text('autoLend.tooSoon') : null)}>
          {({ id, describedBy, invalid }) => (
            <input
              id={id}
              type="date"
              min={today}
              aria-describedby={describedBy}
              aria-invalid={invalid}
              value={input.lendUntil}
              onChange={(e) => set({ lendUntil: e.target.value })}
              onBlur={() => leave('lendUntil')}
              data-testid="autolend-lendUntil"
            />
          )}
        </FormField>
      )}
      {dateOnly ? (
        <div className="field">
          {days && <p className="tier-a">{format('autoLend.window', { days })}</p>}
          <button type="button" className="btn" onClick={() => set({ byDateOnly: false, days: days || input.days })}>{text('autoLend.capTerm')}</button>
        </div>
      ) : (
        field('days', text('autoLend.daysLabel'), format('autoLend.daysHint', { max: String(maxDays ?? '…') }), input.days, (v) => set({ days: v }), 'numeric')
      )}
      {adds && (
        <fieldset className="advanced-set" data-testid="autolend-renewal">
          <legend>{text('autoLend.renewTitle')}</legend>
          {field('renewCeiling', format('autoLend.renewCeilingLabel', { symbol }), text('autoLend.renewCeilingHint'), input.renewCeiling ?? '', (v) => set({ renewCeiling: v }))}
          {renews && (
            <>
              <div className="field field-check">
                <label>
                  <input type="checkbox" checked={input.renewInterest === true} onChange={(e) => set({ renewInterest: e.target.checked })} data-testid="autolend-renewInterest" />
                  <span>{text('autoLend.renewInterestLabel')}</span>
                </label>
              </div>
              <FormField label={text('autoLend.renewUntilLabel')} hint={text('autoLend.renewUntilHint')} error={errorText('renewUntil', errors.renewUntil)}>
                {({ id, describedBy, invalid }) => (
                  <input
                    id={id}
                    type="date"
                    min={today}
                    aria-describedby={describedBy}
                    aria-invalid={invalid}
                    value={input.renewUntil ?? ''}
                    onChange={(e) => set({ renewUntil: e.target.value })}
                    onBlur={() => leave('renewUntil')}
                    data-testid="autolend-renewUntil"
                  />
                )}
              </FormField>
            </>
          )}
        </fieldset>
      )}
      {isChange ? (
        <div className="field field-check">
          <label>
            <input type="checkbox" checked={input.proRata} onChange={(e) => set({ proRata: e.target.checked })} data-testid="autolend-prorata" />
            <span>{text('autoLend.proRataLabel')}</span>
          </label>
          <p className="tier-a field-hint">{text('autoLend.proRataHint')}</p>
        </div>
      ) : (
        <PresetChoices
          preset={preset}
          facts={facts}
          failed={factsRead.state === 'failed'}
          solverOnly={prefillSolverOnly}
          onPreset={(next) => {
            setPreset(next);
            if (next.proRata !== input.proRata) set({ proRata: next.proRata });
          }}
        />
      )}
      {isAdvanced && (
        <fieldset className="advanced-set" data-testid="autolend-advanced">
          <legend>{text('autoLend.advancedTitle')}</legend>
          {field('exposure', format('autoLend.exposureLabel', { symbol }), text(replaces ? 'autoLend.exposureHintChange' : 'autoLend.exposureHint'), input.exposure, (v) =>
            set({ exposure: v }),
          )}
          {field('minFill', format('autoLend.minFillLabel', { symbol }), text(replaces ? 'autoLend.minFillHintChange' : 'autoLend.minFillHint'), input.minFill, (v) =>
            set({ minFill: v }),
          )}
        </fieldset>
      )}
      {reads.error !== null && reads.data === null && <p className="tier-a">{format('flow.unreadable', { reason: reads.error })}</p>}
      <p className="actions">
        <button type="submit" className="btn btn-primary" disabled={parsed === null || unavailable} data-testid="autolend-review">
          {text('autoLend.review')}
        </button>
        <button type="button" className="btn" onClick={onCancel}>
          {text('autoLend.cancel')}
        </button>
      </p>
      {!isChange && onOneTime && (
        <p>
          <button type="button" className="btn btn-link" onClick={onOneTime} data-testid="autolend-one-time">
            {text('autoLend.oneTimeLink')}
          </button>
        </p>
      )}
    </form>
  );
}
