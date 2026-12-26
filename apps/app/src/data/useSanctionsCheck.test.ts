// @vitest-environment jsdom
/**
 * The two wallet screens as a surface sees them: each is ready on its own
 * read, so a step never waits for the screen it does not use.
 */
import { act, createElement } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flush, renderHook } from '../test/renderHook';

const chain = vi.hoisted(() => ({ client: undefined as unknown }));
vi.mock('wagmi', () => ({ usePublicClient: () => chain.client }));
vi.mock('../chain/useActiveChain', () => ({
  useActiveChain: () => ({
    address: '0x00000000000000000000000000000000000000a1',
    readChain: { chainId: 31337, diamondAddress: '0x00000000000000000000000000000000000000d1' },
  }),
}));

import { SANCTIONS_REFRESH_MS, useSanctionsCheck } from './sanctions';

const answers: Record<string, () => Promise<unknown>> = {};
beforeEach(() => {
  chain.client = {
    getBlock: async () => ({ number: 1n, hash: '0xaa' }),
    readContract: ({ functionName }: { functionName: string }) => answers[functionName](),
  };
});
const never = () => new Promise<unknown>(() => {});
const down = () => Promise.reject(new Error('down'));

async function mount() {
  const client = new QueryClient();
  const hook = await renderHook(() => useSanctionsCheck(), {
    initialProps: undefined,
    wrapper: (children) => createElement(QueryClientProvider, { client }, children),
  });
  await flush();
  return { hook, client };
}

describe('useSanctionsCheck', () => {
  it('has the bar ready while the opening screen is still being read', async () => {
    answers.isRecipientBarred = async () => false;
    answers.openingSanctionsStatus = never;
    const { hook } = await mount();
    expect(hook.result.current).toMatchObject({ barred: false, barRead: true, barReady: true, opening: 'unread', openingReady: false });
    await hook.unmount();
  });

  it('has the opening screen ready while the bar is still being read', async () => {
    answers.isRecipientBarred = never;
    answers.openingSanctionsStatus = async () => 1;
    const { hook } = await mount();
    expect(hook.result.current).toMatchObject({ barRead: false, barReady: false, opening: 'flagged', openingReady: true });
    await hook.unmount();
  });

  it('settles both when neither can be read, with no answer claimed', async () => {
    answers.isRecipientBarred = down;
    answers.openingSanctionsStatus = down;
    const { hook } = await mount();
    expect(hook.result.current).toMatchObject({ barred: false, barRead: false, barReady: true, opening: 'unread', openingReady: true });
    await hook.unmount();
  });

  it('clears a cached bar while a refresh still waits for the opening screen', async () => {
    answers.isRecipientBarred = async () => true;
    answers.openingSanctionsStatus = async () => 0;
    answers.getSanctionsOracle = down;
    const { hook, client } = await mount();
    expect(hook.result.current).toMatchObject({ barred: true, opening: 'clean', reasons: ['unknown'] });
    answers.isRecipientBarred = async () => false;
    answers.openingSanctionsStatus = never;
    void client.invalidateQueries();
    await flush();
    expect(hook.result.current).toMatchObject({ barred: false, barReady: true, opening: 'clean', reasons: [] });
    await hook.unmount();
  });

  it('keeps re-reading the bar while the opening screen hangs', async () => {
    let barReads = 0;
    answers.isRecipientBarred = async () => ++barReads === 1;
    answers.openingSanctionsStatus = never;
    answers.getSanctionsOracle = down;
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { hook } = await mount();
      expect(hook.result.current).toMatchObject({ barred: true, openingReady: false });
      await act(() => vi.advanceTimersByTimeAsync(3 * SANCTIONS_REFRESH_MS));
      expect(barReads).toBe(4);
      expect(hook.result.current).toMatchObject({ barred: false, barReady: true, openingReady: false });
      await hook.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the last answer of each screen when a refresh fails', async () => {
    answers.isRecipientBarred = async () => true;
    answers.openingSanctionsStatus = async () => 1;
    answers.getSanctionsOracle = down;
    const { hook, client } = await mount();
    answers.isRecipientBarred = down;
    answers.openingSanctionsStatus = down;
    void client.invalidateQueries();
    await flush();
    expect(hook.result.current).toMatchObject({ barred: true, barRead: true, opening: 'flagged', reasons: ['unknown'] });
    await hook.unmount();
  });

  it('explains a wallet only one screen flags, and never one that is not flagged', async () => {
    let explained = 0;
    answers.isRecipientBarred = async () => false;
    answers.openingSanctionsStatus = async () => 2;
    answers.getSanctionsOracle = () => (explained++, down());
    const { hook, client } = await mount();
    expect(hook.result.current).toMatchObject({ opening: 'unavailable', reasons: [] });
    expect(explained).toBe(0);
    answers.openingSanctionsStatus = async () => 1;
    void client.invalidateQueries();
    await flush();
    expect(hook.result.current).toMatchObject({ barred: false, opening: 'flagged', reasons: ['unknown'] });
    await hook.unmount();
  });
});
