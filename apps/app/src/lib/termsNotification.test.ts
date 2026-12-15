import { SMALL_VALUE_NUMERAIRE } from '@vaipakam/lib/termsAlertNotifications';
import { describe, expect, it } from 'vitest';
import {
  amountStatementOf,
  collateralLegOf,
  hasProtectionRow,
  lendLegOf,
  marginOfBps,
  newestStatedAmount,
  pctOfBps,
  statesIntegrator,
  termsBagOf,
  warningsOf,
  recordPartyOf,
} from './termsNotification';
import type { IndexedNotification } from '../data/indexer';

const row = (kind: string, data: Record<string, unknown> | null): IndexedNotification => ({
  id: 1,
  kind,
  loanId: null,
  offerId: null,
  eventKind: null,
  data,
  createdAt: 0,
  blockNumber: 1,
  logIndex: 0,
});
const USDC = '0x0000000000000000000000000000000000000Ab1';

describe('#3719 — reading a terms bag', () => {
  it('keeps only well-formed values', () => {
    expect(
      termsBagOf(row('offer_terms', { step: 'created', amount: '100', rateBps: 500, lendingAsset: USDC, integrator: 'nope', warnings: '2' })),
    ).toEqual({ step: 'created', amount: '100', rateBps: 500, lendingAsset: USDC.toLowerCase() });
    expect(termsBagOf(row('loan_matched', null))).toBeNull();
    expect(termsBagOf(row('loan_matched', {}))).toBeNull();
  });

  it('an NFT rental lends the NFT and charges a daily fee in its payment token, never a figure of the NFT', () => {
    const NFT = '0x0000000000000000000000000000000000000Ab4';
    const loan = termsBagOf(
      row('loan_matched', {
        principal: '1000000',
        principalAsset: NFT,
        assetType: 2,
        tokenId: '42',
        quantity: '3',
        prepayAsset: USDC,
        collateralAsset: NFT,
        collateralAssetType: 1,
        collateralTokenId: '9',
        collateralAmount: '1',
      }),
    )!;
    expect(lendLegOf(loan)).toEqual({
      kind: 'rental',
      nft: { asset: NFT.toLowerCase(), tokenId: '42', quantity: '3' },
      feeAsset: USDC.toLowerCase(),
      dailyFee: '1000000',
      dailyFeeMax: undefined,
    });
    // An ERC-721's quantity is always one, so none is stated; its figure is
    // its id, never the collateralAmount.
    expect(collateralLegOf(loan)).toEqual({ kind: 'nft', nft: { asset: NFT.toLowerCase(), tokenId: '9', quantity: undefined } });

    // An offer's event names neither the fee's token nor an ERC-1155's quantity.
    const offer = termsBagOf(row('offer_terms', { step: 'created', lendingAsset: NFT, assetType: 2, tokenId: '42', amount: '5', amountMax: '5' }))!;
    expect(lendLegOf(offer)).toEqual({
      kind: 'rental',
      nft: { asset: NFT.toLowerCase(), tokenId: '42', quantity: null },
      feeAsset: undefined,
      dailyFee: '5',
      dailyFeeMax: '5',
    });
  });

  it('an ERC-20 leg is an amount of its token; a loan has no upper bound', () => {
    const loan = termsBagOf(row('loan_matched', { principal: '7', principalAsset: USDC, assetType: 0, collateralAmount: '2', collateralAsset: USDC }))!;
    expect(lendLegOf(loan)).toEqual({ kind: 'erc20', asset: USDC.toLowerCase(), amount: '7', amountMax: undefined });
    expect(collateralLegOf(loan)).toEqual({ kind: 'erc20', asset: USDC.toLowerCase(), amount: '2', amountMax: undefined });
    // An offer edit names no asset: the leg has amounts and no token.
    const edit = termsBagOf(row('offer_terms', { step: 'edited', amount: '1', amountMax: '2' }))!;
    expect(lendLegOf(edit)).toEqual({ kind: 'erc20', asset: undefined, amount: '1', amountMax: '2' });
  });

  it('an edit that names its assets and term reads them; a slot keeps its longest term', () => {
    const edit = termsBagOf(
      row('offer_terms', { step: 'edited', amount: '1', amountMax: '1', lendingAsset: USDC, collateralAsset: USDC, durationDays: 30 }),
    )!;
    expect(lendLegOf(edit)).toEqual({ kind: 'erc20', asset: USDC.toLowerCase(), amount: '1', amountMax: '1' });
    expect(edit.durationDays).toBe(30);
    const slot = termsBagOf(row('slot_terms', { slot: 1, lendingAsset: USDC, collateralAsset: USDC, maxDurationDays: 90 }))!;
    expect(slot.maxDurationDays).toBe(90);
  });

  it('never states an amount whose token decimals are not known; a range is never half shown', () => {
    const shown = (text: string) => ({ kind: 'shown' as const, text });
    const unread = { kind: 'unread' as const, asset: '0x0000…0Ab1' };
    expect(amountStatementOf(unread, null, false)).toEqual({ kind: 'unread', asset: '0x0000…0Ab1' });
    expect(amountStatementOf(shown('1 USDC'), unread, true)).toEqual({ kind: 'unread', asset: '0x0000…0Ab1' });
    expect(amountStatementOf(shown('1 USDC'), shown('2 USDC'), true)).toEqual({ kind: 'range', min: '1 USDC', max: '2 USDC' });
    expect(amountStatementOf(shown('1 USDC'), shown('1 USDC'), false)).toEqual({ kind: 'one', text: '1 USDC' });
    expect(amountStatementOf(null, shown('2 USDC'), false)).toEqual({ kind: 'one', text: '2 USDC' });
    expect(amountStatementOf(null, null, false)).toBeNull();
  });

  it('reads rates and margins as percents', () => {
    expect(pctOfBps(1250)).toBe('12.50');
    expect(pctOfBps(5)).toBe('0.05');
    expect(marginOfBps(50)).toBe('+0.50%');
    expect(marginOfBps(-25)).toBe('-0.25%');
    expect(marginOfBps(0)).toBe('+0.00%');
  });

  it('names the four warnings of the #3719 table and reports every other set bit', () => {
    const none = { pairConsent: false, farAbove: false, farBelow: false, concentration: false, other: [] };
    expect(warningsOf(0)).toEqual(none);
    expect(warningsOf(2)).toEqual({ ...none, farAbove: true });
    expect(warningsOf(4 | 1 | 8)).toEqual({ ...none, pairConsent: true, farBelow: true, concentration: true });
    // A bit this build does not know is kept, never dropped.
    expect(warningsOf(16 | 128 | 256)).toEqual({ ...none, other: [4, 7, 8] });
  });

  it('says "no integrator" only for an event that carries the field', () => {
    expect(statesIntegrator({ warnings: 0 })).toBe(true);
    expect(statesIntegrator({ principal: '1' })).toBe(false);
  });

  it('takes the newest loan or offer row that states an amount; an NFT leg has no price', () => {
    const rows = [
      row('protection_lowered', { step: 'keeper_access_on' }),
      row('offer_terms', { step: 'edited', amount: '5' }),
      row('offer_terms', { step: 'created', amount: '10', amountMax: '20', lendingAsset: USDC, assetType: 0 }),
      row('loan_matched', { principal: '7', principalAsset: USDC, assetType: 1 }),
    ];
    expect(newestStatedAmount(rows)).toEqual({ kind: 'erc20', asset: USDC.toLowerCase(), amount: 20n });
    expect(newestStatedAmount([rows[0], rows[1], rows[3]])).toEqual({ kind: 'unpriced' });
    expect(newestStatedAmount(rows.slice(0, 2))).toBeNull();
    expect(hasProtectionRow(rows)).toBe(true);
    expect(hasProtectionRow(rows.slice(1))).toBe(false);
    expect(hasProtectionRow([row('protection_changed', { step: 'protection_role', role: 1 })])).toBe(true);
  });

  it('reads the small value from the shared library: 100 numeraire units, 1e18-scaled', () => {
    expect(SMALL_VALUE_NUMERAIRE).toBe(100n * 10n ** 18n);
  });
});

describe('#3744 — a loan opening told to the loan record’s party', () => {
  it('names the side only on a loan_matched row that says so', () => {
    expect(recordPartyOf({ kind: 'loan_matched', data: { recordParty: 'lender', principal: '1' } })).toBe('lender');
    expect(recordPartyOf({ kind: 'loan_matched', data: { recordParty: 'borrower' } })).toBe('borrower');
    // The side's holder, a malformed value or another kind: no record party.
    expect(recordPartyOf({ kind: 'loan_matched', data: { principal: '1' } })).toBeNull();
    expect(recordPartyOf({ kind: 'loan_matched', data: { recordParty: 'treasury' } })).toBeNull();
    expect(recordPartyOf({ kind: 'loan_matched', data: null })).toBeNull();
    expect(recordPartyOf({ kind: 'offer_terms', data: { recordParty: 'lender' } })).toBeNull();
  });
});
