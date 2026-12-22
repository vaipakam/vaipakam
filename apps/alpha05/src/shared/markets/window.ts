import type { BookRow } from '../offers/book';
import { localToday, lendUntilSeconds } from '../autolend/autoLend';

export const WINDOW_MAX = 365;

// Local calendar days may be 23 or 25 hours. The protocol counts 24-hour terms.
export function dateForDays(now: number, days: number): string {
  return localToday(new Date(now + days * 86_400_000));
}

export function daysInWindow(date: string, now: number): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const end = Number(lendUntilSeconds(date)) * 1000;
  if (localToday(new Date(end)) !== date) return null;
  const days = Math.floor((end - now) / 86_400_000);
  return days >= 1 && days <= WINDOW_MAX ? days : null;
}

/** Discovery only. A direct take still has the maker's exact term. */
export function fitsWindow(row: BookRow, days: number | null, borrow: boolean, viewer?: string): boolean {
  if (row.creator.toLowerCase() === viewer?.toLowerCase() || row.durationDays < 1n ||
    row.kind !== 'plain' || row.makerTerms === 'not-current') return false;
  if (days === null) return true;
  if (row.useFullTermInterest === undefined) return false;
  if (borrow) return row.offerType === 0 && !row.useFullTermInterest && row.durationDays >= BigInt(days);
  return row.offerType === 1 && row.durationDays <= BigInt(days);
}
