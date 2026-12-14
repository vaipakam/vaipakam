import { describe, expect, it } from 'vitest';
import { startAgainPair } from './startAgain';

const WETH = '0x4200000000000000000000000000000000000006';
const USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';
const DAI = '0x00000000000000000000000000000000000000d1';

describe('#4100 Start again', () => {
  it('opens on the pair last used for the asset on this network', () => {
    expect(startAgainPair({ chainId: 1, lending: WETH }, 1, { lending: WETH.toUpperCase().replace('0X', '0x') as `0x${string}`, collateral: USDC })).toEqual({ lending: WETH, collateral: USDC });
  });
  it('asks for the collateral when the last pair lent another asset, or there is none', () => {
    expect(startAgainPair({ chainId: 1, lending: WETH }, 1, { lending: DAI, collateral: USDC })).toEqual({ lending: WETH, collateral: null });
    expect(startAgainPair({ chainId: 1, lending: WETH }, 1, null)).toEqual({ lending: WETH, collateral: null });
  });
  it('does nothing on another network, or with nothing asked', () => {
    expect(startAgainPair({ chainId: 1, lending: WETH }, 2, null)).toBeNull();
    expect(startAgainPair(null, 1, null)).toBeNull();
  });
});
