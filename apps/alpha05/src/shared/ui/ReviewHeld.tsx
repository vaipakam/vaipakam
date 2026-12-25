import { createContext, useContext, type ComponentPropsWithoutRef } from 'react';

/**
 * Whether the review is being checked for a press of Confirm: from the press
 * until the wallet is asked, or until the check ends without asking it. The
 * transaction is built from the choices as they stood at the press, so every
 * choice the review offers (where a payment comes from, how long approvals
 * may take, a fee) is held for that time. `ActionFlow` sets it for its gate.
 *
 * A consent is not a choice of this kind: withdrawing one while the check
 * runs stops the wallet from opening (`ActionFlow`), so it stays free.
 */
export const ReviewHeld = createContext(false);

export const useReviewHeld = (): boolean => useContext(ReviewHeld);

/** A group of a review's choices, held while Confirm is checking. */
export function HeldFieldset(props: Omit<ComponentPropsWithoutRef<'fieldset'>, 'disabled'>) {
  return <fieldset {...props} disabled={useReviewHeld()} />;
}
