/**
 * #3858 — a network whose deployment record says Closed is left out of the
 * keeper's chain set (every pass stops there) and named for the run log; a
 * network that is only Closing stays in.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('@vaipakam/contracts/deployments', async (orig) => {
  const real = await orig<typeof import('@vaipakam/contracts/deployments')>();
  const records: Record<number, { diamond: string; networkState?: 'open' | 'closed' }> = {
    84532: { diamond: '0x00000000000000000000000000000000000000b5' },
    421614: { diamond: '0x00000000000000000000000000000000000000a5', networkState: 'closed' },
    97: { diamond: '0x0000000000000000000000000000000000000097', networkState: 'open' },
  };
  return { ...real, getDeployment: (id: number) => records[id] };
});

const { closedChainNames, getChainConfigs } = await import('../src/env');

const env = {
  RPC_BASE_SEPOLIA: 'https://base.example',
  RPC_ARB_SEPOLIA: 'https://arb.example',
  RPC_BNB_TESTNET: 'https://bnb.example',
} as never;

describe('closed networks (#3858)', () => {
  it('leaves a network recorded closed out of the chain set', () => {
    expect(getChainConfigs(env).map((c) => c.id)).toEqual([84532, 97]);
  });

  it('names the closed networks that have an RPC configured', () => {
    expect(closedChainNames(env)).toEqual(['Arbitrum Sepolia (421614)']);
    expect(closedChainNames({ RPC_BASE_SEPOLIA: 'https://base.example' } as never)).toEqual([]);
  });
});
