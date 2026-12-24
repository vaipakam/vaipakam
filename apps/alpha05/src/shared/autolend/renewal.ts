/**
 * #3379 (B3 part 2c-3a) — the renewal terms a lending balance stands under.
 *
 * Money is added to a lending balance only under the owner's own
 * `LendingBalance` commitment, which the owner's vault checks. Besides the
 * asset and the amount, the commitment carries the renewal terms the whole
 * balance in that asset will stand under from then on (each addition
 * replaces the terms signed before it):
 *
 * - the renewal limit: the most the money set aside plus what its loans
 *   still owe may reach when a matching service sets repaid money aside
 *   again to lend it again. 0 means no renewal. The OWNER types it; the app
 *   never fills it in, not even from the terms signed last time;
 * - whether interest repaid may be set aside again as well as the amount
 *   lent;
 * - the last day a renewal may run.
 *
 * The terms are recorded; no renewal is checked against them yet (#4900).
 *
 * Pure; the form and the management panel use it, and the review states the
 * terms on the receipt.
 */
import { NO_RENEWAL, type RenewalTerms } from '@vaipakam/lib/vaultFundingCommitment';
import { parseAmount, type ParseError } from '../post/postModel';

export type { RenewalTerms };
export { NO_RENEWAL };

/** What the owner types: kept as typed. */
export interface RenewalInput {
  renewCeiling: string;
  renewInterest: boolean;
  /** The last day renewals may run (`YYYY-MM-DD`); read only when the
   *  limit is above zero. */
  renewUntil: string;
}

/** Nothing typed: the limit is never pre-filled. */
export const DEFAULT_RENEWAL_INPUT: RenewalInput = { renewCeiling: '', renewInterest: false, renewUntil: '' };

export type RenewalField = 'renewCeiling' | 'renewUntil';
export type RenewalError = ParseError | 'date' | 'past';

/** The last second of `date` where the reader is (unix seconds). */
function endOfDay(date: string): bigint {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return BigInt(Math.floor(new Date(y, m - 1, d, 23, 59, 59).getTime() / 1000));
}

/**
 * The typed renewal terms, exactly. An empty limit is refused (the owner
 * must type one, 0 included); a zero limit is no renewal, whatever the
 * other two fields say. A limit above zero needs a day after `today`.
 * Fields from an older stored form may be missing: they read as empty.
 */
export function parseRenewal(
  input: Partial<RenewalInput>,
  decimals: number,
  today: string,
): { ok: true; terms: RenewalTerms } | { ok: false; errors: Partial<Record<RenewalField, RenewalError>> } {
  const typed = parseAmount(input.renewCeiling ?? '', decimals);
  if (!typed.ok && typed.error === 'zero') return { ok: true, terms: NO_RENEWAL };
  if (!typed.ok) return { ok: false, errors: { renewCeiling: typed.error } };
  const d = (input.renewUntil ?? '').trim();
  if (d === '' || !/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(Date.parse(`${d}T00:00:00Z`))) return { ok: false, errors: { renewUntil: 'date' } };
  if (d <= today) return { ok: false, errors: { renewUntil: 'past' } };
  return { ok: true, terms: { ceiling: typed.value, interest: input.renewInterest === true, until: endOfDay(d) } };
}
