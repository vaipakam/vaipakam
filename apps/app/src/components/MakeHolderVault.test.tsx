// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

const HOLDER = `0x${'0a'.repeat(20)}`;
const s = vi.hoisted(() => ({ writes: [] as unknown[], holder: null as string | null }));
vi.mock('wagmi', async (real) => ({ ...(await real<object>()), usePublicClient: () => ({}) }));
vi.mock('../chain/useActiveChain', () => ({ useActiveChain: () => ({ walletChain: { chainId: 1, diamondAddress: '0x01' } }) }));
vi.mock('../contracts/diamond', async (real) => ({
  ...(await real<object>()),
  useDiamondWrite: () => ({ write: async (_f: unknown, fn: string, args: unknown[]) => void s.writes.push([fn, args]) }),
}));
vi.mock('../contracts/openingChecks', () => ({
  readOfferHolderLive: async () => {
    if (!s.holder) throw new Error('unread');
    return s.holder;
  },
}));

import { copy } from '../content/copy';
import { MakeHolderVault } from './MakeHolderVault';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function click() {
  const host = document.createElement('div');
  await act(async () => createRoot(host).render(<MakeHolderVault offerId={5n} />));
  await act(async () => host.querySelector('button')!.click());
  return host;
}

it('makes the vault of whoever holds the offer now', async () => {
  s.holder = HOLDER;
  const host = await click();
  expect(s.writes).toEqual([['getOrCreateUserVault', [HOLDER]]]);
  expect(host.textContent).toContain(copy.offerFlow.makeHolderVaultDone);
});

it('sends nothing when the holder could not be read', async () => {
  s.writes = [];
  s.holder = null;
  const host = await click();
  expect(s.writes).toEqual([]);
  expect(host.querySelector('[role=alert]')?.textContent).toBeTruthy();
});
