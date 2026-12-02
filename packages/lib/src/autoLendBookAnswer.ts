/**
 * #4147 — the ONE shape of the Auto-lend book answer, and the ONE rule that
 * turns the slots and lending balances of a pair into ladder levels, shared
 * by the index that serves it and every app that reads it:
 *
 *   GET /market/auto-lend-book?chainId=&lendingAsset=0x..&collateralAsset=0x..
 *     → {@link AutoLendBookAnswer}
 *
 * WHAT IT STATES. For one pair, per term range, what the Auto-lend slots
 * could lend at the time the answer is judged, by rate floor: the amount, how
 * many slots, how much of it also consents to the instant market, and the
 * longest terms of the slots in the level. No lender is named; an answer
 * counts lenders only.
 *
 * THE RULE ({@link autoLendRanges}), from the contracts' own figures:
 *   - A slot's room is its unused exposure (`maxExposure - live`), zero while
 *     inactive, once its fill window has closed (one day before its
 *     lend-until time, counted in UTC days as the market ledger counts it) or
 *     when below its smallest fill.
 *   - A slot fills any term from one day to its longest: the lesser of its
 *     own longest term, 365 days (a slot never fills a multi-year term) and
 *     the whole days left before its lend-until time. So it appears in every
 *     range whose shortest term is within its longest, and each level says
 *     which longest terms it holds.
 *   - One lending balance serves all its owner's slots on every pair. On a
 *     pair and range the balance is counted ONCE: it goes to the owner's
 *     slots there lowest rate floor first, each taking the lesser of its room
 *     and what is left, and a slot whose share would be below its smallest
 *     fill takes nothing. The contract serves whichever fill comes first, so
 *     this is the stated allocation of the figure, not a promise of order
 *     ({@link AUTO_LEND_BOOK_ALLOCATION}).
 *   - A slot linked to a market rate lends at the higher of its floor and the
 *     linked rate; its level shows the floor and says "at least".
 *   - The same money appears in every range the slot serves: ranges are
 *     separate views, never summed.
 *
 * Facts only: the amounts are what the last recorded events state, judged at
 * `judgedAt`, never a forecast, a ranking or advice. Whether slots fill at all
 * also depends on the Auto-lend and instant-market switches, which the app
 * reads from the chain and states beside the figures.
 */

export const AUTO_LEND_BOOK_NOTICE = 'facts-as-of-block';
export const AUTO_LEND_BOOK_SOURCE = 'market-ledger-events';
export const AUTO_LEND_BOOK_ALLOCATION = 'balance-counted-once-lowest-floor-first';

/** The longest term a slot fills (days). */
export const SLOT_MAX_TERM_DAYS = 365;
/** A slot's window closes this long before its lend-until time. */
export const MIN_LEND_WINDOW_SEC = 86_400;
/** A slot's room is held at this, as the market ledger holds it. */
export const SLOT_ROOM_CAP = (1n << 128n) - 1n;

/** The term ranges, in days. `maxDays` null = no upper bound. */
export const TERM_RANGES = [
  { key: 'd1-7', minDays: 1, maxDays: 7 },
  { key: 'd8-30', minDays: 8, maxDays: 30 },
  { key: 'd31-90', minDays: 31, maxDays: 90 },
  { key: 'd91-180', minDays: 91, maxDays: 180 },
  { key: 'd181-365', minDays: 181, maxDays: 365 },
  { key: 'd366-plus', minDays: 366, maxDays: null },
] as const;
export type TermRangeKey = (typeof TERM_RANGES)[number]['key'];

/** The range holding a term of `days`. */
export function termRangeOf(days: number): TermRangeKey {
  for (const r of TERM_RANGES) if (r.maxDays === null || days <= r.maxDays) return r.key;
  return 'd366-plus';
}

/** One slot as the book holds it. Amounts in base units. */
export interface BookSlot {
  owner: string;
  slot: number;
  minRateBps: number;
  /** Linked to a market rate: lends at the higher of the floor and that rate. */
  linked: boolean;
  maxExposure: bigint;
  live: bigint;
  minFill: bigint;
  maxDurationDays: number;
  /** Seconds; 0 = none. */
  lendUntil: number;
  /** Consents to fill instant-market borrows under its current terms. */
  instant: boolean;
}

export interface AutoLendLevel {
  rateBps: number;
  /** A linked slot is in the level: it lends at this floor or a higher linked rate. */
  atLeast: boolean;
  amount: string;
  slots: number;
  /** The part of `amount` whose slots consent to the instant market. */
  instantAmount: string;
  instantSlots: number;
  /** The shortest and longest of the slots' longest terms, in days. */
  longestMinDays: number;
  longestMaxDays: number;
}

export interface AutoLendRange {
  key: TermRangeKey;
  minDays: number;
  maxDays: number | null;
  /** Levels by rate, lowest first; at one rate a plain floor before a linked one. */
  levels: AutoLendLevel[];
  total: string;
  /** Distinct lenders with money in this range's levels. */
  lenders: number;
  /** Active slots that serve this range but have nothing to lend now (no
   *  balance left for them, or below their smallest fill). */
  idleSlots: number;
}

export interface AutoLendBookAnswer {
  chainId: number;
  lendingAsset: string;
  collateralAsset: string;
  notice: typeof AUTO_LEND_BOOK_NOTICE;
  source: typeof AUTO_LEND_BOOK_SOURCE;
  allocation: typeof AUTO_LEND_BOOK_ALLOCATION;
  /** The block the book's events are known through, and the latest chain
   *  time the index holds at or below it (null when it holds none). */
  asOf: { block: number; chainTime: number | null };
  /** The time windows and terms were judged at (seconds). */
  judgedAt: number;
  /** The index's caught-up time is older than it should be: figures may miss later events. */
  indexBehind: boolean;
  /** Active slots on the pair. */
  activeSlots: number;
  ranges: AutoLendRange[];
}

/** UTC day number as the market ledger counts it (day 1 = 1970-01-01). */
const dayOf = (t: number) => Math.floor(t / 86_400) + 1;

/** A slot's room at `at`: zero once its window has closed or below its smallest fill. */
export function slotRoomAt(s: BookSlot, at: number): bigint {
  if (s.lendUntil > 0) {
    const closes = Math.max(s.lendUntil - MIN_LEND_WINDOW_SEC, 0);
    if (dayOf(closes) < dayOf(at)) return 0n;
  }
  const r = s.maxExposure > s.live ? s.maxExposure - s.live : 0n;
  if (r === 0n || r < s.minFill) return 0n;
  return r > SLOT_ROOM_CAP ? SLOT_ROOM_CAP : r;
}

/** The longest term (days) a slot could fill at `at`; 0 = none. */
export function slotLongestAt(s: BookSlot, at: number): number {
  let longest = Math.min(s.maxDurationDays, SLOT_MAX_TERM_DAYS);
  if (s.lendUntil > 0) longest = Math.min(longest, Math.floor((s.lendUntil - at) / 86_400));
  return Math.max(longest, 0);
}

interface Share {
  slot: BookSlot;
  longest: number;
  amount: bigint;
}

/**
 * The ladder ranges for one pair at `at`, from its active slots and their
 * owners' lending balances (a missing balance is zero).
 */
export function autoLendRanges(
  slots: readonly BookSlot[],
  balances: ReadonlyMap<string, bigint>,
  at: number,
): AutoLendRange[] {
  const priced = slots.map((s) => ({ slot: s, room: slotRoomAt(s, at), longest: slotLongestAt(s, at) }));
  return TERM_RANGES.map((range) => {
    const serving = priced.filter((p) => p.longest >= range.minDays);
    const byOwner = new Map<string, typeof serving>();
    for (const p of serving) {
      const list = byOwner.get(p.slot.owner) ?? [];
      list.push(p);
      byOwner.set(p.slot.owner, list);
    }
    const shares: Share[] = [];
    let idle = 0;
    const lenders = new Set<string>();
    for (const [owner, list] of byOwner) {
      list.sort((a, b) => a.slot.minRateBps - b.slot.minRateBps || a.slot.slot - b.slot.slot);
      let left = balances.get(owner) ?? 0n;
      for (const p of list) {
        let amount = p.room < left ? p.room : left;
        if (amount === 0n || amount < p.slot.minFill) amount = 0n;
        if (amount === 0n) {
          idle++;
          continue;
        }
        left -= amount;
        lenders.add(owner);
        shares.push({ slot: p.slot, longest: p.longest, amount });
      }
    }
    const levels = new Map<string, AutoLendLevel & { sum: bigint; instantSum: bigint }>();
    for (const sh of shares) {
      const key = `${sh.slot.minRateBps}:${sh.slot.linked ? 1 : 0}`;
      const lv = levels.get(key) ?? {
        rateBps: sh.slot.minRateBps,
        atLeast: sh.slot.linked,
        amount: '0',
        slots: 0,
        instantAmount: '0',
        instantSlots: 0,
        longestMinDays: sh.longest,
        longestMaxDays: sh.longest,
        sum: 0n,
        instantSum: 0n,
      };
      lv.sum += sh.amount;
      lv.slots++;
      if (sh.slot.instant) {
        lv.instantSum += sh.amount;
        lv.instantSlots++;
      }
      lv.longestMinDays = Math.min(lv.longestMinDays, sh.longest);
      lv.longestMaxDays = Math.max(lv.longestMaxDays, sh.longest);
      levels.set(key, lv);
    }
    const out = [...levels.values()]
      .sort((a, b) => a.rateBps - b.rateBps || Number(a.atLeast) - Number(b.atLeast))
      .map(({ sum, instantSum, ...lv }) => ({ ...lv, amount: sum.toString(), instantAmount: instantSum.toString() }));
    const total = shares.reduce((t, s) => t + s.amount, 0n);
    return {
      key: range.key,
      minDays: range.minDays,
      maxDays: range.maxDays,
      levels: out,
      total: total.toString(),
      lenders: lenders.size,
      idleSlots: idle,
    };
  });
}

export class AutoLendBookAnswerError extends Error {
  /** The part of the answer that failed. */
  readonly part: string;
  constructor(part: string) {
    super(`auto-lend book answer: bad ${part}`);
    this.name = 'AutoLendBookAnswerError';
    this.part = part;
  }
}

const UINT = /^(0|[1-9][0-9]*)$/;
const ADDRESS = /^0x[0-9a-f]{40}$/;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const count = (v: unknown, part: string): number => {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) throw new AutoLendBookAnswerError(part);
  return v;
};
const amount = (v: unknown, part: string): string => {
  if (typeof v !== 'string' || !UINT.test(v) || v.length > 78) throw new AutoLendBookAnswerError(part);
  return v;
};
const flag = (v: unknown, part: string): boolean => {
  if (typeof v !== 'boolean') throw new AutoLendBookAnswerError(part);
  return v;
};

function parseLevel(v: unknown, p: string, range: (typeof TERM_RANGES)[number]): AutoLendLevel {
  if (!isObj(v)) throw new AutoLendBookAnswerError(p);
  const rateBps = count(v.rateBps, `${p}.rateBps`);
  if (rateBps > 10_000) throw new AutoLendBookAnswerError(`${p}.rateBps`);
  const lv: AutoLendLevel = {
    rateBps,
    atLeast: flag(v.atLeast, `${p}.atLeast`),
    amount: amount(v.amount, `${p}.amount`),
    slots: count(v.slots, `${p}.slots`),
    instantAmount: amount(v.instantAmount, `${p}.instantAmount`),
    instantSlots: count(v.instantSlots, `${p}.instantSlots`),
    longestMinDays: count(v.longestMinDays, `${p}.longestMinDays`),
    longestMaxDays: count(v.longestMaxDays, `${p}.longestMaxDays`),
  };
  if (lv.slots === 0 || BigInt(lv.amount) === 0n) throw new AutoLendBookAnswerError(`${p}.amount`);
  if (lv.instantSlots > lv.slots || BigInt(lv.instantAmount) > BigInt(lv.amount)) {
    throw new AutoLendBookAnswerError(`${p}.instantAmount`);
  }
  if ((lv.instantSlots === 0) !== (BigInt(lv.instantAmount) === 0n)) throw new AutoLendBookAnswerError(`${p}.instantSlots`);
  if (
    lv.longestMinDays < range.minDays ||
    lv.longestMinDays > lv.longestMaxDays ||
    lv.longestMaxDays > SLOT_MAX_TERM_DAYS
  ) {
    throw new AutoLendBookAnswerError(`${p}.longestDays`);
  }
  return lv;
}

/** Parse an `/market/auto-lend-book` answer, checked against the request when `want` is given. */
export function parseAutoLendBookAnswer(
  body: unknown,
  want?: { chainId: number; lendingAsset: string; collateralAsset: string },
): AutoLendBookAnswer {
  if (!isObj(body)) throw new AutoLendBookAnswerError('body');
  if (body.notice !== AUTO_LEND_BOOK_NOTICE) throw new AutoLendBookAnswerError('notice');
  if (body.source !== AUTO_LEND_BOOK_SOURCE) throw new AutoLendBookAnswerError('source');
  if (body.allocation !== AUTO_LEND_BOOK_ALLOCATION) throw new AutoLendBookAnswerError('allocation');
  const chainId = count(body.chainId, 'chainId');
  const lendingAsset = body.lendingAsset;
  const collateralAsset = body.collateralAsset;
  if (typeof lendingAsset !== 'string' || !ADDRESS.test(lendingAsset)) throw new AutoLendBookAnswerError('lendingAsset');
  if (typeof collateralAsset !== 'string' || !ADDRESS.test(collateralAsset)) {
    throw new AutoLendBookAnswerError('collateralAsset');
  }
  if (want) {
    if (want.chainId !== chainId) throw new AutoLendBookAnswerError('chainId');
    if (want.lendingAsset.toLowerCase() !== lendingAsset) throw new AutoLendBookAnswerError('lendingAsset');
    if (want.collateralAsset.toLowerCase() !== collateralAsset) throw new AutoLendBookAnswerError('collateralAsset');
  }
  if (!isObj(body.asOf)) throw new AutoLendBookAnswerError('asOf');
  const asOf = {
    block: count(body.asOf.block, 'asOf.block'),
    chainTime: body.asOf.chainTime === null ? null : count(body.asOf.chainTime, 'asOf.chainTime'),
  };
  const judgedAt = count(body.judgedAt, 'judgedAt');
  if (asOf.chainTime !== null && judgedAt < asOf.chainTime) throw new AutoLendBookAnswerError('judgedAt');
  const activeSlots = count(body.activeSlots, 'activeSlots');
  if (!Array.isArray(body.ranges) || body.ranges.length !== TERM_RANGES.length) throw new AutoLendBookAnswerError('ranges');
  const ranges = body.ranges.map((v, i): AutoLendRange => {
    const range = TERM_RANGES[i]!;
    const p = `ranges[${i}]`;
    if (!isObj(v) || v.key !== range.key || v.minDays !== range.minDays || v.maxDays !== range.maxDays) {
      throw new AutoLendBookAnswerError(p);
    }
    if (!Array.isArray(v.levels)) throw new AutoLendBookAnswerError(`${p}.levels`);
    const levels = v.levels.map((l, j) => parseLevel(l, `${p}.levels[${j}]`, range));
    levels.forEach((l, j) => {
      const prev = levels[j - 1];
      if (prev && (l.rateBps < prev.rateBps || (l.rateBps === prev.rateBps && (prev.atLeast || !l.atLeast)))) {
        throw new AutoLendBookAnswerError(`${p}.levels[${j}].rateBps`);
      }
    });
    const total = amount(v.total, `${p}.total`);
    if (levels.reduce((t, l) => t + BigInt(l.amount), 0n) !== BigInt(total)) throw new AutoLendBookAnswerError(`${p}.total`);
    const lenders = count(v.lenders, `${p}.lenders`);
    const idleSlots = count(v.idleSlots, `${p}.idleSlots`);
    const slotCount = levels.reduce((t, l) => t + l.slots, 0);
    if ((lenders === 0) !== (levels.length === 0) || lenders > slotCount) throw new AutoLendBookAnswerError(`${p}.lenders`);
    if (slotCount + idleSlots > activeSlots) throw new AutoLendBookAnswerError(`${p}.idleSlots`);
    return { key: range.key, minDays: range.minDays, maxDays: range.maxDays, levels, total, lenders, idleSlots };
  });
  return {
    chainId,
    lendingAsset,
    collateralAsset,
    notice: AUTO_LEND_BOOK_NOTICE,
    source: AUTO_LEND_BOOK_SOURCE,
    allocation: AUTO_LEND_BOOK_ALLOCATION,
    asOf,
    judgedAt,
    indexBehind: flag(body.indexBehind, 'indexBehind'),
    activeSlots,
    ranges,
  };
}
