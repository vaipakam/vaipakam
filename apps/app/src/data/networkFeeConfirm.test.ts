/**
 * #4321 — the pause store and the loan-step helpers.
 */
import { describe, expect, it } from 'vitest';
import {
  acceptLoanStep,
  batchLoanFeeStep,
  getNetworkFeeConfirm,
  loanFeeStep,
  requestNetworkFeeConfirm,
} from './networkFeeConfirm';

const A = `0x${'aa'.repeat(20)}` as const;
const B = `0x${'bb'.repeat(20)}` as const;
const step = { functionName: 'repayLoan', args: [1n], loan: null };

describe('requestNetworkFeeConfirm', () => {
  it('waits for the answer and clears once answered', async () => {
    const p = requestNetworkFeeConfirm(step);
    const pending = getNetworkFeeConfirm();
    expect(pending?.step).toBe(step);
    pending!.answer(true);
    await expect(p).resolves.toBe(true);
    expect(getNetworkFeeConfirm()).toBeNull();
  });

  it('answers an older unanswered request as cancelled when a newer one comes', async () => {
    const first = requestNetworkFeeConfirm(step);
    const second = requestNetworkFeeConfirm(step);
    await expect(first).resolves.toBe(false);
    const stale = getNetworkFeeConfirm();
    stale!.answer(false);
    await expect(second).resolves.toBe(false);
  });
});

describe('loan step helpers', () => {
  it('takes an accept\'s amount and signature end from its signed terms', () => {
    expect(acceptLoanStep({ assetType: 0, lendingAsset: A, amount: 5n, deadline: 99n })).toEqual({
      loan: { asset: A, amount: 5n },
      signedUntil: 99n,
    });
    expect(acceptLoanStep({ assetType: 1, lendingAsset: A, amount: 5n, deadline: 99n }).loan).toBeNull();
  });

  it('takes an open loan\'s outstanding principal, none for a rental', () => {
    expect(loanFeeStep({ assetType: 0, lendingAsset: A, principal: '7' })).toEqual({
      loan: { asset: A, amount: 7n },
    });
    expect(loanFeeStep({ assetType: 2, lendingAsset: A, principal: '7' }).loan).toBeNull();
  });

  it('sums a batch of one asset, and states no amount for mixed assets', () => {
    expect(
      batchLoanFeeStep([
        { assetType: 0, lendingAsset: A, principal: '3' },
        { assetType: 0, lendingAsset: A.toUpperCase().replace('0X', '0x'), principal: 4n },
      ]),
    ).toEqual({ loan: { asset: A, amount: 7n }, loanCount: 2 });
    expect(
      batchLoanFeeStep([
        { assetType: 0, lendingAsset: A, principal: '3' },
        { assetType: 0, lendingAsset: B, principal: '4' },
      ]).loan,
    ).toBeNull();
  });
});
