// @vitest-environment jsdom
/**
 * The two VPFI withdrawals, the VPFI page's and Claim all's, driven from what
 * the user presses: each says where the amount goes, is off while that can't be
 * read, and sends nothing when the answer is no longer the one on screen. The
 * rule itself is pinned in `ownWithdrawal.test.ts`, the vault card in
 * `components/DepositoryCard.test.tsx`.
 */
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { decodeFunctionData } from 'viem';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const OWNER = `0x${'01'.repeat(20)}` as const;
const DIAMOND = `0x${'02'.repeat(20)}` as const;
const TOKEN = `0x${'03'.repeat(20)}` as const;
const RECOVERY = `0x${'04'.repeat(20)}` as const;
const FIVE = 5n * 10n ** 18n;
const state = vi.hoisted(() => ({
  snap: {} as Record<string, unknown>,
  fresh: null as Record<string, unknown> | null,
  waits: [0, 0n, 0n] as unknown,
  liveToken: '' as string,
  asked: [] as unknown[],
  writes: [] as { fn: string; args: unknown[] }[],
}));

vi.mock('wagmi', async (real) => ({
  ...(await real<object>()),
  useWalletClient: () => ({ data: {} }),
  usePublicClient: () => ({
    readContract: async ({ functionName, args }: { functionName: string; args?: unknown[] }) => {
      if (functionName === 'getVPFIToken') return state.liveToken;
      if (functionName !== 'wouldWait') throw new Error(`unexpected read ${functionName}`);
      state.asked.push(args);
      if (state.waits instanceof Error) throw state.waits;
      return state.waits;
    },
  }),
}));
vi.mock('../contracts/diamond', async (real) => ({
  ...(await real<object>()),
  useDiamondWrite: () => ({
    write: async (_flow: unknown, fn: string, args: unknown[]) => {
      state.writes.push({ fn, args });
      return { receipt: { logs: [] } };
    },
  }),
}));
vi.mock('../contracts/usePermit2Signing', () => ({ usePermit2Signing: () => ({ canSign: false }), disablePermit2ForSession: () => {} }));
vi.mock('../components/SimulationPreview', () => ({ SimulationPreview: () => null }));
vi.mock('../chain/walletModal', () => ({ useWalletModal: () => ({ setOpen: () => {} }) }));
vi.mock('../chain/useActiveChain', () => ({
  useActiveChain: () => {
    const chain = { chainId: 84532, name: 'Base Sepolia', diamondAddress: DIAMOND };
    return { address: OWNER, isConnected: true, onSupportedChain: true, walletChain: chain, readChain: chain };
  },
}));
vi.mock('./sanctions', async (real) => ({
  ...(await real<object>()),
  useSanctionsCheck: () => ({ barred: false, barRead: true, barReady: true, opening: 'clean', openingReady: true, reasons: [] }),
  useRecipientBarCheck: () => ({ ready: true, barred: false }),
  assertRecipientNotBarredLive: async () => {},
}));
vi.mock('./rewards', async (real) => ({
  ...(await real<object>()),
  useInteractionRewards: () => ({ data: { pending: 1n, answer: { kind: 'exact', amount: 1n, fromDay: 1n, toDay: 1n, atBlock: 1n } }, isPending: false, isError: false }),
}));
vi.mock('./vpfi', async (real) => ({
  ...(await real<object>()),
  useVpfiTierTable: () => ({ state: 'unknown' }),
  useVpfi: () => ({
    data: {
      registered: true, token: TOKEN, walletBalance: 0n, vaultBalance: FIVE, withdrawable: FIVE, chargeable: FIVE,
      effectiveTier: 0, effectiveBps: 0, explain: null, consent: false,
    },
    isPending: false,
    isLoading: false,
    isError: false,
  }),
}));
vi.mock('./protectedAccount', async (real) => ({
  ...(await real<object>()),
  useProtectedAccount: () => ({
    data: state.snap,
    isLoading: false,
    isError: false,
    refetch: async () => ({ data: state.fresh ?? state.snap, isError: false }),
  }),
}));

import { ClaimAllCard } from '../components/ClaimAllCard';
import { DIAMOND_ABI_VIEM } from '../contracts/diamond';
import { copy } from '../content/copy';
import { formatExactSpan } from '../lib/format';
import { Vpfi } from '../pages/Vpfi';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const w = copy.withdrawal;

const account = (enabled = false, over: Record<string, unknown> = {}) => ({
  supported: true,
  recordFailed: false,
  vault: RECOVERY,
  record: { enabled, locked: false, retired: false, requireCosign: false, delaySeconds: 172_800, controller: OWNER },
  payouts: [],
  escapeOpen: false,
  paused: false,
  escapeOpensAt: 0n,
  recovery: { inForce: null, pending: null, pendingAt: 0n, recovered: false },
  ...over,
});
const escapeTo = (inForce: string) =>
  account(true, { escapeOpen: true, recovery: { inForce, pending: null, pendingAt: 0n, recovered: false } });

let host: HTMLDivElement;
let root: Root;
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 30))));
const button = (name: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === name)!;
const press = async (el: HTMLElement) => {
  await act(async () => el.click());
  await settle();
};
async function render(node: ReactElement) {
  await act(async () =>
    root.render(
      <MemoryRouter>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>
      </MemoryRouter>,
    ),
  );
  await settle();
}

/** The withdrawal calls a write carried, whether sent alone or in a batch. */
const withdrawalsSent = () =>
  state.writes.flatMap(({ fn, args }) =>
    fn === 'multicall'
      ? (args[0] as { callData: `0x${string}` }[])
          .map((c) => decodeFunctionData({ abi: DIAMOND_ABI_VIEM, data: c.callData }))
          .filter((c) => c.functionName === 'withdrawVPFIFromVault')
          .map((c) => c.args)
      : [args],
  );

const callers = [
  {
    name: 'the VPFI page',
    /** Up to the last press before the wallet; `sendable` once it is offered. */
    async open() {
      await render(<Vpfi />);
      await press(button(copy.vpfi.withdraw));
      const el = host.querySelector<HTMLInputElement>('#vpfi-amount')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, '5');
        el.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await settle();
      if (!button(copy.vpfi.reviewWithdraw).disabled) await press(button(copy.vpfi.reviewWithdraw));
    },
    send: () => button(copy.vpfi.withdrawCta) ?? button(copy.vpfi.reviewWithdraw),
  },
  {
    name: 'Claim all',
    async open() {
      await render(<ClaimAllCard loans={[]} />);
      // The VPFI withdrawal is opt-in; the rewards are already ticked.
      const boxes = [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
      await press(boxes.find((b) => !b.checked)!);
    },
    send: () => button(copy.claims.allButton(2)),
  },
];

beforeEach(() => {
  Object.assign(state, { snap: account(), fresh: null, waits: [0, 0n, 0n], liveToken: TOKEN, asked: [], writes: [] });
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe.each(callers)('$name’s withdrawal', ({ open, send }) => {
  it('asks the limit about the amount it withdraws, and sends it when it is paid at once', async () => {
    await open();
    expect(state.asked.at(-1)).toEqual([OWNER, 0, TOKEN, FIVE, OWNER]);
    await press(send());
    expect(withdrawalsSent()).toEqual([[FIVE, OWNER, FIVE]]);
  });
  it('says the amount waits, and for how long, before it is sent', async () => {
    state.waits = [2, 0n, 86_400n];
    await open();
    expect(host.textContent).toContain(w.limited(formatExactSpan(86_400)));
    expect(send().disabled).toBe(false);
  });
  it('is off in a pause whose emergency exit is not open, and says so', async () => {
    state.snap = account(false, { paused: true });
    await open();
    expect(host.textContent).toContain(w.paused);
    expect(host.textContent).not.toContain('to your wallet');
    expect(send().disabled).toBe(true);
  });
  it('can still be queued in that pause with protection on, and says that nothing leaves the vault yet', async () => {
    state.snap = account(true, { paused: true });
    await open();
    expect(host.textContent).toContain(w.queuedPaused);
    expect(host.textContent).not.toContain(w.paused);
    await press(send());
    expect(withdrawalsSent()).toEqual([[FIVE, OWNER, FIVE]]);
  });
  it('is confirmed in that pause under the limit it was shown with', async () => {
    state.snap = account(true, { paused: true });
    state.waits = [2, 0n, 259_200n];
    await open();
    await press(send());
    expect(host.textContent).not.toContain(w.changed);
    expect(withdrawalsSent()).toEqual([[FIVE, OWNER, FIVE]]);
  });
  it.each([false, true])('is off, and says why, while the limit can’t be read (protection on: %s)', async (enabled) => {
    state.snap = account(enabled);
    state.waits = new Error('timeout');
    await open();
    expect(host.textContent).toContain(w.limitUnknown);
    expect(send().disabled).toBe(true);
  });
  it('sends nothing when the wait changes after it was shown', async () => {
    await open();
    state.waits = [2, 0n, 86_400n];
    await press(send());
    expect(state.writes).toEqual([]);
    expect(host.textContent).toContain(w.changed);
  });
  it('sends nothing when the network’s VPFI token changed after it was shown', async () => {
    await open();
    state.liveToken = DIAMOND;
    await press(send());
    expect(state.writes).toEqual([]);
    expect(host.textContent).toContain(copy.vpfi.tokenChanged);
  });
  it('sends nothing when the limit can no longer be read', async () => {
    state.snap = account(true);
    await open();
    state.waits = new Error('timeout');
    await press(send());
    expect(state.writes).toEqual([]);
  });
  it('names the recovery address it pays, on screen and in what is signed', async () => {
    state.snap = escapeTo(RECOVERY);
    await open();
    expect(host.textContent).toContain(RECOVERY);
    await press(send());
    expect(withdrawalsSent()).toEqual([[FIVE, RECOVERY, FIVE]]);
  });
  it('sends nothing when the recovery address changed after it was shown', async () => {
    state.snap = escapeTo(RECOVERY);
    await open();
    state.fresh = escapeTo(DIAMOND);
    await press(send());
    expect(state.writes).toEqual([]);
    expect(host.textContent).toContain(w.changed);
  });
});
