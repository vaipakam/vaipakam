// @vitest-environment jsdom
/** The holder's own order asks which collateral the loan holds before it is
 *  sent: its lot was typed in one token's units. */
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const sent = vi.hoisted(() => [] as unknown[]);
vi.mock('wagmi', () => ({ usePublicClient: () => ({}) }));
vi.mock('../contracts/diamond', () => ({
  DIAMOND_ABI_VIEM: [],
  useDiamondWrite: () => ({ write: async (_f: unknown, fn: string, args: unknown[]) => void sent.push([fn, args]), ready: true }),
}));
vi.mock('../chain/useActiveChain', () => ({
  useActiveChain: () => ({ readChain: { chainId: 84532, diamondAddress: '0xd' }, address: `0x${'01'.repeat(20)}` }),
}));
vi.mock('../data/graceSale', async (real) => ({
  ...(await real<typeof import('../data/graceSale')>()),
  useGraceSale: () => ({
    isError: false,
    data: {
      supported: true, enabled: true, allowed: true, optedOut: false, order: null, floorNow: 0n, holderOpensAt: 0,
      dueAt: 4_000_000_000, graceEnd: 4_100_000_000, anyoneDeadline: 4_099_990_000,
    },
  }),
  useGraceRelay: () => ({ isError: false, data: undefined }),
  useGraceRelayPosture: () => ({ isError: false, data: undefined }),
  useAnyonePlan: () => ({ isPending: true, isError: false, data: undefined }),
  readGraceExtension: async () => '0x',
}));

import { copy } from '../content/copy';
import { GraceSaleCard } from './GraceSaleCard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function post(assertCollateralToken: () => Promise<void>): Promise<string> {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const meta = { symbol: 'T', decimals: 0 } as never;
  await act(async () =>
    createRoot(host).render(
      <QueryClientProvider client={new QueryClient()}>
        <GraceSaleCard loanId={1} active erc20Pair holdsBorrower ownershipKnown collateralAmount={10n}
          principalMeta={meta} collateralMeta={meta} assertCollateralToken={assertCollateralToken}
          busy={false} setBusy={() => {}} />
      </QueryClientProvider>,
    ),
  );
  const own = host.querySelector('[data-testid="grace-sale-own"]')!;
  const [lot, start, min, end] = own.querySelectorAll('input');
  const type = (el: HTMLInputElement, v: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, v);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
  await type(lot, '4');
  await type(start, '9');
  await type(min, '5');
  await type(end, '2096-10-01T00:00');
  await act(async () => own.querySelector<HTMLButtonElement>('[data-testid="grace-sale-own-review"]')!.click());
  const confirm = [...own.querySelectorAll('button')].find((b) => b.textContent === copy.graceSale.confirmPost)!;
  await act(async () => {
    confirm.click();
    await new Promise((r) => setTimeout(r, 10));
  });
  return host.textContent ?? '';
}

beforeEach(() => void sent.splice(0));
afterEach(() => {
  document.body.innerHTML = '';
});

it('posts when the loan still holds the token the lot was typed for', async () => {
  expect(await post(async () => {})).toContain(copy.graceSale.posted);
  expect(sent).toHaveLength(1);
});

it('sends nothing when the collateral token changed, and says so', async () => {
  const text = await post(async () => {
    throw new Error(copy.errors.collateralTokenChanged);
  });
  expect(text).toContain(copy.errors.collateralTokenChanged);
  expect(sent).toEqual([]);
});
