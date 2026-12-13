/**
 * #3751 — the ONE shape of the public rate curve answers, shared by the
 * index that writes them and every app that reads them:
 *
 *   GET /rates/curve          → {@link RateCurveAnswer}
 *   GET /rates/curve/history  → {@link RateCurveHistoryAnswer}
 *
 * The index types its responses against these interfaces, and the readers
 * parse through {@link parseRateCurveAnswer} / {@link parseRateCurveHistoryAnswer}.
 * The two sides drifted once (the index stated `interestNotYetCounted` and
 * `withheldReasons`, a reader expected `interestNotCounted` and refused any
 * list it did not name, so every answer was refused); with one module the
 * field names exist once, and the index's tests run its real output through
 * these parsers.
 *
 * Each answer carries two halves, labelled apart and never blended: the
 * outside rate reference's term average and the platform's own repaid loans
 * under the stated rule. Every figure is an observed average of what
 * happened, never advice, a forecast or an offer; `notice` says so.
 *
 * The parsers refuse an answer that is not exactly this shape by throwing
 * {@link RateCurveAnswerError} naming the part that failed, so a malformed
 * answer is stated as a failure and never rendered as a figure. They are
 * pure: no network, no clock, no address checksumming (an app that wants a
 * checksummed address converts the lower-case one it receives).
 */

/** The sentence-free notice key every answer carries; a page renders it as
 *  "observed averages, not advice, a forecast or an offer". */
export const RATE_CURVE_NOTICE = 'observed-averages-not-advice-forecast-or-offer';

/** The reference half's state when the deployment names no rate reference:
 *  the half carries no figure. */
export const RATE_REFERENCE_NOT_PUBLISHED = 'not-published';

/**
 * Every state the reference half is written with. Only `available` carries
 * figures; every other state says why there is none.
 *
 *   available      the reference answered a term average for the point
 *   unavailable    the reference follows the asset but has no term average
 *                  for the point now (too few readings, a stale or held
 *                  series); `weightBps` is still its setting
 *   no-series      the reference follows no series for the asset
 *   not-published  the deployment names no rate reference
 *   unread         the index could not read the reference for the day
 *   not-recorded   no reading was taken for the day (a day before the
 *                  reading existed, a backfilled day, or a point the index
 *                  has no row for)
 */
export const RATE_REFERENCE_STATES = {
  available: 'available',
  unavailable: 'unavailable',
  noSeries: 'no-series',
  notPublished: RATE_REFERENCE_NOT_PUBLISHED,
  unread: 'unread',
  notRecorded: 'not-recorded',
} as const;

/** The market state the reference answers with at the reading
 *  (`unusual(asset)`): `unusual` when its 24-hour average sits further from
 *  its 30-day average than its setting allows, `not-known` when either
 *  average is missing. */
export type RateReferenceUnusual = 'calm' | 'unusual' | 'not-known';

/** The two halves' source labels. */
export const RATE_CURVE_REFERENCE_SOURCE = 'outside-rate-reference';
export const RATE_CURVE_OWN_LOANS_SOURCE = 'platform-repaid-loans';

/** A point's loan durations in days, inclusive; a null end is open. */
export type RateCurveTermRange = readonly [number, number | null];

/** The rule's named lists. Every other key of the rule is a scalar setting. */
export const RATE_CURVE_RULE_LISTS = [
  'excludes',
  'interestSources',
  'interestNotYetCounted',
  'withheldReasons',
  'points',
] as const;

/** One curve point as the rule states it. */
export interface RateCurveRulePoint {
  days: number;
  termRange: RateCurveTermRange;
  lookbackDays: number;
}

/** A scalar setting of the rule (a count, a basis-point figure, a name). */
export type RateCurveSettingValue = string | number | boolean;

/**
 * The rule as the index writes it: the named lists and `provisional`, plus
 * scalar settings under their own names. The index's `ruleStatement()` is
 * typed against this; a list it adds must be added to
 * {@link RATE_CURVE_RULE_LISTS} or the parser refuses it as a setting.
 */
export interface RateCurveRuleWire {
  provisional: boolean;
  /** What the rule leaves out, as names. */
  excludes: readonly string[];
  /** The events whose interest is counted as the weight. */
  interestSources: readonly string[];
  /** Settlements whose interest the rule cannot separate yet, so it is not
   *  counted. */
  interestNotYetCounted: readonly string[];
  /** Every reason a point may be withheld for; a withheld point names one. */
  withheldReasons: readonly string[];
  points: readonly RateCurveRulePoint[];
}

/** The rule as a reader receives it: the lists by name, the scalar settings
 *  in the index's order. */
export interface RateCurveRule {
  settings: { key: string; value: RateCurveSettingValue }[];
  provisional: boolean;
  excludes: string[];
  interestSources: string[];
  interestNotYetCounted: string[];
  withheldReasons: string[];
  points: RateCurveRulePoint[];
}

export interface RateCurveReferenceFigure {
  /** One of {@link RATE_REFERENCE_STATES}, as the index wrote it. */
  state: string;
  /** The term average, basis points of annual rate, rounded down. */
  valueBps: number | null;
  /** Its 24-hour half. */
  a24Bps: number | null;
  /** Its long half, only when that half is the 90-day average. */
  a90Bps: number | null;
  /** The weight on the 24-hour average, in basis points of one. */
  weightBps: number | null;
  /** Its long half whatever the window (90 days, else the longest available
   *  of 60 and 30); null when the term average used none. These five are
   *  optional in the type so a hand-built figure (a fixture) need not name
   *  them; the parser always fills them, null when an older index omits
   *  them. */
  longBps?: number | null;
  /** That long half's window in days. */
  longWindowDays?: number | null;
  /** The market state at the reading; null when no reading is held. */
  unusual?: RateReferenceUnusual | null;
  /** The read block's time (unix seconds) and number; null with no reading. */
  readAt?: number | null;
  block?: number | null;
}

export interface RateCurveReferenceTerm extends RateCurveReferenceFigure {
  days: number;
}

export type RateCurveOwnState = 'shown' | 'withheld' | 'not-computed';

/** Loans the counting rule left out of a point, by cause. */
export interface RateCurveLeftOut {
  /** Loans whose lender and borrower were one address at opening. */
  oneAddress: number;
  /** Loans whose opening parties the index could not establish. */
  openingPartiesUnknown: number;
}

export interface RateCurveOwnFigure {
  state: RateCurveOwnState;
  /** Why a point is withheld: one of the rule's `withheldReasons`. Null
   *  unless withheld. */
  reason: string | null;
  p25Bps: number | null;
  medianBps: number | null;
  p75Bps: number | null;
  loans: number;
  lenders: number;
  borrowers: number;
  /** Null when the point was never computed: nothing was counted, so
   *  nothing was left out of a count. */
  leftOut: RateCurveLeftOut | null;
}

export interface RateCurveOwnTerm extends RateCurveOwnFigure {
  days: number;
  termRange: RateCurveTermRange;
  lookbackDays: number;
}

/** `GET /rates/curve` as the index writes it. */
export interface RateCurveAnswerWire<Rule = RateCurveRuleWire> {
  chainId: number;
  /** Lower-case address. */
  asset: string;
  notice: string;
  /** False when the index has never computed this asset. */
  computed: boolean;
  /** The UTC day the figures are for, as a day number (days since the Unix
   *  epoch); null when never computed. */
  day: number | null;
  /** When the index computed them, in Unix seconds; null when never. */
  asOf: number | null;
  reference: { source: string; terms: RateCurveReferenceTerm[] };
  ownLoans: { source: string; rule: Rule; terms: RateCurveOwnTerm[] };
}

/** `GET /rates/curve` as a reader receives it. */
export type RateCurveAnswer = RateCurveAnswerWire<RateCurveRule>;

export interface RateCurveHistoryRow {
  /** The UTC day, as a day number. */
  day: number;
  reference: RateCurveReferenceFigure;
  ownLoans: RateCurveOwnFigure;
}

/** `GET /rates/curve/history` as the index writes it. */
export interface RateCurveHistoryAnswerWire<Rule = RateCurveRuleWire> {
  chainId: number;
  asset: string;
  /** The curve point (its term in days). */
  days: number;
  termRange: RateCurveTermRange;
  lookbackDays: number;
  notice: string;
  rule: Rule;
  /** Only the days the index has written. A missing day is one not filled
   *  yet, never a zero. */
  rows: RateCurveHistoryRow[];
}

/** `GET /rates/curve/history` as a reader receives it; rows newest first. */
export type RateCurveHistoryAnswer = RateCurveHistoryAnswerWire<RateCurveRule>;

/** What a reader asked for; an answer about anything else is refused. */
export interface RateCurveScope {
  chainId: number;
  asset: string;
}

/** An answer not in the shared shape. `what` names the part that failed. */
export class RateCurveAnswerError extends Error {
  readonly what: string;
  constructor(what: string) {
    super(`The rate curve answer is not in the expected shape (${what}).`);
    this.name = 'RateCurveAnswerError';
    this.what = what;
  }
}

type Obj = Record<string, unknown>;

function bad(what: string): never {
  throw new RateCurveAnswerError(what);
}

function obj(v: unknown, what: string): Obj {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) bad(what);
  return v as Obj;
}

function arr(v: unknown, what: string): unknown[] {
  if (!Array.isArray(v)) bad(what);
  return v;
}

function numOrNull(v: unknown, what: string): number | null {
  if (v === null) return null;
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  return bad(what);
}

function num(v: unknown, what: string): number {
  const n = numOrNull(v, what);
  if (n === null) bad(what);
  return n;
}

/** A whole count, zero or more. */
function count(v: unknown, what: string): number {
  const n = num(v, what);
  if (!Number.isInteger(n) || n < 0) bad(what);
  return n;
}

function strOrNull(v: unknown, what: string): string | null {
  if (v === null) return null;
  if (typeof v === 'string') return v;
  return bad(what);
}

function str(v: unknown, what: string): string {
  const s = strOrNull(v, what);
  if (s === null) bad(what);
  return s;
}

function strings(v: unknown, what: string): string[] {
  return arr(v, what).map((x, i) => str(x, `${what} ${i}`));
}

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

function address(v: unknown, what: string): string {
  if (typeof v !== 'string' || !ADDRESS_RE.test(v)) bad(what);
  return v.toLowerCase();
}

function termRange(v: unknown, what: string): RateCurveTermRange {
  const a = arr(v, what);
  if (a.length !== 2) bad(what);
  const min = num(a[0], `${what} start`);
  const max = numOrNull(a[1], `${what} end`);
  if (min < 0 || (max !== null && max < min)) bad(what);
  return [min, max];
}

function rulePoint(v: unknown, what: string): RateCurveRulePoint {
  const o = obj(v, what);
  return {
    days: count(o.days, `${what} days`),
    termRange: termRange(o.termRange, `${what} range`),
    lookbackDays: count(o.lookbackDays, `${what} look-back`),
  };
}

const RULE_NAMED = new Set<string>(['provisional', ...RATE_CURVE_RULE_LISTS]);

/** The rule: every named list required, every other key a scalar setting.
 *  A nested value under a name this module does not know is refused rather
 *  than half-stated. */
export function parseRateCurveRule(v: unknown): RateCurveRule {
  const o = obj(v, 'rule');
  const settings = Object.entries(o)
    .filter(([key]) => !RULE_NAMED.has(key))
    .map(([key, value]) => {
      if (typeof value === 'string' || typeof value === 'boolean') return { key, value };
      if (typeof value === 'number' && Number.isFinite(value)) return { key, value };
      return bad(`rule setting ${key}`);
    });
  if (typeof o.provisional !== 'boolean') bad('rule provisional');
  return {
    settings,
    provisional: o.provisional,
    excludes: strings(o.excludes, 'rule excludes'),
    interestSources: strings(o.interestSources, 'rule interest sources'),
    interestNotYetCounted: strings(o.interestNotYetCounted, 'rule interest not yet counted'),
    withheldReasons: strings(o.withheldReasons, 'rule withheld reasons'),
    points: arr(o.points, 'rule points').map((p, i) => rulePoint(p, `rule point ${i}`)),
  };
}

function referenceFigure(o: Obj, what: string): RateCurveReferenceFigure {
  return {
    state: str(o.state, `${what} state`),
    valueBps: numOrNull(o.valueBps, `${what} value`),
    a24Bps: numOrNull(o.a24Bps, `${what} 24-hour average`),
    a90Bps: numOrNull(o.a90Bps, `${what} 90-day average`),
    weightBps: numOrNull(o.weightBps, `${what} weight`),
    // Added with the reading (#3751); an older index omits them.
    longBps: numOrNull(o.longBps ?? null, `${what} long average`),
    longWindowDays: numOrNull(o.longWindowDays ?? null, `${what} long window`),
    unusual: unusualOrNull(o.unusual ?? null, `${what} unusual`),
    readAt: numOrNull(o.readAt ?? null, `${what} read time`),
    block: numOrNull(o.block ?? null, `${what} read block`),
  };
}

function unusualOrNull(v: unknown, what: string): RateReferenceUnusual | null {
  if (v === null) return null;
  if (v === 'calm' || v === 'unusual' || v === 'not-known') return v;
  return bad(what);
}

function ownFigure(o: Obj, what: string, rule: RateCurveRule): RateCurveOwnFigure {
  const state = o.state;
  if (state !== 'shown' && state !== 'withheld' && state !== 'not-computed') bad(`${what} state`);
  const reason = strOrNull(o.reason, `${what} reason`);
  // A withheld point names one of the rule's reasons; no other point names
  // one, so a reason never reads as attached to a figure.
  if (state === 'withheld' ? reason === null || !rule.withheldReasons.includes(reason) : reason !== null)
    bad(`${what} reason`);
  let leftOut: RateCurveLeftOut | null = null;
  if (o.leftOut !== undefined && o.leftOut !== null) {
    const l = obj(o.leftOut, `${what} left out`);
    leftOut = {
      oneAddress: count(l.oneAddress, `${what} left out one address`),
      openingPartiesUnknown: count(l.openingPartiesUnknown, `${what} left out parties unknown`),
    };
  } else if (state !== 'not-computed') {
    // A computed point states what its count left out, even when zero.
    bad(`${what} left out`);
  }
  const f: RateCurveOwnFigure = {
    state,
    reason,
    p25Bps: numOrNull(o.p25Bps, `${what} lower quartile`),
    medianBps: numOrNull(o.medianBps, `${what} median`),
    p75Bps: numOrNull(o.p75Bps, `${what} upper quartile`),
    loans: count(o.loans, `${what} loans`),
    lenders: count(o.lenders, `${what} lenders`),
    borrowers: count(o.borrowers, `${what} borrowers`),
    leftOut,
  };
  // A shown point carries all three figures in order; a point that is not
  // shown carries none, so nothing renders a figure the index did not give.
  const figures = [f.p25Bps, f.medianBps, f.p75Bps];
  if (f.state === 'shown') {
    if (figures.some((x) => x === null)) bad(`${what} is shown without its figures`);
    if (!(f.p25Bps! <= f.medianBps! && f.medianBps! <= f.p75Bps!)) bad(`${what} figures out of order`);
  } else if (figures.some((x) => x !== null)) {
    bad(`${what} is ${f.state} but carries a figure`);
  }
  return f;
}

function checkScope(chainId: number, asset: string, want: RateCurveScope | undefined, what: string) {
  if (want && (chainId !== want.chainId || asset !== want.asset.toLowerCase())) bad(what);
}

/** `GET /rates/curve`. With `want`, an answer about another network or
 *  asset is refused. */
export function parseRateCurveAnswer(body: unknown, want?: RateCurveScope): RateCurveAnswer {
  const o = obj(body, 'answer');
  const chainId = count(o.chainId, 'chainId');
  const asset = address(o.asset, 'asset');
  checkScope(chainId, asset, want, 'it describes another network or asset than the one asked for');
  if (typeof o.computed !== 'boolean') bad('computed');
  const ref = obj(o.reference, 'reference');
  const own = obj(o.ownLoans, 'ownLoans');
  const rule = parseRateCurveRule(own.rule);
  return {
    chainId,
    asset,
    notice: str(o.notice, 'notice'),
    computed: o.computed,
    day: numOrNull(o.day, 'day'),
    asOf: numOrNull(o.asOf, 'asOf'),
    reference: {
      source: str(ref.source, 'reference source'),
      terms: arr(ref.terms, 'reference terms').map((t, i) => {
        const q = obj(t, `reference term ${i}`);
        return { days: count(q.days, `reference term ${i} days`), ...referenceFigure(q, `reference term ${i}`) };
      }),
    },
    ownLoans: {
      source: str(own.source, 'ownLoans source'),
      rule,
      terms: arr(own.terms, 'own-loans terms').map((t, i) => {
        const q = obj(t, `own-loans term ${i}`);
        return {
          days: count(q.days, `own-loans term ${i} days`),
          termRange: termRange(q.termRange, `own-loans term ${i} range`),
          lookbackDays: count(q.lookbackDays, `own-loans term ${i} look-back`),
          ...ownFigure(q, `own-loans term ${i}`, rule),
        };
      }),
    },
  };
}

/** `GET /rates/curve/history`. With `want`, an answer about another
 *  network, asset or term is refused. Rows come back newest first. */
export function parseRateCurveHistoryAnswer(
  body: unknown,
  want?: RateCurveScope & { days: number },
): RateCurveHistoryAnswer {
  const o = obj(body, 'history answer');
  const chainId = count(o.chainId, 'history chainId');
  const asset = address(o.asset, 'history asset');
  const days = count(o.days, 'history term');
  checkScope(chainId, asset, want, 'the history describes another network or asset than the one asked for');
  if (want && days !== want.days) bad('the history describes another term than the one asked for');
  const rule = parseRateCurveRule(o.rule);
  const rows = arr(o.rows, 'history rows').map((v, i) => {
    const r = obj(v, `history row ${i}`);
    return {
      day: count(r.day, `history row ${i} day`),
      reference: referenceFigure(obj(r.reference, `history row ${i} reference`), `history row ${i} reference`),
      ownLoans: ownFigure(obj(r.ownLoans, `history row ${i} own loans`), `history row ${i} own loans`, rule),
    };
  });
  rows.sort((x, y) => y.day - x.day);
  return {
    chainId,
    asset,
    days,
    termRange: termRange(o.termRange, 'history range'),
    lookbackDays: count(o.lookbackDays, 'history look-back'),
    notice: str(o.notice, 'history notice'),
    rule,
    rows,
  };
}
