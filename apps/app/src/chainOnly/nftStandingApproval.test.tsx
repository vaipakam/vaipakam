// @vitest-environment jsdom
/**
 * #4730 — an NFT approval a stopped step left behind is recorded against
 * that step, read from the chain by the notice, and removed as a step of
 * its own: `setApprovalForAll(spender, false)` for an operator approval,
 * `approve(0x0, id)` for a single-token one.
 */
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublicClient, WalletClient } from 'viem';

const ACCOUNT = `0x${'01'.repeat(20)}` as const;
const DIAMOND = `0x${'02'.repeat(20)}` as const;
const NFT = `0x${'05'.repeat(20)}` as const;
const ZERO = `0x${'00'.repeat(20)}` as const;

/** One NFT contract; a send takes effect when its receipt is read. */
const chain = vi.hoisted(() => {
  const state = {
    operator: false,
    approved: `0x${'00'.repeat(20)}` as string,
    pending: null as null | (() => void),
    sent: [] as string[],
  };
  const publicClient = {
    readContract: async (call: { functionName: string }) => {
      if (call.functionName === 'isApprovedForAll') return state.operator;
      if (call.functionName === 'getApproved') return state.approved;
      throw new Error(`unexpected read ${call.functionName}`);
    },
    getBlockNumber: async () => 100n,
    getTransactionCount: async () => 7,
    getTransaction: async () => ({ nonce: 7 }),
    waitForTransactionReceipt: async () => {
      state.pending?.();
      state.pending = null;
      return { status: 'success' as const, transactionHash: `0x${'ab'.repeat(32)}`, blockNumber: 100n };
    },
  };
  const walletClient = {
    chain: { id: 1 },
    writeContract: async (call: { functionName: string; args: readonly unknown[] }) => {
      state.sent.push(call.functionName);
      if (call.functionName === 'setApprovalForAll') {
        const on = call.args[1] as boolean;
        state.pending = () => (state.operator = on);
      } else if (call.functionName === 'approve') {
        const to = call.args[0] as string;
        state.pending = () => (state.approved = to);
      }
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

import { ensureNftApproval, ensureNftTokenApproval } from '../contracts/nft';
import { copy } from '../content/copy';
import { shortAddress } from '../lib/format';
import { StandingApprovalNotice } from './StandingApprovalNotice';
import { clearStandingApproval, flowSettled, standingApprovals } from './standingApprovals';
import { beginFlow, readAgain, setWalletReadSource } from './walletReads';
import type { ApprovalFlow } from '../contracts/approvalFlow';

/** A step on its own, outside `withApprovals`: these tests judge the record
 *  the read-again keeps, not the step's own end. */
const approvalStep = () => beginFlow() as ApprovalFlow;

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });

const publicClient = chain.publicClient as unknown as PublicClient;
const walletClient = chain.walletClient as unknown as WalletClient;

beforeEach(() => {
  vi.stubEnv('VITE_BUILD_MODE', 'chain-only');
  chain.state.operator = false;
  chain.state.approved = ZERO;
  chain.state.sent.length = 0;
  for (const a of standingApprovals()) clearStandingApproval(a);
  setWalletReadSource({ provider: { request: async () => '0x1' }, chainId: 1, account: ACCOUNT });
});
afterEach(() => {
  setWalletReadSource(null);
  vi.unstubAllEnvs();
});

async function mountNotice() {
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
  return {
    host,
    client,
    notice: () => host.querySelector('[data-testid="chain-only-standing-approval"]'),
    click: async (label: string) => {
      const b = [...host.querySelectorAll('button')].find((x) => x.textContent === label)!;
      await act(async () => b.click());
      await settle();
    },
    unmount: async () => {
      await act(async () => root.unmount());
      host.remove();
    },
  };
}

describe('NFT approvals a stopped step left behind (#4730)', () => {
  const c = copy.chainOnlyCopy;

  it('a single-token approval is recorded, shown and removed with approve(0x0, id)', async () => {
    const flow = approvalStep();
    await ensureNftTokenApproval({
      flow,
      publicClient,
      walletClient,
      contract: NFT,
      owner: ACCOUNT,
      spender: DIAMOND,
      tokenId: 42n,
    });
    expect(chain.state.approved.toLowerCase()).toBe(DIAMOND);
    readAgain();
    expect(standingApprovals()).toHaveLength(1);
    expect(standingApprovals()[0]).toMatchObject({ kind: 'nftToken', tokenId: 42n });

    const ui = await mountNotice();
    const what = c.standingNftOne('42', shortAddress(NFT));
    expect(ui.notice()?.textContent).toContain(c.standingNftApproval(what));
    await ui.click(c.standingApprovalRemove);
    expect(chain.state.sent).toEqual(['approve', 'approve']);
    expect(chain.state.approved).toBe(ZERO);
    expect(standingApprovals()).toHaveLength(0);
    expect(ui.notice()).toBeNull();
    await ui.unmount();
  });

  it('an operator approval is recorded, shown and removed with setApprovalForAll(false)', async () => {
    const flow = approvalStep();
    await ensureNftApproval({ flow, publicClient, walletClient, contract: NFT, owner: ACCOUNT, operator: DIAMOND });
    expect(chain.state.operator).toBe(true);
    readAgain();
    expect(standingApprovals()[0]).toMatchObject({ kind: 'nftOperator' });

    const ui = await mountNotice();
    const what = c.standingNftAllOf(shortAddress(NFT));
    expect(ui.notice()?.textContent).toContain(c.standingNftApproval(what));
    await ui.click(c.standingApprovalRemove);
    expect(chain.state.sent).toEqual(['setApprovalForAll', 'setApprovalForAll']);
    expect(chain.state.operator).toBe(false);
    expect(standingApprovals()).toHaveLength(0);
    await ui.unmount();
  });

  it('an approval no longer in force says so and offers only Dismiss', async () => {
    const flow = approvalStep();
    await ensureNftTokenApproval({
      flow,
      publicClient,
      walletClient,
      contract: NFT,
      owner: ACCOUNT,
      spender: DIAMOND,
      tokenId: 7n,
    });
    readAgain();
    chain.state.approved = ZERO;
    const ui = await mountNotice();
    const what = c.standingNftOne('7', shortAddress(NFT));
    expect(ui.notice()?.textContent).toContain(c.standingNftApprovalOff(what));
    expect([...ui.host.querySelectorAll('button')].map((b) => b.textContent)).toEqual([c.standingApprovalDismiss]);
    await ui.click(c.standingApprovalDismiss);
    expect(standingApprovals()).toHaveLength(0);
    expect(chain.state.sent).toEqual(['approve']);
    await ui.unmount();
  });

  it('a receipt elsewhere re-reads the row, so a pending approval that settles is not shown stale (#4772)', async () => {
    const flow = approvalStep();
    await ensureNftTokenApproval({
      flow,
      publicClient,
      walletClient,
      contract: NFT,
      owner: ACCOUNT,
      spender: DIAMOND,
      tokenId: 11n,
    });
    readAgain();
    const ui = await mountNotice();
    const what = c.standingNftOne('11', shortAddress(NFT));
    expect(ui.notice()?.textContent).toContain(c.standingNftApproval(what));
    // The approval is cleared outside this row (another tab, the wallet,
    // or a step that settled): the next receipt must re-read it.
    // This file stubs the receipt module for the flows; the real one is
    // what a settled transaction anywhere in the app calls.
    const real = await vi.importActual<typeof import('../chain/receiptSync')>('../chain/receiptSync');
    chain.state.approved = ZERO;
    await act(async () => real.publishReceiptInvalidation(ui.client));
    await settle();
    expect(ui.notice()?.textContent).toContain(c.standingNftApprovalOff(what));
    await ui.unmount();
  });

  it('a step whose write settled leaves nothing behind', async () => {
    const flow = approvalStep();
    await ensureNftTokenApproval({
      flow,
      publicClient,
      walletClient,
      contract: NFT,
      owner: ACCOUNT,
      spender: DIAMOND,
      tokenId: 9n,
    });
    flowSettled(flow);
    readAgain();
    expect(standingApprovals()).toHaveLength(0);
  });

  it('skips the send when the token is already approved to the spender', async () => {
    chain.state.approved = DIAMOND;
    await ensureNftTokenApproval({
      flow: approvalStep(),
      publicClient,
      walletClient,
      contract: NFT,
      owner: ACCOUNT,
      spender: DIAMOND,
      tokenId: 3n,
    });
    expect(chain.state.sent).toEqual([]);
  });
});
