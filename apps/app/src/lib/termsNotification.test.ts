import { describe, expect, it } from 'vitest';
import {
  hasProtectionRow,
  marginOfBps,
  newestStatedAmount,
  pctOfBps,
  statesIntegrator,
  termsBagOf,
  warningsOf,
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

  it('reads rates and margins as percents', () => {
    expect(pctOfBps(1250)).toBe('12.50');
    expect(pctOfBps(5)).toBe('0.05');
    expect(marginOfBps(50)).toBe('+0.50%');
    expect(marginOfBps(-25)).toBe('-0.25%');
    expect(marginOfBps(0)).toBe('+0.00%');
  });

  it('names the two rate warnings and reports every other set bit', () => {
    expect(warningsOf(0)).toEqual({ farAbove: false, farBelow: false, other: [] });
    expect(warningsOf(2)).toEqual({ farAbove: true, farBelow: false, other: [] });
    expect(warningsOf(4 | 1 | 8)).toEqual({ farAbove: false, farBelow: true, other: [0, 3] });
  });

  it('says "no integrator" only for an event that carries the field', () => {
    expect(statesIntegrator({ warnings: 0 })).toBe(true);
    expect(statesIntegrator({ principal: '1' })).toBe(false);
  });

  it('finds the newest ERC-20 amount a loan or offer row states, skipping NFTs and other kinds', () => {
    const rows = [
      row('protection_lowered', { step: 'keeper_access_on' }),
      row('offer_terms', { step: 'edited', amount: '5' }),
      row('loan_matched', { principal: '7', principalAsset: USDC, assetType: 1 }),
      row('offer_terms', { step: 'created', amount: '10', amountMax: '20', lendingAsset: USDC, assetType: 0 }),
    ];
    expect(newestStatedAmount(rows)).toEqual({ asset: USDC.toLowerCase(), amount: 20n });
    expect(newestStatedAmount(rows.slice(0, 3))).toBeNull();
    expect(hasProtectionRow(rows)).toBe(true);
    expect(hasProtectionRow(rows.slice(1))).toBe(false);
  });
});
