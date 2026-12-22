import { describe, expect, it } from 'vitest';
import type { BorrowNowTerms, Candidate } from './borrowNow';
import { planBorrow, walletNeed, withinRoom } from './borrowPlan';
import type { SignedSource, SignedState } from './signedSources';

type Hex = `0x${string}`;
const LEND = '0x00000000000000000000000000000000000000a1' as Hex;
const COLL = '0x00000000000000000000000000000000000000b2' as Hex;
const M1 = '0x00000000000000000000000000000000000000c3' as Hex;
const M2 = '0x00000000000000000000000000000000000000d4' as Hex;
const ZERO = '0x0000000000000000000000000000000000000000' as Hex;

const terms = (over: Partial<BorrowNowTerms> = {}): BorrowNowTerms => ({
  lending: LEND,
  collateral: COLL,
  amount: 300n,
  collateralOffered: 1000n,
  termDays: 30,
  maxRateBps: 1000n,
  allowsPartialRepay: false,
  order: { kind: 'best-rate' },
  ...over,
});
const signed = (rateBps: bigint, amount: bigint, collateral: bigint, signer: Hex = M1, makerFree: bigint | null = 10_000n): SignedSource =>
  ({ order: { orderHash: `0x${rateBps}`, order: { signer, lendingAsset: LEND } }, rateBps, amount, collateral, fee: 0n, makerFree }) as unknown as SignedSource;
const read = (sources: SignedSource[], capacity: number | null = 8): SignedState => ({ kind: 'read', grouping: capacity === null ? 'separate' : 'in-transaction', capacity, sources, left: 0, bookPartial: false });
const standing = (rateBps: bigint, room: bigint, offerId = 1n): Candidate => ({ source: { kind: 1, owner: ZERO, slot: 0, offerId }, rateBps, room });
const on = { enabled: true, maxFills: 8, maxSources: 12 };

describe('planBorrow: the market switch (#4886 review)', () => {
  it('a cheaper standing source displaces no signed order while the market is off', () => {
    const cheap = [standing(400n, 1000n)];
    expect(planBorrow(terms(), read([signed(500n, 300n, 900n)]), cheap, on).signedFills).toHaveLength(0);
    const off = planBorrow(terms(), read([signed(500n, 300n, 900n)]), cheap, { ...on, enabled: false });
    expect(off.signedFills).toHaveLength(1);
    expect(off.standing).toEqual([]);
    expect(off.instantWanted).toBe(false);
  });
});

describe('planBorrow: the loans one transaction may open', () => {
  it('counts the signed fills against the borrowing’s cap, and leaves the instant borrow the rest', () => {
    const two = [signed(400n, 100n, 100n), signed(450n, 100n, 100n)];
    const full = planBorrow(terms(), read(two, 2), [standing(600n, 1000n)], on);
    expect(full.signedFills).toHaveLength(2);
    expect(full.instantLimit.maxFills).toBe(0);
    expect(full.instantWanted).toBe(false);
    const one = planBorrow(terms(), read(two, 3), [standing(600n, 1000n)], on);
    expect(one.instantLimit.maxFills).toBe(1);
    expect(one.maxLoans).toBe(3);
    expect(one.instantWanted).toBe(true);
  });
  it('never takes more signed orders than the cap', () => {
    const p = planBorrow(terms(), read([signed(400n, 100n, 1n), signed(410n, 100n, 1n), signed(420n, 100n, 1n)], 2), [], on);
    expect(p.signedFills.map((s) => s.rateBps)).toEqual([400n, 410n]);
  });
  it('holds signed and instant loans together to the market’s fill bound, also where the loans stay separate', () => {
    const p = planBorrow(terms(), read([signed(400n, 100n, 1n), signed(410n, 100n, 1n)], null), [standing(600n, 1000n)], { ...on, maxFills: 2 });
    expect(p.maxLoans).toBe(2);
    expect(p.instantWanted).toBe(false);
  });
  it('with no signed fill, the instant borrow keeps the market’s own bounds', () => {
    const p = planBorrow(terms(), read([], 2), [standing(600n, 1000n)], on);
    expect(p.instantLimit).toEqual({ maxFills: 8, maxSources: 12 });
    expect(p.instantTerms).toEqual(terms());
    expect(p.grouping).toBeNull();
  });
});

describe('planBorrow: one maker’s orders share one free balance', () => {
  const pair = (second: Hex) => [signed(400n, 100n, 100n, M1, 100n), signed(410n, 100n, 100n, second, 100n)];
  it('takes only the orders the balance covers, and another source funds the rest', () => {
    const p = planBorrow(terms({ amount: 200n }), read(pair(M1)), [standing(600n, 1000n)], on);
    expect(p.signedFills.map((s) => s.rateBps)).toEqual([400n]);
    expect(p.instantTerms.amount).toBe(100n);
  });
  it('orders of two makers each draw their own', () => {
    expect(planBorrow(terms({ amount: 200n }), read(pair(M2)), [], on).signedFills).toHaveLength(2);
  });
});

describe('walletNeed', () => {
  it('a borrow with no instant step asks only for what the signed orders take', () => {
    const p = planBorrow(terms({ amount: 100n }), read([signed(400n, 100n, 500n)]), [standing(600n, 1000n)], on);
    expect(p.instantWanted).toBe(false);
    expect(walletNeed(p, 0n, false)).toEqual({ instant: 0n, all: 500n });
  });
  it('an instant step adds what the vault does not cover', () => {
    const p = planBorrow(terms({ amount: 200n }), read([signed(400n, 100n, 500n)]), [standing(600n, 1000n)], on);
    expect(walletNeed(p, 200n, true)).toEqual({ instant: 300n, all: 800n });
    expect(walletNeed(p, 900n, true)).toEqual({ instant: 0n, all: 500n });
  });
  it('an instant step with no collateral left is not sent', () => {
    const p = planBorrow(terms({ amount: 200n }), read([signed(400n, 100n, 1000n)]), [standing(600n, 1000n)], on);
    expect(p.instantWanted).toBe(false);
  });
});

describe('withinRoom', () => {
  it('cuts to the first that filled, and only when they are too many', () => {
    expect(withinRoom(['a', 'b', 'c'], 2)).toEqual(['a', 'b']);
    expect(withinRoom(['a', 'b'], 2)).toBeNull();
  });
});
