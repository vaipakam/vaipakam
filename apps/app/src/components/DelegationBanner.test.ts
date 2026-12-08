// @vitest-environment jsdom
/**
 * #4339 — the delegation banner names the delegate, what it can do and that
 * Vaipakam never asks for one; an unread status says it is unknown; nothing
 * is shown for a wallet with no delegation, and the running check says so.
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { copy } from '../content/copy';
import type { DelegationStatus } from '../data/walletDelegation';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const DELEGATE = '0x5FbDB2315678afecb367f032d93F642f64180aa3' as const;
let state: DelegationStatus;
vi.mock('../data/walletDelegation', () => ({ useWalletDelegation: () => state }));

import { DelegationBanner } from './DelegationBanner';

let root: Root | undefined;
let container: HTMLDivElement;
async function render(s: DelegationStatus) {
  state = s;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root!.render(createElement(DelegationBanner)));
}
afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
});

describe('DelegationBanner', () => {
  it('names the delegate, its reach and that Vaipakam never asks for one', async () => {
    await render({ status: 'delegated', delegate: DELEGATE });
    const text = container.textContent ?? '';
    expect(text).toContain(copy.walletDelegation.title);
    expect(text).toContain(DELEGATE);
    expect(text).toContain(copy.walletDelegation.reach);
    expect(text).toContain(copy.walletDelegation.neverAsks);
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
  });
  it('says the status is unknown when it could not be read', async () => {
    await render({ status: 'unknown' });
    expect(container.textContent).toContain(copy.walletDelegation.unknownTitle);
    expect(container.textContent).toContain(copy.walletDelegation.unknownBody);
  });
  it('says the check is running until the first read settles', async () => {
    await render({ status: 'checking' });
    expect(container.textContent).toContain(copy.walletDelegation.checking);
    expect(container.querySelector('[data-testid="wallet-delegation-checking"]')).not.toBeNull();
  });
  it('shows nothing for a wallet with no delegation', async () => {
    await render({ status: 'none' });
    expect(container.textContent).toBe('');
  });
});
