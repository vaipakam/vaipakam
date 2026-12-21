/**
 * #4734 (Codex #4884 r4) — the ONE entry for a clock the term and taker
 * rules read. A screen's clock is milliseconds divided by 1000, a fraction;
 * the contracts count whole seconds. Every rule that takes a clock floors it
 * here, once, so no caller converts it and a fractional clock never reaches
 * `BigInt` (which throws on a fraction).
 *
 * @param {number | bigint} now unix seconds, whole or fractional
 * @returns {bigint} whole unix seconds, rounded down
 */
export function wholeSeconds(now) {
  if (typeof now === 'bigint') return now;
  if (!Number.isFinite(now)) throw new RangeError(`clock is not a finite number: ${now}`);
  return BigInt(Math.floor(now));
}
