/**
 * #4226 — the loan opening fee's RULE for the live drives, the same rule the
 * contracts charge (`LibInitiationFee`) and the app shows
 * (`src/lib/initiationFee.ts`). The drives run under plain node and cannot
 * import the app's TypeScript, so the rule is written here once more;
 * `initiationFeeRule.test.mjs` pins it to the app's module over a grid of
 * settings and terms, so the two cannot drift.
 *
 * Under the four settings the Diamond reports (`getLoanInitiationFee`): a
 * loan up to the first period pays the first-period rate by the day; a longer
 * one pays it plus the yearly rate by the day after the first period, and never
 * more than the yearly limit by the day. A drive
 * never assumes one rate holds for its term — it reads the settings and
 * computes the rate at that term.
 */

const BPS = 10_000n;
/** The rule's year, in days (fixed in the contract). */
const YEAR_DAYS = 365n;

/**
 * The settings from `getLoanInitiationFee`'s answer (a tuple in output
 * order: firstPeriodBps, firstPeriodDays, yearlyBps, yearlyLimitBps, then the five bounds)
 * as named bigints.
 * @param {readonly (bigint|number)[]} r
 */
export function lifTermsOf(r) {
  if (!Array.isArray(r) || r.length !== 9) throw new Error(`initiationFeeRule: getLoanInitiationFee answered ${String(r)}`);
  const [firstPeriodBps, firstPeriodDays, yearlyBps, yearlyLimitBps] = r.map((x) => BigInt(x));
  return { firstPeriodBps, firstPeriodDays, yearlyBps, yearlyLimitBps };
}

/** The rate for an agreed term of `termDays`, as `num / den` basis points. */
export function lifRateFraction(terms, termDays) {
  const t = BigInt(termDays);
  const r1 = BigInt(terms.firstPeriodBps);
  const n = BigInt(terms.firstPeriodDays);
  const y = BigInt(terms.yearlyBps);
  const rate = t <= n ? { num: r1 * t, den: n } : { num: r1 * YEAR_DAYS + y * (t - n), den: YEAR_DAYS };
  const limitNum = BigInt(terms.yearlyLimitBps) * t;
  return rate.num * YEAR_DAYS > limitNum * rate.den ? { num: limitNum, den: YEAR_DAYS } : rate;
}

/** The fee on `amount` for `termDays`, before any discount, rounded down
 *  exactly as the contract charges it. */
export function lifFeeOf(amount, terms, termDays) {
  const { num, den } = lifRateFraction(terms, termDays);
  return (BigInt(amount) * num) / (den * BPS);
}

/** The rate in whole basis points, rounded up (what a signed fee cap admits). */
export function lifRateBpsUp(terms, termDays) {
  const { num, den } = lifRateFraction(terms, termDays);
  return (num + den - 1n) / den;
}

/** The rate as the app prints it, without the sign: percent to at most three
 *  decimals, rounded UP ("0.2", "0.209"). */
export function lifRatePercentText(terms, termDays) {
  const { num, den } = lifRateFraction(terms, termDays);
  const thousandths = (num * 10n + den - 1n) / den;
  const whole = thousandths / 1000n;
  const frac = (thousandths % 1000n).toString().padStart(3, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : whole.toString();
}

/** One line naming the settings, for a drive's log. */
export function describeLifTerms(terms) {
  return (
    `${terms.firstPeriodBps} bps for ${terms.firstPeriodDays} days by the day, then ` +
    `${terms.yearlyBps} bps a year by the day beyond, at most ${terms.yearlyLimitBps} bps a year by the day`
  );
}
