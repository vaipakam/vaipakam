// @vitest-environment jsdom
/**
 * #4537 — a basket's shares are recorded for the lender's side at the
 * close-out, before any claim. The card names a refusal and offers a separate
 * collection only once the claim's own record says it ran, and it states what
 * arrived apart from what the record gave up. A closed funding step always
 * leaves a way back.
 */
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ read: undefined as unknown }));
const TOKEN = `0x${'a1'.repeat(20)}` as const;
const SYMBOL = 'tkn';
const REASON = 'why';

vi.mock('wagmi', async (real) => ({ ...(await real<object>()), usePublicClient: () => undefined }));
vi.mock('../contracts/diamond', async (real) => ({
  ...(await real<object>()),
  useDiamondWrite: () => ({ write: async () => ({}), ready: true }),
}));
vi.mock('../chain/useActiveChain', () => ({
  useActiveChain: () => ({ readChain: { chainId: 84532, diamondAddress: `0x${'d1'.repeat(20)}` }, address: undefined }),
}));
vi.mock('../contracts/erc20', async (real) => ({
  ...(await real<object>()),
  useTokenMeta: (a?: string) => ({ data: a ? { symbol: SYMBOL, decimals: 0 } : undefined, isError: false }),
}));
vi.mock('../data/basketSlices', async (real) => ({
  ...(await real<object>()),
  useBasketSlices: () => ({ data: h.read, isFetching: false }),
}));

import { copy } from '../content/copy';
import { BasketSlicesCard, SliceOutcomeLines } from './BasketSlicesCard';
import { BlockedFunding } from './BasketTopUpCard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function show(node: ReactNode) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => createRoot(host).render(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>));
  return host;
}
const slices = (claimed: boolean | null) => {
  h.read = { recorded: true, claimed, legs: [{ asset: TOKEN, amount: 10n }] };
  return show(
    <BasketSlicesCard loanId={7} enabled confirmOpen={false} onOpenConfirm={() => {}} onCloseConfirm={() => {}} busy={false} setBusy={() => {}} />,
  );
};
const button = (el: HTMLElement) => el.querySelector('[data-testid="claim-basket-slices"]');

afterEach(() => {
  document.body.innerHTML = '';
});

describe('the lender’s basket shares', () => {
  it('are part of the ordinary claim before it has run', async () => {
    const el = await slices(false);
    expect(el.textContent).toContain(copy.basketSlices.beforeClaim);
    expect(el.textContent).not.toContain(copy.basketSlices.body);
    expect(button(el)).toBeNull();
  });

  it('are named as refused, with a retry, once the claim has run', async () => {
    const el = await slices(true);
    expect(el.textContent).toContain(copy.basketSlices.body);
    expect(button(el)).not.toBeNull();
  });

  it('say the claim could not be read, and offer nothing, while it is unknown', async () => {
    const el = await slices(null);
    expect(el.textContent).toContain(copy.basketSlices.claimUnread);
    expect(button(el)).toBeNull();
  });
});

describe('what a collection did', () => {
  it('states a short arrival, and keeps a refused share apart from it', async () => {
    const el = await show(
      <SliceOutcomeLines
        outcome={{ handedOver: [{ asset: TOKEN, amount: 10n, arrived: 9n }], kept: [{ asset: TOKEN, amount: 3n }] }}
      />,
    );
    expect(el.textContent).toContain(`9 of 10 ${SYMBOL} arrived. The token kept back 1 ${SYMBOL} on the move`);
    expect(el.textContent).toContain(copy.basketSlices.keptIntro);
    expect(el.textContent).not.toContain(copy.basketSlices.allCollected);
  });

  it('states a full arrival plainly', async () => {
    const el = await show(<SliceOutcomeLines outcome={{ handedOver: [{ asset: TOKEN, amount: 10n, arrived: 10n }], kept: [] }} />);
    expect(el.querySelector('li')?.textContent).toBe(`10 ${SYMBOL}`);
    expect(el.textContent).toContain(copy.basketSlices.allCollected);
  });
});

describe('a closed funding step', () => {
  it('always has a way back, and a retry only when a read can be tried again', async () => {
    const back = vi.fn();
    const retry = vi.fn();
    const el = await show(<BlockedFunding text={REASON} busy={false} onBack={back} onRetry={retry} />);
    const [b, r] = [...el.querySelectorAll('button')];
    await act(async () => b.click());
    await act(async () => r.click());
    expect(back).toHaveBeenCalledOnce();
    expect(retry).toHaveBeenCalledOnce();
    expect((await show(<BlockedFunding text={REASON} busy={false} onBack={back} />)).querySelectorAll('button')).toHaveLength(1);
  });
});
