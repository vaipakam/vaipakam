// @vitest-environment jsdom
/**
 * #4321 — the network fee card, rendered on chain 1: the loan amount and
 * the fee in the coin, in the unit of account and as a share; that nothing
 * has been sent; the refusal reason and no fee when the estimate is refused;
 * the data-fee note only where the network has one.
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NetworkFeeView } from '../data/networkFee';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ASSET = `0x${'03'.repeat(20)}` as const;
let view: NetworkFeeView | undefined;
let l1DataFee = false;

vi.mock('../data/useNetworkFee', () => ({ useNetworkFee: () => view }));
vi.mock('../data/useNumeraire', () => ({ useNumeraire: () => ({ symbol: 'USD' }) }));
vi.mock('../contracts/erc20', () => ({
  useTokenMeta: () => ({ data: { symbol: 'USDC', decimals: 6 }, isError: false }),
}));
vi.mock('../chain/useActiveChain', () => ({
  useActiveChain: () => ({
    walletChain: { chainId: 1, nativeGasSymbol: 'ETH', networkFeeConfirm: true, l1DataFee },
  }),
}));

import { NetworkFeeConfirmCard } from './NetworkFeeConfirmHost';

let root: Root;
let answer: ReturnType<typeof vi.fn<(proceed: boolean) => void>>;

async function render(step: Record<string, unknown> = {}) {
  answer = vi.fn<(proceed: boolean) => void>();
  const container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      createElement(NetworkFeeConfirmCard, {
        request: {
          id: 1,
          step: {
            functionName: 'repayLoan',
            args: [1n],
            loan: { asset: ASSET, amount: 1_000_000_000n },
            ...step,
          },
          answer,
        },
      }),
    ),
  );
}
const byId = (id: string) => document.querySelector(`[data-testid="${id}"]`);

beforeEach(() => {
  l1DataFee = false;
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = '';
});

describe('network fee card on chain 1', () => {
  it('states the loan amount and the fee three ways, and that nothing is sent yet', async () => {
    view = {
      kind: 'known',
      feeWei: 6_000_000_000_000_000n,
      feeValueWad: 18n * 10n ** 18n,
      shareMillionths: 18_000n,
    };
    await render();
    const text = byId('network-fee')!.textContent!;
    expect(text).toContain('Nothing has been sent yet');
    expect(byId('network-fee-loan')!.textContent).toBe('1,000 USDC');
    expect(byId('network-fee-figure')!.textContent).toBe('0.006 ETH · 18 USD · 1.8% of the loan amount');
    expect(text).toContain('An estimate at the current network fee level');
    expect(byId('network-fee-l1-note')).toBeNull();
    expect(text).not.toMatch(/instead|cheaper|another network|later|larger/i);
    (byId('network-fee-continue') as HTMLButtonElement).click();
    expect(answer).toHaveBeenCalledWith(true);
  });

  it('shows the refusal reason and no fee when the estimate is refused, and holds Continue', async () => {
    view = { kind: 'refused', reason: 'This offer was already taken.' };
    await render();
    expect(byId('network-fee-refused')!.textContent).toContain('This offer was already taken.');
    expect(byId('network-fee-figure')).toBeNull();
    expect((byId('network-fee-continue') as HTMLButtonElement).disabled).toBe(true);
    (byId('network-fee-cancel') as HTMLButtonElement).click();
    expect(answer).toHaveBeenCalledWith(false);
  });

  it('says so when no figure can be read', async () => {
    view = { kind: 'unknown' };
    await render();
    expect(byId('network-fee-unknown')).not.toBeNull();
    expect(byId('network-fee-figure')).toBeNull();
  });

  it('states until when a signed acceptance works', async () => {
    view = undefined;
    await render({ signedUntil: 1_900_000_000n });
    expect(byId('network-fee-signed')!.textContent).toContain('works only from your own wallet');
    expect(byId('network-fee-checking')).not.toBeNull();
  });

  it('adds the data-fee note where the network has one', async () => {
    l1DataFee = true;
    view = { kind: 'known', feeWei: 1n, feeValueWad: null, shareMillionths: null };
    await render();
    expect(byId('network-fee-l1-note')).not.toBeNull();
    expect(byId('network-fee-figure')!.textContent).toContain('could not be read');
  });
});
