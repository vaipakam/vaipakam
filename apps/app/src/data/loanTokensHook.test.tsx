// @vitest-environment jsdom
/** The hook gives a loan's tokens only while its latest read succeeded. */
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';

const chain = vi.hoisted(() => ({ down: false }));
vi.mock('wagmi', () => {
  const client = {
    readContract: async () => {
      if (chain.down) throw new Error('no answer');
      return {
        principalAsset: '0xa', assetType: 0, tokenId: 0n, collateralAsset: '0xb', collateralAssetType: 0,
        collateralTokenId: 0n, collateralAmount: 4n,
      };
    },
  };
  return { usePublicClient: () => client };
});
vi.mock('../chain/useActiveChain', () => ({
  useActiveChain: () => ({ readChain: { chainId: 1, diamondAddress: '0xd' } }),
}));

import { useLoanTokens } from './loanTokens';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Shown() {
  const q = useLoanTokens(7);
  return <>{`${q.data?.collateralAsset ?? 'unread'} ${q.isError}`}</>;
}

it('drops the tokens when a refresh fails, and gives them again once it succeeds', async () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const host = document.createElement('div');
  const root = createRoot(host);
  const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 10))));
  const refresh = () => act(async () => void (await qc.invalidateQueries({ queryKey: ['loan'] })));
  await act(async () => root.render(<QueryClientProvider client={qc}><Shown /></QueryClientProvider>));
  await settle();
  expect(host.textContent).toBe('0xb false');
  chain.down = true;
  await refresh();
  await settle();
  expect(host.textContent).toBe('unread true');
  chain.down = false;
  await refresh();
  await settle();
  expect(host.textContent).toBe('0xb false');
  await act(async () => root.unmount());
});
