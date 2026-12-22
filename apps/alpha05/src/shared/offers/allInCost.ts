/**
 * #4444 — what a borrowing costs in all, as one yearly figure: the interest
 * to the due date and the opening fee together, over the amount the
 * borrower receives (the amount less the fee, the money in hand), turned to
 * a year by 365 / the term in days. Simple, never compounded, and rounded UP
 * to a tenth of a percent, so it never reads lower than the cost.
 *
 * Pure: every figure comes from the reads the review already makes (the
 * preview's fee, or the fee rule in force); nothing here restates the fee
 * rule. A part that could not be read gives no figure, with its reason.
 */
import { DAYS_PER_YEAR } from './model';

/** The parts of the sum, each as the review read it. */
export interface AllInParts {
  /** The amount borrowed. */
  amount: bigint;
  /** The interest for the agreed term at the agreed rate, as charged if
   *  repaid on the due date. */
  interest: bigint;
  /** The opening fee this borrower pays; null when it could not be read. */
  fee: bigint | null;
  /** The agreed term, in days. */
  termDays: bigint;
}

/** Why no figure is shown. */
export type AllInUnknown = 'fee' | 'nothing-received' | 'term';

export type AllInCost =
  | {
      kind: 'known';
      /** The yearly figure in tenths of a percent, rounded up: 125n = 12.5%. */
      tenths: bigint;
      amount: bigint;
      interest: bigint;
      fee: bigint;
      /** The amount less the fee: the base of the figure. */
      received: bigint;
      /** Interest plus fee. */
      total: bigint;
      termDays: bigint;
    }
  | { kind: 'unknown'; why: AllInUnknown };

/** The figure, or why there is none. */
export function allInCost(p: AllInParts): AllInCost {
  if (p.fee === null) return { kind: 'unknown', why: 'fee' };
  if (p.termDays <= 0n) return { kind: 'unknown', why: 'term' };
  const received = p.amount - p.fee;
  if (received <= 0n) return { kind: 'unknown', why: 'nothing-received' };
  const total = p.interest + p.fee;
  // percent × 10 = total / received × 365 / days × 100 × 10, rounded up.
  const num = total * DAYS_PER_YEAR * 1000n;
  const den = received * p.termDays;
  const tenths = (num + den - 1n) / den;
  return { kind: 'known', tenths, amount: p.amount, interest: p.interest, fee: p.fee, received, total, termDays: p.termDays };
}

/** The share of `total` in `received` over the term itself, in hundredths
 *  of a percent, rounded up (the step before turning it to a year). */
export function termHundredthsUp(c: Extract<AllInCost, { kind: 'known' }>): bigint {
  const num = c.total * 10_000n;
  return (num + c.received - 1n) / c.received;
}

/** Tenths of a percent as text without the sign: 125n → "12.5", 120n → "12". */
export function tenthsText(tenths: bigint): string {
  const whole = tenths / 10n;
  const frac = tenths % 10n;
  return frac === 0n ? whole.toString() : `${whole}.${frac}`;
}

/** Hundredths of a percent as text without the sign: 1234n → "12.34",
 *  1230n → "12.3", 1200n → "12". */
export function hundredthsText(h: bigint): string {
  const whole = h / 100n;
  const frac = (h % 100n).toString().padStart(2, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : whole.toString();
}

/** Whether two figures read the same (the review's changed-figures check
 *  compares the parts; this compares what the reader was shown). */
export function sameAllIn(a: AllInCost, b: AllInCost): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'unknown' || b.kind === 'unknown') return a.kind === 'unknown' && b.kind === 'unknown' && a.why === b.why;
  return a.tenths === b.tenths && a.fee === b.fee && a.interest === b.interest && a.amount === b.amount && a.termDays === b.termDays;
}
