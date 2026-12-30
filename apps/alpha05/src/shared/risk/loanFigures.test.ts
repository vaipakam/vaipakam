import { encodeFunctionResult, decodeFunctionResult, type Abi, type PublicClient } from 'viem';
import { describe, expect, it } from 'vitest';
import { CollateralConcentrationFacetABI } from '@vaipakam/contracts/abis';
import { readNewLoanFigures } from './loanFigures';

const DIAMOND = '0x0000000000000000000000000000000000000d01' as const;
const LEND = '0x00000000000000000000000000000000000000a1' as const;
const COLL = '0x00000000000000000000000000000000000000c1' as const;
const ANSWER = { capBps: 6500, lineBps: 8000, healthFloor: 10n ** 18n, tier: 2, figureTier: 2, lendingTier: 3, level: 0, loweredCapBinds: false };

describe('the figures a new loan opens at', () => {
  it('asks for the pair, the collateral first, and reads the compiled answer', async () => {
    const asked: unknown[] = [];
    const c = {
      readContract: async (a: { abi: Abi; functionName: string; args: unknown[]; blockNumber?: bigint }) => {
        asked.push([a.functionName, a.args, a.blockNumber]);
        const data = encodeFunctionResult({ abi: a.abi, functionName: a.functionName, result: ANSWER } as never);
        return decodeFunctionResult({ abi: CollateralConcentrationFacetABI as Abi, functionName: a.functionName, data });
      },
    } as unknown as PublicClient;
    expect(await readNewLoanFigures(c, DIAMOND, LEND, COLL, { blockNumber: 7n })).toEqual({ capBps: 6500n, lineBps: 8000n, healthFloor: 10n ** 18n });
    expect(asked).toEqual([['newLoanFigures', [COLL, LEND], 7n]]);
  });
});
