/**
 * #4147 — the ONE shape of the lend book answer, and the ONE rule that turns
 * a pair's lending sources into ladder levels per term range, shared by the
 * index that serves it and every app that reads it:
 *
 *   GET /market/lend-book?chainId=&lendingAsset=0x..&collateralAsset=0x..
 *     → {@link LendBookAnswer}
 *
 * THREE SOURCES, each stated on its own and never merged into one figure by
 * the answer, all as the index last recorded them (`asOf`):
 *   - Auto-lend slots ({@link autoLendRanges}): what each slot could lend now.
 *   - On-book lender offers ({@link offerRanges}): each offer's unfilled
 *     amount, at its own term.
 *   - Signed lender offers (the same rule): each order's unfilled amount, at
 *     its own term. A signed order's money is checked only when it is taken.
 * No lender is named; the answer counts lenders, slots and offers only.
 *
 * THE AUTO-LEND RULE, from the contracts' own figures:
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
 * An offer sits in the range of its own term only. An offer linked to a market
 * rate is in its own "at least" level, like a linked slot; an offer whose link
 * was not recorded is read the same way, never as a fixed rate.
 *
 * Facts only: amounts are what the last recorded events state, judged at
 * `judgedAt`, never a forecast, a ranking or advice. Whether slots fill at all
 * also depends on the Auto-lend and instant-market switches, which the app
 * reads from the chain and states beside the figures. A source with more rows
 * than the read takes is answered `too-many`, never from part of it.
 */

export const AUTO_LEND_BOOK_NOTICE = 'facts-as-of-block';
export const LEND_BOOK_SOURCE = 'indexed-events';
export const AUTO_LEND_BOOK_ALLOCATION = 'balance-counted-once-lowest-floor-first';

/** The longest term a slot fills (days). */
export const SLOT_MAX_TERM_DAYS = 365;
/** A slot's window closes this long before its lend-until time. */
export const MIN_LEND_WINDOW_SEC = 86_400;
/** A slot's room is held at this, as the market ledger holds it. */
export const SLOT_ROOM_CAP = (1n << 128n) - 1n;
/** The collateral key a basket slot has on chain: the owner's basket slot on
 *  the lending asset, never a pair. */
export const BASKET_SLOT_COLLATERAL = '0x0000000000000000000000000000000000000000';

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

export interface OfferLevel {
  rateBps: number;
  /** The level's offers are linked to a market rate (or their link is not
   *  recorded): each lends at the higher of this floor and its linked rate. */
  atLeast: boolean;
  amount: string;
  count: number;
}

export interface OfferRange {
  key: TermRangeKey;
  minDays: number;
  maxDays: number | null;
  /** Levels by rate, lowest first; at one rate a fixed level before a linked one. */
  levels: OfferLevel[];
  total: string;
  count: number;
}

/** A source too large for the read: no figure rather than part of one. */
export interface TooMany {
  state: 'too-many';
  cap: number;
}
/** Signed lender orders a reorg rebuild kept whose fills and cancellations
 *  the index has not re-read yet. Any of them may already be filled or
 *  cancelled, so the signed source is not shown until the re-read is done:
 *  no figure rather than one that may count spent orders, or leave them out
 *  unsaid. Only the signed source can be in this state. */
export interface ReplayPending {
  state: 'replay-pending';
  /** How many such orders the source has in scope (at least one). */
  count: number;
}
export type AutoLendPart = { state: 'shown'; activeSlots: number; ranges: AutoLendRange[] } | TooMany;
export type OfferPart = { state: 'shown'; count: number; ranges: OfferRange[] } | TooMany | ReplayPending;

export interface LendBookAnswer {
  chainId: number;
  lendingAsset: string;
  collateralAsset: string;
  notice: typeof AUTO_LEND_BOOK_NOTICE;
  source: typeof LEND_BOOK_SOURCE;
  allocation: typeof AUTO_LEND_BOOK_ALLOCATION;
  /** The block the index's events are known through, and the latest chain
   *  time the index holds at or below it (null when it holds none). */
  asOf: { block: number; chainTime: number | null };
  /** The time windows, expiries and terms were judged at (seconds). */
  judgedAt: number;
  /** The index's caught-up time is older than it should be: figures may miss later events. */
  indexBehind: boolean;
  autoLend: AutoLendPart;
  offers: OfferPart;
  signed: OfferPart;
}

/** One open lender offer as a level row: its rate, term and unfilled amount. */
export interface OfferRow {
  rateBps: number;
  termDays: number;
  remaining: bigint;
  /** Linked to a market rate, or its link is not known: its rate is a floor. */
  linked: boolean;
}

/** The ranges for a list of offers: each in its own term's range, by rate. */
export function offerRanges(rows: readonly OfferRow[]): OfferRange[] {
  return TERM_RANGES.map((range) => {
    const byLevel = new Map<string, { rateBps: number; atLeast: boolean; amount: bigint; count: number }>();
    for (const r of rows) {
      if (r.remaining <= 0n || termRangeOf(r.termDays) !== range.key) continue;
      const key = `${r.rateBps}:${r.linked ? 1 : 0}`;
      const lv = byLevel.get(key) ?? { rateBps: r.rateBps, atLeast: r.linked, amount: 0n, count: 0 };
      lv.amount += r.remaining;
      lv.count++;
      byLevel.set(key, lv);
    }
    const levels = [...byLevel.values()]
      .sort((x, y) => x.rateBps - y.rateBps || Number(x.atLeast) - Number(y.atLeast))
      .map((lv) => ({ rateBps: lv.rateBps, atLeast: lv.atLeast, amount: lv.amount.toString(), count: lv.count }));
    return {
      key: range.key,
      minDays: range.minDays,
      maxDays: range.maxDays,
      levels,
      total: levels.reduce((t, l) => t + BigInt(l.amount), 0n).toString(),
      count: levels.reduce((t, l) => t + l.count, 0),
    };
  });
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

export class LendBookAnswerError extends Error {
  /** The part of the answer that failed. */
  readonly part: string;
  constructor(part: string) {
    super(`lend book answer: bad ${part}`);
    this.name = 'LendBookAnswerError';
    this.part = part;
  }
}

const UINT = /^(0|[1-9][0-9]*)$/;
const ADDRESS = /^0x[0-9a-f]{40}$/;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const count = (v: unknown, part: string): number => {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) throw new LendBookAnswerError(part);
  return v;
};
/**
 * The most digits an amount in a book answer may carry. Every figure here is
 * a SUM of on-chain amounts (a level, a range total), and one signed order
 * alone may state any uint256 (78 digits), funded or not; a read takes at
 * most a few thousand rows, so a sum of up to 9,999 uint256 values (82
 * digits) is a real answer and must not be refused as malformed.
 */
export const SUM_MAX_DIGITS = 82;
const amount = (v: unknown, part: string): string => {
  if (typeof v !== 'string' || !UINT.test(v) || v.length > SUM_MAX_DIGITS) throw new LendBookAnswerError(part);
  return v;
};
const flag = (v: unknown, part: string): boolean => {
  if (typeof v !== 'boolean') throw new LendBookAnswerError(part);
  return v;
};

const tooMany = (v: Record<string, unknown>, part: string): TooMany => ({ state: 'too-many', cap: count(v.cap, `${part}.cap`) });

function rangeAt(v: unknown, i: number, part: string): Record<string, unknown> & { levels: unknown[] } {
  const range = TERM_RANGES[i]!;
  const p = `${part}[${i}]`;
  if (!isObj(v) || v.key !== range.key || v.minDays !== range.minDays || v.maxDays !== range.maxDays) {
    throw new LendBookAnswerError(p);
  }
  if (!Array.isArray(v.levels)) throw new LendBookAnswerError(`${p}.levels`);
  return v as Record<string, unknown> & { levels: unknown[] };
}

function parseAutoLevel(v: unknown, p: string, range: (typeof TERM_RANGES)[number]): AutoLendLevel {
  if (!isObj(v)) throw new LendBookAnswerError(p);
  const rateBps = count(v.rateBps, `${p}.rateBps`);
  if (rateBps > 10_000) throw new LendBookAnswerError(`${p}.rateBps`);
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
  if (lv.slots === 0 || BigInt(lv.amount) === 0n) throw new LendBookAnswerError(`${p}.amount`);
  if (lv.instantSlots > lv.slots || BigInt(lv.instantAmount) > BigInt(lv.amount)) {
    throw new LendBookAnswerError(`${p}.instantAmount`);
  }
  if ((lv.instantSlots === 0) !== (BigInt(lv.instantAmount) === 0n)) throw new LendBookAnswerError(`${p}.instantSlots`);
  if (lv.longestMinDays < range.minDays || lv.longestMinDays > lv.longestMaxDays || lv.longestMaxDays > SLOT_MAX_TERM_DAYS) {
    throw new LendBookAnswerError(`${p}.longestDays`);
  }
  return lv;
}

function parseAutoLend(v: unknown): AutoLendPart {
  if (!isObj(v)) throw new LendBookAnswerError('autoLend');
  if (v.state === 'too-many') return tooMany(v, 'autoLend');
  if (v.state !== 'shown') throw new LendBookAnswerError('autoLend.state');
  const activeSlots = count(v.activeSlots, 'autoLend.activeSlots');
  if (!Array.isArray(v.ranges) || v.ranges.length !== TERM_RANGES.length) throw new LendBookAnswerError('autoLend.ranges');
  const ranges = v.ranges.map((raw, i): AutoLendRange => {
    const range = TERM_RANGES[i]!;
    const p = `autoLend.ranges[${i}]`;
    const r = rangeAt(raw, i, 'autoLend.ranges');
    const levels = r.levels.map((l, j) => parseAutoLevel(l, `${p}.levels[${j}]`, range));
    levels.forEach((l, j) => {
      const prev = levels[j - 1];
      if (prev && (l.rateBps < prev.rateBps || (l.rateBps === prev.rateBps && (prev.atLeast || !l.atLeast)))) {
        throw new LendBookAnswerError(`${p}.levels[${j}].rateBps`);
      }
    });
    const total = amount(r.total, `${p}.total`);
    if (levels.reduce((t, l) => t + BigInt(l.amount), 0n) !== BigInt(total)) throw new LendBookAnswerError(`${p}.total`);
    const lenders = count(r.lenders, `${p}.lenders`);
    const idleSlots = count(r.idleSlots, `${p}.idleSlots`);
    const slotCount = levels.reduce((t, l) => t + l.slots, 0);
    if ((lenders === 0) !== (levels.length === 0) || lenders > slotCount) throw new LendBookAnswerError(`${p}.lenders`);
    if (slotCount + idleSlots > activeSlots) throw new LendBookAnswerError(`${p}.idleSlots`);
    return { key: range.key, minDays: range.minDays, maxDays: range.maxDays, levels, total, lenders, idleSlots };
  });
  return { state: 'shown', activeSlots, ranges };
}

function parseOffers(v: unknown, part: 'offers' | 'signed'): OfferPart {
  if (!isObj(v)) throw new LendBookAnswerError(part);
  if (v.state === 'too-many') return tooMany(v, part);
  if (v.state === 'replay-pending' && part === 'signed') {
    const pending = count(v.count, `${part}.count`);
    if (pending < 1) throw new LendBookAnswerError(`${part}.count`);
    return { state: 'replay-pending', count: pending };
  }
  if (v.state !== 'shown') throw new LendBookAnswerError(`${part}.state`);
  const all = count(v.count, `${part}.count`);
  if (!Array.isArray(v.ranges) || v.ranges.length !== TERM_RANGES.length) throw new LendBookAnswerError(`${part}.ranges`);
  let seen = 0;
  const ranges = v.ranges.map((raw, i): OfferRange => {
    const range = TERM_RANGES[i]!;
    const p = `${part}.ranges[${i}]`;
    const r = rangeAt(raw, i, `${part}.ranges`);
    const levels = r.levels.map((l, j): OfferLevel => {
      const q = `${p}.levels[${j}]`;
      if (!isObj(l)) throw new LendBookAnswerError(q);
      if (typeof l.atLeast !== 'boolean') throw new LendBookAnswerError(`${q}.atLeast`);
      const lv = {
        rateBps: count(l.rateBps, `${q}.rateBps`),
        atLeast: l.atLeast,
        amount: amount(l.amount, `${q}.amount`),
        count: count(l.count, `${q}.count`),
      };
      if (lv.rateBps > 10_000) throw new LendBookAnswerError(`${q}.rateBps`);
      if (lv.count === 0 || BigInt(lv.amount) === 0n) throw new LendBookAnswerError(`${q}.amount`);
      return lv;
    });
    levels.forEach((l, j) => {
      const prev = levels[j - 1];
      // Strictly ordered by (rate, fixed before linked): no level twice.
      if (prev && (l.rateBps < prev.rateBps || (l.rateBps === prev.rateBps && (prev.atLeast || !l.atLeast)))) {
        throw new LendBookAnswerError(`${p}.levels[${j}].rateBps`);
      }
    });
    const total = amount(r.total, `${p}.total`);
    if (levels.reduce((t, l) => t + BigInt(l.amount), 0n) !== BigInt(total)) throw new LendBookAnswerError(`${p}.total`);
    const c = count(r.count, `${p}.count`);
    if (levels.reduce((t, l) => t + l.count, 0) !== c) throw new LendBookAnswerError(`${p}.count`);
    seen += c;
    return { key: range.key, minDays: range.minDays, maxDays: range.maxDays, levels, total, count: c };
  });
  if (seen !== all) throw new LendBookAnswerError(`${part}.count`);
  return { state: 'shown', count: all, ranges };
}

/** Parse an `/market/lend-book` answer, checked against the request when `want` is given. */
export function parseLendBookAnswer(
  body: unknown,
  want?: { chainId: number; lendingAsset: string; collateralAsset: string },
): LendBookAnswer {
  if (!isObj(body)) throw new LendBookAnswerError('body');
  if (body.notice !== AUTO_LEND_BOOK_NOTICE) throw new LendBookAnswerError('notice');
  if (body.source !== LEND_BOOK_SOURCE) throw new LendBookAnswerError('source');
  if (body.allocation !== AUTO_LEND_BOOK_ALLOCATION) throw new LendBookAnswerError('allocation');
  const chainId = count(body.chainId, 'chainId');
  const lendingAsset = body.lendingAsset;
  const collateralAsset = body.collateralAsset;
  if (typeof lendingAsset !== 'string' || !ADDRESS.test(lendingAsset)) throw new LendBookAnswerError('lendingAsset');
  if (typeof collateralAsset !== 'string' || !ADDRESS.test(collateralAsset)) throw new LendBookAnswerError('collateralAsset');
  if (want) {
    if (want.chainId !== chainId) throw new LendBookAnswerError('chainId');
    if (want.lendingAsset.toLowerCase() !== lendingAsset) throw new LendBookAnswerError('lendingAsset');
    if (want.collateralAsset.toLowerCase() !== collateralAsset) throw new LendBookAnswerError('collateralAsset');
  }
  if (!isObj(body.asOf)) throw new LendBookAnswerError('asOf');
  const asOf = {
    block: count(body.asOf.block, 'asOf.block'),
    chainTime: body.asOf.chainTime === null ? null : count(body.asOf.chainTime, 'asOf.chainTime'),
  };
  const judgedAt = count(body.judgedAt, 'judgedAt');
  if (asOf.chainTime !== null && judgedAt < asOf.chainTime) throw new LendBookAnswerError('judgedAt');
  return {
    chainId,
    lendingAsset,
    collateralAsset,
    notice: AUTO_LEND_BOOK_NOTICE,
    source: LEND_BOOK_SOURCE,
    allocation: AUTO_LEND_BOOK_ALLOCATION,
    asOf,
    judgedAt,
    indexBehind: flag(body.indexBehind, 'indexBehind'),
    autoLend: parseAutoLend(body.autoLend),
    offers: parseOffers(body.offers, 'offers'),
    signed: parseOffers(body.signed, 'signed'),
  };
}
