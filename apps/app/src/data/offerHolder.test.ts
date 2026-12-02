import { describe, expect, it } from 'vitest';
import { ContractFunctionRevertedError, encodeErrorResult, type Address, type PublicClient } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { readMayCancelOffer } from './offerHolder';

const DIAMOND = '0x00000000000000000000000000000000000000d1' as Address;
const ME = '0x00000000000000000000000000000000000000e1' as Address;

function refusing(errorName: string, args: readonly unknown[] = []): PublicClient {
  const data = encodeErrorResult({ abi: DIAMOND_ABI_VIEM, errorName, args } as never);
  return {
    simulateContract: async () => {
      throw new ContractFunctionRevertedError({ abi: DIAMOND_ABI_VIEM, data, functionName: 'cancelOffer' });
    },
  } as unknown as PublicClient;
}

describe('readMayCancelOffer', () => {
  it('answers true when the Diamond accepts the cancel', async () => {
    const client = { simulateContract: async () => ({}) } as unknown as PublicClient;
    expect(await readMayCancelOffer(client, DIAMOND, 1n, ME)).toBe(true);
  });
  it('answers false only for the authority refusal', async () => {
    expect(await readMayCancelOffer(refusing('NotCreatorOrNotExpired', [ME, 0n]), DIAMOND, 1n, ME)).toBe(false);
  });
  it('reads the cool-down as authority held, since the authority check runs first', async () => {
    expect(await readMayCancelOffer(refusing('CancelCooldownActive'), DIAMOND, 1n, ME)).toBe(true);
  });
  it('leaves the authority untold for any other refusal or a transport failure', async () => {
    expect(await readMayCancelOffer(refusing('OfferAlreadyAccepted'), DIAMOND, 1n, ME)).toBe(null);
    const broken = { simulateContract: async () => { throw new Error('network'); } } as unknown as PublicClient;
    expect(await readMayCancelOffer(broken, DIAMOND, 1n, ME)).toBe(null);
  });
});
