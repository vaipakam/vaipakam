/**
 * The periodic-interest schedules' intervals, and the shortest term an offer
 * on each can be taken at. The ONE copy off chain: the signed-order route,
 * the indexer's stored figure, the archive restore and the reminder rules all
 * read it here.
 *
 * The contract refuses a loan whose schedule interval is not shorter than its
 * term (`LibCadenceAdmission`: `intervalDays(cadence) >= durationDays`), and
 * asks it again at every fill. A request due by a date loses a day of term
 * each day, so it can stop being takeable with no event at all.
 */

/** `LibVaipakam.intervalDays`, by `PeriodicInterestCadence`: None, monthly,
 *  quarterly, twice a year, yearly. */
export const CADENCE_INTERVAL_DAYS = Object.freeze([0, 30, 90, 180, 365]);

/** The shortest term (whole days) an offer on `cadence` can be taken at: one
 *  day past its interval, 1 with no schedule. Null for a value this build
 *  does not know, which is never a figure to compare with. */
export function cadenceMinTermDays(cadence) {
  const interval = CADENCE_INTERVAL_DAYS[Number(cadence)];
  return interval === undefined ? null : interval + 1;
}
