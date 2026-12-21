import { describe, expect, it } from 'vitest';
import { NO_COLLECTION, NO_RATE_LINK, NO_STAMP_BOUND } from '@vaipakam/lib/signedOfferWire';
import type { BookSignedOrder } from '../desk/signedBook';
import { orderHashOf, type SignedOrderWire } from '../desk/signedOrder';
import type { AcceptTerms } from '../abi/contractStructs';
import type { Candidate, InstantBorrowRequest, InstantSource } from './borrowNow';
import { gatherSteps, groupedBorrowOn, groupedBorrowSteps, groupingFor, signedSource, splitSigned, type SignedSource } from './signedSources';

type Hex = `0x${string}`;

const WETH = '0x00000000000000000000000000000000000000a1' as Hex;
const LIQ = '0x00000000000000000000000000000000000000b2' as Hex;
const MAKER = '0x00000000000000000000000000000000000000c3' as Hex;
const BORROWER = '0x00000000000000000000000000000000000000d4' as Hex;
const ZERO = '0x0000000000000000000000000000000000000000';
const SIG = `0x${'ab'.repeat(65)}` as Hex;
const want = { termDays: 30, allowsPartialRepay: false };

function order(patch: Partial<SignedOrderWire> = {}): SignedOrderWire {
  return {
    offerType: '0',
    lendingAsset: WETH,
    amount: '100',
    amountMax: '100',
    interestRateBps: '625',
    interestRateBpsMax: '625',
    collateralAsset: LIQ,
    collateralAmount: '500',
    collateralAmountMax: '500',
    durationDays: '30',
    assetType: '0',
    collateralAssetType: '0',
    tokenId: '0',
    quantity: '0',
    collateralTokenId: '0',
    collateralQuantity: '0',
    prepayAsset: ZERO,
    allowsPartialRepay: false,
    allowsPrepayListing: false,
    allowsParallelSale: false,
    expiresAt: '2000',
    fillMode: '1',
    periodicInterestCadence: '0',
    refinanceTargetLoanId: '0',
    useFullTermInterest: false,
    lifecycleFlex: '0',
    integrator: ZERO,
    creatorFull: false,
    creatorMaxCStar: '0',
    creatorAllowFullDowngrade: false,
    maxTreasuryFeeBps: '200',
    maxLoanInitiationFeeBps: '20',
    allowedTaker: ZERO,
    coSigner: ZERO,
    signer: MAKER,
    nonce: '7',
    deadline: '2000',
    ...NO_COLLECTION,
    ...NO_RATE_LINK,
    ...NO_STAMP_BOUND,
    ...patch,
  };
}

function book(o: SignedOrderWire): BookSignedOrder {
  return { orderHash: orderHashOf(o), order: o, signature: SIG, replayPending: false, set: null };
}

const take = (o: SignedOrderWire, open = true) => signedSource(book(o), open, WETH, LIQ, BORROWER, 1000n, want);

function standing(rateBps: bigint, room: bigint, offerId: bigint): Candidate {
  return { source: { kind: 1, owner: ZERO, slot: 0, offerId }, rateBps, room };
}

function signed(rateBps: bigint, amount: bigint, collateral: bigint): SignedSource {
  return { order: book(order({ interestRateBps: String(rateBps), nonce: String(amount + rateBps) })), rateBps, amount, collateral, fee: 0n };
}

describe('the switch and the route', () => {
  it('turns on only for exactly "on"', () => {
    expect(groupedBorrowOn('on')).toBe(true);
    expect(groupedBorrowOn(' on ')).toBe(true);
    expect(groupedBorrowOn(undefined)).toBe(false);
    expect(groupedBorrowOn('')).toBe(false);
    expect(groupedBorrowOn('true')).toBe(false);
    expect(groupedBorrowOn('ON')).toBe(false);
  });

  it('maps the route answer to a grouping, and an unread route to none', () => {
    expect(groupingFor({ group: 'routed', gather: 'unknown' })).toBe('in-transaction');
    expect(groupingFor({ group: 'absent', gather: 'routed' })).toBe('gather-after');
    expect(groupingFor({ group: 'absent', gather: 'absent' })).toBe('separate');
    expect(groupingFor({ group: 'absent', gather: 'unknown' })).toBeNull();
    expect(groupingFor({ group: 'unknown', gather: 'routed' })).toBeNull();
  });
});

describe('signedSource', () => {
  it('takes an open lender order whole: its ceiling and its own collateral', () => {
    const s = take(order({ amount: '60', amountMax: '100' }));
    expect(s).not.toBeNull();
    expect(s!.amount).toBe(100n);
    expect(s!.collateral).toBe(500n);
    expect(s!.rateBps).toBe(625n);
  });

  it('refuses a borrower order, an order not open, and the wrong pair', () => {
    expect(take(order({ offerType: '1' }))).toBeNull();
    expect(take(order(), false)).toBeNull();
    expect(take(order({ collateralAsset: WETH }))).toBeNull();
  });

  it('refuses a rate over the limit, a shorter term, an interest schedule and the borrower\u2019s own order', () => {
    expect(take(order({ interestRateBps: '1001' }))).toBeNull();
    expect(take(order({ durationDays: '29' }))).toBeNull();
    expect(take(order({ periodicInterestCadence: '1' }))).toBeNull();
    expect(take(order({ useFullTermInterest: true }))).toBeNull();
    expect(take(order({ signer: BORROWER }))).toBeNull();
  });
});

describe('splitSigned', () => {
  it('takes a cheaper signed order before a standing source and leaves the rest to the instant market', () => {
    const r = splitSigned([signed(500n, 100n, 400n)], [standing(600n, 1000n, 1n)], 300n, 1200n, 8);
    expect(r.signed).toHaveLength(1);
    expect(r.signedAmount).toBe(100n);
    expect(r.signedCollateral).toBe(400n);
    expect(r.restAmount).toBe(200n);
    expect(r.restCollateral).toBe(800n);
  });

  it('leaves a dearer signed order out when the standing sources cover the amount', () => {
    const r = splitSigned([signed(700n, 100n, 400n)], [standing(600n, 1000n, 1n)], 300n, 1200n, 8);
    expect(r.signed).toHaveLength(0);
    expect(r.restAmount).toBe(300n);
    expect(r.restCollateral).toBe(1200n);
  });

  it('passes over a signed order larger than what is still wanted', () => {
    const r = splitSigned([signed(500n, 400n, 400n)], [standing(600n, 1000n, 1n)], 300n, 1200n, 8);
    expect(r.signed).toHaveLength(0);
  });

  it('passes over a signed order whose collateral is more than is left, and still takes a later one', () => {
    const big = signed(400n, 100n, 900n);
    const small = signed(450n, 100n, 300n);
    const r = splitSigned([big, small], [standing(600n, 1000n, 1n)], 300n, 500n, 8);
    expect(r.signed).toEqual([small]);
    expect(r.restCollateral).toBe(200n);
  });
});

describe('the batch', () => {
  const fill = { order: book(order()), terms: { nonce: 1n } as unknown as AcceptTerms, termsSignature: SIG };
  const instant = { req: { principalAmount: 1n } as unknown as InstantBorrowRequest, sources: [] as InstantSource[] };

  it('sends the fills, then the instant borrow, then the grouping step', () => {
    const steps = groupedBorrowSteps([fill, fill], instant, BORROWER, 'in-transaction');
    expect(steps.map((s) => s.functionName)).toEqual(['acceptSignedOffer', 'acceptSignedOffer', 'borrowInstant', 'groupOpenedLoans']);
    expect(steps[3]!.args).toEqual([BORROWER]);
    expect(steps[0]!.args[1]).toBe(SIG);
    expect(steps[0]!.args[4]).toBe(SIG);
  });

  it('carries no grouping step where the network does not route it, and no instant borrow when nothing is left', () => {
    expect(groupedBorrowSteps([fill], instant, BORROWER, 'gather-after').map((s) => s.functionName)).toEqual(['acceptSignedOffer', 'borrowInstant']);
    expect(groupedBorrowSteps([fill], null, BORROWER, 'in-transaction').map((s) => s.functionName)).toEqual(['acceptSignedOffer', 'groupOpenedLoans']);
  });

  it('gathers each signed loan into the borrowing', () => {
    const steps = gatherSteps(9n, [3n, 4n]);
    expect(steps.map((s) => [s.functionName, s.args])).toEqual([
      ['gather', [9n, 3n]],
      ['gather', [9n, 4n]],
    ]);
  });
});
