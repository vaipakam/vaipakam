// @vitest-environment jsdom
/**
 * #4537 — the contract refuses a barred wallet as the sender of a default
 * (`isRecipientBarred`). The close-out card must say that this wallet can't
 * send it and that another can, and offer no button.
 */
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';

const bar = vi.hoisted(() => ({ value: { barred: false, ready: true } }));

vi.mock('wagmi', () => ({ usePublicClient: () => undefined }));
vi.mock('../contracts/diamond', () => ({
  DIAMOND_ABI_VIEM: [],
  useDiamondWrite: () => ({ write: async () => '0x', ready: true }),
}));
vi.mock('../chain/useActiveChain', () => ({
  useActiveChain: () => ({ walletChain: { chainId: 84532 }, address: `0x${'01'.repeat(20)}` }),
}));
vi.mock('../data/sanctions', () => ({ useRecipientBarCheck: () => bar.value }));
vi.mock('../data/useForcedCloseSubmission', () => ({
  useForcedCloseSubmission: () => ({
    submitted: null,
    disposition: null,
    holding: false,
    unaccounted: false,
    storageRefused: false,
  }),
}));

import { copy } from '../content/copy';
import type { ForcedCloseReadiness } from '../data/forcedClose';
import { ForcedCloseCard } from './ForcedCloseCard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function card(readiness: ForcedCloseReadiness, confirmOpen = false, waitingForPriceOf: string | null = null) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <ForcedCloseCard
          loanId={1}
          feeLoanStep={{ loan: null }}
          readiness={readiness}
          resolvedBlock={1n}
          waitingForPriceOf={waitingForPriceOf}
          swapToRepayPossible={false}
          confirmOpen={confirmOpen}
          onOpenConfirm={() => {}}
          onCloseConfirm={() => {}}
          busy={false}
          setBusy={() => {}}
          onClosedOut={() => {}}
          preSubmitBlock={async () => null}
        />
      </QueryClientProvider>,
    ),
  );
  return host;
}
const submit = (host: HTMLElement) => host.querySelector<HTMLButtonElement>('[data-testid="forced-close-submit"]');

afterEach(() => {
  document.body.innerHTML = '';
});

describe('the close-out card and a wallet the contract refuses as sender (#4537)', () => {
  it('offers the close-out to a wallet that may send it', async () => {
    bar.value = { barred: false, ready: true };
    const host = await card('ready-in-kind');
    expect(submit(host)?.disabled).toBe(false);
    expect(host.textContent).not.toContain(copy.forcedClose.senderBlocked);
    expect(host.textContent).toContain(copy.forcedClose.notExclusive);
  });

  it.each(['ready-in-kind', 'ready-nothing-left', 'ready-needs-route', 'ready-rental'] as const)(
    'tells a barred wallet it cannot send it, with no button (%s)',
    async (readiness) => {
      bar.value = { barred: true, ready: true };
      const host = await card(readiness);
      expect(host.querySelector('[data-testid="forced-close-body"]')?.textContent).toBe(copy.forcedClose.senderBlocked);
      expect(submit(host)).toBeNull();
      expect(host.textContent).not.toContain(copy.forcedClose.notExclusive);
      expect(host.querySelector('[data-testid="forced-close-incentive"]')).toBeNull();
    },
  );

  it('closes an open confirmation when the wallet turns out barred', async () => {
    bar.value = { barred: true, ready: true };
    const host = await card('ready-in-kind', true);
    expect(host.querySelectorAll('button')).toHaveLength(0);
  });

  it('waits for the check before the button works', async () => {
    bar.value = { barred: false, ready: false };
    expect(submit(await card('ready-in-kind'))?.disabled).toBe(true);
  });

  it('names the asset a close-out waits for a price of, with no button', async () => {
    const host = await card('blocked-price-missing', false, 'WETH');
    expect(host.querySelector('[data-testid="forced-close-body"]')?.textContent).toBe(copy.forcedClose.blockedPriceMissing);
    expect(host.querySelector('[data-testid="forced-close-waiting-for"]')?.textContent).toBe(copy.forcedClose.waitingForPrice('WETH'));
    expect(submit(host)).toBeNull();
    expect(host.querySelectorAll('button')).toHaveLength(0);
  });

  it('keeps its own words on a state nobody can close out', async () => {
    bar.value = { barred: true, ready: true };
    const host = await card('not-yet');
    expect(host.textContent).not.toContain(copy.forcedClose.senderBlocked);
  });
});
