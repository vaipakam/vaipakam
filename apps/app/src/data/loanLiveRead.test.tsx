// @vitest-environment jsdom
/**
 * #4537 — what a basket loan holds and records moves with steps other wallets
 * take, and the page's lines and actions are decided from it, so the chain's
 * answer is read again while the page stays open.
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
  usePublicClient: () => ({ readContract: (...a: unknown[]) => h.read(...a), getBlockNumber: async () => 1n }),
}));
vi.mock('../chain/useActiveChain', () => ({
  useActiveChain: () => ({ readChain: { chainId: 84532, diamondAddress: `0x${'d1'.repeat(20)}` } }),
}));

import { useChainCollateral } from './loanCollateral';
import { useBasketSlices } from './basketSlices';
import { useBasketRestHeld } from './basketRestHeld';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Legs() {
  const c = useChainCollateral({ loanId: 7, assetType: 0, collateralAsset: ZERO });
  return <p>{c?.kind === 'basket' ? c.legs.map((l) => l.amount).join() : c?.kind}</p>;
}
function Slices() {
  const d = useBasketSlices(7, true).data;
  return <p>{typeof d === 'object' && d.recorded ? String(d.claimed) : null}</p>;
}
function Rest() {
  const d = useBasketRestHeld(7, true).data;
  return <p>{Array.isArray(d) ? d.map((r) => r.amount).join() : null}</p>;
}

/** The chain before and after another wallet's step, by view. */
const answers = (later: boolean): Record<string, unknown> => ({
  getLoanCollateral: [1, [{ asset: A, amount: later ? 9n : 5n }]],
  basketSlicesRecorded: true,
  getClaimable: { claimed: later },
  getBasketRestHeld: [[A], [later ? 2n : 3n]],
});

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it.each([
  ['the legs', Legs, '5', '9'],
  ['whether the lender side claimed', Slices, 'false', 'true'],
  ['the rest held for the borrower side', Rest, '3', '2'],
])('reads %s again, with no step taken here', async (_name, Probe, first, later) => {
  let moved = false;
  h.read = async (c) => answers(moved)[(c as { functionName: string }).functionName];
  const host = document.createElement('div');
  const page = createRoot(host);
  await act(async () =>
    page.render(
      <QueryClientProvider client={new QueryClient()}>
        <Probe />
      </QueryClientProvider>,
    ),
  );
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(host.textContent).toBe(first);
  moved = true;
  await act(async () => vi.advanceTimersByTimeAsync(300_000));
  expect(host.textContent).toBe(later);
  await act(async () => page.unmount());
});
