/**
 * #4226 — the loan opening fee's RULE, as the contracts apply it
 * (`LibInitiationFee`). The fee depends on the agreed term of the loan,
 * under four settings the Diamond reports through
 * `FeeLevelsFacet.getLoanInitiationFee`:
 *
 * - a term up to `firstPeriodDays` (n) pays the first-period rate (r1) by
 *   the day: r1 × term / n;
 * - a longer term pays r1 plus the yearly rate (y) by the day after the
 *   first period: r1 + y × (term − n) / 365;
 * - never more than the yearly limit (l) by the day: l × term / 365.
 *
 * The rate is a fraction of one basis point (`num / den`); the fee on a
 * principal is `principal × num / (den × 10_000)`, rounded down, exactly as
 * the contract charges it. A maker's signed fee cap is compared with the
 * rate rounded UP (`lifRateBpsUp`), the loan record stamps it rounded DOWN.
 *
 * Every figure here is computed from settings READ from the Diamond. There
 * is no default set in the app: a surface without the read shows the fee as
 * not yet known rather than a guessed rate.
 */

/** The four settings in force, defaults already resolved by the contract. */
export interface LifTerms {
  /** The rate a loan of the whole first period pays, bps. */
  firstPeriodBps: number;
  /** The first period, days. */
  firstPeriodDays: number;
  /** The yearly rate added by the day after the first period, bps. */
  yearlyBps: number;
  /** The most the fee may be for a year of term, by the day, bps. */
  yearlyLimitBps: number;
}

const BASIS_POINTS = 10_000n;
/** The rule's year, in days (fixed in the contract, not a setting). */
export const LIF_YEAR_DAYS = 365;

/** The rate for an agreed term of `termDays`, as `num / den` basis points. */
export function lifRateFraction(terms: LifTerms, termDays: number): { num: bigint; den: bigint } {
  const t = BigInt(Math.max(0, Math.trunc(termDays)));
  const r1 = BigInt(terms.firstPeriodBps);
  const n = BigInt(terms.firstPeriodDays);
  const y = BigInt(terms.yearlyBps);
  const year = BigInt(LIF_YEAR_DAYS);
  const rate = t <= n ? { num: r1 * t, den: n } : { num: r1 * year + y * (t - n), den: year };
  const limitNum = BigInt(terms.yearlyLimitBps) * t;
  return rate.num * year > limitNum * rate.den ? { num: limitNum, den: year } : rate;
}

/** The rate in whole basis points, rounded up (what a fee cap must admit). */
export function lifRateBpsUp(terms: LifTerms, termDays: number): number {
  const { num, den } = lifRateFraction(terms, termDays);
  return Number((num + den - 1n) / den);
}

/** The rate in whole basis points, rounded down (the loan record's stamp). */
export function lifRateBpsDown(terms: LifTerms, termDays: number): number {
  const { num, den } = lifRateFraction(terms, termDays);
  return Number(num / den);
}

/** The initiation fee on `principal` for `termDays`, before any discount,
 *  rounded down exactly as the contract charges it. */
export function lifFeeOf(principal: bigint, terms: LifTerms, termDays: number): bigint {
  const { num, den } = lifRateFraction(terms, termDays);
  return (principal * num) / (den * BASIS_POINTS);
}

/** The rate for `termDays` as a percentage string with up to three decimals
 *  ("0.2%"; a rate of 0.2082% is shown as "0.209%"). Rounded UP, so the
 *  figure shown is never below the rate charged. */
export function formatLifRate(terms: LifTerms, termDays: number): string {
  return `${lifRatePercentText(terms, termDays)}%`;
}

/** {@link formatLifRate} without the percent sign, for copy templates that
 *  write the sign themselves ("0.2", "0.209"). */
export function lifRatePercentText(terms: LifTerms, termDays: number): string {
  const { num, den } = lifRateFraction(terms, termDays);
  // bps / 100 = percent; three decimals of percent = num × 10 / den, rounded up.
  const thousandths = (num * 10n + den - 1n) / den;
  const whole = thousandths / 1000n;
  const frac = (thousandths % 1000n).toString().padStart(3, '0').replace(/0+$/, '');
  return `${whole}${frac ? `.${frac}` : ''}`;
}

/** Whether two reads of the settings agree (a reviewed quote is still live). */
export function sameLifTerms(a: LifTerms | null, b: LifTerms | null): boolean {
  if (a === null || b === null) return false;
  return (
    a.firstPeriodBps === b.firstPeriodBps &&
    a.firstPeriodDays === b.firstPeriodDays &&
    a.yearlyBps === b.yearlyBps &&
    a.yearlyLimitBps === b.yearlyLimitBps
  );
}
