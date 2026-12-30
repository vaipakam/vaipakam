import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useMode } from '../../app/ModeContext';
import type { SupportedChain } from '../../chain/chains';
import type { OwnStateClient } from '../../chain/ownRail';
import { fillPosture, localToday, type AutoLendField } from '../autolend/autoLend';
import { autoLendErrorText } from '../autolend/errorText';
import { instantOff } from '../autolend/preset';
import { useCopy } from '../copy/useCopy';
import { AssetChoice } from '../offers/PairPicker';
import { parseAmount, parseDays } from '../post/postModel';
import { CURVE_STALE_MS, readRateCurve } from '../rates/curve';
import { assetName, tokenAmount, type TokenMetaMap } from '../reads/tokens';
import { useOwnRead } from '../reads/useOwnRead';
import { worldKey } from '../reads/identityKey';
import { useWorldRail } from '../reads/world/WorldRailContext';
import { useStoredValue } from '../tx/txStore';
import { reviewIdentity } from '../ui/ActionFlow';
import { FormField } from '../ui/FormField';
import { Notice } from '../ui/Notice';
import { formatBps } from '../ui/format';
import { useNow } from '../ui/useNow';
import { useWizard } from '../wizard/useWizard';
import { WizardButtons, WizardProgress, WizardStep, type WizardStepDef } from '../wizard/WizardParts';
import { firstOpenProblem } from '../wizard/wizardModel';
import { curveTerm, relendOpensOn, rowDrafts, rowState, type RowState } from './formModel';
import { balanceChange, EMPTY_SETUP, nextRowId, setupRenewal, type RowTyped, type SetupInput } from './plan';
import { readSetupStart, useRowStarts } from './rowStart';
import type { SetupDraft } from './setupReview';

type Hex = `0x${string}`;

const STEPS: readonly WizardStepDef[] = [
  { id: 'balance', name: 'setupLend.stepBalance' },
  { id: 'collateral', name: 'setupLend.stepCollateral' },
  { id: 'choices', name: 'setupLend.stepChoices' },
];

interface SetupFormProps {
  flowKey: string;
  own: OwnStateClient;
  chain: SupportedChain;
  meta: TokenMetaMap | null;
  /** The reader may not go on yet (the Terms state is unread, or shown). */
  disabled: boolean;
  onReview: (d: SetupDraft) => void;
}

/**
 * #4102 — "Set up lending": the balance once, a row of limits per
 * collateral, then the choices, as steps. Every figure is the lender's own;
 * a row whose pair already carries an Auto-lend shows the figures recorded
 * for it, and changes it. What the platform says of each token is stated
 * beside it as a fact.
 */
export function SetupForm({ flowKey, own, chain, meta, disabled, onReview }: SetupFormProps) {
  const copy = useCopy();
  const { text, format } = copy;
  const { isAdvanced } = useMode();
  const world = useWorldRail();
  const indexer = world.indexerFor(chain.chainId);
  const [stored, setStored] = useStoredValue<SetupInput>(`${flowKey}:input`);
  const input = stored ?? EMPTY_SETUP;
  const set = (p: Partial<SetupInput>) => setStored((prev) => ({ ...(prev ?? EMPTY_SETUP), ...p }));
  const patchRow = (id: number, p: { collateral?: Hex | null; typed?: RowTyped }) =>
    setStored((prev) => {
      const now = prev ?? EMPTY_SETUP;
      // Another collateral is another pair: figures typed for the last one
      // do not follow it.
      return { ...now, rows: now.rows.map((r) => (r.id !== id ? r : p.collateral !== undefined ? { id, collateral: p.collateral, typed: {} } : { ...r, typed: { ...r.typed, ...p.typed } })) };
    });
  const wizard = useWizard({ flowKey, identity: reviewIdentity(own), count: STEPS.length, fresh: stored === null, onCleared: () => setStored(null) });
  const [asked, setAsked] = useState<ReadonlySet<number>>(new Set());
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const leave = (k: string) => setLeft((s) => new Set([...s, k]));

  const { lending } = input;
  const start = useOwnRead(['setupLending', 'start', lending?.toLowerCase() ?? 'none'], (c) => readSetupStart(c, chain.chainId, chain.diamondAddress, own.account, lending!, indexer), { enabled: lending !== null });
  const facts = lending === null ? null : start.data;
  const reads = useRowStarts(own, chain.diamondAddress, lending, input.rows.map((r) => r.collateral));
  const curve = useQuery({
    queryKey: worldKey(chain.chainId, 'rateCurve', lending?.toLowerCase() ?? null),
    queryFn: () => readRateCurve(indexer, chain.chainId, lending!),
    enabled: indexer.origin !== null && lending !== null,
    staleTime: CURVE_STALE_MS,
    retry: 1,
  });

  const decimals = lending === null ? null : (meta?.[lending.toLowerCase()]?.decimals ?? null);
  const symbol = lending === null ? '' : assetName(lending, meta);
  const maxDays = facts?.maxDays ?? null;
  const today = localToday(new Date(useNow()));
  const amt = (v: bigint) => tokenAmount(v, lending!, meta, format);
  const isToken = facts === null ? null : facts.standard === 'erc20';
  const posture = facts === null ? null : fillPosture(facts.facts.gates);
  const closed = posture === 'halted' || posture === 'off';

  // The balance step.
  const now = facts?.facts.unlent ?? 0n;
  const money = decimals === null || facts === null ? null : balanceChange(input, decimals, now);
  const change = money?.ok ? money.change : null;
  const renewal = change === null || decimals === null ? null : setupRenewal(input, change.added, decimals, today);
  const renewErrors = renewal !== null && !renewal.ok ? renewal.errors : {};
  const renews = !/^\s*0*\.?0*\s*$/.test(input.renewCeiling ?? '');
  const balanceOk = lending !== null && isToken === true && !closed && change !== null && renewal?.ok === true;

  // The rows.
  const rows = input.rows.map((r, i) => rowState(input, r, reads[i]!, { decimals, maxDays, today, lending: facts?.token ?? null }));
  const rowsOk = rows.every((r) => r.parsed?.ok === true);

  // The choices.
  const relendState = rows[0]?.start?.relend ?? null;
  const relendReady = rows.length > 0 && rows.every((r) => r.start?.relend.kind === 'ready');
  const relend = relendReady && (input.relend ?? relendOpensOn(rows.map((r) => r.start), facts?.roll ?? 'unknown'));

  const errorText = (step: number, key: string, field: AutoLendField, e: Parameters<typeof autoLendErrorText>[1] | undefined) =>
    e === undefined || !(asked.has(step) || left.has(key)) ? null : autoLendErrorText(field, e, copy, { symbol, decimals, maxDays });

  const stepOk = [balanceOk, rowsOk, true];
  const review = () => {
    setAsked(new Set([0, 1, 2]));
    const open = firstOpenProblem(stepOk);
    if (open !== null) {
      if (!wizard.onePage) wizard.goTo(open);
      return;
    }
    if (lending === null || decimals === null || change === null || !renewal?.ok) return;
    const drafts = rowDrafts(lending, rows, relend);
    if (drafts === null) return;
    const typed = parseAmount(input.money, decimals);
    wizard.markReviewed();
    onReview({ lending, basis: input.basis, money: typed.ok ? typed.value : null, renewal: change.added > 0n ? renewal.terms : null, rows: drafts });
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (wizard.last) return review();
    setAsked((s) => new Set([...s, wizard.step]));
    if (stepOk[wizard.step]) wizard.next();
  };

  const typedField = (o: { k: string; label: string; hint: string; error: string | null; value: string; onChange: (v: string) => void; type?: 'date'; mode?: 'numeric' }) => (
    <FormField label={o.label} hint={o.hint} error={o.error}>
      {({ id, describedBy, invalid }) => (
        <input
          id={id}
          {...(o.type === 'date' ? { type: 'date', min: today } : { inputMode: o.mode ?? 'decimal', autoComplete: 'off' })}
          aria-describedby={describedBy}
          aria-invalid={invalid}
          value={o.value}
          onChange={(e) => o.onChange(e.target.value)}
          onBlur={() => leave(o.k)}
          data-testid={`setup-${o.k}`}
        />
      )}
    </FormField>
  );
  const check = (o: { k: string; label: string; hint: string; on: boolean; off?: boolean; onChange: (v: boolean) => void }) => (
    <div className="field field-check">
      <label>
        <input type="checkbox" checked={o.on} disabled={o.off} onChange={(e) => o.onChange(e.target.checked)} data-testid={`setup-${o.k}`} />
        <span>{o.label}</span>
      </label>
      <p className="tier-a field-hint">{o.hint}</p>
    </div>
  );
  const alert = (what: string) => (
    <p className="tier-a field-error" role="alert">
      {what}
    </p>
  );

  /** What the platform says of a collateral token now, as facts. */
  const tokenLines = (r: RowState) => {
    const t = r.start?.token;
    if (!t) return null;
    const lines: string[] = [];
    if (!t.price.read) lines.push(text('setupLend.priceUnread'));
    lines.push(t.tiers.read ? format('setupLend.tier', { tier: String(t.tiers.value.used) }) : text('setupLend.tierUnread'));
    if (!t.limit.read) lines.push(text('setupLend.limitUnread'));
    else if (t.limit.value.capBps > 0) lines.push(format('setupLend.limit', { cap: formatBps(BigInt(t.limit.value.capBps)) }));
    return lines;
  };

  const problemText = (r: RowState, index: number): string | null => {
    const coll = r.row.collateral === null ? '' : assetName(r.row.collateral, meta);
    switch (r.problem) {
      case null:
      case 'reading':
      case 'failed':
        return null;
      case 'none':
        return asked.has(1) ? text('setupLend.pickCollateral') : null;
      case 'same-as-lending':
        return text('setupLend.sameAsLending');
      case 'twice':
        return format('setupLend.twice', { coll });
      case 'not-token':
        return format('setupLend.notToken', { asset: coll });
      case 'several': {
        const slot = rows[index]!.start!.slot;
        return format('setupLend.several', { coll, n: String(slot.kind === 'several' ? slot.count : 0) });
      }
      case 'asset-paused':
        return text('setupLend.assetPaused');
      case 'no-price': {
        const price = r.start!.token.price;
        return text(price.read && price.value === 'none' ? 'setupLend.priceNone' : 'setupLend.priceDisputed');
      }
      case 'no-new-loans':
        return format('setupLend.noNewLoans', { coll });
    }
  };

  /** The rate others lent at, for the term typed: a fact beside the field. */
  const rateNote = (daysTyped: string): string => {
    if (indexer.origin === null || curve.isError) return text('setupLend.curveUnread');
    if (!curve.data) return text('setupLend.curveReading');
    const days = parseDays(daysTyped, maxDays ?? 0);
    if (!days.ok) return text('setupLend.curveNeedsTerm');
    const t = curveTerm(curve.data.ownLoans.terms, days.value);
    if (t === null || t.state !== 'shown' || t.medianBps === null || t.p25Bps === null || t.p75Bps === null) return text(t?.state === 'withheld' ? 'setupLend.curveThin' : 'setupLend.curveNone');
    const pct = (v: number) => formatBps(BigInt(v));
    return format('setupLend.curve', { days: String(t.days), median: pct(t.medianBps), low: pct(t.p25Bps), high: pct(t.p75Bps) });
  };

  const rowFields = (r: RowState) => {
    const { id } = r.row;
    const { view } = r;
    const put = (typed: RowTyped) => patchRow(id, { typed });
    const errors = r.parsed && !r.parsed.ok ? r.parsed.errors : {};
    const err = (f: AutoLendField) => errorText(1, `${id}-${f}`, f, errors[f]);
    const cap = r.start?.token.limit;
    const replaces = r.start !== null && r.start.record !== null;
    return (
      <>
        {r.start?.slot.kind === 'one' && (r.start.slot.change || replaces) && (
          <p className="tier-b" data-testid={`setup-${id}-opens`}>
            {text(r.start.slot.change ? 'setupLend.opensOnRunning' : 'setupLend.opensOnStopped')}
          </p>
        )}
        {typedField({ k: `${id}-exposure`, label: format('autoLend.exposureLabel', { symbol }), hint: text('setupLend.exposureHint'), error: err('exposure'), value: view.exposure, onChange: (v) => put({ exposure: v }) })}
        {typedField({ k: `${id}-days`, label: text('autoLend.daysLabel'), hint: format('autoLend.daysHint', { max: String(maxDays ?? '…') }), error: err('days'), value: view.days, onChange: (v) => put({ days: v }), mode: 'numeric' })}
        {typedField({ k: `${id}-rate`, label: text('autoLend.rateLabel'), hint: text(r.start?.record?.linkKind ? 'autoLend.keepHint' : 'autoLend.rateHint'), error: err('rate'), value: view.rate, onChange: (v) => put({ rate: v }) })}
        <p className="tier-b" data-testid={`setup-${id}-curve`}>
          {rateNote(view.days)}
        </p>
        {typedField({
          k: `${id}-ltv`,
          label: text('autoLend.ltvLabel'),
          hint: cap?.read && cap.value.capBps > 0 ? format('setupLend.ltvHint', { cap: formatBps(BigInt(cap.value.capBps)) }) : text('autoLend.ltvHint'),
          error: err('ltv'),
          value: view.ltv,
          onChange: (v) => put({ ltv: v }),
        })}
        {(isAdvanced || view.setPeriod) && check({ k: `${id}-setPeriod`, label: text('autoLend.setPeriodLabel'), hint: text(view.setPeriod ? 'autoLend.setPeriodHint' : 'autoLend.noEndHint'), on: view.setPeriod, onChange: (v) => put({ setPeriod: v }) })}
        {view.setPeriod && typedField({ k: `${id}-lendUntil`, label: text('autoLend.untilLabel'), hint: text('autoLend.untilHint'), error: err('lendUntil'), value: view.lendUntil, onChange: (v) => put({ lendUntil: v }), type: 'date' })}
        {(isAdvanced || replaces || errors.minFill !== undefined) &&
          typedField({ k: `${id}-minFill`, label: format('autoLend.minFillLabel', { symbol }), hint: text(replaces ? 'autoLend.minFillHintChange' : 'setupLend.minFillHint'), error: err('minFill'), value: view.minFill, onChange: (v) => put({ minFill: v }) })}
      </>
    );
  };

  const relendHint = !relendReady
    ? text(rows.some((r) => r.start === null) ? 'autoLend.instantReading' : relendState?.kind === 'vpfi' ? 'autoLend.relendHintVpfi' : 'autoLend.relendHintUnknown')
    : text(relend ? 'autoLend.relendHint' : 'autoLend.relendHintOff');
  const runner = relend && facts !== null && facts.roll !== 'running' ? text(facts.roll === 'unknown' ? 'autoLend.relendRunUnknown' : 'autoLend.relendRunNot') : null;

  const rowChoices = (r: RowState) => {
    const { id } = r.row;
    const { view } = r;
    const put = (typed: RowTyped) => patchRow(id, { typed });
    if (r.start === null) return <p className="tier-b">{text('autoLend.instantReading')}</p>;
    const off = instantOff(view.proRata, r.start.instant, r.start.record?.requiresKeeperAuth === true);
    const why =
      off === null
        ? null
        : text(
            off === 'market-off'
              ? 'autoLend.instantMarketOff'
              : off === 'pair-not-eligible'
                ? 'autoLend.instantPairOff'
                : off === 'needs-pro-rata'
                  ? 'autoLend.instantNeedsProRata'
                  : off === 'solver-only'
                    ? 'autoLend.instantSolverOnly'
                    : 'autoLend.instantUnknown',
          );
    return (
      <>
        {r.start.consentsUnread && <p className="tier-a">{text('autoLend.blockInstantUnread')}</p>}
        {check({ k: `${id}-proRata`, label: text('autoLend.proRataLabel'), hint: `${text('autoLend.proRataHint')} ${text('autoLend.proRataNeeded')}`, on: view.proRata, onChange: (v) => put({ proRata: v }) })}
        {check({ k: `${id}-fills`, label: text('autoLend.fillsLabel'), hint: why ?? text('autoLend.fillsHint'), on: off === null && view.fills, off: off !== null, onChange: (v) => put({ fills: v }) })}
        {check({ k: `${id}-takeover`, label: text('autoLend.takeoverLabel'), hint: why ?? text('autoLend.takeoverHint'), on: off === null && view.takeover, off: off !== null, onChange: (v) => put({ takeover: v }) })}
        {check({ k: `${id}-calm`, label: text('autoLend.calmTitle'), hint: text(view.calm ? 'setupLend.calmHint' : 'autoLend.calmOffMeans'), on: view.calm, onChange: (v) => put({ calm: v }) })}
      </>
    );
  };

  return (
    <form className="request-form setup-lending-form" onSubmit={submit} noValidate data-testid="setup-form">
      {wizard.cleared && (
        <Notice tone="warn" tier="A">
          <span data-testid="wizard-cleared">{text('wizard.cleared')}</span>
        </Notice>
      )}
      <WizardProgress wizard={wizard} steps={STEPS} />
      <WizardStep wizard={wizard} index={0} steps={STEPS} summaryKey="setupLend.balanceSummary" whyKey="setupLend.why">
        <AssetChoice label={text('lend.pickLending')} role="lender" leg="lending" value={lending} chain={chain} meta={meta} onChange={(a) => set({ lending: a, money: '', renewCeiling: '', renewUntil: '' })} testId="setup-lending" />
        {lending === null && asked.has(0) && alert(text('setupLend.pickLending'))}
        {lending !== null && facts === null && start.state !== 'failed' && <p className="tier-b">{text('setupLend.reading')}</p>}
        {lending !== null && start.state === 'failed' && (
          <Notice tone="warn" tier="A">
            {format('flow.unreadable', { reason: start.error ?? '' })}{' '}
            <button type="button" className="btn" onClick={start.refetch}>
              {text('consent.retry')}
            </button>
          </Notice>
        )}
        {isToken === false && alert(format('setupLend.notToken', { asset: symbol }))}
        {closed && (
          <Notice tone="danger" tier="A">
            {format('autoLend.blockOff', { why: text(posture === 'halted' ? 'autoLend.whyHalted' : 'autoLend.whyOff') })}
          </Notice>
        )}
        {facts !== null && isToken === true && (
          <>
            {decimals === null && alert(format('setupLend.decimalsUnread', { asset: symbol }))}
            <p className="tier-a" data-testid="setup-balance-now">
              {format('setupLend.balanceNow', { amount: amt(now) })}
            </p>
            <fieldset className="choice-group" data-testid="setup-basis">
              <legend>{text('setupLend.basisLegend')}</legend>
              {(['add', 'reach'] as const).map((b) => (
                <label key={b} className="choice">
                  <input type="radio" name="setup-basis" value={b} checked={input.basis === b} onChange={() => set({ basis: b })} />
                  <span>{text(b === 'add' ? 'setupLend.basisAdd' : 'setupLend.basisReach')}</span>
                </label>
              ))}
            </fieldset>
            {typedField({
              k: 'money',
              label: format(input.basis === 'add' ? 'setupLend.addLabel' : 'setupLend.reachLabel', { symbol }),
              hint: format(now > 0n ? 'setupLend.moneyHintOptional' : 'setupLend.moneyHint', { have: amt(facts.facts.balance) }),
              error: money !== null && !money.ok ? errorText(0, 'money', 'amount', money.error) : null,
              value: input.money,
              onChange: (v) => set({ money: v }),
            })}
            {change !== null && (
              <p className="tier-a" data-testid="setup-change">
                {change.added === 0n ? format('setupLend.changeNone', { after: amt(change.after) }) : format('setupLend.change', { added: amt(change.added), after: amt(change.after) })}
              </p>
            )}
            {change !== null && change.added > 0n && (
              <fieldset className="advanced-set" data-testid="setup-renewal">
                <legend>{text('autoLend.renewTitle')}</legend>
                {typedField({ k: 'renewCeiling', label: format('autoLend.renewCeilingLabel', { symbol }), hint: text('autoLend.renewCeilingHint'), error: errorText(0, 'renewCeiling', 'renewCeiling', renewErrors.renewCeiling), value: input.renewCeiling ?? '', onChange: (v) => set({ renewCeiling: v }) })}
                {renews && (
                  <>
                    <div className="field field-check">
                      <label>
                        <input type="checkbox" checked={input.renewInterest === true} onChange={(e) => set({ renewInterest: e.target.checked })} data-testid="setup-renewInterest" />
                        <span>{text('autoLend.renewInterestLabel')}</span>
                      </label>
                    </div>
                    {typedField({ k: 'renewUntil', label: text('autoLend.renewUntilLabel'), hint: text('autoLend.renewUntilHint'), error: errorText(0, 'renewUntil', 'renewUntil', renewErrors.renewUntil), value: input.renewUntil ?? '', onChange: (v) => set({ renewUntil: v }), type: 'date' })}
                  </>
                )}
              </fieldset>
            )}
          </>
        )}
      </WizardStep>
      <WizardStep wizard={wizard} index={1} steps={STEPS} summaryKey="setupLend.collateralSummary" whyKey="setupLend.why">
        {lending === null || decimals === null ? (
          <p className="tier-b">{text('setupLend.pickLending')}</p>
        ) : (
          <>
            {rows.map((r, i) => {
              const read = reads[i]!;
              const problem = problemText(r, i);
              const coll = r.row.collateral;
              return (
                <fieldset key={r.row.id} className="advanced-set setup-row" data-testid={`setup-row-${r.row.id}`}>
                  <legend>{coll === null ? format('setupLend.rowLegend', { n: String(i + 1) }) : format('autoLend.cardTitle', { lend: symbol, coll: assetName(coll, meta) })}</legend>
                  <AssetChoice label={text('lend.pickCollateral')} role="lender" leg="collateral" value={coll} chain={chain} meta={meta} onChange={(a) => patchRow(r.row.id, { collateral: a })} testId={`setup-collateral-${r.row.id}`} />
                  {problem !== null && alert(problem)}
                  {coll !== null && r.problem === 'reading' && <p className="tier-b">{text('setupLend.reading')}</p>}
                  {read.state === 'failed' && r.problem === 'failed' && (
                    <Notice tone="warn" tier="A">
                      {format('flow.unreadable', { reason: read.error })}{' '}
                      <button type="button" className="btn" onClick={read.retry}>
                        {text('consent.retry')}
                      </button>
                    </Notice>
                  )}
                  {tokenLines(r)?.map((l) => (
                    <p key={l} className="tier-b">
                      {l}
                    </p>
                  ))}
                  {r.problem === null && rowFields(r)}
                  {rows.length > 1 && (
                    <button type="button" className="btn btn-link" onClick={() => set({ rows: input.rows.filter((x) => x.id !== r.row.id) })} data-testid={`setup-remove-${r.row.id}`}>
                      {text('setupLend.removeRow')}
                    </button>
                  )}
                </fieldset>
              );
            })}
            <button type="button" className="btn" onClick={() => set({ rows: [...input.rows, { id: nextRowId(input.rows), collateral: null, typed: {} }] })} data-testid="setup-add-row">
              {text('setupLend.addRow')}
            </button>
            <p className="tier-b">{text('setupLend.slotsLikeNotYet')}</p>
          </>
        )}
      </WizardStep>
      <WizardStep wizard={wizard} index={2} steps={STEPS} summaryKey="setupLend.choicesSummary" whyKey="setupLend.why">
        <p className="tier-b">{text('autoLend.presetTitle')}</p>
        {check({ k: 'relend', label: text('autoLend.relendLabel'), hint: relendHint, on: relend, off: !relendReady, onChange: (v) => set({ relend: v }) })}
        {runner !== null && <p className="tier-a">{runner}</p>}
        {rows.map((r) =>
          r.row.collateral === null ? null : (
            <fieldset key={r.row.id} className="advanced-set" data-testid={`setup-choices-${r.row.id}`}>
              <legend>{format('autoLend.cardTitle', { lend: symbol, coll: assetName(r.row.collateral, meta) })}</legend>
              {rowChoices(r)}
            </fieldset>
          ),
        )}
      </WizardStep>
      <WizardButtons wizard={wizard} reviewLabel={text('autoLend.review')} reviewDisabled={disabled} onBackToReview={review} cancelLabel={text('setupLend.clear')} onCancel={() => setStored(null)} />
    </form>
  );
}
