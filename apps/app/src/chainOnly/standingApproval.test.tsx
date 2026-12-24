// @vitest-environment jsdom
/**
 * #4431 (Security, #4636 r3) — a step whose approval cleanup is stopped by
 * the generation fence leaves that approval visible on the new screen:
 * the notice reads the allowance from the chain, and removing it is a step
 * of its own, started by its own click.
 */
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublicClient, WalletClient } from 'viem';

const ACCOUNT = `0x${'01'.repeat(20)}` as const;
const DIAMOND = `0x${'02'.repeat(20)}` as const;
const TOKEN = `0x${'03'.repeat(20)}` as const;

/** One token on one chain; an approve takes effect when its receipt is read. */
const chain = vi.hoisted(() => {
  const state = { allowance: 0n, pending: null as bigint | null, sent: [] as bigint[], readFails: false, hold: null as Promise<void> | null };
  const publicClient = {
    readContract: async (call: { functionName: string }) => {
      if (call.functionName === 'symbol') return 'USDC';
      if (call.functionName === 'decimals') return 6;
      if (state.readFails) throw new Error('read failed');
      if (state.hold) await state.hold;
      return state.allowance;
    },
    getBlockNumber: async () => 100n,
    getTransactionCount: async () => 7,
    getTransaction: async () => ({ nonce: 7 }),
    waitForTransactionReceipt: async () => {
      if (state.pending !== null) state.allowance = state.pending;
      state.pending = null;
      return { status: 'success' as const, transactionHash: `0x${'ab'.repeat(32)}`, blockNumber: 100n };
    },
  };
  const walletClient = {
    chain: { id: 1 },
    writeContract: async (call: { args: readonly unknown[] }) => {
      state.pending = call.args[1] as bigint;
      state.sent.push(call.args[1] as bigint);
      return `0x${'ab'.repeat(32)}` as const;
    },
  };
  return { state, publicClient, walletClient };
});

vi.mock('wagmi', () => ({
  useAccount: () => ({ address: `0x${'01'.repeat(20)}` }),
  useChains: () => [{ id: 1, name: 'Ethereum' }],
  usePublicClient: () => chain.publicClient,
  useWalletClient: () => ({ data: chain.walletClient }),
}));
vi.mock('../chain/receiptSync', () => ({
  publishReceiptInvalidation: () => {},
  publishReceiptInvalidationGlobal: () => {},
}));

import { ensureAllowance, raiseAllowance, trackApproval } from '../contracts/erc20';
import { copy } from '../content/copy';
import { StandingApprovalNotice } from './StandingApprovalNotice';
import { clearStandingApproval, flowSettled, noteStandingApproval, standingApprovals } from './standingApprovals';
import {
  assertFiguresReadThroughWallet,
  beginFlow,
  FlowReadAgainError,
  readAgain,
  setWalletReadSource,
} from './walletReads';
import type { ApprovalFlow } from '../contracts/approvalFlow';

/** A step on its own, outside `withApprovals`: these tests judge the record
 *  the read-again keeps, not the step's own end. */
const approvalStep = () => beginFlow() as ApprovalFlow;

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });

beforeEach(() => {
  vi.stubEnv('VITE_BUILD_MODE', 'chain-only');
  chain.state.allowance = 0n;
  chain.state.sent.length = 0;
  chain.state.readFails = false;
  chain.state.hold = null;
  for (const a of standingApprovals()) clearStandingApproval(a);
  setWalletReadSource({ provider: { request: async () => '0x1' }, chainId: 1, account: ACCOUNT });
});
afterEach(() => {
  setWalletReadSource(null);
  vi.unstubAllEnvs();
});

describe('an approval left by a stopped cleanup stays visible (#4431, Security #4636 r3)', () => {
  it('a later record is never cleared by an earlier record\'s cached zero (Codex #4636 r5)', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <StandingApprovalNotice />
        </QueryClientProvider>,
      ),
    );
    const target = { kind: 'erc20', chainId: 1, token: TOKEN, owner: ACCOUNT, spender: DIAMOND } as const;
    const notice = () => host.querySelector('[data-testid="chain-only-standing-approval"]');
    // An earlier record reads zero. It stays and says so (Codex #4636 r6);
    // its zero stays in the cache under its own key.
    await act(async () => noteStandingApproval(target));
    await settle();
    expect(standingApprovals()).toHaveLength(1);
    expect(notice()?.textContent).toContain(copy.chainOnlyCopy.standingApprovalZero('USDC'));
    // A later cleanup fails with the approval in force; its read is held.
    chain.state.allowance = 1_000_000n;
    let release: () => void = () => {};
    chain.state.hold = new Promise<void>((r) => (release = r));
    await act(async () => noteStandingApproval(target));
    await settle();
    expect(standingApprovals()).toHaveLength(1);
    // Once its own read arrives, the notice says what it reads.
    await act(async () => release());
    await settle();
    expect(standingApprovals()).toHaveLength(1);
    expect(notice()?.textContent).toContain(copy.chainOnlyCopy.standingApproval('USDC', '1 USDC'));
    await act(async () => root.unmount());
    host.remove();
  });

  it('a zero reading never drops the record; only Dismiss does (Codex #4636 r6)', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <StandingApprovalNotice />
        </QueryClientProvider>,
      ),
    );
    const notice = () => host.querySelector('[data-testid="chain-only-standing-approval"]');
    // The approval's own transaction has not settled: the chain reads zero.
    await act(async () => noteStandingApproval({ kind: 'erc20', chainId: 1, token: TOKEN, owner: ACCOUNT, spender: DIAMOND }));
    await settle();
    expect(standingApprovals()).toHaveLength(1);
    expect(notice()?.textContent).toContain(copy.chainOnlyCopy.standingApprovalZero('USDC'));
    const buttons = [...host.querySelectorAll('button')].map((b) => b.textContent);
    expect(buttons).toEqual([copy.chainOnlyCopy.standingApprovalDismiss]);
    // Reading zero again keeps it.
    await act(async () => client.invalidateQueries());
    await settle();
    expect(standingApprovals()).toHaveLength(1);
    // The user's dismissal drops it.
    const dismiss = [...host.querySelectorAll('button')].find(
      (b) => b.textContent === copy.chainOnlyCopy.standingApprovalDismiss,
    )!;
    await act(async () => dismiss.click());
    await settle();
    expect(standingApprovals()).toHaveLength(0);
    expect(notice()).toBeNull();
    expect(chain.state.sent).toEqual([]);
    await act(async () => root.unmount());
    host.remove();
  });

  it('records it, reads it from the chain, and removes it as a new step', async () => {
    const publicClient = chain.publicClient as unknown as PublicClient;
    const walletClient = chain.walletClient as unknown as WalletClient;
    // The old screen's step approves, then has to put the approval back.
    const flow = approvalStep();
    const approval = trackApproval();
    await raiseAllowance({
      flow,
      publicClient,
      walletClient,
      token: TOKEN,
      owner: ACCOUNT,
      spender: DIAMOND,
      amount: 1_000_000n,
      ...approval.hooks(TOKEN),
    });
    expect(chain.state.allowance).toBe(1_000_000n);
    readAgain();
    // Its cleanup is refused by the fence: nothing sent, the approval stands.
    await expect(approval.unwind({ flow, publicClient, walletClient, owner: ACCOUNT, spender: DIAMOND })).resolves.toBe(
      false,
    );
    expect(chain.state.sent).toEqual([1_000_000n]);
    expect(standingApprovals()).toHaveLength(1);

    // The new screen reads it from the chain and says what it reads.
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <StandingApprovalNotice />
        </QueryClientProvider>,
      ),
    );
    await settle();
    const notice = () => host.querySelector('[data-testid="chain-only-standing-approval"]');
    expect(notice()?.textContent).toContain(copy.chainOnlyCopy.standingApproval('USDC', '1 USDC'));

    // Removing it is its own step, started by its own click.
    const remove = [...host.querySelectorAll('button')].find(
      (b) => b.textContent === copy.chainOnlyCopy.standingApprovalRemove,
    )!;
    await act(async () => remove.click());
    await settle();
    expect(chain.state.sent).toEqual([1_000_000n, 0n]);
    expect(chain.state.allowance).toBe(0n);
    expect(standingApprovals()).toHaveLength(0);
    expect(notice()).toBeNull();
    await act(async () => root.unmount());
    host.remove();
  });

  it('a removal that sends nothing on a zero reading keeps the record (Codex #4636 r11)', async () => {
    noteStandingApproval({ kind: 'erc20', chainId: 1, token: TOKEN, owner: ACCOUNT, spender: DIAMOND });
    chain.state.allowance = 1_000_000n;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <StandingApprovalNotice />
        </QueryClientProvider>,
      ),
    );
    await settle();
    const notice = () => host.querySelector('[data-testid="chain-only-standing-approval"]');
    expect(notice()?.textContent).toContain(copy.chainOnlyCopy.standingApproval('USDC', '1 USDC'));
    // The removal's own read lags and answers zero, so it sends nothing.
    chain.state.allowance = 0n;
    const remove = [...host.querySelectorAll('button')].find(
      (b) => b.textContent === copy.chainOnlyCopy.standingApprovalRemove,
    )!;
    await act(async () => remove.click());
    await settle();
    expect(chain.state.sent).toEqual([]);
    // The record stays and the notice shows the zero reading with Dismiss.
    expect(standingApprovals()).toHaveLength(1);
    expect(notice()?.textContent).toContain(copy.chainOnlyCopy.standingApprovalZero('USDC'));
    await act(async () => root.unmount());
    host.remove();
  });

  // Codex #4636 r4: the cleanup can fail before it reaches the fence (its
  // allowance read fails in an outage or a network switch). The approval
  // is recorded all the same, so the read-again that remounts the old
  // screen does not take the only warning with it.
  it('records it when the cleanup fails on a read, before the fence', async () => {
    const publicClient = chain.publicClient as unknown as PublicClient;
    const walletClient = chain.walletClient as unknown as WalletClient;
    const flow = approvalStep();
    const approval = trackApproval();
    await raiseAllowance({
      flow,
      publicClient,
      walletClient,
      token: TOKEN,
      owner: ACCOUNT,
      spender: DIAMOND,
      amount: 1_000_000n,
      ...approval.hooks(TOKEN),
    });
    chain.state.readFails = true;
    await expect(approval.unwind({ flow, publicClient, walletClient, owner: ACCOUNT, spender: DIAMOND })).resolves.toBe(
      false,
    );
    expect(chain.state.sent).toEqual([1_000_000n]);
    expect(standingApprovals()).toHaveLength(1);
  });

  it('records nothing in the hosted app', async () => {
    vi.unstubAllEnvs();
    const publicClient = chain.publicClient as unknown as PublicClient;
    const walletClient = chain.walletClient as unknown as WalletClient;
    const flow = approvalStep();
    const approval = trackApproval();
    await raiseAllowance({
      flow,
      publicClient,
      walletClient,
      token: TOKEN,
      owner: ACCOUNT,
      spender: DIAMOND,
      amount: 1_000_000n,
      ...approval.hooks(TOKEN),
    });
    chain.state.readFails = true;
    await approval.unwind({ flow, publicClient, walletClient, owner: ACCOUNT, spender: DIAMOND });
    expect(standingApprovals()).toHaveLength(0);
  });

  it('an approval a step left open is recorded when the figures are read again (Codex #4636 r10, r14)', async () => {
    const publicClient = chain.publicClient as unknown as PublicClient;
    const walletClient = chain.walletClient as unknown as WalletClient;
    const flow = approvalStep();
    // No tracking of its own (the VPFI deposit's shape): approve, then write.
    await ensureAllowance({ flow, publicClient, walletClient, token: TOKEN, owner: ACCOUNT, spender: DIAMOND, amount: 5n });
    // A step whose write already succeeded leaves nothing behind.
    const other = approvalStep();
    await ensureAllowance({ flow: other, publicClient, walletClient, token: `0x${'04'.repeat(20)}`, owner: ACCOUNT, spender: DIAMOND, amount: 5n });
    flowSettled(other);
    expect(standingApprovals()).toHaveLength(0);
    // The read-again lands between the approval and the write: whatever the
    // step fails on next, the approval is already recorded.
    readAgain();
    expect(standingApprovals().map((a) => a.token)).toEqual([TOKEN]);
    expect(() => assertFiguresReadThroughWallet(walletClient, flow)).toThrow(FlowReadAgainError);
    expect(standingApprovals().map((a) => a.token)).toEqual([TOKEN]);
  });
});
