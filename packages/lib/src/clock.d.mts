/** A clock in unix seconds, whole or fractional; the rules floor it. */
export type Clock = number | bigint;
/** Whole unix seconds, rounded down (throws on a non-finite number). */
export function wholeSeconds(now: Clock): bigint;
