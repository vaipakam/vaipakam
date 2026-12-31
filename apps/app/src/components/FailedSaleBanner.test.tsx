// @vitest-environment jsdom
/** #3538 — what the notice says for each answer. */
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { copy } from '../content/copy';
import { formatDateTime } from '../lib/format';
import type { FailedSaleNotice } from '../data/failedSale';
import { FailedSaleBanner } from './FailedSaleBanner';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function shown(read: () => Promise<FailedSaleNotice>): Promise<string> {
  const host = document.createElement('div');
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <FailedSaleBanner queryKey={['failedSaleNotice', 1, '7']} read={read} refetchInterval={() => 60_000} />
      </QueryClientProvider>,
    );
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
  const text = host.textContent ?? '';
  await act(async () => root.unmount());
  client.clear();
  return text;
}

describe('FailedSaleBanner (#3538)', () => {
  it('names the time settlement in kind may open', async () => {
    expect(await shown(async () => ({ opensAt: 1_900_000_600 }))).toBe(
      copy.positions.failedSaleOpensAt(formatDateTime(1_900_000_600)),
    );
  });
  it('says the next failure opens it once the time has come', async () => {
    expect(await shown(async () => ({ opensAt: null }))).toBe(copy.positions.failedSaleOpenNow);
  });
  it('shows nothing when nothing is on record', async () => {
    expect(await shown(async () => null)).toBe('');
  });
  it('says when the page could not check', async () => {
    expect(await shown(() => Promise.reject(new Error('rpc down')))).toBe(copy.positions.failedSaleUnread);
  });
});
