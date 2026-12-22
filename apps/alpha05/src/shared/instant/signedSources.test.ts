import { describe, expect, it } from 'vitest';
import { NO_COLLECTION, NO_RATE_LINK, NO_STAMP_BOUND } from '@vaipakam/lib/signedOfferWire';
import type { BookSignedOrder } from '../desk/signedBook';
import { orderHashOf, type SignedOrderWire } from '../desk/signedOrder';
import type { AcceptTermsMessage } from '../offers/acceptTerms';
import type { Candidate, InstantBorrowRequest, InstantSource } from './borrowNow';
import { encodeAbiParameters, encodeEventTopics, encodeFunctionResult, type Abi, type Log } from 'viem';
import { BorrowingFacetABI, InstantMarketFacetABI, SignedOfferFacetABI } from '@vaipakam/contracts/abis';
import {
  gatherPlan,
  gatherResult,
  gatherSteps,
  groupedBorrowOn,
  groupedBorrowSteps,
  groupedOutcome,
  groupingFor,
  instantResultOfBatch,
  signedOutsideBorrowing,
  signedFillTerms,
  signedSource,
  splitSigned,
  type SignedSource,
} from './signedSources';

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
  return { order: book(order({ interestRateBps: String(rateBps), nonce: String(amount + rateBps) })), rateBps, amount, collateral, fee: 0n, makerFree: null };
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

describe('signedSource keeps the borrower\u2019s own terms', () => {
  it('refuses a longer term, another partial-repayment choice and a prepay listing, even where the order is flexible', () => {
    // The fill opens on the order's own terms; the instant market's flexible
    // choices do not reach it.
    expect(take(order({ durationDays: '31' }))).toBeNull();
    expect(take(order({ allowsPartialRepay: true }))).toBeNull();
    expect(take(order({ allowsPartialRepay: true, lifecycleFlex: '1' }))).toBeNull();
    expect(take(order({ allowsPrepayListing: true }))).toBeNull();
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
  const fill = { order: book(order()), terms: { nonce: 1n } as unknown as AcceptTermsMessage, termsSignature: SIG };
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

// ─── The outcome, read from the transaction's own logs ─────────────────────

const DIAMOND = '0x00000000000000000000000000000000000000ee' as Hex;
const H1 = `0x${'11'.repeat(32)}` as Hex;
const H2 = `0x${'22'.repeat(32)}` as Hex;

function log(abi: Abi, eventName: string, args: Record<string, unknown>, data: { types: { type: string }[]; values: unknown[] }, address: Hex = DIAMOND): Log {
  return {
    address,
    topics: encodeEventTopics({ abi, eventName, args } as never) as Log['topics'],
    data: encodeAbiParameters(data.types, data.values),
  } as unknown as Log;
}
const filled = (orderHash: Hex, loanId: bigint) =>
  log(SignedOfferFacetABI as Abi, 'SignedOfferFilled', { orderHash, signer: MAKER, acceptor: BORROWER }, { types: [{ type: 'uint256' }, { type: 'uint256' }], values: [loanId + 100n, loanId] });
const added = (borrowingId: bigint, loanId: bigint, address?: Hex) => log(BorrowingFacetABI as Abi, 'BorrowingLoanAdded', { borrowingId, loanId }, { types: [], values: [] }, address);
const instantOpened = (borrowingId: bigint, loanId: bigint) =>
  log(InstantMarketFacetABI as Abi, 'InstantLoanOpened', { borrowingId, loanId }, { types: [{ type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }], values: [0n, 10n, 600n, 50n] });

describe('groupedOutcome', () => {
  it('reads each signed loan and the borrowing every loan joined', () => {
    const o = groupedOutcome([filled(H1, 7n), filled(H2, 8n), instantOpened(3n, 9n), added(3n, 7n), added(3n, 8n)], DIAMOND, [H1, H2]);
    expect(o.signedLoans).toEqual([
      { orderHash: H1, loanId: 7n },
      { orderHash: H2, loanId: 8n },
    ]);
    expect(o.borrowingOf.get(7n)).toBe(3n);
    expect(o.borrowingOf.get(9n)).toBe(3n);
    expect(signedOutsideBorrowing(o, [9n])).toBe(0);
  });

  it('never reads another contract’s log, and counts a missing loan as outside', () => {
    const elsewhere = '0x00000000000000000000000000000000000000ff' as Hex;
    const o = groupedOutcome([filled(H1, 7n), instantOpened(3n, 9n), added(3n, 7n, elsewhere)], DIAMOND, [H1, H2]);
    expect(o.signedLoans[1]!.loanId).toBeNull();
    expect(o.borrowingOf.has(7n)).toBe(false);
    expect(signedOutsideBorrowing(o, [9n])).toBe(2);
  });

  it('with no instant fill, the signed loans grouped together count as grouped', () => {
    const o = groupedOutcome([filled(H1, 7n), filled(H2, 8n), added(4n, 7n), added(4n, 8n)], DIAMOND, [H1, H2]);
    expect(signedOutsideBorrowing(o, [])).toBe(0);
  });
});

describe('gatherPlan and gatherResult', () => {
  it('gathers the signed loans not yet in the instant fills’ borrowing', () => {
    const o = groupedOutcome([filled(H1, 7n), filled(H2, 8n), instantOpened(3n, 9n)], DIAMOND, [H1, H2]);
    expect(gatherPlan(o, [9n])).toEqual({ borrowingId: 3n, loanIds: [7n, 8n] });
    expect(signedOutsideBorrowing(o, [9n])).toBe(2);
  });

  it('has nothing to gather into when the instant fills opened no borrowing', () => {
    const o = groupedOutcome([filled(H1, 7n)], DIAMOND, [H1]);
    expect(gatherPlan(o, [])).toBeNull();
  });

  it('reads which loans joined and which wait (a protected account’s delay)', () => {
    expect(gatherResult([added(3n, 7n), added(5n, 8n)], DIAMOND, 3n, [7n, 8n])).toEqual({ joined: [7n], waiting: [8n] });
  });
});

describe('instantResultOfBatch', () => {
  it('decodes the instant borrow’s result from the step after the signed fills', () => {
    const result = encodeFunctionResult({ abi: InstantMarketFacetABI as Abi, functionName: 'borrowInstant', result: [10n, []] as never });
    const decoded = instantResultOfBatch(
      [
        { success: true, returnData: '0x' },
        { success: true, returnData: result },
      ],
      1,
    ) as readonly unknown[];
    expect(decoded[0]).toBe(10n);
    expect(instantResultOfBatch([{ success: true, returnData: '0x' }], 1)).toBeNull();
  });
});

describe('the rate a signed fill is signed at', () => {
  const ctx = { acceptor: BORROWER, riskTermsHash: `0x${'00'.repeat(32)}` as Hex, nonce: 1n, deadline: 9n, illiquidLending: false, illiquidCollateral: false };
  const source = (patch: Partial<SignedOrderWire>, rateBps: bigint): SignedSource =>
    ({ order: { order: order(patch), orderHash: `0x${'11'.repeat(32)}` }, rateBps, amount: 100n, collateral: 500n, fee: 0n, makerFree: null }) as unknown as SignedSource;
  it('a rate-linked order is signed at the reviewed rate, not its floor', () => {
    expect(signedFillTerms(source({ linkKind: '1' } as never, 710n), ctx).interestRateBps).toBe(710n);
  });
  it('an order with no link keeps its own rate, which the protocol matches exactly', () => {
    expect(signedFillTerms(source({}, 710n), ctx).interestRateBps).toBe(625n);
  });
});
