import { useCopy } from '../copy/useCopy';
import { instantOff, RENEWAL_BUILT, type InstantOff, type LendPreset, type PresetFacts } from './preset';

interface PresetChoicesProps {
  preset: LendPreset;
  /** null while read. */
  facts: PresetFacts | null;
  failed: boolean;
  /** #4100 — the stopped record a start again restores keeps fills to the
   *  services the lender allowed, which the instant market refuses. */
  solverOnly?: boolean;
  onPreset: (next: LendPreset) => void;
}

/**
 * #3761 — the Lend form's pre-selected choices (`DefaultPathsDesign.md` §3):
 * re-lending repayments (the slot's own setting), interest by time and
 * the instant market's three consents, each its own switch. A switch the
 * contracts would refuse is off and greyed with the reason; nothing here is
 * set until the lender reviews and signs the one batch. Below them, the ways
 * to lend that stay off unless chosen on purpose.
 */
export function PresetChoices({ preset, facts, failed, solverOnly = false, onPreset }: PresetChoicesProps) {
  const copy = useCopy();
  const { text } = copy;
  const set = (patch: Partial<LendPreset>) => onPreset({ ...preset, ...patch });
  const relend = facts?.relend ?? null;
  const off: InstantOff | 'reading' | null = facts === null ? (failed ? 'unknown' : 'reading') : instantOff(preset.proRata, facts.instant, solverOnly);
  const offText = (o: InstantOff | 'reading'): string => {
    switch (o) {
      case 'reading':
        return text('autoLend.instantReading');
      case 'market-off':
        return text('autoLend.instantMarketOff');
      case 'pair-not-eligible':
        return text('autoLend.instantPairOff');
      case 'needs-pro-rata':
        return text('autoLend.instantNeedsProRata');
      case 'solver-only':
        return text('autoLend.instantSolverOnly');
      default:
        return text('autoLend.instantUnknown');
    }
  };

  // The re-lend line: open only where the batch can set it.
  const relendOpen = relend !== null && relend.kind === 'ready';
  const relendChecked = relendOpen && preset.relend;
  let relendHint: string;
  if (relend === null) relendHint = failed ? text('autoLend.relendHintUnknown') : text('autoLend.instantReading');
  else if (relend.kind === 'vpfi') relendHint = text('autoLend.relendHintVpfi');
  else if (relend.kind === 'unknown') relendHint = text('autoLend.relendHintUnknown');
  else if (!preset.relend) relendHint = text('autoLend.relendHintOff');
  else relendHint = text('autoLend.relendHint');
  // #3763 rule 7: a setting that allows the roll is not a runner. Where the
  // platform's keeper is not running the roll step, the line says who must
  // submit it.
  const runnerLine =
    relendChecked && facts !== null && facts.roll !== 'running' ? text(facts.roll === 'unknown' ? 'autoLend.relendRunUnknown' : 'autoLend.relendRunNot') : null;

  const instantSwitch = (key: 'fills' | 'renewal' | 'takeover', label: string, hint: string) => (
    <div className="field field-check">
      <label>
        <input type="checkbox" checked={off === null && preset[key]} disabled={off !== null} onChange={(e) => set({ [key]: e.target.checked })} data-testid={`autolend-${key}`} />
        <span>{label}</span>
      </label>
      <p className="tier-a field-hint" data-testid={`autolend-${key}-hint`}>
        {off === null ? hint : offText(off)}
      </p>
    </div>
  );

  return (
    <>
      <fieldset className="autolend-preset" data-testid="autolend-preset">
        <legend>{text('autoLend.presetTitle')}</legend>
        <div className="field field-check">
          <label>
            <input type="checkbox" checked={relendChecked} disabled={!relendOpen} onChange={(e) => set({ relend: e.target.checked })} data-testid="autolend-relend" />
            <span>{text('autoLend.relendLabel')}</span>
          </label>
          <p className="tier-a field-hint" data-testid="autolend-relend-hint">
            {relendHint}
          </p>
          {runnerLine !== null && (
            <p className="tier-a field-hint" data-testid="autolend-relend-runner">
              {runnerLine}
            </p>
          )}
        </div>
        <div className="field field-check">
          <label>
            <input type="checkbox" checked={preset.proRata} onChange={(e) => set({ proRata: e.target.checked })} data-testid="autolend-prorata" />
            <span>{text('autoLend.proRataLabel')}</span>
          </label>
          <p className="tier-a field-hint">
            {text('autoLend.proRataHint')} {text('autoLend.proRataNeeded')}
          </p>
        </div>
        {instantSwitch('fills', text('autoLend.fillsLabel'), text('autoLend.fillsHint'))}
        {RENEWAL_BUILT ? (
          instantSwitch('renewal', text('autoLend.renewalLabel'), text('autoLend.renewalHint'))
        ) : (
          // Renewal is not built yet: a line, not a switch, and nothing sent.
          <div className="field field-check" data-testid="autolend-renewal-line">
            <p className="tier-b">{text('autoLend.renewalLabel')}</p>
            <p className="tier-a field-hint" data-testid="autolend-renewal-hint">
              {text('autoLend.renewalNotYet')}
            </p>
          </div>
        )}
        {instantSwitch('takeover', text('autoLend.takeoverLabel'), text('autoLend.takeoverHint'))}
      </fieldset>
      <fieldset className="autolend-more" data-testid="autolend-more">
        <legend>{text('autoLend.moreTitle')}</legend>
        <p className="tier-b">{text('autoLend.moreLead')}</p>
        {(['moreAuction', 'moreAdvance', 'moreBuy'] as const).map((k) => (
          <div className="field field-check" key={k}>
            <label>
              <input type="checkbox" checked={false} disabled data-testid={`autolend-${k}`} />
              <span>{text(`autoLend.${k}`)}</span>
            </label>
            <p className="tier-b field-hint">{text('autoLend.moreNotYet')}</p>
          </div>
        ))}
      </fieldset>
    </>
  );
}
