// @vitest-environment jsdom
/**
 * The payout queue is on the Protection page whether protection is on or off:
 * with it off, a withdrawal waits there when the platform's withdrawal limit
 * asks for it (#3206), and the owner releases or cancels it from there.
 */
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';

const OWNER = `0x${'01'.repeat(20)}` as const;
const state = vi.hoisted(() => ({ snap: {} as Record<string, unknown>, chainId: 84532, writes: [] as unknown[] }));

vi.mock('wagmi', () => ({ usePublicClient: () => ({}), useWalletClient: () => ({ data: {} }) }));
vi.mock('../contracts/diamond', async (real) => ({
  ...(await real<object>()),
  useDiamondWrite: () => ({
    write: async (_flow: unknown, fn: string, args: unknown[]) => {
      state.writes.push([fn, args]);
      return '0x';
    },
  }),
}));
vi.mock('../contracts/erc20', () => ({ useTokenMeta: () => ({ data: { symbol: 'USDC', decimals: 6 } }) }));
vi.mock('../components/DepositoryCard', () => ({ DepositoryCard: () => null }));
vi.mock('../chain/useActiveChain', () => ({
  useActiveChain: () => ({
    isConnected: true,
    onSupportedChain: true,
    address: OWNER,
    walletChain: { chainId: state.chainId, diamondAddress: `0x${'02'.repeat(20)}` },
    readChain: { chainId: state.chainId, diamondAddress: `0x${'02'.repeat(20)}` },
  }),
}));
vi.mock('../data/protectedAccount', async (real) => ({
  ...(await real<object>()),
  useProtectedAccount: () => ({ data: state.snap, isLoading: false, isError: false }),
  useRetiredAccountsOf: () => ({ data: [], isError: false }),
}));

import { copy } from '../content/copy';
import { Protection } from './Protection';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const p = copy.protection;
const NOW = 1_800_000_000n;
const row = (releaseAt: bigint) => ({
  id: 7n, needsCosign: false, code: 'ABC234', kind: 0, state: 1, cosigned: false, releaseAt,
  asset: `0x${'03'.repeat(20)}`, recipient: OWNER, tokenId: 0n, amount: 25_000_000n,
});

async function page(payouts: unknown[] | null, signers: unknown[] = []) {
  state.writes = [];
  state.snap = {
    supported: true, vault: `0x${'04'.repeat(20)}`, recordFailed: false,
    record: {
      enabled: false, locked: false, retired: false, requireCosign: false, controller: OWNER, lockedBy: OWNER,
      delaySeconds: 0, pendingDelay: 0, cooldownUntil: 0n, lockedAt: 0n,
      pendingDelayAt: 0n, pendingDisableAt: 0n, pendingUnlockAt: 0n, pendingCosignOffAt: 0n,
    },
    signers, allowlist: [], pendingAllowlist: [], pendingSigners: [], payouts, holderLock: null,
    replacement: null, escapeOpen: false, delayBounds: null, recovery: null,
    chainNowSec: NOW, fetchedAtMs: Date.now(),
  };
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  const client = new QueryClient();
  const render = () =>
    act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <MemoryRouter><Protection /></MemoryRouter>
        </QueryClientProvider>,
      ),
    );
  await render();
  const button = (label: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === label);
  return { host, button, render };
}

afterEach(() => {
  document.body.innerHTML = '';
  state.chainId = 84532;
});

describe('the payout queue while protection is off', () => {
  it('lists a waiting payout beside the switch-on, and cancels it', async () => {
    const { host, button } = await page([row(NOW + 86_400n)]);
    expect(host.textContent).toContain(p.payoutsTitle);
    expect(host.textContent).toContain(p.requestCode(row(NOW).code));
    expect(host.textContent).toContain(p.payoutsLimitNote);
    expect(host.textContent).not.toContain(p.codeHint);
    expect(host.textContent).toContain(p.statusOff);
    expect(button(p.release)).toBeUndefined();
    await act(async () => button(p.cancel)!.click());
    expect(state.writes).toEqual([['cancelPayout', [7n]]]);
  });

  it('releases a due payout', async () => {
    const { button } = await page([row(NOW - 1n)]);
    await act(async () => button(p.release)!.click());
    expect(state.writes).toEqual([['releasePayout', [7n]]]);
  });

  it('draws no queue when it is empty, and says so when it could not be read', async () => {
    expect((await page([])).host.textContent).not.toContain(p.payoutsTitle);
    expect((await page(null)).host.textContent).toContain(p.payoutsUnknown);
  });
});

describe('the co-signature of a waiting payout', () => {
  const OTHER = `0x${'05'.repeat(20)}`;
  const me = [{ signer: OWNER, removeAt: 0n }];
  const due = { ...row(NOW - 1n), recipient: OTHER };

  it('says that the answer could not be read, and offers neither release nor co-sign', async () => {
    const { host, button } = await page([{ ...due, needsCosign: null }], me);
    expect(host.textContent).toContain(p.statusCosignUnknown);
    expect(button(p.release)).toBeUndefined();
    expect(button(p.cosign)).toBeUndefined();
  });

  it('lets another signer add theirs, once', async () => {
    const { host, button } = await page([{ ...due, needsCosign: true, cosigned: true }], me);
    expect(host.textContent).toContain(p.cosignAnother);
    await act(async () => button(p.cosign)!.click());
    expect(state.writes).toEqual([['cosignPayout', [7n]]]);
    expect(button(p.cosign)).toBeUndefined();
    expect(host.textContent).not.toContain(p.cosignAnother);
  });

  it('remembers it for its own network only: the same number elsewhere is another payout', async () => {
    const { button, render } = await page([{ ...due, needsCosign: true, cosigned: true }], me);
    await act(async () => button(p.cosign)!.click());
    expect(button(p.cosign)).toBeUndefined();
    state.chainId = 421614;
    await render();
    expect(button(p.cosign)).toBeDefined();
  });
});
