// @vitest-environment jsdom
/**
 * #4431 (Security, #4636 r3, condition 4) — a step whose continuation is
 * refused by the generation fence leaves nothing on the new screen. The
 * step was started on the old screen; a read-again remounts the screens
 * while its approval waits for a receipt. When the receipt lands, the old
 * step's next send is refused and its busy, done and error state die with
 * the old screen. The new screen is neither busy nor done, shows no error,
 * and shows what the approval did only through its own read from the chain.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
// The stopped-approval notice reads through wagmi; it has its own test.
vi.mock('./StandingApprovalNotice', () => ({ StandingApprovalNotice: () => null }));
import { ChainOnlyRemount } from './ReadSourceRemount';
import {
  assertFiguresReadThroughWallet,
  beginFlow,
  readAgain,
  resetCacheOnReadAgain,
  setWalletReadSource,
} from './walletReads';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The chain: one allowance, set when the approval's receipt lands. */
let allowance = 0n;
const sent: string[] = [];
let releaseReceipt: () => void = () => {};
const signer = { chain: { id: 1 } };

/** A two-send step (approve, then the write), shaped like the app's flows. */
function Step() {
  const client = useQueryClientRef();
  const read = useQuery({ queryKey: ['allowance'], queryFn: async () => allowance.toString() });
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    const flow = beginFlow();
    setBusy(true);
    try {
      assertFiguresReadThroughWallet(signer, flow);
      sent.push('approve');
      await new Promise<void>((r) => (releaseReceipt = r));
      allowance = 1000n;
      // What the app's receipt sync does: the chain reads are asked again.
      await client.invalidateQueries();
      assertFiguresReadThroughWallet(signer, flow);
      sent.push('write');
      setDone(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div>
      <button data-testid="go" onClick={() => void run()} />
      <span data-testid="read">{read.data}</span>
      {busy ? <span data-testid="busy" /> : null}
      {done ? <span data-testid="done" /> : null}
      {error ? <span data-testid="error">{error}</span> : null}
    </div>
  );
}

let queryClient: QueryClient;
function useQueryClientRef() {
  return queryClient;
}

describe('a refused continuation leaves nothing on the new screen (#4431, Security #4636 r3)', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_BUILD_MODE', 'chain-only');
    allowance = 0n;
    sent.length = 0;
    setWalletReadSource({ provider: { request: async () => '0x' }, chainId: 1, account: '0x01' });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    setWalletReadSource(null);
  });

  it('shows the landed approval from a chain read, with no busy, done or error state', async () => {
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const stopReset = resetCacheOnReadAgain(queryClient);
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <MemoryRouter>
            <ChainOnlyRemount>
              <Step />
            </ChainOnlyRemount>
          </MemoryRouter>
        </QueryClientProvider>,
      );
    });
    const settle = () =>
      act(async () => {
        await new Promise((r) => setTimeout(r, 0));
      });
    await settle();
    const q = (id: string) => host.querySelector(`[data-testid="${id}"]`);
    expect(q('read')?.textContent).toBe('0');

    await act(async () => q('go')!.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(sent).toEqual(['approve']);
    expect(q('busy')).not.toBeNull();

    // The figures are read again while the approval waits for its receipt.
    await act(async () => readAgain());
    await settle();
    expect(q('busy')).toBeNull();
    expect(q('read')?.textContent).toBe('0');

    // The receipt lands: the old step's write is refused, and nothing sent.
    await act(async () => releaseReceipt());
    await settle();
    expect(sent).toEqual(['approve']);
    expect(q('busy')).toBeNull();
    expect(q('done')).toBeNull();
    expect(q('error')).toBeNull();
    // The new screen shows the approval only from its own read of the chain.
    expect(q('read')?.textContent).toBe('1000');

    stopReset();
    await act(async () => root.unmount());
    host.remove();
  });
});
