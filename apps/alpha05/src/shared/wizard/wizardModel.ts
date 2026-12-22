/**
 * The step wizard's state (#4520, RB-WIZARD). One flow keeps ONE form state
 * (its typed values, stored under the flow's own key) and, beside it, this
 * small record of where the reader is in the steps. Basic and Advanced walk
 * the same steps, so a mode switch never moves the reader; the one-page view
 * shows every step at once over the same state, so a layout switch never
 * loses a value either.
 *
 * The record is tied to the wallet and network it was built under. When
 * either changes, the flow is cleared (RB-REVIEW) and the reader is told.
 */

/** Where the reader is in a flow's steps. */
export interface WizardState {
  /** The step on screen, counted from 0. */
  step: number;
  /** True once the flow has reached its review: from then on any step may
   *  go straight back to the review. */
  reviewed: boolean;
  /** `chainId:account` the flow was started under. */
  identity: string;
}

export function startState(identity: string): WizardState {
  return { step: 0, reviewed: false, identity };
}

/** Keeps a stored record only while it belongs to the wallet and network on
 *  screen, and only at a step that exists. `cleared` says a record from
 *  another wallet or network was dropped, so the flow can say so. */
export function reconcile(stored: WizardState | null, identity: string, count: number): { state: WizardState; cleared: boolean } {
  if (stored === null) return { state: startState(identity), cleared: false };
  if (stored.identity !== identity) return { state: startState(identity), cleared: true };
  return { state: { ...stored, step: clampStep(stored.step, count) }, cleared: false };
}

export function clampStep(step: number, count: number): number {
  if (count < 1) return 0;
  return Math.min(Math.max(0, Math.trunc(step)), count - 1);
}

export function nextStep(s: WizardState, count: number): WizardState {
  return { ...s, step: clampStep(s.step + 1, count) };
}

export function backStep(s: WizardState, count: number): WizardState {
  return { ...s, step: clampStep(s.step - 1, count) };
}

/** Any step may be opened from the progress list: every value stays, and
 *  the review checks the whole flow again before anything is signed. */
export function goToStep(s: WizardState, step: number, count: number): WizardState {
  return { ...s, step: clampStep(step, count) };
}

export function markReviewed(s: WizardState): WizardState {
  return s.reviewed ? s : { ...s, reviewed: true };
}

export function isLastStep(s: WizardState, count: number): boolean {
  return s.step >= count - 1;
}

/** The first step, in order, that still holds a problem; null when none
 *  does. A review asked for with a problem on another step opens that step,
 *  so no error is ever left on a step the reader cannot see. */
export function firstOpenProblem(ok: readonly boolean[]): number | null {
  const i = ok.findIndex((v) => !v);
  return i < 0 ? null : i;
}
