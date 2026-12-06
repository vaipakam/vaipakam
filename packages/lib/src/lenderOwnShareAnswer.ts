/**
 * #4145 part 2b — the ONE shape of a lender's own share of money lent, as the
 * statement states it, and the ONE rule that turns its daily samples into the
 * figure, shared by the index that computes it and every app that reads it:
 *
 *   GET /statements/{address}/lender-share?chainId=&from=&to=
 *     → {@link LenderOwnShareAnswer}
 *
 * The figure, per lending asset, over the statement's period: sampled once a
 * day at 00:00 UTC,
 *  - lent: the principal outstanding on the open loans (Active or in the
 *    fallback) whose lender position the wallet held at that moment;
 *  - waiting: the unfilled amounts of the wallet's open lender offers (both
 *    books), plus its lending balance while it had an active Auto-lend slot
 *    on the asset.
 * The share lent is the sum of lent over the sum of lent plus waiting, across
 * the days that held either. A day that held neither is not counted. A day
 * whose input cannot be read exactly is left out and counted by its reason,
 * never estimated.
 *
 * Past facts about the wallet's own money only: never a rate, a forecast, a
 * ranking or an income figure. The parser recomputes the share from the two
 * sums the answer carries and refuses an answer whose stated share differs,
 * so the app never shows a figure its own sums do not give. It is pure.
 */

export const LENDER_OWN_SHARE_NOTICE = 'past-facts-not-a-forecast';
export const LENDER_OWN_SHARE_RULE = 'daily-0000-utc-lent-over-lent-plus-waiting';

/**
 * Why a day, or one asset's day, is left out.
 *  - `index-not-past`: the index had not read the chain past that moment.
 *  - `loan-asset-unknown`: a loan the wallet held the lender side of that day
 *    has no readable opening, so its asset (and so whose figure it belongs
 *    to) is unknown; the day is left out for every asset.
 *  - `principal-after-match-not-read`: a loan's principal after an internal
 *    match was not read, so that asset's lent amount is unknown that day.
 *  - `holder-not-placed`: who held a loan's lender side or an open offer's
 *    position token at that moment is not known exactly (more than one wallet
 *    took a lender side in the same second and its token's transfers do not
 *    settle it, or an offer's token id is not recorded).
 *  - `loan-principal-unknown`: a held loan's principal is not stated by the
 *    events the index holds (its opening was not read).
 *  - `offer-amount-unknown`: an open offer's amount could not be read.
 */
export type LenderOwnShareLeftOutReason =
  | 'index-not-past'
  | 'loan-asset-unknown'
  | 'principal-after-match-not-read'
  | 'holder-not-placed'
  | 'loan-principal-unknown'
  | 'offer-amount-unknown';

export const LENDER_OWN_SHARE_LEFT_OUT_REASONS: readonly LenderOwnShareLeftOutReason[] = [
  'index-not-past',
  'loan-asset-unknown',
  'principal-after-match-not-read',
  'holder-not-placed',
  'loan-principal-unknown',
  'offer-amount-unknown',
];

/** Reasons that leave a whole day out (for every asset). */
export const WHOLE_DAY_REASONS: readonly LenderOwnShareLeftOutReason[] = [
  'index-not-past',
  'loan-asset-unknown',
];

export interface LeftOutCount {
  reason: LenderOwnShareLeftOutReason;
  days: number;
}

/** One lending asset's figure. Amounts are the token's base units as decimal strings. */
export interface LenderOwnShareAsset {
  lendingAsset: string;
  /** Days that held lent or waiting money in this asset. */
  daysCounted: number;
  /** The sum of the daily lent amounts over the counted days. */
  lentSum: string;
  /** The sum of the daily waiting amounts over the counted days. */
  waitingSum: string;
  /** lentSum / (lentSum + waitingSum) in basis points, rounded down; null when no day was counted. */
  shareBps: number | null;
  /** This asset's days left out (beyond the whole days left out), by reason. */
  daysLeftOut: LeftOutCount[];
}

export interface LenderOwnShareAnswer {
  chainId: number;
  wallet: string;
  /** The period, unix seconds: `from` inclusive, `to` exclusive. */
  from: number;
  to: number;
  notice: typeof LENDER_OWN_SHARE_NOTICE;
  rule: typeof LENDER_OWN_SHARE_RULE;
  /** The 00:00 UTC moments inside the period. */
  daysInPeriod: number;
  /** Whole days left out, for every asset, by reason. */
  daysLeftOut: LeftOutCount[];
  /** One row per lending asset the wallet had lent or waiting money in, by address. */
  assets: LenderOwnShareAsset[];
}

export class LenderOwnShareAnswerError extends Error {
  /** The part of the answer that failed. */
  readonly part: string;
  constructor(part: string) {
    super(`lender own share answer: bad ${part}`);
    this.name = 'LenderOwnShareAnswerError';
    this.part = part;
  }
}

/** The share lent in basis points, rounded down; null when nothing was counted. */
export function ownShareBps(lentSum: bigint, waitingSum: bigint): number | null {
  const all = lentSum + waitingSum;
  if (all === 0n) return null;
  return Number((lentSum * 10_000n) / all);
}

/** The 00:00 UTC moments in [from, to). */
export function dayMarks(from: number, to: number): number[] {
  const DAY = 86_400;
  const out: number[] = [];
  for (let t = Math.ceil(from / DAY) * DAY; t < to; t += DAY) out.push(t);
  return out;
}

const ADDRESS = /^0x[0-9a-f]{40}$/;
const UINT = /^(0|[1-9][0-9]*)$/;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function count(v: unknown, part: string): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) throw new LenderOwnShareAnswerError(part);
  return v;
}

function amount(v: unknown, part: string): bigint {
  if (typeof v !== 'string' || !UINT.test(v) || v.length > 78) throw new LenderOwnShareAnswerError(part);
  return BigInt(v);
}

function leftOut(v: unknown, part: string, allowed: readonly LenderOwnShareLeftOutReason[]): LeftOutCount[] {
  if (!Array.isArray(v)) throw new LenderOwnShareAnswerError(part);
  const seen = new Set<string>();
  return v.map((x, i) => {
    const p = `${part}[${i}]`;
    if (!isObj(x) || typeof x.reason !== 'string' || !allowed.includes(x.reason as LenderOwnShareLeftOutReason)) {
      throw new LenderOwnShareAnswerError(`${p}.reason`);
    }
    if (seen.has(x.reason)) throw new LenderOwnShareAnswerError(`${p}.reason`);
    seen.add(x.reason);
    const days = count(x.days, `${p}.days`);
    if (days === 0) throw new LenderOwnShareAnswerError(`${p}.days`);
    return { reason: x.reason as LenderOwnShareLeftOutReason, days };
  });
}

const sumDays = (l: readonly LeftOutCount[]) => l.reduce((a, x) => a + x.days, 0);

/** What a read asked for, checked against the answer. */
export interface LenderOwnShareScope {
  chainId: number;
  wallet: string;
  from: number;
  to: number;
}

/**
 * Check an answer and return it typed, or throw {@link LenderOwnShareAnswerError}
 * naming the part that failed. With `want`, the answer must be for that scope.
 */
export function parseLenderOwnShareAnswer(body: unknown, want?: LenderOwnShareScope): LenderOwnShareAnswer {
  if (!isObj(body)) throw new LenderOwnShareAnswerError('body');
  const chainId = count(body.chainId, 'chainId');
  if (typeof body.wallet !== 'string' || !ADDRESS.test(body.wallet)) throw new LenderOwnShareAnswerError('wallet');
  const from = count(body.from, 'from');
  const to = count(body.to, 'to');
  if (to <= from) throw new LenderOwnShareAnswerError('to');
  if (want) {
    if (want.chainId !== chainId) throw new LenderOwnShareAnswerError('chainId');
    if (want.wallet.toLowerCase() !== body.wallet) throw new LenderOwnShareAnswerError('wallet');
    if (want.from !== from) throw new LenderOwnShareAnswerError('from');
    if (want.to !== to) throw new LenderOwnShareAnswerError('to');
  }
  if (body.notice !== LENDER_OWN_SHARE_NOTICE) throw new LenderOwnShareAnswerError('notice');
  if (body.rule !== LENDER_OWN_SHARE_RULE) throw new LenderOwnShareAnswerError('rule');
  const daysInPeriod = count(body.daysInPeriod, 'daysInPeriod');
  if (daysInPeriod !== dayMarks(from, to).length) throw new LenderOwnShareAnswerError('daysInPeriod');
  const wholeLeftOut = leftOut(body.daysLeftOut, 'daysLeftOut', WHOLE_DAY_REASONS);
  const whole = sumDays(wholeLeftOut);
  if (whole > daysInPeriod) throw new LenderOwnShareAnswerError('daysLeftOut');
  if (!Array.isArray(body.assets)) throw new LenderOwnShareAnswerError('assets');
  const assetReasons = LENDER_OWN_SHARE_LEFT_OUT_REASONS.filter((r) => !WHOLE_DAY_REASONS.includes(r));
  let prev = '';
  const assets = body.assets.map((a, i): LenderOwnShareAsset => {
    const p = `assets[${i}]`;
    if (!isObj(a)) throw new LenderOwnShareAnswerError(p);
    if (typeof a.lendingAsset !== 'string' || !ADDRESS.test(a.lendingAsset) || a.lendingAsset <= prev) {
      throw new LenderOwnShareAnswerError(`${p}.lendingAsset`);
    }
    prev = a.lendingAsset;
    const daysCounted = count(a.daysCounted, `${p}.daysCounted`);
    const lent = amount(a.lentSum, `${p}.lentSum`);
    const waiting = amount(a.waitingSum, `${p}.waitingSum`);
    const own = leftOut(a.daysLeftOut, `${p}.daysLeftOut`, assetReasons);
    if (daysCounted + sumDays(own) + whole > daysInPeriod) throw new LenderOwnShareAnswerError(`${p}.days`);
    if ((daysCounted === 0) !== (lent + waiting === 0n)) throw new LenderOwnShareAnswerError(`${p}.daysCounted`);
    if (daysCounted === 0 && own.length === 0) throw new LenderOwnShareAnswerError(p);
    const share = ownShareBps(lent, waiting);
    if (a.shareBps !== share) throw new LenderOwnShareAnswerError(`${p}.shareBps`);
    return {
      lendingAsset: a.lendingAsset,
      daysCounted,
      lentSum: lent.toString(),
      waitingSum: waiting.toString(),
      shareBps: share,
      daysLeftOut: own,
    };
  });
  return {
    chainId,
    wallet: body.wallet,
    from,
    to,
    notice: LENDER_OWN_SHARE_NOTICE,
    rule: LENDER_OWN_SHARE_RULE,
    daysInPeriod,
    daysLeftOut: wholeLeftOut,
    assets,
  };
}
