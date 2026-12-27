// @vitest-environment jsdom
/**
 * The vault card's withdrawal: it says where the amount goes and how long it
 * waits before the user signs, reads both again just before sending, and sends
 * nothing when the answer is no longer the one on screen. The rule itself is
 * pinned in `data/ownWithdrawal.test.ts`.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const OWNER = `0x${'01'.repeat(20)}` as const;
const DIAMOND = `0x${'02'.repeat(20)}` as const;
const TOKEN = `0x${'03'.repeat(20)}` as const;
const RECOVERY = `0x${'04'.repeat(20)}` as const;
const state = vi.hoisted(() => ({
  snap: {} as Record<string, unknown>,
  fresh: null as Record<string, unknown> | null,
  waits: [0, 0n, 0n] as unknown,
  asked: [] as unknown[],
  writes: [] as unknown[],
}));

vi.mock('wagmi', () => ({
  useWalletClient: () => ({ data: {} }),
  usePublicClient: () => ({
    readContract: async ({ functionName, args }: { functionName: string; args?: unknown[] }) => {
      if (functionName === 'decimals') return 0;
      if (functionName === 'withdrawableNow') return 100n;
      if (functionName === 'untrackedHolding') return 0n;
      if (functionName === 'wouldWait') {
        state.asked.push(args);
        if (state.waits instanceof Error) throw state.waits;
        return state.waits;
      }
      throw new Error(`unexpected read ${functionName}`);
    },
  }),
}));
vi.mock('../contracts/diamond', async (real) => ({
  ...(await real<object>()),
  useDiamondWrite: () => ({
    write: async (_flow: unknown, fn: string, args: unknown[]) => {
      state.writes.push([fn, args]);
      return { receipt: { logs: [] } };
    },
  }),
}));
vi.mock('../chain/useActiveChain', () => ({
  useActiveChain: () => ({ address: OWNER, onSupportedChain: true, walletChain: { chainId: 84532, diamondAddress: DIAMOND } }),
}));
vi.mock('../data/protectedAccount', async (real) => ({
  ...(await real<object>()),
  useProtectedAccount: () => ({
    data: state.snap,
    isLoading: false,
    isError: false,
    refetch: async () => ({ data: state.fresh ?? state.snap, isError: false }),
  }),
}));

import { copy } from '../content/copy';
import { DepositoryCard } from './DepositoryCard';
import { formatExactSpan } from '../lib/format';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const w = copy.withdrawal;

const account = (over: Record<string, unknown> = {}) => ({
  supported: true,
  recordFailed: false,
  vault: RECOVERY,
  record: { enabled: false, locked: false, retired: false, requireCosign: false, delaySeconds: 0, controller: OWNER },
  payouts: [],
  escapeOpen: false,
  paused: false,
  escapeOpensAt: 0n,
  recovery: { inForce: null, pending: null, pendingAt: 0n, recovered: false },
  ...over,
});
const escapeTo = (inForce: string) =>
  account({ escapeOpen: true, recovery: { inForce, pending: null, pendingAt: 0n, recovered: false } });

let host: HTMLDivElement;
let root: Root;
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 30))));
const type = async (id: string, value: string) => {
  const el = host.querySelector<HTMLInputElement>(`#${id}`)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle();
};
const button = (name: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === name);
async function draw(amount = '50') {
  await act(async () =>
    root.render(
      <MemoryRouter>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <DepositoryCard />
        </QueryClientProvider>
      </MemoryRouter>,
    ),
  );
  await type('dep-asset', TOKEN);
  await type('dep-amount', amount);
}
const press = async (name: string) => {
  await act(async () => button(name)!.click());
  await settle();
};

beforeEach(() => {
  Object.assign(state, { snap: account(), fresh: null, waits: [0, 0n, 0n], asked: [], writes: [] });
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe('the vault card’s withdrawal', () => {
  it('asks the limit about exactly the typed amount, and sends an amount it lets through', async () => {
    await draw();
    expect(state.asked.at(-1)).toEqual([OWNER, 0, TOKEN, 50n, OWNER]);
    expect(host.querySelector('[data-testid="withdrawal-note"]')).toBeNull();
    await press(copy.depository.withdraw);
    expect(state.writes).toEqual([['withdrawFromVault', [OWNER, 0, TOKEN, 0n, 50n, OWNER, 50n]]]);
  });
  it('says the whole amount waits before the user signs, and names the button for it', async () => {
    state.waits = [2, 0n, 86_400n];
    await draw();
    expect(host.textContent).toContain(w.limited(formatExactSpan(86_400)));
    expect(button(copy.depository.withdraw)).toBeUndefined();
    expect(button(copy.depository.withdrawQueue)!.disabled).toBe(false);
  });
  it('does not ask about an amount the vault could not release', async () => {
    await draw('500');
    expect(state.asked).toEqual([]);
    expect(button(copy.depository.withdraw)!.disabled).toBe(true);
  });
  it('is off in a pause, says so, and names no wallet the asset would go to', async () => {
    state.snap = account({ paused: true });
    await draw();
    expect(host.textContent).toContain(w.paused);
    expect(host.textContent).not.toContain('to withdraw now');
    expect(host.textContent).not.toContain('to your wallet');
    expect(state.asked).toEqual([]);
    expect(button(copy.depository.withdraw)!.disabled).toBe(true);
  });
  it('is off, and says why, while the limit can’t be read', async () => {
    state.waits = new Error('timeout');
    await draw();
    expect(host.textContent).toContain(w.limitUnknown);
    expect(button(copy.depository.withdraw)!.disabled).toBe(true);
  });
  it('sends nothing when the limit starts to hold the amount after it was shown', async () => {
    await draw();
    state.waits = [2, 0n, 86_400n];
    await press(copy.depository.withdraw);
    expect(state.writes).toEqual([]);
    expect(host.textContent).toContain(w.changed);
  });
  it('names the recovery address an emergency exit pays, and sends nothing if it changes', async () => {
    state.snap = escapeTo(RECOVERY);
    await draw();
    expect(host.textContent).toContain(RECOVERY);
    state.fresh = escapeTo(DIAMOND);
    await press(copy.depository.withdrawRecovery);
    expect(state.writes).toEqual([]);
    state.fresh = null;
    await press(copy.depository.withdrawRecovery);
    expect(state.writes).toEqual([['escapeWithdraw', [0, TOKEN, 0n, 50n, RECOVERY]]]);
  });
});
