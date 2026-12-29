// @vitest-environment jsdom
/**
 * The positions disclosure on the first-deposit protection offer
 * (VLT-460, VLT-470, VLT-421): the withdrawal wait covers withdrawals from
 * the vault, not positions, and the offer says so beside the other facts.
 * No line promises the funds are safe.
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { copy } from '../content/copy';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../data/useNumeraire', () => ({ useNumeraire: () => ({ symbol: 'USD' }) }));

import { FirstDepositProtectionOffer } from './ProtectionOffer';

let root: Root | undefined;
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  document.body.innerHTML = '';
});

describe('positions disclosure', () => {
  it('the offer states that the wait does not hold positions', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () =>
      root!.render(createElement(MemoryRouter, null, createElement(FirstDepositProtectionOffer))),
    );
    const line = document.querySelector('[data-testid="protect-offer-positions"]');
    expect(line?.textContent).toBe(copy.protectOffer.positions);
  });

  it('the copy says what it covers and promises nothing', () => {
    const p = copy.protection;
    expect(copy.protectOffer.positions).toContain('It does not hold your positions');
    expect(p.positionsNote).toBe(copy.protectOffer.positions);
    expect(p.lockBody).toContain('While your vault is locked, your position NFTs can’t be moved either.');
    expect(p.nftLockOff).toContain('can move a position at once');
    for (const s of [p.lede, p.positionsNote, p.nftLockOff, p.lockBody]) {
      expect(s.toLowerCase()).not.toMatch(/\bsafe\b|stolen funds|secure/);
    }
  });
});
