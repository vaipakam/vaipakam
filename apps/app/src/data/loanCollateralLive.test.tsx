// @vitest-environment jsdom
/**
 * #4537 — a basket's legs move with steps other wallets take, and the page's
 * collateral lines and single-collateral actions are decided from them, so the
 * chain's answer is read again while the page stays open.
 */
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ read: undefined as unknown as (...a: unknown[]) => Promise<unknown> }));
const ZERO = `0x${'00'.repeat(20)}` as const;
const A = `0x${'a1'.repeat(20)}` as const;

vi.mock('wagmi', async (real) => ({
  ...(await real<object>()),
  usePublicClient: () => ({ readContract: (...a: unknown[]) => h.read(...a) }),
}));
vi.mock('../chain/useActiveChain', () => ({
  useActiveChain: () => ({ readChain: { chainId: 84532, diamondAddress: `0x${'d1'.repeat(20)}` } }),
}));

import { useChainCollateral } from './loanCollateral';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Probe() {
  const c = useChainCollateral({ loanId: 7, assetType: 0, collateralAsset: ZERO });
  return <p>{c?.kind === 'basket' ? c.legs.map((l) => l.amount).join() : c?.kind}</p>;
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it('replaces the first answer with a later one, with no step taken here', async () => {
  const legs = (amount: bigint) => [1, [{ asset: A, amount }]];
  h.read = vi.fn().mockResolvedValueOnce(legs(5n)).mockResolvedValue(legs(9n));
  const host = document.createElement('div');
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <Probe />
      </QueryClientProvider>,
    ),
  );
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(host.textContent).toBe('5');
  await act(async () => vi.advanceTimersByTimeAsync(300_000));
  expect(host.textContent).toBe('9');
  await act(async () => root.unmount());
});
