type Hex = `0x${string}`;
/** How many hex digits at each end make two addresses look the same. */
export const LOOKALIKE_DIGITS = 3;

/** True when `a` and `b` are different addresses whose first and last
 *  {@link LOOKALIKE_DIGITS} hex digits match, case ignored. */
export function looksAlike(a: Hex, b: Hex): boolean {
  const x = a.toLowerCase().slice(2);
  const y = b.toLowerCase().slice(2);
  if (x === y) return false;
  const n = LOOKALIKE_DIGITS;
  return x.slice(0, n) === y.slice(0, n) && x.slice(-n) === y.slice(-n);
}
