/**
 * #4734 bridge: a borrower's request "due by" a date, with no contract
 * change. The protocol stores a request's term as whole days counted from
 * the moment a lender takes it, so a date is turned into two stored figures:
 *
 * - the term, the whole days left from now to the end of the date, and
 * - the request's expiry, the last moment a lender may take it and still be
 *   due by the end of the date (the end of the date less the term).
 *
 * Every part taken before the expiry is therefore due on or before the date,
 * plus any time the protocol is paused (the loan clock adds that, and the
 * copy says so); the protocol refuses a take at or after the expiry. The expiry lands within
 * a day of posting, so a part not taken by then lapses, and the rest is
 * posted again with fewer days, after its own review. The form and the
 * review state that limitation; nothing here hides it.
 *
 * The date is the reader's local calendar day, ending at its last second, the
 * same rule the instant borrow (`dateTerm`) and Auto-lend (`lendUntilSeconds`)
 * use, so one date means one moment across the app.
 */
import { formatUnits } from 'viem';
import { lendUntilSeconds } from '../autolend/autoLend';
import type { StoredOffer } from '../offers/acceptTerms';
import { isCadence } from '../offers/cadence';
import { ASSET_ERC20, OFFER_TYPE_LENDER } from '../positions/model';
import { DEFAULT_INPUT, FILL_MODES, type PostInput } from './postModel';

const DAY = 86_400n;

/** The least time a request posted by date stays open: a review that ends
 *  this close to the expiry would post a request that lapses before anyone
 *  could take it, so the term is shortened by a day instead. */
export const DUE_BY_MIN_OPEN_SECONDS = 15n * 60n;

export type DueByError = 'empty' | 'invalid' | 'soon' | 'high';

export type DueByPlan =
  | {
      ok: true;
      /** The term the request stores, in whole days
       *  (term-at-fill: resolved from the date at the plan's clock). */
      durationDays: number;
      /** The end of the date: the latest moment any part is due. */
      dueBy: bigint;
      /** The request's expiry: a take at or after it is refused. */
      expiresAt: bigint;
    }
  | { ok: false; error: DueByError };

/** The date as the form keeps it (`YYYY-MM-DD`), checked to be a real day. */
export function dueByEnd(date: string): bigint | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const end = lendUntilSeconds(date);
  // A day that does not exist (2026-02-30) rolls over in `Date`; refuse it.
  const d = new Date(Number(end) * 1000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}` === date ? end : null;
}

/**
 * The term and expiry for a request due by `date`, from `nowSeconds` (the
 * chain's clock at review, or the reader's clock for the form's live line).
 * `maxDays` is the longest term the network has open; a date beyond it is
 * refused rather than silently given a shorter term.
 */
export function dueByPlan(date: string, nowSeconds: bigint, maxDays: number): DueByPlan {
  if (date.trim() === '') return { ok: false, error: 'empty' };
  const dueBy = dueByEnd(date);
  if (dueBy === null) return { ok: false, error: 'invalid' };
  const room = dueBy - nowSeconds - DUE_BY_MIN_OPEN_SECONDS;
  const days = room < 0n ? 0n : room / DAY;
  if (days < 1n) return { ok: false, error: 'soon' };
  if (days > BigInt(maxDays)) return { ok: false, error: 'high' };
  return { ok: true, durationDays: Number(days), dueBy, expiresAt: dueBy - days * DAY };
}

/** The end of a stored request's window as posted: its expiry plus its term
 *  (the term counts from the take, and a take must come before the expiry).
 *  It recovers the date a request was posted "due by"; it is not a loan's
 *  deadline, which the protocol moves on by any paused time (the copy says
 *  so). A request that carries its own date (the contract's `dueBy`) is due
 *  by that date, whatever its stored term says. None for a request that has
 *  no date and never lapses. */
export function latestDue(o: Pick<StoredOffer, 'expiresAt' | 'durationDays' | 'dueBy'>): bigint | null {
  if (o.dueBy !== 0n) return o.dueBy;
  if (o.expiresAt === 0n) return null;
  // The request's own posted window, not a loan deadline: see above.
  // eslint-disable-next-line no-restricted-syntax
  return o.expiresAt + o.durationDays * DAY; // stored-term: an undated request's stored term is its term
}

/** Every time zone's offset is a whole number of quarter hours, so the last
 *  second of a day anywhere falls one second before a quarter hour in UTC. */
const QUARTER_HOUR = 900n;

/**
 * Whether a stored request was posted "due by" a date, and the date its
 * rest may be posted for from this reader's clock.
 *
 * A request posted by date ends its window at the last second of a day in
 * the poster's time zone; the stored request keeps no zone, so the test is
 * the one every zone shares: the window ends one second before a quarter
 * hour (a request posted with its own term and expiry lands there about one
 * time in 900, and is then offered the same reviewed repost).
 *
 * The date returned is the latest day in the reader's zone that ends by the
 * original cutoff, so a repost never runs past the date the borrower first
 * chose. When the reader's zone differs from the poster's, that day ends
 * earlier than the original cutoff and `shifted` says so.
 */
export function postedDueDate(o: Pick<StoredOffer, 'expiresAt' | 'durationDays' | 'dueBy'>): { date: string; cutoff: bigint; shifted: boolean } | null {
  const due = latestDue(o);
  if (due === null || due % QUARTER_HOUR !== QUARTER_HOUR - 1n) return null;
  const p = (n: number) => String(n).padStart(2, '0');
  const local = (secs: bigint) => {
    const d = new Date(Number(secs) * 1000);
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  };
  let date = local(due);
  let end = dueByEnd(date);
  if (end === null) return null;
  // The reader's day holding the cutoff ends after it: take the calendar day
  // before (a calendar step, not 24 hours, so a 23- or 25-hour day around a
  // clock change still lands on the previous date).
  if (end > due) {
    const [y, m, d] = date.split('-').map(Number);
    const prev = new Date(y, m - 1, d - 1);
    date = `${prev.getFullYear()}-${p(prev.getMonth() + 1)}-${p(prev.getDate())}`;
    end = dueByEnd(date);
    if (end === null || end > due) return null;
  }
  return { date, cutoff: due, shifted: end !== due };
}

/** What is left of a request: the amount no lender took and the collateral
 *  the request still commits, its ceiling less what its fills took (the
 *  protocol's own figure: a fill locks at least the floor and never more
 *  than that remainder). Null when nothing is left. */
export function requestRest(
  o: Pick<StoredOffer, 'amountMax' | 'amountFilled' | 'collateralAmountMax' | 'collateralAmountFilled'>,
): { amount: bigint; collateral: bigint } | null {
  if (o.amountMax <= o.amountFilled || o.amountMax === 0n) return null;
  if (o.collateralAmountMax <= o.collateralAmountFilled) return null;
  return { amount: o.amountMax - o.amountFilled, collateral: o.collateralAmountMax - o.collateralAmountFilled };
}

/**
 * The amount range a partly filled request's rest keeps, or null when the
 * rest is one amount. A request that took parts (not all-or-none) and had a
 * range keeps its smallest part and the collateral floor for it, so lenders
 * may still fill the rest in the parts the request allowed.
 */
function restRange(
  o: Pick<StoredOffer, 'amount' | 'collateralAmount'>,
  rest: { amount: bigint; collateral: bigint },
  fillMode: (typeof FILL_MODES)[number],
): { amount: bigint; collateralFloor: bigint } | null {
  if (fillMode === 'aon' || o.amount === 0n || o.amount >= rest.amount) return null;
  // A part locks at least the floor; when what is left cannot cover it, the
  // original request could take no more parts either, so the rest is one.
  if (o.collateralAmount > rest.collateral) return null;
  return { amount: o.amount, collateralFloor: o.collateralAmount };
}

/** A lapsed request the creator may post the rest of, by the same date. */
export interface DueByRepost {
  /** The date the new request is due by, in the reader's zone. */
  date: string;
  dueBy: bigint;
  /** The reader's zone differs from the one the request was posted in, so
   *  the date is the last day here that ends by the original cutoff, which
   *  ends earlier than that cutoff. */
  shifted: boolean;
  rest: { amount: bigint; collateral: bigint };
  /** The request form, filled in: the rest, the same date and terms. The
   *  creator reviews it like any request before anything is posted. */
  input: PostInput;
}

/**
 * Whether a lapsed request is one posted "due by" a date whose rest can be
 * posted again now, and the form that does it. Only the creator's own plain
 * request of a token against token collateral, with something not taken and
 * at least one whole day left before the date, qualifies; anything else is
 * not offered (a request with its own term and expiry was never bound to a
 * date, and a date with less than a day left can no longer be met).
 */
export function dueByRepost(
  o: StoredOffer,
  viewer: string | null,
  nowSeconds: bigint,
  decimals: { lending: number; collateral: number },
): DueByRepost | null {
  if (viewer === null || o.creator.toLowerCase() !== viewer.toLowerCase()) return null;
  if (o.offerType === OFFER_TYPE_LENDER || o.assetType !== ASSET_ERC20 || o.collateralAssetType !== ASSET_ERC20) return null;
  if (o.refinanceTargetLoanId !== 0n) return null;
  const posted = postedDueDate(o);
  const rest = requestRest(o);
  if (posted === null || rest === null) return null;
  const plan = dueByPlan(posted.date, nowSeconds, Number.MAX_SAFE_INTEGER);
  if (!plan.ok) return null;
  const cadence = Number(o.periodicInterestCadence);
  const fillMode = FILL_MODES[o.fillMode] ?? DEFAULT_INPUT.fillMode;
  const range = restRange(o, rest, fillMode);
  return {
    date: posted.date,
    dueBy: plan.dueBy,
    shifted: posted.shifted,
    rest,
    input: {
      ...DEFAULT_INPUT,
      amount: formatUnits(range?.amount ?? rest.amount, decimals.lending),
      collateral: formatUnits(rest.collateral, decimals.collateral),
      // A request's rate is the most the borrower pays.
      rate: formatUnits(o.interestRateBpsMax, 2),
      ...(range === null
        ? {}
        : {
            ranged: true,
            amountMax: formatUnits(rest.amount, decimals.lending),
            collateralFloor: formatUnits(range.collateralFloor, decimals.collateral),
            rateOther: o.interestRateBps === o.interestRateBpsMax ? '' : formatUnits(o.interestRateBps, 2),
          }),
      termByDate: true,
      dueDate: posted.date,
      fullTerm: o.useFullTermInterest,
      allowsPartialRepay: o.allowsPartialRepay,
      fillMode,
      cadence: isCadence(cadence) ? cadence : 0,
    },
  };
}
