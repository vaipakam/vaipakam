/**
 * The errors and events every Diamond facet shares, written once (#4443).
 *
 * A facet's own ABI file holds its functions; a revert or event can come from
 * any facet the call reaches, so each facet's exported ABI is its own entries
 * followed by this list. `facet/<Facet>.ts` composes one facet each.
 */
import SharedErrorsAndEvents from './_shared.json';

export const SHARED_ABI = SharedErrorsAndEvents;

export function withShared<T extends readonly unknown[]>(own: T) {
  return [...own, ...SharedErrorsAndEvents];
}
