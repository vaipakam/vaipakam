import { describe, expect, it } from 'vitest';
import {
  AUTO_LEND_BOOK_ALLOCATION,
  AUTO_LEND_BOOK_NOTICE,
  LEND_BOOK_SOURCE,
  autoLendRanges,
  offerRanges,
  type BookSlot,
} from '@vaipakam/lib/lendBookAnswer';
import { checkLendBook, ladderRows } from './lendBook';

const A = '0x' + 'a'.repeat(40);
const B = '0x' + 'b'.repeat(40);
const AT = 1_800_000_000;
const PAIR = { lendingAsset: A, collateralAsset: B };

const slot = (o: Partial<BookSlot>): BookSlot => ({
  owner: A,
  slot: 0,
  minRateBps: 800,
  linked: false,
  maxExposure: 1_000n,
  live: 0n,
  minFill: 1n,
  maxDurationDays: 30,
  lendUntil: 0,
  instant: false,
  ...o,
});

function body(signed: unknown = { state: 'too-many', cap: 5000 }) {
  return {
    chainId: 84532,
    lendingAsset: A,
    collateralAsset: B,
    notice: AUTO_LEND_BOOK_NOTICE,
    source: LEND_BOOK_SOURCE,
    allocation: AUTO_LEND_BOOK_ALLOCATION,
    asOf: { block: 10, chainTime: AT - 5 },
    judgedAt: AT,
    indexBehind: false,
    autoLend: {
      state: 'shown',
      activeSlots: 2,
      ranges: autoLendRanges(
        [slot({ instant: true }), slot({ owner: B, minRateBps: 800, linked: true })],
        new Map([[A, 600n], [B, 100n]]),
        AT,
      ),
    },
    offers: {
      state: 'shown',
      count: 3,
      ranges: offerRanges([
        { rateBps: 800, termDays: 20, remaining: 50n, linked: false },
        { rateBps: 700, termDays: 20, remaining: 25n, linked: false },
        // A rate-linked offer (or one whose link is not recorded): its rate is a floor.
        { rateBps: 700, termDays: 20, remaining: 10n, linked: true },
      ]),
    },
    signed,
  };
}

describe('checkLendBook', () => {
  it('reads an answer the shared parser accepts, and states a malformed one', () => {
    const ok = checkLendBook(JSON.parse(JSON.stringify(body())), 84532, PAIR);
    expect(ok.kind).toBe('answer');
    const bad = checkLendBook({ ...JSON.parse(JSON.stringify(body())), notice: 'forecast' }, 84532, PAIR);
    expect(bad).toEqual({ kind: 'malformed', part: 'notice' });
    const other = checkLendBook(JSON.parse(JSON.stringify(body())), 1, PAIR);
    expect(other).toEqual({ kind: 'malformed', part: 'chainId' });
  });
});

describe('ladderRows', () => {
  it('meets the sources by rate, keeps linked slots and offers apart, and runs the depth', () => {
    const read = checkLendBook(JSON.parse(JSON.stringify(body())), 84532, PAIR);
    if (read.kind !== 'answer') throw new Error('no answer');
    const l = ladderRows(read.answer, 'd8-30');
    expect(l.rows.map((r) => [r.rateBps, r.atLeast, r.autoLend, r.instant, r.offers, r.signed, r.total, r.cumulative])).toEqual([
      [700, false, 0n, 0n, 25n, 0n, 25n, 25n],
      [700, true, 0n, 0n, 10n, 0n, 10n, 25n],
      [800, false, 600n, 600n, 50n, 0n, 650n, 675n],
      // A linked level is never in a running total: its rate may be above later rows'.
      [800, true, 100n, 0n, 0n, 0n, 100n, 675n],
    ]);
    expect(l.linked).toBe(110n);
    expect(l.left).toEqual({ autoLend: null, offers: null, signed: 'too-many' });
    // A signed source held back for a reorg re-read is left out, and says why.
    const pending = checkLendBook(JSON.parse(JSON.stringify({ ...body(), signed: { state: 'replay-pending', count: 2 } })), 84532, PAIR);
    if (pending.kind !== 'answer') throw new Error('no answer');
    expect(ladderRows(pending.answer, 'd8-30').left.signed).toBe('replay-pending');
    expect(l.lenders).toBe(2);
    // Over 30 days: no slot lends that long and no offer sits there.
    expect(ladderRows(read.answer, 'd31-90').rows).toEqual([]);
  });
});
