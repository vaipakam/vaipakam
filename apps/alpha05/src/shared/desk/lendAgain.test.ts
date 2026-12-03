import { describe, expect, it } from 'vitest';
import { lendAgain, rateText } from './lendAgain';
import { checkTicket, ticketDraft } from './ticket';

type Hex = `0x${string}`;

const USDC = '0x036cbd53842c5426634e7929541ec2318f3dcf7e' as Hex;
const WETH = '0x4200000000000000000000000000000000000006' as Hex;
const LENDER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8' as Hex;
const BORROWER = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC' as Hex;
const meta = { [USDC]: { symbol: 'USDC', decimals: 6 }, [WETH]: { symbol: 'WETH', decimals: 18 } } as never;
const loan = {
  principal: 12_500_500_000n,
  principalAsset: USDC,
  assetType: 0,
  interestRateBps: 950n,
  durationDays: 90n,
  collateralAsset: WETH,
  collateralAmount: 7_250_000_000_000_000_000n,
  collateralAssetType: 0,
  lender: LENDER,
  borrower: BORROWER,
  useFullTermInterest: true,
  allowsPartialRepay: false,
  periodicInterestCadence: 0,
};

describe('lend again on the same terms (#4204)', () => {
  it('fills the ticket for a private order with the other party, on the same terms', () => {
    const a = lendAgain(loan, true, LENDER, meta);
    expect(a).toMatchObject({
      kind: 'offer',
      key: `${USDC}-${WETH}-90`,
      input: { side: 'lender', amount: '12500.5', collateral: '7.25', rate: '9.5', mode: 'private', taker: BORROWER.toLowerCase() },
    });
    const b = lendAgain(loan, true, BORROWER, meta);
    expect(b).toMatchObject({ kind: 'offer', input: { side: 'borrower', taker: LENDER.toLowerCase() } });
  });

  it('fills a ticket that checks, and signs nothing by itself', () => {
    const a = lendAgain(loan, true, LENDER, meta);
    if (a.kind !== 'offer') throw new Error('expected an offer');
    const ctx = { connected: true, sameNetwork: true, market: a.market, config: { maxDurationDays: 365n }, decimals: { lending: 6, collateral: 18 }, terms: 'ready' as const, viewer: LENDER };
    const checked = checkTicket(a.input, ctx);
    expect(checked).toMatchObject({ ok: true, amount: loan.principal, collateral: loan.collateralAmount, rateBps: 950n, taker: BORROWER.toLowerCase() });
    if (!checked.ok) throw new Error('blocked');
    expect(ticketDraft(a.input, checked, a.market, 1n).parsed).toMatchObject({ rateBps: 950n, durationDays: 90, fillMode: 'aon' });
  });

  it('leaves an amount to type when the decimals are unknown or the loan no longer records it', () => {
    expect(lendAgain(loan, true, LENDER, null)).toMatchObject({ kind: 'offer', input: { amount: '', collateral: '', rate: '9.5' } });
    expect(lendAgain({ ...loan, principal: 0n }, true, LENDER, meta)).toMatchObject({ kind: 'offer', input: { amount: '', collateral: '7.25' } });
  });

  it('is offered only to a party of a repaid token loan, and said not offered for non-token collateral', () => {
    expect(lendAgain(loan, false, LENDER, meta)).toEqual({ kind: 'none' });
    expect(lendAgain(loan, true, WETH, meta)).toEqual({ kind: 'none' });
    expect(lendAgain({ ...loan, assetType: 1 }, true, LENDER, meta)).toEqual({ kind: 'none' });
    expect(lendAgain({ ...loan, collateralAssetType: 1 }, true, LENDER, meta)).toEqual({ kind: 'not-offered', reason: 'nft-collateral' });
    expect(lendAgain({ ...loan, borrower: LENDER }, true, LENDER, meta)).toEqual({ kind: 'not-offered', reason: 'other' });
  });

  it('is not offered for a loan whose lifecycle settings the ticket cannot repeat', () => {
    for (const changed of [{ useFullTermInterest: false }, { allowsPartialRepay: true }, { periodicInterestCadence: 1 }]) {
      expect(lendAgain({ ...loan, ...changed }, true, LENDER, meta)).toEqual({ kind: 'not-offered', reason: 'lifecycle' });
    }
  });

  it('writes a rate the ticket reads back exactly', () => {
    expect(rateText(950n)).toBe('9.5');
    expect(rateText(925n)).toBe('9.25');
    expect(rateText(1000n)).toBe('10');
    expect(rateText(5n)).toBe('0.05');
    expect(rateText(10n)).toBe('0.1');
  });
});
