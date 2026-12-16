// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
// The stopped-approval notice reads through wagmi; it has its own test.
vi.mock('./StandingApprovalNotice', () => ({ StandingApprovalNotice: () => null }));
import { ChainOnlyRemount } from './ReadSourceRemount';
import { setWalletReadSource } from './walletReads';
import { copy } from '../content/copy';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Stands in for the query cache: the figure the last read returned. */
let lastRead = '';

/** A form prefilled, once, from a read: the shape the residual was about. */
function PrefilledForm() {
  const [amount, setAmount] = useState(lastRead);
  return <input data-testid="amount" value={amount} onChange={(e) => setAmount(e.target.value)} />;
}

describe('screens remount when the read source changes (#4431, Security #4636 r2)', () => {
  afterEach(() => setWalletReadSource(null));

  it('drops a value prefilled from a public read and re-fills it from the wallet read', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    lastRead = '10 (public endpoint)';
    await act(async () => {
      root.render(
        <MemoryRouter>
          <ChainOnlyRemount>
            <PrefilledForm />
          </ChainOnlyRemount>
        </MemoryRouter>,
      );
    });
    const input = () => host.querySelector<HTMLInputElement>('[data-testid="amount"]')!;
    expect(input().value).toBe('10 (public endpoint)');

    // The user types into the form.
    await act(async () => {
      input().dispatchEvent(new Event('input', { bubbles: true }));
    });

    // The wallet connects on the chain; the next read answers through it.
    lastRead = '20 (wallet)';
    await act(async () => {
      setWalletReadSource({ provider: { request: async () => '0x' }, chainId: 1, account: '0x01' });
    });

    expect(input().value).toBe('20 (wallet)');
    expect(host.textContent).not.toContain('10 (public endpoint)');
    expect(host.querySelector('[data-testid="chain-only-form-reset"]')?.textContent).toBe(copy.chainOnlyCopy.formReset);
    await act(async () => root.unmount());
    host.remove();
  });

  it('says nothing about a form reset when the user had typed nothing', async () => {
    const host = document.createElement('div');
    const root = createRoot(host);
    lastRead = 'a';
    await act(async () => {
      root.render(
        <MemoryRouter>
          <ChainOnlyRemount>
            <PrefilledForm />
          </ChainOnlyRemount>
        </MemoryRouter>,
      );
    });
    lastRead = 'b';
    await act(async () => {
      setWalletReadSource({ provider: { request: async () => '0x' }, chainId: 1, account: '0x01' });
    });
    expect(host.querySelector<HTMLInputElement>('[data-testid="amount"]')!.value).toBe('b');
    expect(host.querySelector('[data-testid="chain-only-form-reset"]')).toBeNull();
    await act(async () => root.unmount());
  });
});
