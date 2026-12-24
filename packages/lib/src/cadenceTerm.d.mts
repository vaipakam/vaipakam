/** Interval in whole days by `PeriodicInterestCadence` value (0 = none). */
export const CADENCE_INTERVAL_DAYS: readonly number[];
/** The shortest term an offer on this schedule can be taken at; null for a
 *  schedule this build does not know. */
export function cadenceMinTermDays(cadence: number | string): number | null;
