import { decodeFunctionData, encodeFunctionData, type PublicClient } from 'viem';
import { describe, expect, it } from 'vitest';
import type { RelendState } from './preset';
import { readRelendCard, relendCardCall, relendCardMoved, relendCardText } from './relendCard';

type Hex = `0x${string}`;
const USDC: Hex = '0x00000000000000000000000000000000000000a1';
const WETH: Hex = '0x00000000000000000000000000000000000000b2';
const ME: Hex = '0x00000000000000000000000000000000000000c3';
const DIAMOND: Hex = '0x00000000000000000000000000000000000000e5';

const ready = (on: boolean, chosen: boolean): RelendState => ({ kind: 'ready', on, chosen });

describe('relendCardText', () => {
  it('says the value and whether the lender chose it', () => {
    expect([ready(true, false), ready(false, false), ready(true, true), ready(false, true)].map(relendCardText)).toEqual([
      'autoLend.relendCardOnDefault',
      'autoLend.relendCardOffDefault',
      'autoLend.relendCardOnChosen',
      'autoLend.relendCardOffChosen',
    ]);
  });
  it('names the platform token and an unread setting for what they are', () => {
    expect(relendCardText({ kind: 'vpfi' })).toBe('autoLend.relendVpfi');
    expect(relendCardText({ kind: 'unknown' })).toBe('autoLend.relendUnknown');
  });
});

describe('relendCardMoved', () => {
  it('is quiet while the setting is the reviewed one', () => {
    expect(relendCardMoved(ready(true, false), ready(true, false))).toBe(false);
  });
  it('reads a changed value, a choice made elsewhere and a lost read as moved', () => {
    expect(relendCardMoved(ready(true, false), ready(false, true))).toBe(true);
    expect(relendCardMoved(ready(true, false), ready(true, true))).toBe(true);
    expect(relendCardMoved(ready(true, false), { kind: 'unknown' })).toBe(true);
  });
});

describe('relendCardCall', () => {
  it('sends the pair, the slot and the setting', () => {
    const call = relendCardCall(USDC, WETH, 3, false);
    const args = decodeFunctionData({ abi: call.abi, data: encodeFunctionData(call) }).args as readonly unknown[];
    expect(args.map((a) => (typeof a === 'string' ? a.toLowerCase() : a))).toEqual([USDC, WETH, 3, false]);
  });
});

describe('readRelendCard', () => {
  const client = (vpfi: Hex | null, setting: readonly [boolean, boolean] | null) =>
    ({
      readContract: async ({ functionName }: { functionName: string }) => {
        const v = functionName === 'getVPFIToken' ? vpfi : setting;
        if (v === null) throw new Error('unread');
        return v;
      },
    }) as unknown as PublicClient;
  it('reads the setting in effect', async () => {
    expect(await readRelendCard(client(WETH, [true, false]), DIAMOND, ME, USDC, WETH, 0)).toEqual(ready(true, false));
  });
  it('offers no switch for the platform token, or where that is not known', async () => {
    expect(await readRelendCard(client(USDC, [true, false]), DIAMOND, ME, USDC, WETH, 0)).toEqual({ kind: 'vpfi' });
    expect(await readRelendCard(client(null, [true, false]), DIAMOND, ME, USDC, WETH, 0)).toEqual({ kind: 'unknown' });
  });
  it('throws when the setting could not be read, never a guess', async () => {
    await expect(readRelendCard(client(WETH, null), DIAMOND, ME, USDC, WETH, 0)).rejects.toThrow();
  });
});
