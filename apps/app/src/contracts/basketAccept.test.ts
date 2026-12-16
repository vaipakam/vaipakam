/**
 * #4537 part F — the basket acceptance's type and the pure rules the
 * basket accept screen and its signer share.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  concat,
  encodeAbiParameters,
  hashStruct,
  keccak256,
  toBytes,
  type Address,
} from 'viem';
import { ACCEPT_TERMS_TYPES } from './useAcceptTerms';
import {
  BASKET_ACCEPT_TERMS_TYPES,
  basketReviewMismatches,
  borrowerPickRefusal,
  borrowerSignedLegs,
  lenderCapFor,
  lenderSignedLegs,
  parseCapPercent,
  verdictLegs,
  type OfferBasketLeg,
  type ReviewedBasketAccept,
  acceptRateFor,
  legsBelowOfferBound,
} from './basketAccept';

const A = '0x00000000000000000000000000000000000000a1' as Address;
const B = '0x00000000000000000000000000000000000000b2' as Address;
const C = '0x00000000000000000000000000000000000000c3' as Address;
const D = '0x00000000000000000000000000000000000000d4' as Address;

/** The string a Solidity `string constant NAME = "..." "...";` concatenates
 *  to, read from the contract source (never from the app's own types). */
function solidityString(file: string, name: string): string {
  const src = readFileSync(
    new URL(`../../../../contracts/src/libraries/${file}`, import.meta.url),
    'utf8',
  );
  const m = new RegExp(`string internal constant ${name}\\s*=([^;]*);`).exec(src);
  if (!m) throw new Error(`${name} not found in ${file}`);
  return [...m[1]!.matchAll(/"([^"]*)"/g)].map((x) => x[1]).join('');
}

const ACCEPT_TYPE = solidityString('LibAcceptTerms.sol', 'ACCEPT_TERMS_TYPE');
const LEG_TYPE = solidityString('LibBasketAcceptTerms.sol', 'COLLATERAL_LEG_TYPE');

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

describe('#4537 BasketAcceptTerms type', () => {
  it('lists the single acceptance fields exactly as the contract does', () => {
    const app = `AcceptTerms(${ACCEPT_TERMS_TYPES.AcceptTerms.map((f) => `${f.type} ${f.name}`).join(',')})`;
    expect(app).toBe(ACCEPT_TYPE);
    const leg = `CollateralLeg(${BASKET_ACCEPT_TERMS_TYPES.CollateralLeg.map((f) => `${f.type} ${f.name}`).join(',')})`;
    expect(leg).toBe(LEG_TYPE);
  });

  it('hashes a basket acceptance the way LibBasketAcceptTerms.hashStruct does', () => {
    const terms = {
      ...zeroTerms(),
      acceptor: B,
      offerCreator: C,
      amount: 1_000n,
      interestRateBps: 700n,
      durationDays: 30n,
      nonce: 42n,
    };
    const legs = [
      { asset: A, amount: 5n, capBps: 0, minLineBps: 8_000 },
      { asset: D, amount: 9n, capBps: 6_500, minLineBps: 0 },
    ];
    const viemHash = hashStruct({
      data: { terms, legs },
      primaryType: 'BasketAcceptTerms',
      types: BASKET_ACCEPT_TERMS_TYPES,
    } as never);

    // Independent computation from the Solidity literals.
    const typeHash = keccak256(
      toBytes(`BasketAcceptTerms(AcceptTerms terms,CollateralLeg[] legs)${ACCEPT_TYPE}${LEG_TYPE}`),
    );
    const legTypeHash = keccak256(toBytes(LEG_TYPE));
    const legHashes = legs.map((l) =>
      keccak256(
        encodeAbiParameters(
          [{ type: 'bytes32' }, { type: 'address' }, { type: 'uint256' }, { type: 'uint16' }, { type: 'uint16' }],
          [legTypeHash, l.asset, l.amount, l.capBps, l.minLineBps],
        ),
      ),
    );
    const termsHash = hashStruct({
      data: terms,
      primaryType: 'AcceptTerms',
      types: ACCEPT_TERMS_TYPES,
    } as never);
    const expected = keccak256(
      encodeAbiParameters(
        [{ type: 'bytes32' }, { type: 'bytes32' }, { type: 'bytes32' }],
        [typeHash, termsHash, keccak256(concat(legHashes))],
      ),
    );
    expect(viemHash).toBe(expected);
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

  it('builds verdict legs with the bound from the side that set it', () => {
    const borrowing = verdictLegs(
      [{ asset: A, amount: 2n, capBps: 0, minLineBps: 8_200 }],
      lenderOffer,
      false,
      () => 6_900,
    );
    expect(borrowing).toEqual([
      { asset: A, amount: 2n, openingCapBps: 6_900, lenderCapBps: 7_000, minLineBps: 8_200 },
    ]);
    const lending = verdictLegs(lenderSignedLegs(borrowerOffer, [6_000, null]), borrowerOffer, true, () => 5_000);
    expect(lending[0]).toEqual({ asset: A, amount: 10n, openingCapBps: 5_000, lenderCapBps: 6_000, minLineBps: 8_100 });
    expect(lending[1]!.lenderCapBps).toBe(0);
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
