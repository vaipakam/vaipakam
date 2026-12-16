import { useEffect, useRef, type ReactNode } from 'react';
import { useCopy, type CopyKey } from '../copy/useCopy';
import { WhyLink } from '../help/WhyLink';
import type { Wizard } from './useWizard';

/** One step of a flow: its id (test ids and anchors) and its name. */
export interface WizardStepDef {
  id: string;
  name: CopyKey;
}

const stepAnchor = (id: string) => `wizard-step-${id}`;

/**
 * The flow's progress (#4520, RB-WIZARD): every step by name, the one on
 * screen marked, and each one a button that opens it, keeping every value.
 * In Advanced it also offers "Show on one page", the reader's own choice.
 * When the step changes, focus moves to its heading, so a screen reader
 * announces where the reader now is.
 */
export function WizardProgress({ wizard, steps }: { wizard: Wizard; steps: readonly WizardStepDef[] }) {
  const { text } = useCopy();
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (!wizard.onePage) document.getElementById(`${stepAnchor(steps[wizard.step]!.id)}-title`)?.focus();
    // Only a change of step moves focus.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wizard.step]);
  return (
    <nav className="wizard-nav" aria-label={text('wizard.stepsLabel')}>
      <ol className="wizard-steps">
        {steps.map((s, i) => {
          const state = wizard.onePage ? 'all' : i === wizard.step ? 'current' : i < wizard.step ? 'done' : 'todo';
          return (
            <li key={s.id} data-state={state}>
              <button
                type="button"
                className="wizard-goto"
                aria-current={!wizard.onePage && i === wizard.step ? 'step' : undefined}
                onClick={() => (wizard.onePage ? document.getElementById(stepAnchor(s.id))?.scrollIntoView({ block: 'start' }) : wizard.goTo(i))}
                data-testid={`wizard-goto-${s.id}`}
              >
                <span className="wizard-num" aria-hidden="true">
                  {i + 1}
                </span>
                <span>{text(s.name)}</span>
              </button>
            </li>
          );
        })}
      </ol>
      {wizard.onePageOffered && (
        <label className="choice wizard-one-page">
          <input type="checkbox" checked={wizard.onePage} onChange={(e) => wizard.setOnePage(e.target.checked)} data-testid="wizard-one-page" />
          <span>{text('wizard.onePage')}</span>
        </label>
      )}
    </nav>
  );
}

interface WizardStepProps {
  wizard: Wizard;
  index: number;
  steps: readonly WizardStepDef[];
  /** The step's own info icon (#4520 rule 6): a tier-B summary and its
   *  tier-C explanation. */
  summaryKey: CopyKey;
  whyKey: CopyKey;
  children: ReactNode;
}

/** One step's section: shown alone in the wizard, or as one section of the
 *  one-page view. Its heading names the step and where it sits. */
export function WizardStep({ wizard, index, steps, summaryKey, whyKey, children }: WizardStepProps) {
  const { text, format } = useCopy();
  if (!wizard.shows(index)) return null;
  const def = steps[index]!;
  const anchor = stepAnchor(def.id);
  return (
    <section className="wizard-step" id={anchor} aria-labelledby={`${anchor}-title`} data-testid={anchor}>
      <h3 id={`${anchor}-title`} tabIndex={-1} data-testid="wizard-step-title">
        <span id={`${anchor}-help-label`}>
          {wizard.onePage ? text(def.name) : format('wizard.stepOf', { n: String(index + 1), count: String(steps.length), name: text(def.name) })}
        </span>{' '}
        <WhyLink summaryKey={summaryKey} detailKey={whyKey} contextId={`${anchor}-help-label`} />
      </h3>
      {children}
    </section>
  );
}

interface WizardButtonsProps {
  wizard: Wizard;
  /** The last step's button, which opens the review. */
  reviewLabel: string;
  reviewDisabled: boolean;
  /** Opens the review again from any step, once it has been reached. */
  onBackToReview: () => void;
  cancelLabel: string;
  onCancel: () => void;
}

/**
 * The flow's buttons. The form's submit is Next on every step but the last,
 * and opens the review on the last (or in the one-page view). Back keeps
 * every value; once the review has been reached, any step can return to it.
 */
export function WizardButtons({ wizard, reviewLabel, reviewDisabled, onBackToReview, cancelLabel, onCancel }: WizardButtonsProps) {
  const { text } = useCopy();
  return (
    <div className="thumb-buttons">
      {wizard.last ? (
        <button type="submit" className="btn btn-primary" disabled={reviewDisabled} data-testid="request-review">
          {reviewLabel}
        </button>
      ) : (
        <button type="submit" className="btn btn-primary" data-testid="wizard-next">
          {text('wizard.next')}
        </button>
      )}
      {!wizard.onePage && wizard.step > 0 && (
        <button type="button" className="btn" onClick={wizard.back} data-testid="wizard-back">
          {text('wizard.back')}
        </button>
      )}
      {wizard.reviewed && !wizard.last && (
        <button type="button" className="btn" disabled={reviewDisabled} onClick={onBackToReview} data-testid="wizard-to-review">
          {text('wizard.backToReview')}
        </button>
      )}
      <button type="button" className="btn" onClick={onCancel}>
        {cancelLabel}
      </button>
    </div>
  );
}
