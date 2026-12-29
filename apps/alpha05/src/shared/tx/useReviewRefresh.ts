import { useEffect, useRef } from 'react';
import { useBlockNumber } from 'wagmi';
import { useVisible } from '../reads/useVisible';
import { markMoved, takeMoved, useTxStore } from './txStore';
import type { TrackedTx } from './useTrackedTx';

/**
 * RB-RAILS: a review that gates an imminent money decision is read again
 * each block while it is on screen and nothing has been signed. A blocker
 * that clears lifts without reopening the panel; a change to the figures
 * replaces the review and takes back what the reader had said to the old
 * ones: the consent, where the step needs one (`clearConsent`), and otherwise
 * the next press of Confirm, which then only says the change was seen (`tx`).
 *
 * One rule for every flow (taking an offer, posting a request), so that a
 * late answer can never land on the wrong review. A refresh's answer is
 * written only when
 *  - the panel that asked is still mounted,
 *  - the review is still on screen (signing has not started), and
 *  - the stored review is still about the same subject as the one the
 *    refresh started from (the reader has not opened another offer or a
 *    changed request meanwhile).
 * Otherwise it is dropped.
 */
interface Refresh<R extends { readAt: number; identity?: string }> {
  chainId: number;
  /** The review is on screen and nothing has been signed. */
  active: boolean;
  review: R | null;
  /** Read the review again for the subject `before` stands for. */
  read: (before: R) => Promise<R>;
  /** Whether two reviews are about the same offer or request. */
  sameSubject: (a: R, b: R) => boolean;
  /** Whether anything the receipt stands on changed between the two reads:
   *  what did, in the words the flow's own re-check uses, or null. */
  changed: (before: R, next: R) => string | boolean | null;
  setReview: (next: (current: R | null) => R | null) => void;
}

/** Whether `b` is the same review read again: one subject, read for one
 *  wallet on one network. */
export function sameReview<R extends { identity?: string }>(o: { sameSubject: (a: R, b: R) => boolean }, a: R, b: R): boolean {
  return a.identity === b.identity && o.sameSubject(a, b);
}

/** Takes back a consent: the state setter that holds it, called with null. */
type ClearConsent = (none: null) => void;

/** One of the two is required: a changed review always takes something back.
 *  A step that can go on without a consent names its tracker, also when it
 *  asks for one in some cases only. */
export type ReviewRefresh<R extends { readAt: number; identity?: string }> = Refresh<R> &
  (
    | {
        /** The flow's tracker: its review says what changed, and the next
         *  press of Confirm acknowledges it instead of going on. */
        tx: Pick<TrackedTx, 'key'>;
        changed: (before: R, next: R) => string | null;
        clearConsent?: ClearConsent;
      }
    | {
        tx?: undefined;
        /** The consent without which Confirm stays shut: given against the
         *  old figures, it is cleared when a changed review replaces them. */
        clearConsent: ClearConsent;
      }
  );

/** Whether the component is still mounted, for answers that arrive late. */
export function useMounted(): { readonly current: boolean } {
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return mounted;
}

export function useReviewRefresh<R extends { readAt: number; identity?: string }>(o: ReviewRefresh<R>): void {
  const visible = useVisible();
  const store = useTxStore();
  const head = useBlockNumber({ chainId: o.chainId, watch: o.active && visible, query: { enabled: o.active } });
  const mounted = useMounted();
  const activeNow = useRef(o.active);
  useEffect(() => {
    activeNow.current = o.active;
  }, [o.active]);

  // Another review, or none: what changed in the last one no longer matters.
  const none = o.review === null;
  const trackerKey = o.tx?.key;
  useEffect(() => {
    if (none && trackerKey !== undefined) takeMoved(store, trackerKey);
  }, [none, trackerKey, store]);

  // The review the reader last saw or acknowledged. A later read is compared
  // with it, so a figure that moves and comes back asks nothing.
  const seen = useRef<R | null>(null);
  const refreshing = useRef(false);
  useEffect(() => {
    if (!o.active || head.data === undefined || refreshing.current || o.review === null) return;
    const before = o.review;
    refreshing.current = true;
    o.read(before)
      .then(
        (next) => {
          if (!mounted.current || !activeNow.current) return;
          const waiting = o.tx !== undefined && store.get(o.tx.key).moved !== null;
          if (!waiting || seen.current === null || !sameReview(o, seen.current, before)) seen.current = before;
          const what = o.changed(seen.current, next);
          const changed = what !== null && what !== false;
          let replaced = false;
          o.setReview((current) => {
            if (current === null || !sameReview(o, current, before)) return current;
            replaced = true;
            // An unchanged read keeps the time the reader last saw new figures.
            return changed ? next : { ...next, readAt: before.readAt };
          });
          if (!replaced) return;
          if (!changed) {
            if (waiting && o.tx) takeMoved(store, o.tx.key);
            return;
          }
          if (o.tx && typeof what === 'string') markMoved(store, o.tx.key, what);
          o.clearConsent?.(null);
        },
        // A failed refresh leaves the last review standing; Confirm re-reads.
        () => undefined,
      )
      .finally(() => {
        refreshing.current = false;
      });
    // The block number is the signal; the review read is taken as it stands.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [head.data, o.active]);
}
