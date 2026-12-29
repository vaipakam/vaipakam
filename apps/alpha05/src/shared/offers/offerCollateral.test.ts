import { describe, expect, it } from 'vitest';
import { BaseError, ContractFunctionRevertedError, type PublicClient } from 'viem';
import type { CopyAccess } from '../copy/useCopy';
import { BasketFacetABI } from '@vaipakam/contracts/abis';
import { offerFit } from './model';
import { cancelOfferFrom, cancelReceipt, cancelRefund, refundLegs, type CancelReview } from './cancel';
import { collateralWords } from './collateralWords';
import { detailAction, type OfferDetail } from './offerDetail';
import { guardable } from './priceGuard';
import { readOffer } from './reads';
import { BORROWER, LENDER, TLIQ, WETH, offer } from './testOffer';

type Hex = `0x${string}`;
const D: Hex = '0x00000000000000000000000000000000000000dd';
const ZERO: Hex = '0x0000000000000000000000000000000000000000';
const C: Hex = '0x4444444444444444444444444444444444444444';
const copy = { text: (k: string) => k, format: (k: string, v: Record<string, string>) => `${k}${JSON.stringify(v)}` } as unknown as Pick<CopyAccess, 'text' | 'format'>;

const revert = (errorName: string) => new BaseError(errorName, { cause: Object.assign(new ContractFunctionRevertedError({ abi: BasketFacetABI as never, functionName: 'getOfferCollateral', message: errorName }), { data: { errorName } }) });

/** A client whose `getOffer` answers `record`, with the named answers beside. */
function client(record: Record<string, unknown>, answers: Record<string, unknown> = {}) {
  const asked: string[] = [];
  const c = {
    readContract: async ({ functionName }: { functionName: string }) => {
      asked.push(functionName);
      if (functionName === 'getOffer') return record;
      const a = answers[functionName];
      if (a instanceof Error) throw a;
      if (a === undefined) throw new Error(`not asked for: ${functionName}`);
      return a;
    },
  };
  return { c: c as unknown as PublicClient, asked };
}

const basketRecord = (over: Record<string, unknown> = {}) => ({ ...offer({ offerType: 1, creator: BORROWER, collateralAsset: ZERO, collateralAmount: 0n, collateralAmountMax: 0n }), rentalBufferBpsAtCreate: 0, refinanceCarryOver: false, ...over });
const LEGS = [
  { asset: TLIQ, amount: 30n, openingCapBps: 0, lenderCapBps: 0, minLineBps: 0 },
  { asset: C, amount: 40n, openingCapBps: 0, lenderCapBps: 0, minLineBps: 0 },
];
const set = (kind: number) => ({ kind, listCount: 12, low: 5n, high: 9n, root: '0x', listHash: '0x', label: '', exclusions: [7n] });

describe('what an offer’s collateral is', () => {
  it('asks for nothing more where the record names one token', async () => {
    const { c, asked } = client({ ...offer() });
    expect(await readOffer(c, D, 7n)).toMatchObject({ collateralKind: 'single', collateralAsset: TLIQ });
    expect(asked).toEqual(['getOffer']);
  });
  it('reads every asset of a basket', async () => {
    const o = await readOffer(client(basketRecord(), { getOfferCollateral: [1, LEGS] }).c, D, 7n);
    expect(o).toMatchObject({ collateralKind: 'basket', legs: [{ asset: TLIQ, amount: 30n }, { asset: C, amount: 40n }] });
    expect(o).not.toHaveProperty('collateralAsset');
  });
  it('reads the set, the loans and the principal of each for a collection offer', async () => {
    const o = await readOffer(client({ ...offer({ collateralAssetType: 1, collateralAsset: C }) }, { getCollectionOffer: [set(2), 100n, 5, 2] }).c, D, 7n);
    expect(o).toMatchObject({ collateralKind: 'collection', collateralAsset: C, set: { kind: 'range', low: 5n, high: 9n, exclusions: [7n] }, perLoan: 100n, loans: 5, filled: 2 });
  });
  it('keeps a lender’s offer against one NFT as one collateral', async () => {
    const o = await readOffer(client({ ...offer({ collateralAssetType: 1, collateralAsset: C }) }, { getCollectionOffer: [set(0), 0n, 0, 0] }).c, D, 7n);
    expect(o).toMatchObject({ collateralKind: 'single', collateralAsset: C });
  });
  it('says unread when the read is refused, and single where the protocol has no such read', async () => {
    expect((await readOffer(client(basketRecord(), { getOfferCollateral: revert('Paused') }).c, D, 7n)).collateralKind).toBe('unread');
    expect((await readOffer(client(basketRecord(), { getOfferCollateral: revert('FunctionDoesNotExist') }).c, D, 7n)).collateralKind).toBe('single');
  });
  it('lets a failed source be asked elsewhere, never as an answer', async () => {
    await expect(readOffer(client(basketRecord(), { getOfferCollateral: new Error('timed out') }).c, D, 7n)).rejects.toThrow('timed out');
  });
});

describe('what a reader is told and offered', () => {
  const { collateralKind: _k, collateralAsset: _a, collateralAssetType: _t, collateralAmount: _m, collateralAmountMax: _x, collateralAmountFilled: _f, collateralTokenId: _i, collateralQuantity: _q, ...base } = offer({ offerType: 1, creator: BORROWER });
  const legs = LEGS.map((l) => ({ asset: l.asset, amount: l.amount, lenderCapBps: 0 }));
  const basket = { ...base, collateralKind: 'basket' as const, legs };
  const SET_TERMS = { collateralKind: 'collection' as const, collateralAsset: C, collateralAssetType: 1, collateralQuantity: 1n, set: { kind: 'listed' as const, count: 12 }, perLoan: 100n, loans: 5, filled: 2 };
  const collection = { ...base, offerType: 0, ...SET_TERMS };
  const unread = { ...base, collateralKind: 'unread' as const };
  const detail = (o: typeof basket | typeof collection | typeof unread, purpose: 'plain' | 'loan-sale' = 'plain') =>
    ({ kind: 'offer', id: 7n, offer: o, state: 'open', purpose, linkedLoanId: 0n, routeDead: null, owner: BORROWER, block: 1n }) as Extract<OfferDetail, { kind: 'offer' }>;

  it('names every asset with its amount', () => {
    const words = collateralWords(basket, null, copy.format as CopyAccess['format']);
    expect(words).toContain('offerBook.basketAll');
    expect(words.match(/0x/g)?.length).toBe(2);
  });
  it('says a lender’s basket of three takes any two, each with the lender’s own limit', () => {
    const three = [TLIQ, C, WETH].map((asset, i) => ({ asset, amount: 0n, lenderCapBps: i === 0 ? 6000 : 0 }));
    const words = collateralWords({ collateralKind: 'basket', legs: three }, null, copy.format as CopyAccess['format']);
    expect(words).toContain('offerBook.basketChoice');
    expect(words.match(/offerBook\.basketLegCap/g)?.length).toBe(1);
  });
  it('says a set, never one token’s number', () => {
    expect(collateralWords(collection, null, copy.format as CopyAccess['format'])).toMatch(/collateralSet.*setListed/);
  });
  it('offers no button for a basket, a set or an unread collateral, and the review of a listed basket loan', () => {
    expect(detailAction(detail(basket), LENDER)).toEqual({ kind: 'elsewhere', why: 'basket' });
    expect(detailAction(detail(basket, 'loan-sale'), LENDER)).toEqual({ kind: 'accept' });
    expect(detailAction(detail(collection), LENDER)).toEqual({ kind: 'elsewhere', why: 'collection' });
    expect(detailAction(detail(unread), LENDER)).toEqual({ kind: 'collateral-unread' });
    expect(detailAction(detail(unread), BORROWER)).toEqual({ kind: 'cancel' });
  });
  it('leaves them out of a match list by name', () => {
    expect(offerFit(basket, LENDER, 'lender')).toBe('basket');
    expect(offerFit(collection, LENDER, 'borrower')).toBe('collection');
    expect(offerFit(unread, LENDER, 'lender')).toBe('collateral-unread');
  });
  it('offers a price guard only against one token', () => {
    expect(guardable(offer())).toBe(true);
    expect(guardable(basket)).toBe(false);
    expect(guardable(unread)).toBe(false);
  });

  it('returns every asset of a basket request, each on its own row and checked on its own', () => {
    const o = cancelOfferFrom(basketRecord(), { collateralKind: 'basket', legs });
    const refund = cancelRefund(o, 0n);
    expect(refund).toEqual({ kind: 'legs', legs: [{ asset: TLIQ, amount: 30n }, { asset: C, amount: 40n }] });
    if (refund.kind === 'none') throw new Error('unreachable');
    expect(refundLegs(o, refund).map((x) => [x.leg.asset, x.expected])).toEqual([[TLIQ, 30n], [C, 40n]]);
    const review = { identity: 'i', offerId: 7n, facts: { offer: o, state: 'open', linkedLoanId: 0n, paused: false, payee: BORROWER, protection: null, chainNow: 10, routeDead: null }, refund, route: 'credit', dryRun: null, readAt: 0 } as CancelReview;
    const rows = cancelReceipt(review, BORROWER, { amount: (a, v) => `${v} ${a}`, nft: () => 'nft' }, copy as never).rows;
    expect(rows.filter((x) => x.label.startsWith('offerCancel.rowReturnsOf')).map((x) => x.value)).toEqual([
      { kind: 'amount', asset: TLIQ, amount: 30n },
      { kind: 'amount', asset: C, amount: 40n },
    ]);
  });
  it('sizes nothing when what was pledged could not be read', () => {
    const o = cancelOfferFrom(basketRecord(), { collateralKind: 'unread' });
    expect(cancelRefund(o, 0n)).toEqual({ kind: 'measured', why: 'collateralUnread' });
    expect(refundLegs(o, { kind: 'measured', why: 'collateralUnread' })).toEqual([]);
  });
  it('returns a collection offer’s unlent principal', () => {
    const o = cancelOfferFrom(basketRecord({ offerType: 0, amount: 500n, amountMax: 500n, amountFilled: 200n }), SET_TERMS);
    expect(cancelRefund(o, 0n)).toEqual({ kind: 'erc20', asset: WETH, amount: 300n });
  });
});
