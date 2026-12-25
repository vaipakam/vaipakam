/**
 * The two screening questions the app asks are views the Diamond's ABI has: a
 * build against an older contract list would find every opening refused.
 */
import { describe, expect, it } from 'vitest';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';

const view = (name: string) => DIAMOND_ABI_VIEM.filter((e) => e.type === 'function' && e.name === name);

describe('the screening views', () => {
  it.each([
    ['openingSanctionsStatus', 'uint8'],
    ['isRecipientBarred', 'bool'],
  ])('%s takes a wallet and answers %s', (name, type) => {
    const found = view(name);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      stateMutability: 'view',
      inputs: [{ type: 'address' }],
      outputs: [{ type }],
    });
  });
});
