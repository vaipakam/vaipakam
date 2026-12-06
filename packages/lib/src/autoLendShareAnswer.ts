/**
 * #4145 part 2a — the ONE shape of the Auto-lend share answer, and the ONE
 * rule that turns daily readings into the figure, shared by the index that
 * writes it and every app that reads it:
 *
 *   GET /lenders/auto-lend-share?chainId=&lendingAsset=0x..
 *     → {@link AutoLendShareAnswer}
 *
 * The figure: of the Auto-lend money in one lending asset, across all pairs,
 * the share that was lent, averaged over the last 30 days. Each day is one
 * reading of the market ledger (`getMarketLedger`): lent from slots divided
 * by lent from slots plus available. The ledger keeps one Available per
 * lending asset, because one lending balance serves every pair with a slot,
 * so there is no per-pair figure. Money in on-book offers is not in it (the
 * time-to-fill figure covers that).
 *
 * A day with no reading is left out, never filled in. A day whose reading
 * holds no Auto-lend money at all has no share and is counted on its own
 * line. Below {@link AUTO_LEND_SHARE_MIN_DAYS} days with a share the figure
 * is withheld. Past facts only: never a forecast, a rate or a ranking.
 *
 * The parser recomputes the share from the days the answer carries and
 * refuses an answer whose stated share differs, so the app never shows a
 * figure its own rows do not give. It is pure.
 */

export const AUTO_LEND_SHARE_NOTICE = 'past-facts-not-a-forecast';
export const AUTO_LEND_SHARE_SCOPE = 'auto-lend-money-all-pairs';
/** The window, in days. */
export const AUTO_LEND_SHARE_WINDOW_DAYS = 30;
/** Below this many days with a share in the window, no figure is shown. */
export const AUTO_LEND_SHARE_MIN_DAYS = 20;

/**
 *  - `shown`: enough days; the share is stated.
 *  - `withheld`: fewer days with a share than the minimum; the days only.
 *  - `not-computed`: no reading of this asset in the window.
 *  - `stale`: the latest reading is older than the capture should leave it;
 *    no figure, because the missing days are not known to be quiet.
 */
export type AutoLendShareState = 'shown' | 'withheld' | 'not-computed' | 'stale';

/** One day's reading. Amounts are the token's base units as decimal strings. */
export interface AutoLendShareDay {
  /** UTC day number of the block's time. */
  day: number;
  blockNumber: number;
  blockAt: number;
  /** False when the block was a step back from the tip, not one the chain called settled. */
  blockSettled: boolean;
  lentFromSlots: string;
  available: string;
}

export interface AutoLendShareAnswer {
  chainId: number;
  lendingAsset: string;
  notice: typeof AUTO_LEND_SHARE_NOTICE;
  scope: typeof AUTO_LEND_SHARE_SCOPE;
  windowDays: number;
  minDays: number;
  state: AutoLendShareState;
  reason: 'not-enough-activity' | null;
  /** Days in the window with a reading that held Auto-lend money. */
  daysCounted: number;
  /** Days in the window with a reading that held none (no share that day). */
  daysWithoutMoney: number;
  /** The mean of the daily shares in basis points, rounded down; null unless shown. */
  shareBps: number | null;
  /** The readings in the window, oldest first. */
  days: AutoLendShareDay[];
}

export class AutoLendShareAnswerError extends Error {
  /** The part of the answer that failed. */
  readonly part: string;
  constructor(part: string) {
    super(`auto-lend share answer: bad ${part}`);
    this.name = 'AutoLendShareAnswerError';
    this.part = part;
  }
}

const UINT = /^(0|[1-9][0-9]*)$/;
const ADDRESS = /^0x[0-9a-f]{40}$/;
const PPM = 1_000_000n;

/**
 * The rule. Each day with money: its share in parts per million, rounded
 * down; the figure is their mean in basis points, rounded down. Days with no
 * money carry no share and are not in the mean.
 */
export function autoLendShareOf(days: readonly Pick<AutoLendShareDay, 'lentFromSlots' | 'available'>[]): {
  daysCounted: number;
  daysWithoutMoney: number;
  shareBps: number | null;
} {
  let sumPpm = 0n;
  let counted = 0;
  for (const d of days) {
    const lent = BigInt(d.lentFromSlots);
    const total = lent + BigInt(d.available);
    if (total === 0n) continue;
    sumPpm += (lent * PPM) / total;
    counted++;
  }
  return {
    daysCounted: counted,
    daysWithoutMoney: days.length - counted,
    shareBps: counted === 0 ? null : Number(sumPpm / BigInt(counted) / 100n),
  };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const count = (v: unknown, part: string): number => {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) throw new AutoLendShareAnswerError(part);
  return v;
};
const amount = (v: unknown, part: string): string => {
  if (typeof v !== 'string' || !UINT.test(v) || v.length > 78) throw new AutoLendShareAnswerError(part);
  return v;
};

function parseDay(v: unknown, i: number): AutoLendShareDay {
  const p = `days[${i}]`;
  if (!isObj(v)) throw new AutoLendShareAnswerError(p);
  if (typeof v.blockSettled !== 'boolean') throw new AutoLendShareAnswerError(`${p}.blockSettled`);
  return {
    day: count(v.day, `${p}.day`),
    blockNumber: count(v.blockNumber, `${p}.blockNumber`),
    blockAt: count(v.blockAt, `${p}.blockAt`),
    blockSettled: v.blockSettled,
    lentFromSlots: amount(v.lentFromSlots, `${p}.lentFromSlots`),
    available: amount(v.available, `${p}.available`),
  };
}

/** Parse an `/lenders/auto-lend-share` answer, checked against the request when `want` is given. */
export function parseAutoLendShareAnswer(
  body: unknown,
  want?: { chainId: number; lendingAsset: string },
): AutoLendShareAnswer {
  if (!isObj(body)) throw new AutoLendShareAnswerError('body');
  if (body.notice !== AUTO_LEND_SHARE_NOTICE) throw new AutoLendShareAnswerError('notice');
  if (body.scope !== AUTO_LEND_SHARE_SCOPE) throw new AutoLendShareAnswerError('scope');
  const chainId = count(body.chainId, 'chainId');
  if (typeof body.lendingAsset !== 'string' || !ADDRESS.test(body.lendingAsset)) {
    throw new AutoLendShareAnswerError('lendingAsset');
  }
  if (want) {
    if (want.chainId !== chainId) throw new AutoLendShareAnswerError('chainId');
    if (want.lendingAsset.toLowerCase() !== body.lendingAsset) throw new AutoLendShareAnswerError('lendingAsset');
  }
  const windowDays = count(body.windowDays, 'windowDays');
  const minDays = count(body.minDays, 'minDays');
  if (minDays > windowDays) throw new AutoLendShareAnswerError('minDays');
  if (!Array.isArray(body.days) || body.days.length > windowDays) throw new AutoLendShareAnswerError('days');
  const days = body.days.map(parseDay);
  days.forEach((d, i) => {
    if (i > 0 && d.day <= days[i - 1]!.day) throw new AutoLendShareAnswerError(`days[${i}].day`);
  });
  if (days.length > 0 && days[days.length - 1]!.day - days[0]!.day >= windowDays) {
    throw new AutoLendShareAnswerError('days');
  }
  const state = body.state;
  if (state !== 'shown' && state !== 'withheld' && state !== 'not-computed' && state !== 'stale') {
    throw new AutoLendShareAnswerError('state');
  }
  const rule = autoLendShareOf(days);
  if (count(body.daysCounted, 'daysCounted') !== rule.daysCounted) throw new AutoLendShareAnswerError('daysCounted');
  if (count(body.daysWithoutMoney, 'daysWithoutMoney') !== rule.daysWithoutMoney) {
    throw new AutoLendShareAnswerError('daysWithoutMoney');
  }
  // Each state is what the days give it; `stale` is the server's reading of
  // the clock, and states no figure whatever the days hold.
  if (state === 'not-computed' && days.length !== 0) throw new AutoLendShareAnswerError('state');
  if (state === 'shown' && rule.daysCounted < minDays) throw new AutoLendShareAnswerError('state');
  if (state === 'withheld' && (days.length === 0 || rule.daysCounted >= minDays)) throw new AutoLendShareAnswerError('state');
  if (body.reason !== (state === 'withheld' ? 'not-enough-activity' : null)) throw new AutoLendShareAnswerError('reason');
  const shareBps = body.shareBps === null ? null : count(body.shareBps, 'shareBps');
  if (shareBps !== (state === 'shown' ? rule.shareBps : null)) throw new AutoLendShareAnswerError('shareBps');
  return {
    chainId,
    lendingAsset: body.lendingAsset,
    notice: AUTO_LEND_SHARE_NOTICE,
    scope: AUTO_LEND_SHARE_SCOPE,
    windowDays,
    minDays,
    state,
    reason: state === 'withheld' ? 'not-enough-activity' : null,
    daysCounted: rule.daysCounted,
    daysWithoutMoney: rule.daysWithoutMoney,
    shareBps,
    days,
  };
}
