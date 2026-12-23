import { describe, expect, it } from 'vitest';
import { encodeAbiParameters, encodeEventTopics, type Abi, type Log } from 'viem';
import { AddCollateralFacetABI, VaultRepayFacetABI } from '@vaipakam/contracts/abis';
import { addedFromVault, repaidFromVault } from './vaultPayLog';

const DIAMOND = '0x00000000000000000000000000000000000000d1' as const;
const OTHER = '0x00000000000000000000000000000000000000e2' as const;
const PAYER = '0x00000000000000000000000000000000000000a3' as const;
const ASSET = '0x00000000000000000000000000000000000000c4' as const;

function paidLog(address: `0x${string}`, loanId: bigint, payer: `0x${string}`, amount: bigint, full: boolean): Log {
  const topics = encodeEventTopics({ abi: VaultRepayFacetABI as Abi, eventName: 'RepaymentPaidFromVault', args: { loanId, payer } });
  const data = encodeAbiParameters(
    [{ type: 'address' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'bool' }, { type: 'bool' }, { type: 'bool' }],
    [ASSET, amount, 1n, full, false, false],
  );
  return { address, topics, data } as unknown as Log;
}

function addedLog(address: `0x${string}`, loanId: bigint, payer: `0x${string}`, amount: bigint): Log {
  const topics = encodeEventTopics({ abi: AddCollateralFacetABI as Abi, eventName: 'CollateralAddedFromVault', args: { loanId, payer } });
  const data = encodeAbiParameters([{ type: 'uint256' }], [amount]);
  return { address, topics, data } as unknown as Log;
}

describe('repaidFromVault (#4211)', () => {
  it('reads what the repayment took from the payer’s vault, and whether it was whole', () => {
    expect(repaidFromVault([paidLog(DIAMOND, 7n, PAYER, 101n, true)], DIAMOND, 7n, PAYER)).toEqual({ amount: 101n, full: true });
    expect(repaidFromVault([paidLog(DIAMOND, 7n, PAYER, 30n, false)], DIAMOND, 7n, PAYER)).toEqual({ amount: 30n, full: false });
  });
  it('ignores another loan, another payer and another contract', () => {
    expect(repaidFromVault([paidLog(DIAMOND, 8n, PAYER, 1n, true), paidLog(OTHER, 7n, PAYER, 1n, true), paidLog(DIAMOND, 7n, OTHER, 1n, true)], DIAMOND, 7n, PAYER)).toBeNull();
  });
});

describe('addedFromVault (#4211)', () => {
  it('reads what the top-up took from the payer’s vault', () => {
    expect(addedFromVault([addedLog(DIAMOND, 7n, PAYER, 50n)], DIAMOND, 7n, PAYER)).toBe(50n);
  });
  it('ignores another loan and another contract, and is null without the event', () => {
    expect(addedFromVault([addedLog(DIAMOND, 8n, PAYER, 50n), addedLog(OTHER, 7n, PAYER, 50n)], DIAMOND, 7n, PAYER)).toBeNull();
    expect(addedFromVault([], DIAMOND, 7n, PAYER)).toBeNull();
  });
});
