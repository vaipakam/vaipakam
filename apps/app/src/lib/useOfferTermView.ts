/**
 * #4734 (Codex #4884 r2) — the term a review shows for an offer, resolved
 * once per render from `@vaipakam/lib/dueBy` and re-resolved when the clock
 * crosses the next whole day of a dated request ("Due by"). The review's
 * receipt and the signature both read this one value, so the term compared
 * with the chain's term before the wallet prompt is the term the receipt
 * showed, never one recomputed at submit.
 */
import { useEffect, useMemo, useState } from 'react';
import { nowSeconds, offerTermView, type OfferTermView, type TermFields } from '@vaipakam/lib/dueBy';

export type { OfferTermView };

export function useOfferTermView(
  offer: TermFields | null | undefined,
): OfferTermView | null {
  // stored-term: handed straight to offerTermView below with its date.
  const durationDays = offer?.durationDays;
  const dueBy = offer?.dueBy ?? null;
  // The clock is kept with the offer it was read for. An offer whose term or
  // date changed is resolved at a fresh clock in the same render (React's
  // "adjust state when a prop changes" pattern), so a switched offer never
  // shows a term read at an older time, and no effect has to set state.
  const termKey = `${String(durationDays)}|${String(dueBy)}`;
  const [clock, setClock] = useState(() => ({ termKey, now: nowSeconds() }));
  let now = clock.now;
  if (clock.termKey !== termKey) {
    now = nowSeconds();
    setClock({ termKey, now });
  }
  const view = useMemo(
    () => (durationDays === undefined ? null : offerTermView({ durationDays, dueBy }, now)),
    [durationDays, dueBy, now],
  );
  const changesAt = view?.changesAt ?? null;
  useEffect(() => {
    if (changesAt === null) return;
    const waitMs = Math.max(0, Number(changesAt - nowSeconds()) * 1000);
    // A timer longer than the platform's limit fires at once; re-arm then.
    const id = setTimeout(
      () => setClock((c) => ({ termKey: c.termKey, now: nowSeconds() })),
      Math.min(waitMs, 2 ** 31 - 1),
    );
    return () => clearTimeout(id);
  }, [changesAt, now]);
  return view;
}
