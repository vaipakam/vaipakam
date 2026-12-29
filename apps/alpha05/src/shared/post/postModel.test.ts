import { describe, expect, it } from 'vitest';
import {
  advancedSet,
  bucketsWithin,
  createParams,
  ZERO,
  DEFAULT_INPUT,
  durationOk,
  expiresAt,
  fillModeBlock,
  postedFillMode,
  shownFillMode,
  isRanged,
  parseAmount,
  parseDays,
  parseRateBps,
  partCollateral,
  partError,
  rangeError,
  postFigures,
  lenderPostFigures,
  stakeOf,
  shorterTermApplies,
  LIFECYCLE_FLEX_SHORTER_TERM,
} from './postModel';

type Hex = `0x${string}`;
const lending = '0x00000000000000000000000000000000000000a1' as Hex;
const collateral = '0x00000000000000000000000000000000000000c1' as Hex;

describe('parseAmount', () => {
  it('reads a typed amount exactly in base units', () => {
    expect(parseAmount('12.5', 18)).toEqual({ ok: true, value: 125n * 10n ** 17n });
    expect(parseAmount(' 3 ', 6)).toEqual({ ok: true, value: 3_000_000n });
    expect(parseAmount('.5', 2)).toEqual({ ok: true, value: 50n });
    expect(parseAmount('7.', 0)).toEqual({ ok: true, value: 7n });
  });
  it('refuses more decimals than the token has, never rounding', () => {
    expect(parseAmount('1.1234567', 6)).toEqual({ ok: false, error: 'decimals' });
    expect(parseAmount('1.5', 0)).toEqual({ ok: false, error: 'decimals' });
  });
  it('names empty, malformed and zero input', () => {
    expect(parseAmount('', 18)).toEqual({ ok: false, error: 'empty' });
    expect(parseAmount('.', 18)).toEqual({ ok: false, error: 'invalid' });
    expect(parseAmount('1,000', 18)).toEqual({ ok: false, error: 'invalid' });
    expect(parseAmount('-1', 18)).toEqual({ ok: false, error: 'invalid' });
    expect(parseAmount('1e3', 18)).toEqual({ ok: false, error: 'invalid' });
    expect(parseAmount('0.000', 18)).toEqual({ ok: false, error: 'zero' });
  });
});

describe('parseRateBps', () => {
  it('reads a yearly percent as basis points, up to 100%', () => {
    expect(parseRateBps('8.5')).toEqual({ ok: true, value: 850n });
    expect(parseRateBps('100')).toEqual({ ok: true, value: 10_000n });
    expect(parseRateBps('100.01')).toEqual({ ok: false, error: 'high' });
    expect(parseRateBps('8.555')).toEqual({ ok: false, error: 'decimals' });
  });
});

describe('terms and expiry', () => {
  it('offers only the buckets inside the live maximum', () => {
    expect(bucketsWithin(90n)).toEqual([1, 3, 7, 14, 30, 60, 90]);
    expect(bucketsWithin(3n)).toEqual([1, 3]);
    expect(bucketsWithin(0n)).toEqual([]);
    expect(durationOk(30, 30n)).toBe(true);
    expect(durationOk(31, 30n)).toBe(false);
    expect(durationOk(0, 30n)).toBe(false);
  });
  it('stores never as 0 and a choice as an absolute time', () => {
    expect(expiresAt('never', 1_000n)).toBe(0n);
    expect(expiresAt('7d', 1_000n)).toBe(1_000n + 7n * 86_400n);
    expect(expiresAt('custom', 1_000n, 45)).toBe(1_000n + 45n * 86_400n);
  });
  it('reads typed days as a whole number within the bound', () => {
    expect(parseDays('45', 365)).toEqual({ ok: true, value: 45 });
    expect(parseDays('366', 365)).toEqual({ ok: false, error: 'high' });
    expect(parseDays('1.5', 365)).toEqual({ ok: false, error: 'invalid' });
    expect(parseDays('0', 365)).toEqual({ ok: false, error: 'zero' });
    expect(parseDays(' ', 365)).toEqual({ ok: false, error: 'empty' });
  });
});

describe('createParams', () => {
  it('sends a single-value borrower request with every unoffered option at its default', () => {
    const p = createParams(
      {
        amount: 10n,
        amountMax: 10n,
        collateral: 20n,
        collateralFloor: 20n,
        fillMode: DEFAULT_INPUT.fillMode,
        cadence: 0,
        rateBps: 850n,
        durationDays: 30,
        expiry: '7d',
        fullTerm: DEFAULT_INPUT.fullTerm,
        shorterTerm: false,
        allowsPartialRepay: false,
        tariff: null,
        guardBps: null,
      },
      { lending, collateral, leg: { kind: 'erc20' } },
      99n,
      'borrower',
    );
    expect(p.offerType).toBe(1);
    expect([p.amount, p.amountMax]).toEqual([10n, 10n]);
    expect([p.interestRateBps, p.interestRateBpsMax]).toEqual([850n, 850n]);
    expect([p.collateralAmount, p.collateralAmountMax]).toEqual([20n, 20n]);
    expect(p.durationDays).toBe(30n);
    expect(p.expiresAt).toBe(99n);
    expect(p.useFullTermInterest).toBe(true);
    expect([p.periodicInterestCadence, p.allowsPrepayListing, p.allowsParallelSale, p.refinanceTargetLoanId]).toEqual([0, false, false, 0n]);
    expect(p.creatorRiskAndTermsConsent).toBe(true);
    expect(p.fillMode).toBe(0);
    // #4475 — no stamp read, no bound.
    expect([p.minLiquidationLtvBps, p.maxLiqDiscountBps]).toEqual([0, 10_000]);
  });
});

describe('createParams for a lending offer', () => {
  it('sends a lender offer whose one collateral figure is both ends, and escrows the amount', () => {
    const parsed = {
      amount: 10n,
      amountMax: 10n,
      collateral: 20n,
      collateralFloor: 20n,
      fillMode: 'partial' as const,
      cadence: 0 as const,
      rateBps: 850n,
      durationDays: 30,
      expiry: '7d' as const,
      fullTerm: true,
      shorterTerm: false,
      allowsPartialRepay: true,
      tariff: null,
      guardBps: null,
    };
    const p = createParams(parsed, { lending, collateral, leg: { kind: 'erc20' } }, 99n, 'lender');
    // #4475 — a request posts the bound it is given; a lending offer binds
    // no borrower's stamp, so it posts none whatever it is given.
    const bound = { minLiquidationLtvBps: 8_000, maxLiqDiscountBps: 350 };
    const asked = createParams(parsed, { lending, collateral, leg: { kind: 'erc20' } }, 99n, 'borrower', ZERO, bound);
    expect([asked.minLiquidationLtvBps, asked.maxLiqDiscountBps]).toEqual([8_000, 350]);
    const offered = createParams(parsed, { lending, collateral, leg: { kind: 'erc20' } }, 99n, 'lender', ZERO, bound);
    expect([offered.minLiquidationLtvBps, offered.maxLiqDiscountBps]).toEqual([0, 10_000]);
    // #3773 — no integrator unless a kit link named one the reader kept.
    expect(p.integrator).toBe(ZERO);
    const named = '0x2222222222222222222222222222222222222222' as const;
    expect(createParams(parsed, { lending, collateral, leg: { kind: 'erc20' } }, 99n, 'lender', named).integrator).toBe(named);
    expect(p.offerType).toBe(0);
    expect([p.amount, p.amountMax]).toEqual([10n, 10n]);
    expect([p.interestRateBps, p.interestRateBpsMax]).toEqual([850n, 850n]);
    expect([p.collateralAmount, p.collateralAmountMax]).toEqual([20n, 20n]);
    expect(p.allowsPartialRepay).toBe(true);
    expect(stakeOf('lender', parsed, { lending, collateral })).toEqual({ asset: lending, amount: 10n });
    expect(stakeOf('borrower', parsed, { lending, collateral })).toEqual({ asset: collateral, amount: 20n });

    // #4733 — "this term or shorter" is sent only on a lender's full-term offer.
    const pair = { lending, collateral, leg: { kind: 'erc20' as const } };
    expect(createParams(parsed, pair, 99n, 'lender').lifecycleFlex).toBe(0);
    const marked = { ...parsed, shorterTerm: true };
    expect(createParams(marked, pair, 99n, 'lender').lifecycleFlex).toBe(LIFECYCLE_FLEX_SHORTER_TERM);
    // A pro-rata offer already takes a shorter term; a stale mark is never sent.
    expect(createParams({ ...marked, fullTerm: false }, pair, 99n, 'lender').lifecycleFlex).toBe(0);
    // A borrower's request carries no lender mark.
    expect(createParams(marked, pair, 99n, 'borrower').lifecycleFlex).toBe(0);
    expect(shorterTermApplies('lender', true)).toBe(true);
    expect(shorterTermApplies('lender', false)).toBe(false);
    expect(shorterTermApplies('borrower', true)).toBe(false);
  });
});

const LIF = { firstPeriodBps: 20n, firstPeriodDays: 30n, yearlyBps: 50n, yearlyLimitBps: 300n };

describe('lenderPostFigures', () => {
  it("takes the borrower's fee from what they receive, never from the amount lent, and keeps at most today's share of the interest", () => {
    // #4226 — at a one-year term the fee is 0.2% plus 0.5% a year for the
    // 335 days past the first period: 240.5 / 365 bps of 365,000, rounded down.
    const f = lenderPostFigures(365_000n, 1_000n, 365, LIF, 200n);
    expect(f.fee).toBe(2_405n);
    expect(f.borrowerGets).toBe(365_000n - 2_405n);
    expect(f.interest).toBe(36_500n);
    expect(f.protocolShare).toBe(730n);
    expect(f.backAtDue).toBe(365_000n + 36_500n - 730n);
  });
});

describe('createParams for an NFT', () => {
  it('names the one ERC-721 token by its id and carries no collateral amount', () => {
    const p = createParams(
      {
        amount: 10n,
        amountMax: 10n,
        collateral: 1n,
        collateralFloor: 1n,
        fillMode: 'partial',
        cadence: 0,
        rateBps: 850n,
        durationDays: 30,
        expiry: '7d',
        fullTerm: true,
        shorterTerm: false,
        allowsPartialRepay: false,
        tariff: null,
        guardBps: null,
      },
      { lending, collateral, leg: { kind: 'erc721', tokenId: 7n } },
      99n,
      'borrower',
    );
    expect([p.collateralAssetType, p.collateralTokenId, p.collateralQuantity]).toEqual([1, 7n, 1n]);
    expect([p.collateralAmount, p.collateralAmountMax]).toEqual([0n, 0n]);
    expect([p.assetType, p.amount]).toEqual([0, 10n]);
  });
});

describe('postFigures', () => {
  it('takes the list fee from the amount and adds the term interest to what is owed', () => {
    const f = postFigures(1_000_000n, 1_000n, 365, LIF);
    expect(f.fee).toBe(6_589n);
    expect(f.received).toBe(993_411n);
    expect(f.interest).toBe(100_000n);
    expect(f.owedAtDue).toBe(1_100_000n);
  });
});

describe('a range and a fill mode (OFF-10 / OFF-11)', () => {
  const ranged = {
    amount: 10n,
    amountMax: 40n,
    collateral: 100n,
    collateralFloor: 30n,
    fillMode: 'ioc' as const,
    cadence: 2 as const,
    rateBps: 850n,
    durationDays: 30,
    expiry: '7d' as const,
    fullTerm: true,
    shorterTerm: false,
    allowsPartialRepay: false,
    tariff: null,
    guardBps: null,
  };
  it('sends the smallest and largest amount, the floor and the locked collateral, one rate, and the fill mode', () => {
    const p = createParams(ranged, { lending, collateral, leg: { kind: 'erc20' } }, 99n, 'borrower');
    expect([p.amount, p.amountMax]).toEqual([10n, 40n]);
    expect([p.collateralAmount, p.collateralAmountMax]).toEqual([30n, 100n]);
    expect([p.interestRateBps, p.interestRateBpsMax]).toEqual([850n, 850n]);
    expect(p.fillMode).toBe(2);
    expect(p.periodicInterestCadence).toBe(2);
    expect(isRanged(ranged)).toBe(true);
    expect(isRanged({ ...ranged, amountMax: 10n, collateralFloor: 100n })).toBe(false);
    expect(isRanged({ ...ranged, amountMax: 10n })).toBe(true);
  });
  it('#2525: a rate range keeps the direct-take rate where the protocol reads it, and widens the other end for a match', () => {
    const pair = { lending, collateral, leg: { kind: 'erc20' as const } };
    const borrower = createParams({ ...ranged, rateOtherBps: 600n }, pair, 99n, 'borrower');
    // A direct take of a request is at its ceiling, the rate the borrower typed.
    expect([borrower.interestRateBps, borrower.interestRateBpsMax]).toEqual([600n, 850n]);
    const lenderP = createParams({ ...ranged, rateOtherBps: 1_200n }, pair, 99n, 'lender');
    // A direct take of an offer is at its floor, the rate the lender typed.
    expect([lenderP.interestRateBps, lenderP.interestRateBpsMax]).toEqual([850n, 1_200n]);
    expect(createParams({ ...ranged, rateOtherBps: null }, pair, 99n, 'lender').interestRateBpsMax).toBe(850n);
  });
  it('never sends a floor for an NFT leg', () => {
    const p = createParams({ ...ranged, collateral: 1n, collateralFloor: 1n }, { lending, collateral, leg: { kind: 'erc721', tokenId: 7n } }, 99n, 'borrower');
    expect([p.collateralAmount, p.collateralAmountMax]).toEqual([0n, 0n]);
  });
  it('refuses a largest amount below the smallest and a floor above what is locked', () => {
    expect(rangeError(10n, 9n, 100n, 30n)).toBe('max-below-min');
    expect(rangeError(10n, 10n, 100n, 101n)).toBe('floor-above-lock');
    expect(rangeError(10n, 10n, 100n, 100n)).toBeNull();
    // #4520: each half stands alone, so the amount step can refuse a
    // reversed range before any collateral is typed.
    expect(rangeError(10n, 9n, null, null)).toBe('max-below-min');
    expect(rangeError(null, null, 100n, 101n)).toBe('floor-above-lock');
    expect(rangeError(10n, null, 100n, null)).toBeNull();
  });
  it('refuses all-or-none with a range and immediate-or-cancel without an expiry, as the protocol does', () => {
    expect(fillModeBlock('aon', true, '7d')).toBe('aon-range');
    expect(fillModeBlock('aon', false, 'never')).toBeNull();
    expect(fillModeBlock('ioc', true, 'never')).toBe('ioc-open');
    expect(fillModeBlock('ioc', true, '1d')).toBeNull();
    expect(fillModeBlock('partial', true, 'never')).toBeNull();
  });
  it('lets only a range carry a mode that fills in parts (#3520)', () => {
    // One size only ever fills whole, so partial and immediate-or-cancel
    // need a range, and a post of one size sends all-or-none.
    expect(fillModeBlock('partial', false, '7d')).toBe('parts-one-size');
    expect(fillModeBlock('ioc', false, 'never')).toBe('parts-one-size');
    expect(postedFillMode('partial', 10n, 10n)).toBe('aon');
    expect(postedFillMode('ioc', 10n, 10n)).toBe('aon');
    expect(postedFillMode('ioc', 10n, 40n)).toBe('ioc');
    expect(postedFillMode('partial', 10n, 40n)).toBe('partial');
    expect(shownFillMode('ioc', false)).toBe('aon');
    expect(shownFillMode('aon', true)).toBe('partial');
    expect(shownFillMode('ioc', true)).toBe('ioc');
  });
  it('names the Advanced options a request carries, so Basic can say they still apply', () => {
    expect(advancedSet(DEFAULT_INPUT)).toEqual([]);
    expect(advancedSet({ ...DEFAULT_INPUT, ranged: true, fillMode: 'ioc' })).toEqual(['range', 'fill']);
    // A mode chosen for a range that is now off sends nothing of its own.
    expect(advancedSet({ ...DEFAULT_INPUT, ranged: false, fillMode: 'ioc' })).toEqual([]);
    expect(advancedSet({ ...DEFAULT_INPUT, cadence: 1 })).toEqual(['cadence']);
  });
});

describe("a lending offer's parts (OFF-10 / OFF-11)", () => {
  // The whole amount is 40, the smallest part one match may lend 10, and the
  // borrower must lock 100 for the whole amount.
  const parts = {
    amount: 10n,
    amountMax: 40n,
    collateral: 100n,
    collateralFloor: 100n,
    fillMode: 'ioc' as const,
    cadence: 0 as const,
    rateBps: 850n,
    durationDays: 30,
    expiry: '7d' as const,
    fullTerm: true,
    shorterTerm: false,
    allowsPartialRepay: false,
    tariff: null,
    guardBps: null,
  };
  it('sends the smallest part as the minimum, the whole amount as the maximum and escrow, one collateral figure, and the fill mode', () => {
    const p = createParams(parts, { lending, collateral, leg: { kind: 'erc20' } }, 99n, 'lender');
    expect([p.amount, p.amountMax]).toEqual([10n, 40n]);
    expect([p.collateralAmount, p.collateralAmountMax]).toEqual([100n, 100n]);
    expect([p.interestRateBps, p.interestRateBpsMax]).toEqual([850n, 850n]);
    expect(p.fillMode).toBe(2);
    expect(stakeOf('lender', parts, { lending, collateral })).toEqual({ asset: lending, amount: 40n });
    expect(isRanged(parts)).toBe(true);
  });
  it('refuses a smallest part above the whole amount, and allows it equal', () => {
    expect(partError(41n, 40n)).toBe('part-above-amount');
    expect(partError(40n, 40n)).toBeNull();
    expect(partError(1n, 40n)).toBeNull();
  });
  it('pro-rates the collateral a part asks as the protocol does, rounding down', () => {
    expect(partCollateral(100n, 10n, 40n)).toBe(25n);
    expect(partCollateral(100n, 13n, 40n)).toBe(32n);
    expect(partCollateral(100n, 40n, 40n)).toBe(100n);
    expect(partCollateral(100n, 10n, 0n)).toBe(100n);
  });
});
