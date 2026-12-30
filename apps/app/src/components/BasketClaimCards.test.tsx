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

const { h, ME } = vi.hoisted(() => ({
  h: { read: undefined as unknown, readAt: 0 },
  ME: `0x${'b2'.repeat(20)}` as `0x${string}`,
}));
const TOKEN = `0x${'a1'.repeat(20)}` as const;
const SYMBOL = 'tkn';
const ACCOUNT = `0x${'ac'.repeat(20)}` as const;
const REASON = 'why';

vi.mock('wagmi', async (real) => ({ ...(await real<object>()), usePublicClient: () => undefined }));
vi.mock('../contracts/diamond', async (real) => ({
  ...(await real<object>()),
  useDiamondWrite: () => ({ write: async () => ({}), ready: true }),
}));
vi.mock('../chain/useActiveChain', () => ({
  useActiveChain: () => ({ readChain: { chainId: 84532, diamondAddress: `0x${'d1'.repeat(20)}` }, address: ME }),
}));
vi.mock('../contracts/erc20', async (real) => ({
  ...(await real<object>()),
  useTokenMeta: (a?: string) => ({ data: a ? { symbol: SYMBOL, decimals: 0 } : undefined, isError: false }),
}));
vi.mock('../data/basketRestHeld', async (real) => ({
  ...(await real<object>()),
  useBasketRestHeld: () => ({ data: [{ asset: TOKEN, amount: 4n }] }),
}));
vi.mock('../data/basketSlices', async (real) => ({
  ...(await real<object>()),
  useBasketSlices: () => ({ data: h.read, dataUpdatedAt: h.readAt }),
}));

import { copy } from '../content/copy';
import { addSliceOutcome, type SlicesDone } from '../data/basketSlices';
import { BasketSlicesCard, SliceOutcomeLines } from './BasketSlicesCard';
import { BasketRestHeldCard } from './BasketRestHeldCard';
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
    <BasketSlicesCard loanId={7} enabled actingFor={null} done={null} onCollected={() => {}} confirmOpen={false} onOpenConfirm={() => {}} onCloseConfirm={() => {}} busy={false} setBusy={() => {}} />,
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
        outcome={{ handedOver: [{ asset: TOKEN, amount: 10n, arrived: 9n, to: ME }], kept: [{ asset: TOKEN, amount: 3n }] }}
        keptCurrent
      />,
    );
    expect(el.textContent).toContain(`9 of 10 ${SYMBOL} arrived. The token kept back 1 ${SYMBOL} on the move`);
    expect(el.textContent).toContain(copy.basketSlices.keptIntro);
    expect(el.textContent).not.toContain(copy.basketSlices.allCollected);
  });

  it('states a full arrival plainly', async () => {
    const el = await show(<SliceOutcomeLines outcome={{ handedOver: [{ asset: TOKEN, amount: 10n, arrived: 10n, to: ME }], kept: [] }} keptCurrent />);
    expect(el.querySelector('li')?.textContent).toBe(`10 ${SYMBOL}`);
    expect(el.textContent).toContain(copy.basketSlices.allCollected);
  });
});

describe('the shares card after the page’s own transactions', () => {
  const claim = { handedOver: [{ asset: TOKEN, amount: 5n, arrived: 5n, to: ME }], kept: [{ asset: TOKEN, amount: 3n }] };
  const collected = { handedOver: [{ asset: TOKEN, amount: 3n, arrived: 3n, to: ME }], kept: [] };
  const card = (done: SlicesDone, enabled: boolean, read: unknown, readAt: number) => {
    h.read = read;
    h.readAt = readAt;
    return show(
      <BasketSlicesCard loanId={7} enabled={enabled} actingFor={null} done={done} onCollected={() => {}} confirmOpen={false} onOpenConfirm={() => {}} onCloseConfirm={() => {}} busy={false} setBusy={() => {}} />,
    );
  };
  const text = copy.basketSlices;

  it('lets the claim’s receipt say what is kept only until the record is read again', async () => {
    const done = addSliceOutcome(null, claim, 100);
    const old = await card(done, true, { recorded: true, claimed: true, legs: [{ asset: TOKEN, amount: 8n }] }, 50);
    expect(old.textContent).toContain(text.keptIntro);
    expect(button(old)).toBeNull();
    const fresh = await card(done, true, { recorded: true, claimed: true, legs: [{ asset: TOKEN, amount: 3n }] }, 200);
    expect(fresh.textContent).not.toContain(text.keptIntro);
    expect(fresh.textContent).toContain(text.body);
    expect(button(fresh)).not.toBeNull();
    // Collected elsewhere since: nothing is called recorded any more.
    const gone = await card(done, true, { recorded: false }, 200);
    expect(gone.textContent).not.toContain(text.keptIntro);
    expect(gone.textContent).toContain(text.handedOverIntro);
  });

  it('never calls a share recorded after a later collection moved it, with the position token gone', async () => {
    const done = addSliceOutcome(addSliceOutcome(null, claim, 100), collected, 300);
    const el = await card(done, false, undefined, 0);
    expect(el.textContent).not.toContain(text.keptIntro);
    expect(el.textContent).toContain(text.allCollected);
    expect([...el.querySelectorAll('li')].map((l) => l.textContent)).toEqual([`5 ${SYMBOL}`, `3 ${SYMBOL}`]);
  });
});

describe('a position of an account the wallet manages', () => {
  const noop = () => {};

  it('says the shares go to the vault of that account', async () => {
    h.read = { recorded: true, claimed: true, legs: [{ asset: TOKEN, amount: 3n }] };
    const el = await show(
      <BasketSlicesCard loanId={7} enabled actingFor={ACCOUNT} done={null} onCollected={noop} confirmOpen onOpenConfirm={noop} onCloseConfirm={noop} busy={false} setBusy={noop} />,
    );
    expect(el.textContent).toContain(copy.basketSlices.receipt.accountReceives(ACCOUNT));
    expect(el.textContent).not.toContain('your vault');
  });

  it('says so of what moved from the receipt, with the position token gone', async () => {
    const outcome = { handedOver: [{ asset: TOKEN, amount: 5n, arrived: 5n, to: ACCOUNT }], kept: [] };
    const el = await show(<SliceOutcomeLines outcome={outcome} keptCurrent={false} />);
    expect(el.textContent).toContain(copy.basketSlices.handedOverIntroAccount(ACCOUNT));
    expect(el.textContent).not.toContain('your vault');
  });

  it('says so of what is held for the borrower’s side', async () => {
    const el = await show(<BasketRestHeldCard loanId={7} enabled actingFor={ACCOUNT} />);
    expect(el.textContent).toContain(copy.basketRest.bodyAccount(ACCOUNT));
    expect(el.textContent).not.toContain('your vault');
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
