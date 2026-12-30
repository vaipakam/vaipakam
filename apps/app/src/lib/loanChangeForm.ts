/**
 * #4192 — reading what a user typed for new terms on a running loan. Pure, so
 * the rules are tested without a page.
 */
import { LOAN_CHANGE_MAX_STANDING_SECONDS } from '@vaipakam/lib/loanChangeCommitment';
import type { ChangeTerms } from '../data/loanChange';
import { MAX_INTEREST_BPS } from './offerSchema';

/** The days an agreement may be left to stand. */
export const STAND_DAYS = [1, 3, 7, 14] as const;

/** Room between an account's wait and the end chosen, so an agreement still
 *  counts for a while once it starts to count. */
const MARGIN_SECONDS = 3_600n;

export type RateError = 'errRate' | 'errRateHigh' | 'errRateSame';

export interface TypedTerms {
  /** null until the two fields name a change. */
  terms: ChangeTerms | null;
  rateError: RateError | null;
  daysError: boolean;
  /** Fewer days than the loan needs to be on time again, none included. */
  daysShort: boolean;
}

/** The terms typed. An empty field leaves that part as it is; at least one
 *  must name a change, and `least` is the fewest days that leave the loan on
 *  time. The longest term is the contract's to say. */
export function typedTerms(input: { rate: string; days: string }, rateNowBps: bigint, least = 0n): TypedTerms {
  const rate = input.rate.trim();
  const days = input.days.trim();
  let rateBps = rateNowBps;
  let rateError: RateError | null = null;
  if (rate !== '') {
    const m = /^(\d{1,6})(?:\.(\d{1,2}))?$/.exec(rate);
    rateBps = m ? BigInt(m[1]) * 100n + BigInt((m[2] ?? '').padEnd(2, '0')) : 0n;
    rateError = rateBps === 0n ? 'errRate' : rateBps > BigInt(MAX_INTEREST_BPS) ? 'errRateHigh' : rateBps === rateNowBps ? 'errRateSame' : null;
  }
  const addedDays = /^\d{1,5}$/.test(days) ? BigInt(days) : 0n;
  const daysError = days !== '' && addedDays === 0n;
  const daysShort = !daysError && addedDays < least;
  const named = rateError === null && !daysError && !daysShort && (rate !== '' || days !== '');
  return { terms: named ? { rateBps, addedDays } : null, rateError, daysError, daysShort };
}

/** Whether standing `days` leaves an agreement that waits `wait` seconds any
 *  time to count. */
export const standFits = (days: number, wait: bigint): boolean => {
  const stands = BigInt(days) * 86_400n;
  return stands <= LOAN_CHANGE_MAX_STANDING_SECONDS && (wait === 0n || stands >= wait + MARGIN_SECONDS);
};
