import type { RefObject } from 'react';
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

export function PanelHead({ headingId, heading, closeRef, onClose }: { headingId: string; heading: string; closeRef: RefObject<HTMLButtonElement | null>; onClose: () => void }) {
  const { text } = useCopy();
  return (
    <div className="help-head">
      <h2 id={headingId}>{heading}</h2>
      <button ref={closeRef} type="button" className="btn help-close" onClick={onClose} aria-label={text('help.close')}>
        ×
      </button>
    </div>
  );
}

