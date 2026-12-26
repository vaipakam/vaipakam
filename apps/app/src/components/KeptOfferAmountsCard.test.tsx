// @vitest-environment jsdom
/** #3744 — the amount is asked again just before the collection is sent. */
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BaseError, ContractFunctionRevertedError } from 'viem';
import type { KeptOfferAmount } from '../data/keptOfferAmounts';

const ME = `0x${'01'.repeat(20)}` as const;
const MANAGED = `0x${'02'.repeat(20)}` as const;
const TOKEN_TEXT = ['go', 'elsewhere'].join(' ');
const s = vi.hoisted(() => ({ sent: [] as unknown[], shown: undefined as unknown, live: undefined as unknown, steps: 0, fails: undefined as unknown }));
vi.mock('wagmi', () => ({ usePublicClient: () => ({}) }));
vi.mock('../contracts/diamond', () => ({
  DIAMOND_ABI_VIEM: [],
  useDiamondWrite: () => ({ write: async (_f: unknown, fn: string, args: unknown[]) => {
    if (s.fails) throw s.fails;
    s.sent.push([fn, args]);
  } }),
}));
vi.mock('../contracts/erc20', () => ({ useTokenMeta: () => ({ data: { symbol: 'TKN', decimals: 2 }, isError: false }) }));
vi.mock('../chain/useActiveChain', () => {
  const chain = { chainId: 84532, diamondAddress: '0xd' };
  return { useActiveChain: () => ({ readChain: chain, walletChain: chain, onSupportedChain: true, address: `0x${'01'.repeat(20)}` }) };
});
vi.mock('../data/keptOfferAmounts', async (real) => ({
  ...(await real<typeof import('../data/keptOfferAmounts')>()),
  useKeptOfferAmounts: (steps: number) => {
    s.steps = steps;
    return { isError: false, data: s.shown };
  },
  readKeptAmount: async () => s.live,
}));

import { copy } from '../content/copy';
import { KEPT_LINES_STEP } from '../data/keptOfferAmounts';
import { shortAddress } from '../lib/format';
import { KeptOfferAmountsCard } from './KeptOfferAmountsCard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const row = (over: Partial<KeptOfferAmount> = {}): KeptOfferAmount => ({
  positionTokenId: 7n, offerId: 3, assetKind: 0, asset: ME, tokenId: 0n, amount: 1234n, holder: ME, listed: true,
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
  s.fails = undefined;
  s.shown = { rows: [row()], unread: 0, notRead: 0, truncated: false };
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
  s.shown = { rows: [row({ holder: MANAGED })], unread: 0, notRead: 0, truncated: false };
  expect((await render()).textContent).toContain(copy.keptOfferAmounts.toManaged(MANAGED));
});

it('offers no step it cannot stand behind', async () => {
  s.shown = { rows: [row({ assetKind: null, collect: { kind: 'kind-unknown' } })], unread: 2, notRead: 0, truncated: true };
  const h = await render();
  expect(button(h)).toBeNull();
  for (const t of [copy.keptOfferAmounts.kindUnknown, copy.keptOfferAmounts.unread('2'), copy.keptOfferAmounts.truncated])
    expect(h.textContent).toContain(t);
});

it('says so when the check could not be made, and shows nothing when nothing is kept', async () => {
  s.shown = null;
  expect((await render()).textContent).toContain(copy.keptOfferAmounts.unavailable);
  s.shown = { rows: [], unread: 0, notRead: 0, truncated: false };
  expect((await render()).textContent).toBe('');
});

it('shows every line’s token contract, and marks a token the app does not list', async () => {
  const other = `0x${'0b'.repeat(20)}` as const;
  s.shown = { rows: [row(), row({ asset: other, listed: false })], unread: 0, notRead: 0, truncated: false };
  const h = await render();
  const [listed, unlisted] = [...h.querySelectorAll('li')];
  expect(listed.textContent).toContain(shortAddress(ME));
  expect(listed.querySelector('[data-testid="kept-amount-unlisted"]')).toBeNull();
  expect(unlisted.textContent).toContain(shortAddress(other));
  expect(unlisted.querySelector('[data-testid="kept-amount-unlisted"]')).not.toBeNull();
  expect(h.textContent).toContain(copy.keptOfferAmounts.unlistedNote);
});

it('counts the lines not read yet and reads more on request', async () => {
  s.shown = { rows: [row()], unread: 0, notRead: KEPT_LINES_STEP + 5, truncated: false };
  const h = await render();
  const more = [...h.querySelectorAll('button')].find(
    (b) => b.textContent === copy.lists.showMoreHidden(KEPT_LINES_STEP, KEPT_LINES_STEP + 5),
  )!;
  await act(async () => more.click());
  expect(s.steps).toBe(2);
});

it('words a refusal of the send only from the protocol’s own errors', async () => {
  const revert = new ContractFunctionRevertedError({ abi: [], functionName: 'collectOfferRefund', message: TOKEN_TEXT });
  s.fails = new BaseError(TOKEN_TEXT, { cause: revert });
  const h = await render();
  await press(h);
  expect(h.querySelector('[role="alert"]')!.textContent).toBe(copy.errors.txFailed);
});

it('goes further back whenever the list has more, even with nothing readable shown', async () => {
  s.shown = { rows: [], unread: 0, notRead: 0, truncated: true };
  const h = await render();
  for (const step of [2, 3]) {
    await act(async () => h.querySelector<HTMLButtonElement>('[data-testid="kept-amounts-older"]')!.click());
    expect(s.steps).toBe(step);
  }
});
