// @vitest-environment jsdom
/**
 * `settlePeriodicInterest` refuses a caller `isRecipientBarred` names: listed
 * now, or confirmed as listed before while the list can't be read (#4944 r7). A due period's card says
 * so to that wallet and offers it no button.
 */
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  sender: { barred: false, ready: true, known: true },
  asked: [] as string[],
  view: {} as Record<string, unknown>,
}));

vi.mock('wagmi', () => ({ usePublicClient: () => ({}), useWalletClient: () => ({ data: {} }) }));
vi.mock('../contracts/diamond', () => ({ useDiamondWrite: () => ({ write: async () => '0x' }) }));
vi.mock('../chain/useActiveChain', () => ({
  useActiveChain: () => ({ onSupportedChain: true, readChain: { chainId: 84532 }, address: `0x${'01'.repeat(20)}` }),
}));
vi.mock('../data/sanctions', () => ({
  assertRecipientNotBarredLive: async () => {
    state.asked.push('bar');
    throw new Error('barred at signing');
  },
  useRecipientBarCheck: () => state.sender,
}));
vi.mock('../data/usePeriodicInterest', () => ({
  periodicInterestKey: () => [],
  readPeriodicView: async () => state.view,
  usePeriodicInterest: () => ({ view: state.view, unread: false }),
}));

import { copy } from '../content/copy';
import { PeriodicInterestCard } from './PeriodicInterestCard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function card(over: Record<string, unknown>, sender: { barred: boolean; ready: boolean }) {
  state.sender = { ...sender, known: true };
  state.view = {
    kind: 'period', phase: 'due', route: 'record', settlement: 'live', cadence: 1, periodEndAt: 100,
    graceEndsAt: 200, expected: 1n, paid: 1n, shortfall: 0n, block: 5n, ...over,
  };
  const host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () =>
    createRoot(host).render(
      <QueryClientProvider client={new QueryClient()}>
        <PeriodicInterestCard
          loanId={1} role="viewer" principal={{ decimals: 6, symbol: 'USDC' }} enabled scheduled
          busy={false} setBusy={() => {}} feeLoanStep={{ loan: null }}
        />
      </QueryClientProvider>,
    ),
  );
  return host;
}
const blocked = (h: HTMLElement) => h.textContent?.includes(copy.periodicInterest.senderBlocked);

afterEach(() => {
  document.body.innerHTML = '';
});

describe('the interest-payments card and a flagged wallet', () => {
  it('lets a wallet that may send it record a paid period, once the check has answered', async () => {
    const h = await card({}, { barred: false, ready: true });
    expect(h.querySelector('button')?.disabled).toBe(false);
    expect(blocked(h)).toBe(false);
    expect((await card({}, { barred: false, ready: false })).querySelector('button')?.disabled).toBe(true);
  });

  it.each(['record', 'sale'])('tells a flagged wallet it cannot, with no button (%s)', async (route) => {
    const h = await card({ route }, { barred: true, ready: true });
    expect(blocked(h)).toBe(true);
    expect(h.querySelector('button')).toBeNull();
  });

  it('asks the same rule again at the moment of signing', async () => {
    const h = await card({}, { barred: false, ready: true });
    await act(async () => h.querySelector('button')!.click());
    expect(state.asked).toEqual(['bar']);
  });

  it('says nothing of it before the period can be settled', async () => {
    expect(blocked(await card({ phase: 'open', route: undefined }, { barred: true, ready: true }))).toBe(false);
    expect(blocked(await card({ route: 'off' }, { barred: true, ready: true }))).toBe(false);
  });
});
