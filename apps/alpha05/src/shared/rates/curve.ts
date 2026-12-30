/**
 * The rate curve (#3751, TermAverageAndLinkGuardsDesign §6 and §8): two
 * observed averages of loan rates for one asset, by term, from the index's
 * `GET /rates/curve` and `GET /rates/curve/history`.
 *
 *  - the OUTSIDE half is the term average the protocol reads from an
 *    outside rate source (`w × A24 + (1 − w) × A90`). Until the protocol's
 *    term-average view exists the index reports it `not-published` with no
 *    figure, and the page says so rather than showing one it cannot back;
 *  - the OWN-LOANS half is built from the platform's own repaid loans under
 *    the §8 rule, whose settings the index echoes on every answer. A point
 *    the rule cannot fill is WITHHELD with a named reason, never shown as
 *    zero, and the page states the rule from what the index sent, never
 *    from a copy kept here.
 *
 * Averages of what was observed: never advice, a forecast or an offer. The
 * shared reader refuses an answer that is not the shape asked for, stated
 * here as an `IndexerUnavailable('shape')`, so a malformed answer is a
 * failure and never rendered as a figure.
 */
import { getAddress } from 'viem';
import {
  parseRateCurveAnswer,
  parseRateCurveHistoryAnswer,
  RateCurveAnswerError,
  RATE_REFERENCE_NOT_PUBLISHED,
  type RateCurveAnswer,
  type RateCurveHistoryRow,
  type RateCurveLeftOut,
  type RateCurveOwnFigure,
  type RateCurveOwnTerm,
  type RateCurveReferenceFigure,
  type RateCurveReferenceTerm,
  type RateCurveRule,
  type RateCurveTermRange,
} from '@vaipakam/lib/rateCurveAnswer';
import { IndexerUnavailable, type IndexerClient } from '../reads/world/indexerClient';

type Hex = `0x${string}`;

const DAY = 86_400;

/** The reference half's state while the term-average view does not exist. */
export const REFERENCE_NOT_PUBLISHED = RATE_REFERENCE_NOT_PUBLISHED;
/** The own-loans withheld reason that means "not enough loans yet". */
export const NOT_ENOUGH_LOANS = 'not-enough-loans';
/** The own-loans withheld reason that means no lender or borrower could be
 *  kept under the rule's per-wallet share (a fifth of the weight on each side): the loans come from too few
 *  separate wallets. */
export const WALLET_CAP_NOT_MET = 'wallet-cap-not-met';
/** The terms the index publishes, and so the ones the history accepts. */
export const CURVE_TERMS = [7, 30, 90, 180, 365] as const;
/** The history windows the index accepts. */
/** The index caches the curve for five minutes; asking sooner gains nothing. */
export const CURVE_STALE_MS = 5 * 60_000;

export const HISTORY_RANGES = ['30d', '90d', '365d'] as const;
export type HistoryRange = (typeof HISTORY_RANGES)[number];
export const DEFAULT_HISTORY_RANGE: HistoryRange = '90d';

// The answer's shape is the ONE shared with the index that writes it
// (`@vaipakam/lib/rateCurveAnswer`, #4096): the field names exist once, so
// the page and the index cannot drift apart again.
export type ReferenceTerm = RateCurveReferenceTerm;
export type TermRange = RateCurveTermRange;
export type OwnFigure = RateCurveOwnFigure;
export type OwnTerm = RateCurveOwnTerm;
export type LeftOut = RateCurveLeftOut;
export type CurveRule = RateCurveRule;

/** `GET /rates/curve` as the page uses it: the asset checksummed, the day
 *  as unix seconds at its start. */
export interface RateCurve extends Omit<RateCurveAnswer, 'asset' | 'day'> {
  asset: Hex;
  /** The UTC day the figures are for, as unix seconds at its start. */
  day: number | null;
}

export interface HistoryRow extends Omit<RateCurveHistoryRow, 'day'> {
  /** The UTC day, as unix seconds at its start. */
  day: number;
  reference: RateCurveReferenceFigure;
}

export interface RateHistory {
  chainId: number;
  asset: Hex;
  days: number;
  termRange: TermRange;
  lookbackDays: number;
  /** Only the days the index has written, newest first. A missing day is
   *  one not filled yet, never a zero. */
  rows: HistoryRow[];
}

/** The shared reader's refusal, stated as the index answering out of shape. */
function shaped<T>(read: () => T): T {
  try {
    return read();
  } catch (e) {
    if (e instanceof RateCurveAnswerError) throw new IndexerUnavailable('shape', e.message);
    throw e;
  }
}

/** `GET /rates/curve` for one asset, checked against the scope asked for. */
export function parseRateCurve(body: unknown, want: { chainId: number; asset: Hex }): RateCurve {
  const a = shaped(() => parseRateCurveAnswer(body, want));
  return { ...a, asset: getAddress(a.asset), day: a.day === null ? null : a.day * DAY };
}

/** `GET /rates/curve/history` for one term, checked against the scope asked for. */
export function parseRateHistory(body: unknown, want: { chainId: number; asset: Hex; days: number }): RateHistory {
  const h = shaped(() => parseRateCurveHistoryAnswer(body, want));
  return {
    chainId: h.chainId,
    asset: getAddress(h.asset),
    days: h.days,
    termRange: h.termRange,
    lookbackDays: h.lookbackDays,
    rows: h.rows.map((r) => ({ ...r, day: r.day * DAY })),
  };
}

export async function readRateCurve(indexer: IndexerClient, chainId: number, asset: Hex): Promise<RateCurve> {
  const q = new URLSearchParams({ chainId: String(chainId), asset: asset.toLowerCase() });
  return parseRateCurve(await indexer.getJson<unknown>(`/rates/curve?${q.toString()}`), { chainId, asset });
}

export async function readRateHistory(indexer: IndexerClient, chainId: number, asset: Hex, days: number, range: HistoryRange): Promise<RateHistory> {
  const q = new URLSearchParams({ chainId: String(chainId), asset: asset.toLowerCase(), days: String(days), range });
  return parseRateHistory(await indexer.getJson<unknown>(`/rates/curve/history?${q.toString()}`), { chainId, asset, days });
}

/** Whether the reference half has no figure at all and every point says
 *  the view is not published (the state until the contract view exists). */
export function referenceNotPublished(curve: RateCurve): boolean {
  return curve.reference.terms.length === 0 || curve.reference.terms.every((t) => t.state === REFERENCE_NOT_PUBLISHED && t.valueBps === null);
}

/** A basis-point figure as a percent text, two places at most. */
export function bpsPercent(bps: number): string {
  const v = Math.round(bps) / 100;
  return v.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
}
