import { useEffect, type RefObject } from 'react';
import type { AppMode } from '../../app/ModeContext';
import { useCopy } from '../copy/useCopy';

/** What every help panel body receives from the panel shell. */
export interface BodyProps<R> {
  request: R;
  headingId: string;
  closeRef: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  mode: AppMode;
}

/**
 * The panel's heading and close control. On mount it takes focus unless
 * focus is already inside the dialog: the guide body loads as its own chunk
 * and replaces the fallback head, and the close control it unmounts would
 * otherwise leave focus on the page behind the modal (Codex #4552 r1).
 */
export function PanelHead({ headingId, heading, closeRef, onClose }: { headingId: string; heading: string; closeRef: RefObject<HTMLButtonElement | null>; onClose: () => void }) {
  const { text } = useCopy();
  useEffect(() => {
    const close = closeRef.current;
    if (!close) return;
    const dialog = close.closest('[role="dialog"]');
    if (!dialog?.contains(document.activeElement)) close.focus();
  }, [closeRef]);
  return (
    <div className="help-head">
      <h2 id={headingId}>{heading}</h2>
      <button ref={closeRef} type="button" className="btn help-close" onClick={onClose} aria-label={text('help.close')}>
        ×
      </button>
    </div>
  );
}

