import { describe, expect, it } from 'vitest';
import {
  AUTO_LEND_BOOK_ALLOCATION,
  AUTO_LEND_BOOK_NOTICE,
  LEND_BOOK_SOURCE,
  LendBookAnswerError,
  SLOT_ROOM_CAP,
  TERM_RANGES,
  autoLendRanges,
  offerRanges,
  parseLendBookAnswer,
  slotLongestAt,
  slotRoomAt,
  termRangeOf,
  type BookSlot,
} from './lendBookAnswer';

const DAY = 86_400;
const AT = 20_000 * DAY + 3_600; // 01:00 UTC on a day boundary + 1h
const A = '0x' + 'a'.repeat(40);
const B = '0x' + 'b'.repeat(40);

function slot(o: Partial<BookSlot> = {}): BookSlot {
  return {
    owner: A,
    slot: 0,
    minRateBps: 800,
    linked: false,
    maxExposure: 1_000n,
    live: 0n,
    minFill: 10n,
    maxDurationDays: 90,
    lendUntil: 0,
    instant: false,
    ...o,
  };
}
const range = (ranges: ReturnType<typeof autoLendRanges>, key: string) => ranges.find((r) => r.key === key)!;

describe('term ranges', () => {
  it('places each term in its range', () => {
    expect([1, 7, 8, 30, 31, 90, 91, 180, 181, 365, 366, 730].map(termRangeOf)).toEqual([
      'd1-7', 'd1-7', 'd8-30', 'd8-30', 'd31-90', 'd31-90', 'd91-180', 'd91-180', 'd181-365', 'd181-365', 'd366-plus', 'd366-plus',
    ]);
  });
});

describe('slot room and longest term', () => {
  it('room is unused exposure, zero below the smallest fill, held at the cap', () => {
    expect(slotRoomAt(slot({ live: 400n }), AT)).toBe(600n);
    expect(slotRoomAt(slot({ live: 995n }), AT)).toBe(0n);
    expect(slotRoomAt(slot({ live: 2_000n }), AT)).toBe(0n);
    expect(slotRoomAt(slot({ maxExposure: SLOT_ROOM_CAP * 2n }), AT)).toBe(SLOT_ROOM_CAP);
  });
  it('room ends on the UTC day after the window closes, one day before lend-until', () => {
    // Window closes today (lend-until tomorrow 00:30): room stays today.
    expect(slotRoomAt(slot({ lendUntil: 20_001 * DAY + 1_800 }), AT)).toBe(1_000n);
    // Window closed yesterday.
    expect(slotRoomAt(slot({ lendUntil: 20_000 * DAY + 60 }), AT)).toBe(0n);
  });
  it('the longest term is the least of its own, 365 days and the whole days before lend-until', () => {
    expect(slotLongestAt(slot({ maxDurationDays: 90 }), AT)).toBe(90);
    expect(slotLongestAt(slot({ maxDurationDays: 900 }), AT)).toBe(365);
    expect(slotLongestAt(slot({ lendUntil: AT + 10 * DAY + 5 }), AT)).toBe(10);
    expect(slotLongestAt(slot({ lendUntil: AT + DAY - 1 }), AT)).toBe(0);
  });
});

describe('autoLendRanges', () => {
  it('shows a slot in every range up to its longest term, never past 365 days', () => {
    const r = autoLendRanges([slot({ maxDurationDays: 90 })], new Map([[A, 5_000n]]), AT);
    expect(r.map((x) => x.total)).toEqual(['1000', '1000', '1000', '0', '0', '0']);
    expect(range(r, 'd8-30').levels).toEqual([
      { rateBps: 800, atLeast: false, amount: '1000', slots: 1, instantAmount: '0', instantSlots: 0, longestMinDays: 90, longestMaxDays: 90 },
    ]);
    const long = autoLendRanges([slot({ maxDurationDays: 3_000 })], new Map([[A, 5_000n]]), AT);
    expect(range(long, 'd181-365').total).toBe('1000');
    expect(range(long, 'd366-plus')).toMatchObject({ total: '0', levels: [], lenders: 0 });
  });

  it('counts an owner balance once per pair and range, lowest floor first', () => {
    const slots = [
      slot({ slot: 1, minRateBps: 900, maxExposure: 1_000n }),
      slot({ slot: 0, minRateBps: 700, maxExposure: 1_000n }),
      slot({ owner: B, slot: 0, minRateBps: 900, maxExposure: 300n, instant: true }),
    ];
    const r = range(autoLendRanges(slots, new Map([[A, 1_500n], [B, 1_000n]]), AT), 'd1-7');
    expect(r.levels.map((l) => [l.rateBps, l.amount, l.slots, l.instantAmount])).toEqual([
      [700, '1000', 1, '0'],
      [900, '800', 2, '300'],
    ]);
    expect(r).toMatchObject({ total: '1800', lenders: 2, idleSlots: 0 });
  });

  it('a share below the smallest fill takes nothing, and a slot without money is idle', () => {
    const slots = [slot({ slot: 0, minRateBps: 500 }), slot({ slot: 1, minRateBps: 600, minFill: 50n })];
    const r = range(autoLendRanges(slots, new Map([[A, 1_020n]]), AT), 'd1-7');
    expect(r.levels.map((l) => [l.rateBps, l.amount])).toEqual([[500, '1000']]);
    expect(r.idleSlots).toBe(1);
    const none = range(autoLendRanges([slot()], new Map(), AT), 'd1-7');
    expect(none).toMatchObject({ total: '0', levels: [], lenders: 0, idleSlots: 1 });
  });

  it('keeps a linked floor apart from a plain one at the same rate, plain first', () => {
    const slots = [slot({ owner: A, linked: true }), slot({ owner: B })];
    const r = range(autoLendRanges(slots, new Map([[A, 100n], [B, 100n]]), AT), 'd1-7');
    expect(r.levels.map((l) => [l.rateBps, l.atLeast])).toEqual([
      [800, false],
      [800, true],
    ]);
  });
});

describe('offerRanges', () => {
  it('places each offer in its own term range, by rate, skipping filled ones', () => {
    const r = offerRanges([
      { rateBps: 900, termDays: 30, remaining: 100n, linked: false },
      { rateBps: 700, termDays: 10, remaining: 50n, linked: false },
      { rateBps: 700, termDays: 20, remaining: 25n, linked: false },
      { rateBps: 600, termDays: 400, remaining: 5n, linked: false },
      { rateBps: 500, termDays: 5, remaining: 0n, linked: false },
    ]);
    expect(r.map((x) => [x.key, x.total, x.count])).toEqual([
      ['d1-7', '0', 0],
      ['d8-30', '175', 3],
      ['d31-90', '0', 0],
      ['d91-180', '0', 0],
      ['d181-365', '0', 0],
      ['d366-plus', '5', 1],
    ]);
    expect(r[1]!.levels).toEqual([
      { rateBps: 700, atLeast: false, amount: '75', count: 2 },
      { rateBps: 900, atLeast: false, amount: '100', count: 1 },
    ]);
  });

  it('keeps a linked offer in its own "at least" level, after the fixed one at its floor', () => {
    const r = offerRanges([
      { rateBps: 700, termDays: 10, remaining: 40n, linked: true },
      { rateBps: 700, termDays: 12, remaining: 50n, linked: false },
      { rateBps: 600, termDays: 14, remaining: 30n, linked: true },
    ]);
    expect(r[1]!.levels).toEqual([
      { rateBps: 600, atLeast: true, amount: '30', count: 1 },
      { rateBps: 700, atLeast: false, amount: '50', count: 1 },
      { rateBps: 700, atLeast: true, amount: '40', count: 1 },
    ]);
  });
});

describe('parseLendBookAnswer', () => {
  const body = () => {
    const offers = offerRanges([
      { rateBps: 700, termDays: 3, remaining: 50n, linked: false },
      { rateBps: 900, termDays: 3, remaining: 60n, linked: false },
    ]);
    return {
      chainId: 84532,
      lendingAsset: A,
      collateralAsset: B,
      notice: AUTO_LEND_BOOK_NOTICE,
      source: LEND_BOOK_SOURCE,
      allocation: AUTO_LEND_BOOK_ALLOCATION,
      asOf: { block: 100, chainTime: AT - 10 },
      judgedAt: AT,
      indexBehind: false,
      autoLend: {
        state: 'shown',
        activeSlots: 3,
        ranges: autoLendRanges(
          [slot({ instant: true }), slot({ owner: B, minRateBps: 900, maxDurationDays: 20 }), slot({ owner: B, slot: 1 })],
          new Map([[A, 500n], [B, 1_500n]]),
          AT,
        ),
      },
      offers: { state: 'shown', count: 2, ranges: offers },
      signed: { state: 'too-many', cap: 2000 },
    };
  };
  type Body = ReturnType<typeof body>;
  const auto = (b: Body) => b.autoLend.ranges;

  it('reads a sum of many uint256 orders, which no single order could state', () => {
    const max = (1n << 256n) - 1n;
    const rows = Array.from({ length: 9 }, () => ({ rateBps: 700, termDays: 3, remaining: max, linked: false }));
    const b = { ...body(), signed: { state: 'shown', count: 9, ranges: offerRanges(rows) } };
    const a = parseLendBookAnswer(JSON.parse(JSON.stringify(b)));
    if (a.signed.state !== 'shown') throw new Error('signed not shown');
    expect(BigInt(a.signed.ranges[0]!.total)).toBe(max * 9n);
    const tooLong = { ...body(), signed: { state: 'shown', count: 1, ranges: offerRanges([{ rateBps: 700, termDays: 3, remaining: 10n ** 82n, linked: false }]) } };
    expect(() => parseLendBookAnswer(JSON.parse(JSON.stringify(tooLong)))).toThrow(LendBookAnswerError);
  });

  it('accepts what the rules produce, checked against the request', () => {
    const parsed = parseLendBookAnswer(JSON.parse(JSON.stringify(body())), { chainId: 84532, lendingAsset: A.toUpperCase().replace('0X', '0x'), collateralAsset: B });
    expect(parsed.autoLend.state === 'shown' && parsed.autoLend.ranges[0]!.total).toBe('2000');
    expect(parsed.offers.state === 'shown' && parsed.offers.ranges[0]!.total).toBe('110');
    expect(parsed.signed).toEqual({ state: 'too-many', cap: 2000 });
    const pending = parseLendBookAnswer(JSON.parse(JSON.stringify({ ...body(), signed: { state: 'replay-pending', count: 3 } })));
    expect(pending.signed).toEqual({ state: 'replay-pending', count: 3 });
  });

  it.each([
    ['a total its levels do not give', (b: Body) => { auto(b)[0]!.total = '1'; }, 'autoLend.ranges[0].total'],
    ['levels out of rate order', (b: Body) => { auto(b)[0]!.levels.reverse(); }, 'autoLend.ranges[0].levels[1].rateBps'],
    ['an instant part larger than the level', (b: Body) => { auto(b)[0]!.levels[0]!.instantAmount = '99999'; }, 'autoLend.ranges[0].levels[0].instantAmount'],
    ['a range out of place', (b: Body) => { auto(b).reverse(); }, 'autoLend.ranges[0]'],
    ['a judged time before the chain time', (b: Body) => { b.judgedAt = AT - 20; }, 'judgedAt'],
    ['another pair', (b: Body) => { b.collateralAsset = A; }, 'collateralAsset'],
    ['a level longer than a slot can lend', (b: Body) => { auto(b)[0]!.levels[0]!.longestMaxDays = 400; }, 'autoLend.ranges[0].levels[0].longestDays'],
    ['an offer count its ranges do not give', (b: Body) => { b.offers.count = 3; }, 'offers.count'],
    ['offer levels out of rate order', (b: Body) => { b.offers.ranges[0]!.levels.reverse(); }, 'offers.ranges[0].levels[1].rateBps'],
    ['an offer level that does not say whether its rate is a floor', (b: Body) => { delete (b.offers.ranges[0]!.levels[0] as { atLeast?: boolean }).atLeast; }, 'offers.ranges[0].levels[0].atLeast'],
    ['the same offer level twice', (b: Body) => { b.offers.ranges[0]!.levels[1]!.rateBps = 700; }, 'offers.ranges[0].levels[1].rateBps'],
    ['an unknown source state', (b: Body) => { (b.signed as { state: string }).state = 'partial'; }, 'signed.state'],
    ['on-book offers held for a re-read only signed orders can need', (b: Body) => { (b as { offers: unknown }).offers = { state: 'replay-pending', count: 1 }; }, 'offers.state'],
    ['a signed re-read hold with no order in it', (b: Body) => { (b as { signed: unknown }).signed = { state: 'replay-pending', count: 0 }; }, 'signed.count'],
  ])('refuses %s', (_name, mutate, part) => {
    const b = body();
    mutate(b);
    try {
      parseLendBookAnswer(JSON.parse(JSON.stringify(b)), { chainId: 84532, lendingAsset: A, collateralAsset: B });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(LendBookAnswerError);
      expect((e as LendBookAnswerError).part).toBe(part);
    }
  });
});
