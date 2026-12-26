import { useState } from 'react';
import { useMode } from './ModeContext';
import { useCopy } from '../shared/copy/useCopy';
import { guideUrl } from '../shared/help/guide';

/** Under the app's own prefix, so Settings lists and erases it. */
export const FIRST_VISIT_KEY = 'alpha05.firstVisitRead';

/** Whether to show the note: not once closed, and never where the browser
 *  keeps nothing, since it could then return on every page load. */
export function firstVisitOpen(storage: () => Pick<Storage, 'getItem'>): boolean {
  try {
    return storage().getItem(FIRST_VISIT_KEY) === null;
  } catch {
    return false;
  }
}

/** #4531 — what the app does, said once per browser until it is closed. */
export function FirstVisit() {
  const { text } = useCopy();
  const { mode } = useMode();
  const [open, setOpen] = useState(() => firstVisitOpen(() => localStorage));
  if (!open) return null;
  const close = () => {
    setOpen(false);
    try {
      localStorage.setItem(FIRST_VISIT_KEY, '1');
    } catch {
      /* it stays closed for this visit */
    }
  };
  return (
    <section className="page first-visit" aria-labelledby="first-visit-title" data-testid="first-visit">
      <h2 id="first-visit-title">{text('firstVisit.title')}</h2>
      <ul className="tier-a">
        <li>{text('firstVisit.terms')}</li>
        <li>{text('firstVisit.vault')}</li>
        <li>{text('firstVisit.collateral')}</li>
        <li>{text('firstVisit.sign')}</li>
      </ul>
      <p className="actions">
        <button type="button" className="btn" onClick={close} data-testid="first-visit-close">
          {text('firstVisit.close')}
        </button>
        <a href={guideUrl(mode, undefined)} target="_blank" rel="noreferrer">
          {text('help.guideOpen')}
        </a>
      </p>
    </section>
  );
}
