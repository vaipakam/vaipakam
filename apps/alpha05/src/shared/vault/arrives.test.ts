import { describe, expect, it } from 'vitest';
import { BaseError, ContractFunctionRevertedError, encodeErrorResult, type Abi } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { arrivesShort, expectedArrival, queuedShort } from './arrives';

type Hex = `0x${string}`;
const ABI = DIAMOND_ABI_VIEM as unknown as Abi;
const TOKEN = '0x00000000000000000000000000000000000000c0' as Hex;
const OTHER = '0x00000000000000000000000000000000000000c1' as Hex;
const VAULT = '0x00000000000000000000000000000000000000d0' as Hex;
const ME = '0x00000000000000000000000000000000000000aa' as Hex;

const reverted = (errorName: string, args: readonly unknown[]) => {
  const data = encodeErrorResult({ abi: ABI, errorName, args } as never);
  return new BaseError('reverted', { cause: new ContractFunctionRevertedError({ abi: ABI, data, functionName: 'withdrawFromVault' }) });
};

describe('what would arrive of a withdrawal that is refused as short', () => {
  it('reads the figure from the refusal of this token and this figure only', () => {
    expect(arrivesShort(reverted('TokenDeliveryShort', [TOKEN, 100n, 98n]), TOKEN, 100n)).toBe(98n);
    expect(arrivesShort(reverted('TokenDeliveryShort', [OTHER, 100n, 98n]), TOKEN, 100n)).toBeNull();
    expect(arrivesShort(reverted('TokenDeliveryShort', [TOKEN, 90n, 80n]), TOKEN, 100n)).toBeNull();
    expect(arrivesShort(reverted('EnforcedPause', []), TOKEN, 100n)).toBeNull();
    expect(arrivesShort(new Error('down'), TOKEN, 100n)).toBeNull();
  });

  const own = (results: unknown) => ({ sources: [{ label: 'a', client: { simulateCalls: async () => ({ results }) } }] }) as never;
  const ok = (result?: unknown) => ({ status: 'success', result });
  const ask = (results: unknown) => queuedShort(own(results), { asset: TOKEN, vault: VAULT, payee: ME, amount: 100n, least: 100n });
  it('asks the token itself for a payout that waits, and says nothing where it cannot tell', async () => {
    expect(await ask([ok(5n), ok(true), ok(103n)])).toBe(98n);
    expect(await ask([ok(5n), ok(true), ok(105n)])).toBeNull();
    expect(await ask([ok(5n), { status: 'failure' }, ok(5n)])).toBeNull();
  });
});

describe('expectedArrival', () => {
  it('is the amount, unless the owner agreed to less and at least that arrived', () => {
    expect(expectedArrival(100n, undefined, 98n)).toBe(100n);
    expect(expectedArrival(100n, 98n, 99n)).toBe(99n);
    expect(expectedArrival(100n, 98n, 90n)).toBe(98n);
    expect(expectedArrival(100n, 98n, 100n)).toBe(100n);
  });
});
