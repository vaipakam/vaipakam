// @vitest-environment jsdom
/** #3744 — the amount is asked again just before the collection is sent. */
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { KeptOfferAmount } from '../data/keptOfferAmounts';

const ME = `0x${'01'.repeat(20)}` as const;
const MANAGED = `0x${'02'.repeat(20)}` as const;
const s = vi.hoisted(() => ({ sent: [] as unknown[], shown: undefined as unknown, live: undefined as unknown }));
vi.mock('wagmi', () => ({ usePublicClient: () => ({}) }));
vi.mock('../contracts/diamond', () => ({
  DIAMOND_ABI_VIEM: [],
  useDiamondWrite: () => ({ write: async (_f: unknown, fn: string, args: unknown[]) => void s.sent.push([fn, args]) }),
}));
vi.mock('../contracts/erc20', () => ({ useTokenMeta: () => ({ data: { symbol: 'TKN', decimals: 2 }, isError: false }) }));
vi.mock('../chain/useActiveChain', () => {
  const chain = { chainId: 84532, diamondAddress: '0xd' };
  return { useActiveChain: () => ({ readChain: chain, walletChain: chain, onSupportedChain: true, address: `0x${'01'.repeat(20)}` }) };
});
vi.mock('../data/keptOfferAmounts', async (real) => ({
  ...(await real<typeof import('../data/keptOfferAmounts')>()),
  useKeptOfferAmounts: () => ({ isError: false, data: s.shown }),
  readKeptAmount: async () => s.live,
}));

import { copy } from '../content/copy';
import { KeptOfferAmountsCard } from './KeptOfferAmountsCard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const row = (over: Partial<KeptOfferAmount> = {}): KeptOfferAmount => ({
  positionTokenId: 7n, offerId: 3, assetKind: 0, asset: ME, tokenId: 0n, amount: 1234n, holder: ME,
  collect: { kind: 'ready' }, ...over,
});

async function render(): Promise<HTMLElement> {
  const host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () =>
    createRoot(host).render(
      <QueryClientProvider client={new QueryClient()}>
        <KeptOfferAmountsCard />
      </QueryClientProvider>,
    ),
  );
  return host;
}
const button = (h: HTMLElement) => h.querySelector<HTMLButtonElement>('[data-testid="kept-amount-collect"]');
async function press(h: HTMLElement) {
  await act(async () => {
    button(h)!.click();
    await new Promise((r) => setTimeout(r, 10));
  });
}

beforeEach(() => {
  s.sent.length = 0;
  s.shown = { rows: [row()], unread: 0, truncated: false };
  s.live = row();
});
afterEach(() => {
  document.body.innerHTML = '';
});

it('collects the amount it showed and says where it went', async () => {
  const h = await render();
  expect(h.textContent).toContain('12.34 TKN');
  expect(h.textContent).toContain(copy.keptOfferAmounts.toYou);
  await press(h);
  expect(s.sent).toEqual([['collectOfferRefund', [7n, 0, ME, 0n]]]);
  expect(h.textContent).toContain(copy.keptOfferAmounts.collected('3'));
  expect(button(h)).toBeNull();
});

it('sends nothing when the amount changed or is gone', async () => {
  const h = await render();
  s.live = row({ amount: 5n });
  await press(h);
  expect(h.textContent).toContain(copy.keptOfferAmounts.changed);
  s.live = null;
  await press(h);
  expect(h.textContent).toContain(copy.keptOfferAmounts.gone);
  expect(s.sent).toEqual([]);
});

it('names the account whose vault is paid', async () => {
  s.shown = { rows: [row({ holder: MANAGED })], unread: 0, truncated: false };
  expect((await render()).textContent).toContain(copy.keptOfferAmounts.toManaged(MANAGED));
});

it('offers no step it cannot stand behind', async () => {
  s.shown = { rows: [row({ assetKind: null, collect: { kind: 'kind-unknown' } })], unread: 2, truncated: true };
  const h = await render();
  expect(button(h)).toBeNull();
  for (const t of [copy.keptOfferAmounts.kindUnknown, copy.keptOfferAmounts.unread('2'), copy.keptOfferAmounts.truncated])
    expect(h.textContent).toContain(t);
});

it('says so when the check could not be made, and shows nothing when nothing is kept', async () => {
  s.shown = null;
  expect((await render()).textContent).toContain(copy.keptOfferAmounts.unavailable);
  s.shown = { rows: [], unread: 0, truncated: false };
  expect((await render()).textContent).toBe('');
});
