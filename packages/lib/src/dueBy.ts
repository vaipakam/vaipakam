/**
 * #4734 — the term of a borrower request that names the date it must be
 * repaid by ("Due by") in place of a term. The ONE rule every app and the
 * indexer read it through.
 *
 * The protocol keeps in an offer's `durationDays` the term as of creation or
 * the latest fill, and binds a fill to the whole days left to the date at
 * that fill (`LibDueBy.term`, rounded down). A signed dated order carries
 * `durationDays` 0. So a surface that shows, prices, signs or groups such a
 * request reads its term here, from the date and a clock, never from the
 * stored figure. A signature made just before the next whole day passes and
 * filled after it is refused (`OfferTermsMismatch(9)`) and the reader signs
 * again.
 */

import { wholeSeconds, type Clock } from './clock.mjs';

export type { Clock } from './clock.mjs';

/** One day in seconds, as `LibDueBy` counts whole days. */
export const DAY_SECONDS = 86_400n;

/** Whole days from `now` to `dueBy` (unix seconds), rounded down; 0 once the
 *  date is less than one day away. Every clock here is a {@link Clock}: a
 *  fractional one is floored once, at the rule's entry. */
export function dueByDaysLeft(dueBy: bigint, now: Clock): bigint {
  const t = wholeSeconds(now);
  return dueBy > t ? (dueBy - t) / DAY_SECONDS : 0n;
}

/** The term a fill at `now` binds: the stored term, or on a dated request
 *  (`dueBy` non-zero) the whole days left to its date. */
export function termAtFill(durationDays: bigint, dueBy: bigint, now: Clock): bigint {
  return dueBy === 0n ? durationDays : dueByDaysLeft(dueBy, now);
}

/** The clock in unix seconds. */
export function nowSeconds(): bigint {
  return wholeSeconds(Date.now() / 1000);
}

/** An offer's term fields in any of the forms the apps carry them: an
 *  indexed row (numbers), a signed order's wire form (decimal strings) or a
 *  chain read (bigints). */
export interface TermFields {
  durationDays: number | string | bigint;
  dueBy?: number | string | bigint | null;
}

/** An offer's term if it were taken at `now` (any form, {@link TermFields}). An offer whose date is
 *  not known (`dueBy` null or absent) shows its stored term; every accept
 *  reads the offer on chain before anything is signed and refuses terms that
 *  differ from its review. */
export function offerTermNow(o: TermFields, now: Clock = nowSeconds()): number {
  return Number(termAtFill(BigInt(o.durationDays), BigInt(o.dueBy ?? 0), now));
}

/** Whether an offer of this side and asset can name a due date at all: only a
 *  borrower's request for an ERC-20. Every other offer has none, without a
 *  read. */
export function canNameDueBy(o: { offerType: number; assetType: number }): boolean {
  return o.offerType === 1 && o.assetType === 0;
}

/** An offer's due date as a surface knows it: `0n` for an offer that names a
 *  term, the date for one that names a date, and `null` when it has not been
 *  read. `null` is never "none": the offer's term is then unknown. */
export type KnownDueBy = bigint | null;

/** The due date of a row whose source may not carry it (`null` or absent
 *  there means not read yet). */
export function knownDueBy(o: { offerType: number; assetType: number; dueBy?: number | string | bigint | null }): KnownDueBy {
  if (!canNameDueBy(o)) return 0n;
  return o.dueBy === null || o.dueBy === undefined ? null : BigInt(o.dueBy);
}

/** {@link offerTermNow} for an offer whose date may be unread: `null` then,
 *  so a surface says the term is unknown rather than show the stored one. */
export function offerTermIfKnown(o: { durationDays: number | string | bigint; dueBy: KnownDueBy }, now: Clock = nowSeconds()): number | null {
  return o.dueBy === null ? null : offerTermNow(o, now);
}

/** The first second at which a dated request's term (whole days left to
 *  `dueBy`) is one day shorter than it is at `now`; null when the term is
 *  already 0 (it never changes again) or the request carries no date. */
export function termChangesAt(dueBy: bigint, now: Clock): bigint | null {
  if (dueBy === 0n) return null;
  const left = dueByDaysLeft(dueBy, now);
  return left === 0n ? null : dueBy - left * DAY_SECONDS + 1n;
}

/** #4734 (Codex #4884 r2) — an offer's term as a review shows it: the term,
 *  the clock it was resolved at, and when it next changes. A surface that
 *  shows a term and later signs it carries THIS value from the render to
 *  the signature, so what was shown is what is compared with the chain's
 *  term before the wallet prompt; it never resolves the term again at
 *  submit. */
export interface OfferTermView {
  /** Whole days the offer's term is at `asOf`. */
  termDays: number;
  /** The clock (unix seconds) the term was resolved at. */
  asOf: bigint;
  /** When the term next shrinks by a day; null when it never changes. */
  changesAt: bigint | null;
}

export function offerTermView(o: TermFields, now: Clock = nowSeconds()): OfferTermView {
  const dueBy = BigInt(o.dueBy ?? 0);
  const asOf = wholeSeconds(now);
  return { termDays: offerTermNow(o, asOf), asOf, changesAt: termChangesAt(dueBy, asOf) };
}
