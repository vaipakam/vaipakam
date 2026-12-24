import { describe, expect, it } from 'vitest';
import { readOfferDueBys } from './offerDueByRead';
import { DAY_SECONDS, knownDueBy, offerTermIfKnown } from './dueBy';

const DIAMOND = '0x00000000000000000000000000000000000000dd' as const;
const request = (id: bigint) => ({ id, offerType: 1, assetType: 0 });

describe('readOfferDueBys', () => {
  it('reads only the offers that can name a date, and answers the rest 0', async () => {
    const asked: bigint[] = [];
    const client = { readContract: async (c: { args: readonly bigint[] }) => { asked.push(c.args[0]!); return { dueBy: 900n }; } };
    const got = await readOfferDueBys(client as never, DIAMOND, [request(1n), { id: 2n, offerType: 0, assetType: 0 }, { id: 3n, offerType: 1, assetType: 1 }, request(0n)]);
    expect(got).toEqual([900n, 0n, 0n, 0n]);
    expect(asked).toEqual([1n]);
  });
  it('a failed read is unread, never "no date", and costs only its own offer', async () => {
    const client = { readContract: async (c: { args: readonly bigint[] }) => { if (c.args[0] === 1n) throw new Error('down'); return { dueBy: 0n }; } };
    expect(await readOfferDueBys(client as never, DIAMOND, [request(1n), request(2n)])).toEqual([null, 0n]);
  });
});

describe('an unread due date', () => {
  it('leaves the term unknown', () => {
    expect(offerTermIfKnown({ durationDays: 30, dueBy: null }, 0n)).toBeNull();
    expect(offerTermIfKnown({ durationDays: 30, dueBy: 0n }, 0n)).toBe(30);
    expect(offerTermIfKnown({ durationDays: 30, dueBy: 28n * DAY_SECONDS }, 0n)).toBe(28);
  });
  it('is told from "none" on a row that may not carry it', () => {
    expect(knownDueBy({ offerType: 1, assetType: 0 })).toBeNull();
    expect(knownDueBy({ offerType: 1, assetType: 0, dueBy: null })).toBeNull();
    expect(knownDueBy({ offerType: 1, assetType: 0, dueBy: 0 })).toBe(0n);
    expect(knownDueBy({ offerType: 1, assetType: 0, dueBy: '7' })).toBe(7n);
    expect(knownDueBy({ offerType: 0, assetType: 0 })).toBe(0n);
  });
});
