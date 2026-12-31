/**
 * #4537 part F — the basket acceptance's type and the pure rules the
 * basket accept screen and its signer share.
 */
import { describe, expect, it } from 'vitest';
import type { Address } from 'viem';
import { BasketAcceptFacetABI } from '@vaipakam/contracts/abis';
import { ACCEPT_TERMS_TYPES } from './useAcceptTerms';
import {
  basketDisclosureMismatches,
  basketReviewMismatches,
  borrowerPickRefusal,
  borrowerSignedLegs,
  lenderCapFor,
  lenderSignedLegs,
  parseCapPercent,
  type BasketAcceptDisclosures,
  type OfferBasketLeg,
  type ReviewedBasketAccept,
  type SignedBasketLeg,
  acceptRateFor,
  legsBelowOfferBound,
} from './basketAccept';

const A = '0x00000000000000000000000000000000000000a1' as Address;
const B = '0x00000000000000000000000000000000000000b2' as Address;
const C = '0x00000000000000000000000000000000000000c3' as Address;
const D = '0x00000000000000000000000000000000000000d4' as Address;

/** The basket acceptance's call struct, read from the compiled ABI (never
 *  from the app's own types). The signature is built by
 *  `@vaipakam/lib/basketAcceptCommitment`, whose test pins the signed type to
 *  the contract's literal. */
function basketAcceptStruct(): { name: string; type: string; components?: { name: string; type: string }[] }[] {
  const abi = BasketAcceptFacetABI as readonly {
    type: string;
    name?: string;
    inputs?: readonly { name: string; type: string; components?: { name: string; type: string }[] }[];
  }[];
  const fn = abi.find((e) => e.type === 'function' && e.name === 'acceptBasketOffer');
  const tuple = fn?.inputs?.find((i) => i.type === 'tuple');
  if (!tuple?.components) throw new Error('acceptBasketOffer has no struct argument');
  return tuple.components as never;
}

function zeroTerms(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of ACCEPT_TERMS_TYPES.AcceptTerms) {
    out[f.name] =
      f.type === 'address'
        ? '0x0000000000000000000000000000000000000000'
        : f.type === 'bool'
          ? false
          : f.type === 'bytes32'
            ? `0x${'00'.repeat(32)}`
            : 0n;
  }
  return out;
}

describe('#4537 BasketAcceptTerms call struct', () => {
  it('is the single acceptance terms plus the legs, field for field', () => {
    const [terms, legs] = basketAcceptStruct();
    expect(terms?.name).toBe('terms');
    expect(terms?.components?.map((f) => `${f.type} ${f.name}`)).toEqual(
      ACCEPT_TERMS_TYPES.AcceptTerms.map((f) => `${f.type} ${f.name}`),
    );
    expect(legs?.name).toBe('legs');
    const leg: SignedBasketLeg = { asset: A, amount: 1n, capBps: 0, minLineBps: 0 };
    expect(legs?.components?.map((f) => f.name)).toEqual(Object.keys(leg));
  });
});

const lenderOffer: OfferBasketLeg[] = [
  { asset: A, amount: 0n, openingCapBps: 0, lenderCapBps: 7_000, minLineBps: 0 },
  { asset: B, amount: 0n, openingCapBps: 0, lenderCapBps: 6_000, minLineBps: 0 },
  { asset: C, amount: 0n, openingCapBps: 0, lenderCapBps: 5_000, minLineBps: 0 },
];
const borrowerOffer: OfferBasketLeg[] = [
  { asset: A, amount: 10n, openingCapBps: 0, lenderCapBps: 0, minLineBps: 8_100 },
  { asset: B, amount: 20n, openingCapBps: 0, lenderCapBps: 0, minLineBps: 0 },
];

describe('#4537 borrower picks', () => {
  it('needs two or three distinct named assets, each with an amount', () => {
    expect(borrowerPickRefusal(lenderOffer, [{ asset: A, amount: 1n }])).toBe('tooFew');
    expect(
      borrowerPickRefusal(lenderOffer, [
        { asset: A, amount: 1n },
        { asset: B, amount: 1n },
        { asset: C, amount: 1n },
        { asset: D, amount: 1n },
      ]),
    ).toBe('tooMany');
    expect(
      borrowerPickRefusal(lenderOffer, [
        { asset: A, amount: 1n },
        { asset: D, amount: 1n },
      ]),
    ).toBe('notNamed');
    expect(
      borrowerPickRefusal(lenderOffer, [
        { asset: A, amount: 1n },
        { asset: A, amount: 2n },
      ]),
    ).toBe('duplicate');
    expect(
      borrowerPickRefusal(lenderOffer, [
        { asset: A, amount: 1n },
        { asset: B, amount: 0n },
      ]),
    ).toBe('noAmount');
    expect(
      borrowerPickRefusal(lenderOffer, [
        { asset: C, amount: 1n },
        { asset: A, amount: 2n },
      ]),
    ).toBeNull();
  });

  it("signs the picks in the offer's order, cap 0, bound = the line read now", () => {
    const lines: Record<string, number> = { [A]: 8_200, [C]: 7_900 };
    const legs = borrowerSignedLegs(
      lenderOffer,
      [
        { asset: C, amount: 3n },
        { asset: A, amount: 2n },
      ],
      (a) => lines[a]!,
    );
    expect(legs).toEqual([
      { asset: A, amount: 2n, capBps: 0, minLineBps: 8_200 },
      { asset: C, amount: 3n, capBps: 0, minLineBps: 7_900 },
    ]);
  });
});

describe('#4537 lender legs and caps', () => {
  it("restates the borrower's legs with the lender's caps and no bound", () => {
    expect(lenderSignedLegs(borrowerOffer, [6_000, null])).toEqual([
      { asset: A, amount: 10n, capBps: 6_000, minLineBps: 0 },
      { asset: B, amount: 20n, capBps: 0, minLineBps: 0 },
    ]);
  });

  it('parses a cap as whole basis points up to 100%', () => {
    expect(parseCapPercent('')).toBeNull();
    expect(parseCapPercent(' 55 ')).toBe(5_500);
    expect(parseCapPercent('55.5')).toBe(5_550);
    expect(parseCapPercent('0.01')).toBe(1);
    expect(parseCapPercent('100')).toBe(10_000);
    expect(parseCapPercent('100.01')).toBeUndefined();
    expect(parseCapPercent('0')).toBeUndefined();
    expect(parseCapPercent('1.234')).toBeUndefined();
    expect(parseCapPercent('-5')).toBeUndefined();
    expect(parseCapPercent('abc')).toBeUndefined();
  });

  it('asks the opening cap at the right lender cap per side', () => {
    expect(lenderCapFor(B, lenderOffer, false, [])).toBe(6_000);
    expect(lenderCapFor(B, borrowerOffer, true, [null, 4_000])).toBe(4_000);
    expect(lenderCapFor(A, borrowerOffer, true, [null, 4_000])).toBe(0);
    expect(lenderCapFor(D, lenderOffer, false, [])).toBe(0);
  });
});

const disclosures: BasketAcceptDisclosures = {
  graceSeconds: 259_200n,
  rateWarning: { above: true, averageBps: 400 },
  preview: { kind: 'verdict', powerValue: 5n, healthFactor: 2n, refusal: null, blocked: [], gateEnabled: true },
};

describe('#4537 what the review states beside the terms', () => {
  it('matches the same answers and names each one that moved', () => {
    expect(basketDisclosureMismatches(disclosures, structuredClone(disclosures))).toEqual([]);
    const moved = (d: Partial<BasketAcceptDisclosures>) =>
      basketDisclosureMismatches(disclosures, { ...disclosures, ...d });
    expect(moved({ graceSeconds: 86_400n })).toEqual(['graceSeconds']);
    expect(moved({ rateWarning: { above: false, averageBps: 400 } })).toEqual(['rateWarning']);
    expect(moved({ rateWarning: { above: true, averageBps: 401 } })).toEqual(['rateWarning']);
    expect(moved({ rateWarning: null })).toEqual(['rateWarning']);
    expect(moved({ preview: { ...disclosures.preview, healthFactor: 3n } as never })).toEqual(['preview']);
  });
});

describe('#4537 review against the canonical terms', () => {
  const legs = lenderSignedLegs(borrowerOffer, [6_000, null]);
  const reviewed: ReviewedBasketAccept = {
    offerId: 7n,
    offerType: 1,
    offerCreator: C,
    lendingAsset: D,
    amount: 1_000n,
    interestRateBps: 700n,
    durationDays: 30n,
    prepayAsset: D,
    useFullTermInterest: false,
    allowsPartialRepay: true,
    allowsPrepayListing: false,
    periodicInterestCadence: 0,
    offerLegs: borrowerOffer,
    legs,
    disclosures,
  };
  const terms = {
    ...zeroTerms(),
    offerType: 1,
    offerCreator: C,
    lendingAsset: D,
    amount: 1_000n,
    interestRateBps: 700n,
    durationDays: 30n,
    prepayAsset: D,
    allowsPartialRepay: true,
    periodicInterestCadence: 0,
  } as never;

  it('finds nothing when the chain matches the review', () => {
    expect(basketReviewMismatches(reviewed, { terms, offerLegs: borrowerOffer, legs })).toEqual([]);
  });

  it('names every moved field', () => {
    const movedOffer = [{ ...borrowerOffer[0]!, amount: 11n }, borrowerOffer[1]!];
    const movedLegs = [{ ...legs[0]!, minLineBps: 1 }, legs[1]!];
    expect(
      basketReviewMismatches(reviewed, {
        terms: { ...(terms as object), amount: 999n, durationDays: 31n } as never,
        offerLegs: movedOffer,
        legs: movedLegs,
      }),
    ).toEqual(['amount', 'durationDays', 'offerLegs', 'legs']);
  });
});

describe('#4537 borrower offer line bounds (Codex #4623 r1)', () => {
  const A = '0x00000000000000000000000000000000000000a1' as const;
  const B = '0x00000000000000000000000000000000000000b2' as const;
  const legs = [
    { asset: A, amount: 1n, openingCapBps: 0, lenderCapBps: 0, minLineBps: 8000 },
    { asset: B, amount: 2n, openingCapBps: 0, lenderCapBps: 0, minLineBps: 0 },
  ];
  it('lists a leg whose line now is below the borrower bound', () => {
    expect(legsBelowOfferBound(legs, (a) => (a === A ? 7500 : 5000))).toEqual([
      { asset: A, lineBps: 7500, boundBps: 8000 },
    ]);
  });
  it('passes a line at the bound, a zero bound, and an unread line', () => {
    expect(legsBelowOfferBound(legs, () => 8000)).toEqual([]);
    expect(legsBelowOfferBound(legs, () => null)).toEqual([]);
  });
});

describe('#4537 the rate a direct accept opens at (Codex #4623 r1)', () => {
  const bounds = { loBps: 600n, hiBps: 900n, refusal: 0 };
  it('an unlinked offer signs its stored role rate', () => {
    expect(
      acceptRateFor({ isLenderOffer: true, linkKind: 0, storedRoleRateBps: 500n, bounds: null }),
    ).toEqual({ rateBps: 500n });
  });
  it('a linked offer signs its effective endpoint: lender floor, borrower ceiling', () => {
    expect(acceptRateFor({ isLenderOffer: true, linkKind: 1, storedRoleRateBps: 500n, bounds })).toEqual({
      rateBps: 600n,
    });
    expect(acceptRateFor({ isLenderOffer: false, linkKind: 1, storedRoleRateBps: 1000n, bounds })).toEqual({
      rateBps: 900n,
    });
  });
  it('a linked offer whose link refuses cannot be signed', () => {
    const at = (refusal: number) =>
      acceptRateFor({ isLenderOffer: true, linkKind: 2, storedRoleRateBps: 500n, bounds: { ...bounds, refusal } });
    expect(at(1)).toEqual({ refusal: 'rateReferenceUnavailable' });
    expect(at(2)).toEqual({ refusal: 'rateReferenceUnusual' });
    expect(at(3)).toEqual({ refusal: 'rateRangeEmpty' });
  });
  it('a linked offer with no bounds read yet has no rate', () => {
    expect(acceptRateFor({ isLenderOffer: true, linkKind: 1, storedRoleRateBps: 500n, bounds: null })).toBeNull();
  });
});
