/**
 * #4783 — on a chain where the flash-loan discount path can run, every HF
 * liquidation stays on the primary key: the FlashLoanLiquidator accepts only
 * its one owner, and one loan must never be on two of the keeper's wallets.
 */
import { describe, expect, it, vi } from 'vitest';
import { privateKeyToAccount } from 'viem/accounts';
import type { Env } from '../src/env';

vi.mock('../src/flashLoanProviders', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/flashLoanProviders')>();
  return {
    ...real,
    flashLoanRoute: (chainId: number) =>
      chainId === 84532
        ? { route: { liquidator: '0x00000000000000000000000000000000000000f1', via: 'aave-v3' } }
        : { missing: 'none in this test' },
  };
});

const { liquidationSender } = await import('../src/keeper');

// Anvil test keys: test data only.
const K0 = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';
const K1 = '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d';
const K2 = '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a';
const env = (over: Partial<Env> = {}): Env =>
  ({ KEEPER_ENABLED: 'true', KEEPER_PRIVATE_KEY: K0, SENDER_POOL_ENABLED: 'true', KEEPER_SENDER_KEYS: `${K1},${K2}`, ...over }) as unknown as Env;

describe('liquidationSender with a flash-loan route', () => {
  it('keeps the primary key where the discount path is armed for the chain', () => {
    expect(liquidationSender(env({ DISCOUNT_PATH_CHAIN_IDS: '84532' }), 84532, 4n)).toBeNull();
  });

  it('uses the pool where the route exists but the path is not armed', () => {
    expect(liquidationSender(env(), 84532, 4n)?.address).toBe(privateKeyToAccount(K1).address);
  });

  it('uses the pool on a chain with no route, whatever the setting names', () => {
    expect(liquidationSender(env({ DISCOUNT_PATH_CHAIN_IDS: '97' }), 97, 5n)?.address).toBe(privateKeyToAccount(K2).address);
  });
});
