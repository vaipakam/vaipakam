import { describe, expect, it } from 'vitest';
import { encodeAbiParameters, encodeEventTopics, type Abi, type Log } from 'viem';
import { AddCollateralFacetABI, PartialWithdrawalFacetABI } from '@vaipakam/contracts/abis';
import { collateralAdded, collateralWithdrawn, curedFromFallback } from './collateralLog';

const DIAMOND = '0x00000000000000000000000000000000000000d1' as const;
const OTHER = '0x00000000000000000000000000000000000000e2' as const;
const PAYER = '0x00000000000000000000000000000000000000a3' as const;
const ABI = AddCollateralFacetABI as Abi;

function added(address: `0x${string}`, loanId: bigint, after: bigint, [hf, ltv, read]: [bigint, bigint, boolean] = [2n * 10n ** 18n, 4000n, true]): Log {
  const topics = encodeEventTopics({ abi: ABI, eventName: 'CollateralAdded', args: { loanId, borrower: PAYER } });
  const data = encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'bool' }], [5n, after, hf, ltv, read]);
  return { address, topics, data } as unknown as Log;
}

function withdrawn(address: `0x${string}`, loanId: bigint, after: bigint): Log {
  const topics = encodeEventTopics({ abi: PartialWithdrawalFacetABI as Abi, eventName: 'PartialCollateralWithdrawn', args: { loanId, borrower: PAYER } });
  const data = encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }], [5n, after, 16n * 10n ** 17n, 6000n]);
  return { address, topics, data } as unknown as Log;
}

function cured(address: `0x${string}`, loanId: bigint): Log {
  const topics = encodeEventTopics({ abi: ABI, eventName: 'LoanCuredFromFallback', args: { loanId, borrower: PAYER } });
  const data = encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }], [10n, 2n * 10n ** 18n]);
  return { address, topics, data } as unknown as Log;
}

describe('collateralAdded', () => {
  it('reads the collateral and the protocol’s figures after the top-up', () => {
    expect(collateralAdded([added(DIAMOND, 7n, 15n)], DIAMOND, 7n)).toEqual({ newCollateralAmount: 15n, newHf: 2n * 10n ** 18n, newLtv: 4000n, figuresRead: true });
  });
  it('takes the log’s own word on whether the figures were read, never a zero', () => {
    expect(collateralAdded([added(DIAMOND, 7n, 15n, [0n, 0n, false])], DIAMOND, 7n)?.figuresRead).toBe(false);
    expect(collateralAdded([added(DIAMOND, 7n, 15n, [0n, 0n, true])], DIAMOND, 7n)).toMatchObject({ newHf: 0n, newLtv: 0n, figuresRead: true });
  });
  it('ignores another loan and another contract', () => {
    expect(collateralAdded([added(DIAMOND, 8n, 15n), added(OTHER, 7n, 15n)], DIAMOND, 7n)).toBeNull();
  });
});

describe('curedFromFallback', () => {
  it('is true only for this loan’s cure, from the Diamond', () => {
    expect(curedFromFallback([cured(DIAMOND, 7n)], DIAMOND, 7n)).toBe(true);
    expect(curedFromFallback([cured(DIAMOND, 8n), cured(OTHER, 7n)], DIAMOND, 7n)).toBe(false);
  });
});

describe('collateralWithdrawn', () => {
  it('reads the collateral and the protocol’s figures after the withdrawal', () => {
    expect(collateralWithdrawn([withdrawn(DIAMOND, 7n, 10n)], DIAMOND, 7n)).toEqual({ newCollateralAmount: 10n, newHf: 16n * 10n ** 17n, newLtv: 6000n });
  });
  it('ignores another loan, another contract and a top-up', () => {
    expect(collateralWithdrawn([withdrawn(DIAMOND, 8n, 10n), withdrawn(OTHER, 7n, 10n), added(DIAMOND, 7n, 15n)], DIAMOND, 7n)).toBeNull();
  });
});
