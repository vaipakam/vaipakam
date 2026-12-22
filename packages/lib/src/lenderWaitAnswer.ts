/**
 * #4145 — the ONE shape of the lender waiting-time answer, shared by the
 * index that writes it and every app that reads it:
 *
 *   GET /lenders/wait?chainId=&lendingAsset=0x..&collateralAsset=0x..
 *     → {@link LenderWaitAnswer}
 *
 * For one pair, over the last 30 and 90 days: how long lender offers posted
 * there took to fill (median and quartiles, nearest rank), how many were
 * posted, and how many were cancelled, expired or are still open. Past facts
 * only: never a forecast, an expected time, a rate or a ranking. `notice`
 * says so, and a page repeats it.
 *
 * The parser refuses an answer that is not exactly this shape by throwing
 * {@link LenderWaitAnswerError} naming the part that failed, so a malformed
 * answer is stated as a failure and never rendered as a figure. It is pure.
 */

/** The notice key every answer carries; a page renders it as "past facts,
 *  not a forecast". */
export const LENDER_WAIT_NOTICE = 'past-facts-not-a-forecast';

/** The windows, in days. */
export const LENDER_WAIT_WINDOWS = [30, 90] as const;

/**
 * A window's state:
 *  - `shown`: enough offers were posted; the counts and times are stated.
 *  - `withheld`: fewer than the rule's minimum were posted; counts only.
 *  - `not-computed`: the pass has not written this pair (no offer posted in
 *    either window, or the pass has not run since one was).
 *  - `indexer-behind`: the network's index or the pass is behind; no figure.
 *  - `history-incomplete`: the index does not hold every offer posted in this
 *    window (it holds them from `historyFrom`); no counts and no figure.
 */
export type LenderWaitState = 'shown' | 'withheld' | 'not-computed' | 'indexer-behind' | 'history-incomplete';

/** Why a window shows no number. */
export type LenderWaitReason = 'not-enough-activity';

/** The rule the figure was built under, stated with every answer. */
export interface LenderWaitRule {
  /** Below this many counted offers a window shows no number. */
  minPosted: number;
  /** What is counted: offers posted in the window. */
  counts: 'offers-posted-in-window';
  /** How the times are read: nearest rank, never interpolated. */
  quantile: 'nearest-rank';
  /** What is left out, by name. */
  excludes: readonly string[];
  /** The books the offers come from. */
  books: readonly string[];
}

/** One window's figure. */
export interface LenderWaitWindow {
  windowDays: number;
  state: LenderWaitState;
  reason: LenderWaitReason | null;
  posted: number;
  filled: number;
  cancelled: number;
  expired: number;
  open: number;
  /** Offers left out because the posting wallet took the first fill. */
  oneAddress: number;
  /** #4810 — signed orders reserved for one wallet or a list that filled,
   *  were cancelled or expired before they opened to everyone, left out.
   *  Null when the index did not state it (a figure written before #4810). */
  endedHeld: number | null;
  /** Distinct wallets among the counted offers. */
  lenders: number;
  /** Time to fill in seconds: the fastest quarter's edge, the median and the slowest quarter's edge. */
  p25Sec: number | null;
  medianSec: number | null;
  p75Sec: number | null;
}

export interface LenderWaitAnswer {
  chainId: number;
  lendingAsset: string;
  collateralAsset: string;
  notice: typeof LENDER_WAIT_NOTICE;
  /** The UTC day number the figure was written for, or null. */
  day: number | null;
  /** The moment the figures are stated for (the index's own time when the pass
   *  ran), unix seconds, or null. Each window reaches back from it. */
  asOf: number | null;
  /** From when the index holds every lender offer on this network, unix seconds, or null when not yet known. */
  historyFrom: number | null;
  rule: LenderWaitRule;
  windows: LenderWaitWindow[];
}

/** The request an answer is checked against. */
export interface LenderWaitScope {
  chainId: number;
  lendingAsset: string;
  collateralAsset: string;
}

export class LenderWaitAnswerError extends Error {
  /** The part of the answer that failed, e.g. `windows[0].counts`. */
  readonly part: string;
  constructor(part: string) {
    super(`lender wait answer: bad ${part}`);
    this.part = part;
    this.name = 'LenderWaitAnswerError';
  }
}

const STATES: readonly LenderWaitState[] = ['shown', 'withheld', 'not-computed', 'indexer-behind', 'history-incomplete'];
const ADDRESS = /^0x[0-9a-f]{40}$/;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const count = (v: unknown, part: string): number => {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) throw new LenderWaitAnswerError(part);
  return v;
};
const secOrNull = (v: unknown, part: string): number | null => (v === null ? null : count(v, part));
const strList = (v: unknown, part: string): string[] => {
  if (!Array.isArray(v) || !v.every((x) => typeof x === 'string')) throw new LenderWaitAnswerError(part);
  return v as string[];
};

function parseRule(v: unknown): LenderWaitRule {
  if (!isObj(v)) throw new LenderWaitAnswerError('rule');
  if (v.counts !== 'offers-posted-in-window') throw new LenderWaitAnswerError('rule.counts');
  if (v.quantile !== 'nearest-rank') throw new LenderWaitAnswerError('rule.quantile');
  return {
    minPosted: count(v.minPosted, 'rule.minPosted'),
    counts: v.counts,
    quantile: v.quantile,
    excludes: strList(v.excludes, 'rule.excludes'),
    books: strList(v.books, 'rule.books'),
  };
}

function parseWindow(v: unknown, i: number): LenderWaitWindow {
  const p = `windows[${i}]`;
  if (!isObj(v)) throw new LenderWaitAnswerError(p);
  if (!(LENDER_WAIT_WINDOWS as readonly unknown[]).includes(v.windowDays)) throw new LenderWaitAnswerError(`${p}.windowDays`);
  if (!STATES.includes(v.state as LenderWaitState)) throw new LenderWaitAnswerError(`${p}.state`);
  const state = v.state as LenderWaitState;
  if (v.reason !== null && v.reason !== 'not-enough-activity') throw new LenderWaitAnswerError(`${p}.reason`);
  if ((state === 'withheld') !== (v.reason === 'not-enough-activity')) throw new LenderWaitAnswerError(`${p}.reason`);
  const w: LenderWaitWindow = {
    windowDays: v.windowDays as number,
    state,
    reason: v.reason as LenderWaitReason | null,
    posted: count(v.posted, `${p}.posted`),
    filled: count(v.filled, `${p}.filled`),
    cancelled: count(v.cancelled, `${p}.cancelled`),
    expired: count(v.expired, `${p}.expired`),
    open: count(v.open, `${p}.open`),
    oneAddress: count(v.oneAddress, `${p}.oneAddress`),
    endedHeld: v.endedHeld === undefined || v.endedHeld === null ? null : count(v.endedHeld, `${p}.endedHeld`),
    lenders: count(v.lenders, `${p}.lenders`),
    p25Sec: secOrNull(v.p25Sec, `${p}.p25Sec`),
    medianSec: secOrNull(v.medianSec, `${p}.medianSec`),
    p75Sec: secOrNull(v.p75Sec, `${p}.p75Sec`),
  };
  if (w.filled + w.cancelled + w.expired + w.open !== w.posted) throw new LenderWaitAnswerError(`${p}.counts`);
  // A window with no figure states no counts either: they would be counts of
  // a history the index does not hold, or has not caught up with.
  if (state === 'not-computed' || state === 'indexer-behind' || state === 'history-incomplete') {
    if (w.posted + w.oneAddress + (w.endedHeld ?? 0) + w.lenders !== 0) throw new LenderWaitAnswerError(`${p}.counts`);
  }
  // A time is stated only on a shown window with a fill; never on any other.
  const timed = state === 'shown' && w.filled > 0;
  for (const k of ['p25Sec', 'medianSec', 'p75Sec'] as const) {
    if ((w[k] !== null) !== timed) throw new LenderWaitAnswerError(`${p}.${k}`);
  }
  if (timed && !(w.p25Sec! <= w.medianSec! && w.medianSec! <= w.p75Sec!)) throw new LenderWaitAnswerError(`${p}.order`);
  return w;
}

/** Parse a `/lenders/wait` answer, checked against the request when `want` is given. */
export function parseLenderWaitAnswer(body: unknown, want?: LenderWaitScope): LenderWaitAnswer {
  if (!isObj(body)) throw new LenderWaitAnswerError('body');
  if (body.notice !== LENDER_WAIT_NOTICE) throw new LenderWaitAnswerError('notice');
  const chainId = count(body.chainId, 'chainId');
  if (typeof body.lendingAsset !== 'string' || !ADDRESS.test(body.lendingAsset)) throw new LenderWaitAnswerError('lendingAsset');
  if (typeof body.collateralAsset !== 'string' || !ADDRESS.test(body.collateralAsset)) {
    throw new LenderWaitAnswerError('collateralAsset');
  }
  if (want) {
    if (want.chainId !== chainId) throw new LenderWaitAnswerError('chainId');
    if (want.lendingAsset.toLowerCase() !== body.lendingAsset) throw new LenderWaitAnswerError('lendingAsset');
    if (want.collateralAsset.toLowerCase() !== body.collateralAsset) throw new LenderWaitAnswerError('collateralAsset');
  }
  if (!Array.isArray(body.windows) || body.windows.length !== LENDER_WAIT_WINDOWS.length) {
    throw new LenderWaitAnswerError('windows');
  }
  const windows = body.windows.map(parseWindow);
  windows.forEach((w, i) => {
    if (w.windowDays !== LENDER_WAIT_WINDOWS[i]) throw new LenderWaitAnswerError(`windows[${i}].windowDays`);
  });
  return {
    chainId,
    lendingAsset: body.lendingAsset,
    collateralAsset: body.collateralAsset,
    notice: LENDER_WAIT_NOTICE,
    day: body.day === null ? null : count(body.day, 'day'),
    asOf: body.asOf === null ? null : count(body.asOf, 'asOf'),
    historyFrom: body.historyFrom === null ? null : count(body.historyFrom, 'historyFrom'),
    rule: parseRule(body.rule),
    windows,
  };
}
