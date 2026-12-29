/**
 * #4226 — the loan opening fee's RULE, as the protocol applies it. Under
 * four settings the protocol reports (`getLoanInitiationFee`):
 *
 * - a term up to the first period pays the first-period rate by the day
 *   (rate × term / first period);
 * - a longer term pays the first-period rate plus the yearly rate by the day
 *   after the first period (rate + yearly × (term − first period) / 365);
 * - neither pays more than the yearly limit by the day (limit × term / 365),
 *   so a short loan's fee stays in proportion to its term.
 *
 * The rate is a fraction of one basis point; the fee on an amount is
 * `amount × num / (den × 10 000)`, rounded down, as the protocol charges it.
 * A maker's signed fee cap is compared with the rate rounded UP.
 */
import { type Abi, type PublicClient } from 'viem';
import { FeeLevelsFacetABI } from '@vaipakam/contracts/abis';

type Hex = `0x${string}`;

const FEE_LEVELS = FeeLevelsFacetABI as Abi;
const BPS = 10_000n;
/** The rule's year, in days (fixed in the protocol, not a setting). */
export const LIF_YEAR_DAYS = 365n;

/** The four settings in force, defaults resolved by the protocol. */
export interface LifTerms {
  /** The rate a loan of the whole first period pays, in basis points. */
  firstPeriodBps: bigint;
  /** The first period, in days. */
  firstPeriodDays: bigint;
  /** The yearly rate added by the day after the first period, in basis points. */
  yearlyBps: bigint;
  /** The most a loan pays for each year of its term, by the day, in basis
   *  points. */
  yearlyLimitBps: bigint;
}

/** The settings from `getLoanInitiationFee`'s answer (output order: the
 *  four settings, then their bounds). */
export function lifTermsOf(r: readonly bigint[]): LifTerms {
  return { firstPeriodBps: r[0]!, firstPeriodDays: r[1]!, yearlyBps: r[2]!, yearlyLimitBps: r[3]! };
}

export async function readLifTerms(client: PublicClient, diamond: Hex): Promise<LifTerms> {
  const r = (await client.readContract({
    address: diamond,
    abi: FEE_LEVELS,
    functionName: 'getLoanInitiationFee',
  })) as readonly bigint[];
  return lifTermsOf(r);
}

/** The rate for an agreed term of `termDays`, as `num / den` basis points. */
export function lifRateFraction(terms: LifTerms, termDays: number | bigint): { num: bigint; den: bigint } {
  const t = BigInt(termDays);
  const { firstPeriodBps: r1, firstPeriodDays: n, yearlyBps: y } = terms;
  const { num, den } = t <= n ? { num: r1 * t, den: n } : { num: r1 * LIF_YEAR_DAYS + y * (t - n), den: LIF_YEAR_DAYS };
  const limitNum = terms.yearlyLimitBps * t;
  if (num * LIF_YEAR_DAYS > limitNum * den) return { num: limitNum, den: LIF_YEAR_DAYS };
  return { num, den };
}

/** The fee on `amount` for `termDays`, before any discount, rounded down. */
export function lifFeeOf(amount: bigint, terms: LifTerms, termDays: number | bigint): bigint {
  const { num, den } = lifRateFraction(terms, termDays);
  return (amount * num) / (den * BPS);
}

/** The rate in whole basis points, rounded up: what a maker's cap must admit. */
export function lifRateBpsUp(terms: LifTerms, termDays: number | bigint): bigint {
  const { num, den } = lifRateFraction(terms, termDays);
  return (num + den - 1n) / den;
}

/** The rate for `termDays` as a percent, without the sign, to at most three
 *  decimals and rounded UP, so it is never below the rate charged: "0.2",
 *  "0.209". `discountBps` takes a discount off it first. */
export function lifRateText(terms: LifTerms, termDays: number | bigint, discountBps = 0n): string {
  const list = lifRateFraction(terms, termDays);
  const num = list.num * (BPS - discountBps);
  const den = list.den * BPS;
  const thousandths = (num * 10n + den - 1n) / den;
  const whole = thousandths / 1000n;
  const frac = (thousandths % 1000n).toString().padStart(3, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : whole.toString();
}

/** Whether two reads of the settings agree. */
export function sameLifTerms(a: LifTerms, b: LifTerms): boolean {
  return a.firstPeriodBps === b.firstPeriodBps && a.firstPeriodDays === b.firstPeriodDays && a.yearlyBps === b.yearlyBps && a.yearlyLimitBps === b.yearlyLimitBps;
}
