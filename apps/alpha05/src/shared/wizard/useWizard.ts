import { useCallback, useEffect, useState } from 'react';
import { useMode } from '../../app/ModeContext';
import { useStoredValue } from '../tx/txStore';
import { backStep, goToStep, isLastStep, markReviewed, nextStep, reconcile, startState, type WizardState } from './wizardModel';

/** The reader's own "Show on one page" choice (#4520): Advanced only, off
 *  until they turn it on, and remembered for them on this device. */
export const ONE_PAGE_KEY = 'app.wizardOnePage';

function readOnePage(): boolean {
  try {
    return localStorage.getItem(ONE_PAGE_KEY) === 'on';
  } catch {
    return false;
  }
}

export interface Wizard {
  /** The step on screen, counted from 0. */
  step: number;
  count: number;
  /** Every step is on screen as a section of one page (Advanced, by the
   *  reader's own choice); the state under it is the same. */
  onePage: boolean;
  /** The one-page switch is offered (Advanced only). */
  onePageOffered: boolean;
  setOnePage: (on: boolean) => void;
  /** The step's section is on screen now. */
  shows: (step: number) => boolean;
  last: boolean;
  /** The flow has reached its review once, so any step may return to it. */
  reviewed: boolean;
  next: () => void;
  back: () => void;
  goTo: (step: number) => void;
  /** Recorded when a review opens. */
  markReviewed: () => void;
  /** A record kept for another wallet or network was dropped. */
  cleared: boolean;
}

interface UseWizardArgs {
  /** The flow's own store key; the record lives beside its typed values. */
  flowKey: string;
  /** `chainId:account` on screen. */
  identity: string;
  count: number;
  /** Nothing typed is kept: the flow starts at its first step. */
  fresh: boolean;
  /** Clears the flow's typed values when the wallet or network changed. */
  onCleared: () => void;
}

/**
 * One wizard over one flow (#4520, RB-WIZARD): the steps are the same in
 * Basic and Advanced, Advanced shows more fields inside them, and the
 * one-page view is a layout of the same state. Nothing here holds a value
 * the reader typed; it only says which step is on screen.
 */
export function useWizard({ flowKey, identity, count, fresh, onCleared }: UseWizardArgs): Wizard {
  const { isAdvanced } = useMode();
  const [stored, setStored] = useStoredValue<WizardState>(`${flowKey}:wizard`);
  const [onePagePref, setOnePagePref] = useState<boolean>(readOnePage);
  const { state: kept, cleared: dropped } = reconcile(stored, identity, count);
  // The identity a held flow was last cleared for: the notice stays while
  // that wallet and network are on screen. Set during render, as React
  // recommends for state derived from a change of props.
  const [clearedFor, setClearedFor] = useState<string | null>(null);
  if (dropped && !fresh && clearedFor !== identity) setClearedFor(identity);
  const cleared = clearedFor === identity;
  const state = kept;

  // A flow that becomes empty (opened with nothing typed, or cleared after
  // a post) starts again at its first step. The reset is taken once, when
  // the flow turns empty, so a step chosen from the list before anything is
  // typed stays chosen (Codex #4553 r1).
  useEffect(() => {
    if (fresh) setStored(startState(identity));
    // Keyed on the turn to empty alone; the identity change has its own drop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fresh]);

  useEffect(() => {
    if (!dropped) return;
    setStored(startState(identity));
    // A record from another wallet or network is dropped either way; the
    // reader is told only when it held values, which are cleared with it.
    if (!fresh) onCleared();
    // The drop is keyed on the identity alone; the callbacks are stable in intent.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dropped, identity]);

  // Values typed before any step was taken (or handed over by another flow)
  // are tied to the wallet and network on screen as soon as they exist.
  useEffect(() => {
    if (!fresh && stored === null) setStored(startState(identity));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fresh, stored === null, identity]);

  const write = (next: WizardState) => setStored(next);
  const setOnePage = useCallback((on: boolean) => {
    setOnePagePref(on);
    try {
      localStorage.setItem(ONE_PAGE_KEY, on ? 'on' : 'off');
    } catch {
      /* storage blocked: the choice holds for this visit */
    }
  }, []);

  const onePage = isAdvanced && onePagePref;
  return {
    step: state.step,
    count,
    onePage,
    onePageOffered: isAdvanced,
    setOnePage,
    shows: (i) => onePage || i === state.step,
    last: onePage || isLastStep(state, count),
    reviewed: state.reviewed,
    next: () => write(nextStep(state, count)),
    back: () => write(backStep(state, count)),
    goTo: (i) => write(goToStep(state, i, count)),
    markReviewed: () => write(markReviewed(state)),
    cleared,
  };
}
