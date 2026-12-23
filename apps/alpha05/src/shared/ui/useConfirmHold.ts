import { useEffect, useRef, useState } from 'react';
import type { Recheck } from './ActionFlow';

/**
 * Holds a step's inputs as they were confirmed, from Confirm until the wallet
 * is asked: the send uses that render's values, so an edit in between would
 * sign something the review no longer shows.
 *
 * The hold belongs to the very review phase Confirm was pressed in. It ends
 *  - when the tracker leaves that phase (out to the wallet, or back to review
 *    after a refusal, is a new phase), and
 *  - when the re-check ends without the wallet being asked: it did not pass,
 *    or what the reader agreed to (`subject`) changed while it ran, so the
 *    tick is off and has to be given again.
 */
export function useConfirmHold(phase: object, subject: string | null): { held: boolean; during: (check: () => Promise<Recheck>) => Promise<Recheck>; release: () => void } {
  const [heldIn, setHeldIn] = useState<object | null>(null);
  /** The subject as of the latest render. */
  const shown = useRef(subject);
  useEffect(() => {
    shown.current = subject;
  }, [subject]);
  const during = async (check: () => Promise<Recheck>): Promise<Recheck> => {
    setHeldIn(phase);
    const found = await check();
    if (found.kind !== 'ok' || shown.current !== subject) setHeldIn((h) => (h === phase ? null : h));
    return found;
  };
  return { held: heldIn !== null && heldIn === phase, during, release: () => setHeldIn(null) };
}
