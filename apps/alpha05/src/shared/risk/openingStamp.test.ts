import { describe, expect, it } from 'vitest';
import type { PublicClient } from 'viem';
import { boundFromStamp, NO_STAMP_BOUND, readStampBasis, sameStamp, sameStampBasis, stampApplies, stampBasisKey, stampRows } from './openingStamp';

/** A copy stand-in: the key, with any values after it, so a test reads
 *  which line was chosen and what it was given. */
const copy = {
  text: (k: string) => k,
  format: (k: string, v: Record<string, string>) => `${k} ${Object.values(v).join(' ')}`,
};

describe('#4475 — the opening stamp and its bound', () => {
  it('signs exactly the stamp the review read, and none without one', () => {
    expect(boundFromStamp({ lineBps: 8_000, discountBps: 300 })).toEqual({ minLiquidationLtvBps: 8_000, maxLiqDiscountBps: 300 });
    // A closed discounted sale is signed as a discount of none.
    expect(boundFromStamp({ lineBps: 7_500, discountBps: 0 })).toEqual({ minLiquidationLtvBps: 7_500, maxLiqDiscountBps: 0 });
    expect(boundFromStamp(null)).toEqual(NO_STAMP_BOUND);
    expect(NO_STAMP_BOUND).toEqual({ minLiquidationLtvBps: 0, maxLiqDiscountBps: 10_000 });
  });

  it('applies to collateral that may be priced, not to collateral with no price', () => {
    expect(stampApplies('liquid')).toBe(true);
    expect(stampApplies('distrusted')).toBe(true);
    expect(stampApplies('illiquid')).toBe(false);
  });

  it('tells a moved stamp from the same one', () => {
    expect(sameStamp({ lineBps: 8_000, discountBps: 300 }, { lineBps: 8_000, discountBps: 300 })).toBe(true);
    expect(sameStamp({ lineBps: 8_000, discountBps: 300 }, { lineBps: 7_500, discountBps: 300 })).toBe(false);
    expect(sameStamp({ lineBps: 8_000, discountBps: 300 }, { lineBps: 8_000, discountBps: 400 })).toBe(false);
    expect(sameStamp(null, null)).toBe(true);
    expect(sameStamp(null, { lineBps: 8_000, discountBps: 0 })).toBe(false);
  });

  it('states both figures in plain words, each binding', () => {
    const rows = stampRows({ lendingClass: 'liquid', collateralClass: 'liquid', stamp: { lineBps: 8_000, discountBps: 350 } }, copy);
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.binding)).toBe(true);
    const texts = rows.map((r) => (r.value.kind === 'text' ? r.value.text : ''));
    expect(texts[0]).toBe('openingStamp.line 80');
    expect(texts[1]).toBe('openingStamp.discount 3.5');
  });

  it('says a closed discounted sale stays closed, and that no-price collateral carries neither', () => {
    const closed = stampRows({ lendingClass: 'liquid', collateralClass: 'liquid', stamp: { lineBps: 8_000, discountBps: 0 } }, copy);
    expect(closed[1]!.value).toEqual({ kind: 'text', text: copy.text('openingStamp.discountNone') });
    const none = stampRows({ lendingClass: 'liquid', collateralClass: 'illiquid', stamp: null }, copy);
    expect(none).toHaveLength(1);
    expect(none[0]!.value).toEqual({ kind: 'text', text: copy.text('openingStamp.notLiquid') });
  });

  it('says a stamp on a loan whose lent asset has no price is recorded but never liquidated on (Codex #4490 r3)', () => {
    const rows = stampRows({ lendingClass: 'illiquid', collateralClass: 'liquid', stamp: { lineBps: 8_000, discountBps: 350 } }, copy);
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.binding)).toBe(true);
    const texts = rows.map((r) => (r.value.kind === 'text' ? r.value.text : ''));
    expect(texts).toEqual(['openingStamp.lineInKind 80', 'openingStamp.discountInKind 3.5']);
  });

  it('says a stamp waits on a trusted price while the lent asset is distrusted', () => {
    const texts = stampRows({ lendingClass: 'distrusted', collateralClass: 'liquid', stamp: { lineBps: 8_000, discountBps: 350 } }, copy).map((r) => (r.value.kind === 'text' ? r.value.text : ''));
    expect(texts).toEqual(['openingStamp.lineUnknown 80', 'openingStamp.discountUnknown 3.5']);
  });

  it('leaves what the figures do to the fill when a lender fills later, whatever the classes now (Codex #4490 r4)', () => {
    const read = (rows: ReturnType<typeof stampRows>) => rows.map((r) => (r.value.kind === 'text' ? r.value.text : ''));
    for (const lending of ['liquid', 'illiquid', 'distrusted'] as const) {
      expect(read(stampRows({ lendingClass: lending, collateralClass: 'liquid', stamp: { lineBps: 8_000, discountBps: 350 } }, copy, 'later'))).toEqual([
        'openingStamp.lineLater 80',
        'openingStamp.discountLater 3.5',
      ]);
    }
    expect(read(stampRows({ lendingClass: 'liquid', collateralClass: 'liquid', stamp: { lineBps: 8_000, discountBps: 0 } }, copy, 'later'))[1]).toBe('openingStamp.discountNoneLater');
    expect(read(stampRows({ lendingClass: 'liquid', collateralClass: 'illiquid', stamp: null }, copy, 'later'))).toEqual(['openingStamp.notLiquidLater']);
  });
});

describe('#4475 — one read rule for the stamp basis (Codex #4490 r6)', () => {
  const LEND = '0x00000000000000000000000000000000000000a1' as const;
  const COLL = '0x00000000000000000000000000000000000000c1' as const;
  /** A client whose admission probe and close-out probe answer differently,
   *  so the test shows which one the basis reads. */
  const client = (admission: Record<string, number>, calls: string[]) =>
    ({
      readContract: async ({ functionName, args }: { functionName: string; args: readonly unknown[] }) => {
        calls.push(functionName);
        if (functionName === 'liquidityAnswer') return [admission[String(args[0])], '0x0000000000000000000000000000000000000000'];
        if (functionName === 'checkLiquidityOnActiveNetwork') return 0;
        if (functionName === 'getOpeningStamp') {
          expect(args).toEqual([COLL, LEND]);
          return [8_000, 350];
        }
        throw new Error(functionName);
      },
    }) as unknown as PublicClient;

  it('classes both assets by the admission probe the loan records, never the close-out probe', async () => {
    const calls: string[] = [];
    const basis = await readStampBasis(client({ [LEND]: 0, [COLL]: 1 }, calls), '0x0000000000000000000000000000000000000d01', LEND, COLL);
    expect(basis).toEqual({ lendingClass: 'liquid', collateralClass: 'illiquid', stamp: null });
    expect(calls).not.toContain('checkLiquidityOnActiveNetwork');
    // Collateral the loan would not record a stamp for is never asked for one.
    expect(calls).not.toContain('getOpeningStamp');
  });

  it('reads the stamp for collateral that records one', async () => {
    const basis = await readStampBasis(client({ [LEND]: 0, [COLL]: 0 }, []), '0x0000000000000000000000000000000000000d01', LEND, COLL);
    expect(basis).toEqual({ lendingClass: 'liquid', collateralClass: 'liquid', stamp: { lineBps: 8_000, discountBps: 350 } });
  });

  it('treats a change of either class as a change, as well as a moved stamp', () => {
    const a = { lendingClass: 'liquid' as const, collateralClass: 'liquid' as const, stamp: { lineBps: 8_000, discountBps: 350 } };
    expect(sameStampBasis(a, { ...a })).toBe(true);
    expect(sameStampBasis(a, { ...a, lendingClass: 'illiquid' })).toBe(false);
    expect(sameStampBasis(a, { ...a, collateralClass: 'distrusted' })).toBe(false);
    expect(sameStampBasis(a, { ...a, stamp: { lineBps: 8_000, discountBps: 400 } })).toBe(false);
    expect(sameStampBasis(null, null)).toBe(true);
    expect(sameStampBasis(a, null)).toBe(false);
    expect(stampBasisKey(a)).not.toBe(stampBasisKey({ ...a, lendingClass: 'distrusted' }));
    expect(stampBasisKey(a)).not.toBe(stampBasisKey({ ...a, collateralClass: 'distrusted' }));
    expect(stampBasisKey(null)).toBe('basis:none');
  });
});
