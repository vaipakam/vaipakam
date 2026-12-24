// @vitest-environment jsdom
/**
 * #4431 (Security, #4636 r3) — the generation fence. A step captures the
 * read-again generation when it starts (`beginFlow`, on the click) and
 * hands it to every send. A read-again between two sends of one step
 * refuses the later send before the wallet is asked, so no figure read
 * from the dropped source reaches a transaction. A transaction already
 * submitted keeps its receipt wait, and what it did reaches the new screen
 * only through a fresh chain read.
 *
 * Driven through the real `ensureAllowance` and the real `useDiamondWrite`,
 * in the chain-only build, with the wallet as the read source.
 */
import { createElement, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublicClient, WalletClient } from 'viem';
import { flush, renderHook } from '../test/renderHook';

const HASH = `0x${'ab'.repeat(32)}` as const;
const ACCOUNT = `0x${'01'.repeat(20)}` as const;
const DIAMOND = `0x${'02'.repeat(20)}` as const;
const TOKEN = `0x${'03'.repeat(20)}` as const;

/** One wallet for both steps, so the sends of the whole step are counted together. */
const wallet = vi.hoisted(() => {
  const sent: Array<{ functionName: string; args: readonly unknown[] }> = [];
  const client = {
    chain: { id: 1 },
    writeContract: async (call: { functionName: string; args: readonly unknown[] }) => {
      sent.push({ functionName: call.functionName, args: call.args });
      return `0x${'ab'.repeat(32)}` as const;
    },
  };
  return { sent, client };
});

vi.mock('wagmi', () => ({
  useWalletClient: () => ({ data: wallet.client }),
  usePublicClient: () => ({ estimateContractGas: async () => 100_000n }),
}));
vi.mock('../chain/useActiveChain', () => ({
  useActiveChain: () => ({
    walletChain: { chainId: 1, diamondAddress: DIAMOND, nativeGasSymbol: 'ETH', networkFeeConfirm: false, l1DataFee: false },
    onSupportedChain: true,
    address: ACCOUNT,
  }),
}));
vi.mock('../contracts/ownReceipt', async (orig) => ({
  ...(await orig<typeof import('../contracts/ownReceipt')>()),
  assertSettled: async () => ({ transactionHash: HASH }),
}));
vi.mock('../chain/receiptSync', () => ({
  publishReceiptInvalidation: () => {},
  publishReceiptInvalidationGlobal: () => {},
}));

import { useDiamondWrite } from '../contracts/diamond';
import { ensureAllowance } from '../contracts/erc20';
import { copy } from '../content/copy';
import { beginFlow, FlowReadAgainError, readAgain, setWalletReadSource } from './walletReads';
import type { ApprovalFlow } from '../contracts/approvalFlow';

/** A step on its own, outside `withApprovals`: these tests judge the record
 *  the read-again keeps, not the step's own end. */
const approvalStep = () => beginFlow() as ApprovalFlow;

/** A chain with one allowance figure; an approve takes effect when its receipt is awaited. */
function chain(opts: { holdReceipt?: boolean } = {}) {
  let allowance = 0n;
  let pending: bigint | null = null;
  let release: () => void = () => {};
  const receiptHeld = new Promise<void>((r) => (release = r));
  const publicClient = {
    readContract: async () => allowance,
    getBlockNumber: async () => 100n,
    getTransactionCount: async () => 7,
    waitForTransactionReceipt: async () => {
      if (opts.holdReceipt) await receiptHeld;
      if (pending !== null) allowance = pending;
      pending = null;
      return { status: 'success' as const, transactionHash: HASH, blockNumber: 100n };
    },
  } as unknown as PublicClient;
  const walletClient = {
    ...wallet.client,
    writeContract: async (call: { functionName: string; args: readonly unknown[] }) => {
      pending = call.args[1] as bigint;
      return wallet.client.writeContract(call);
    },
  } as unknown as WalletClient;
  return {
    publicClient,
    walletClient,
    release,
    get allowance() {
      return allowance;
    },
  };
}

async function mountWrite() {
  const client = new QueryClient();
  return renderHook(() => useDiamondWrite(), {
    initialProps: undefined,
    wrapper: (children: ReactNode) => createElement(QueryClientProvider, { client }, children),
  });
}

beforeEach(() => {
  vi.stubEnv('VITE_BUILD_MODE', 'chain-only');
  wallet.sent.length = 0;
  setWalletReadSource({ provider: { request: async () => '0x1' }, chainId: 1, account: '0x01' });
});
afterEach(() => {
  setWalletReadSource(null);
  vi.unstubAllEnvs();
});

describe('the generation fence (#4431, Security #4636 r3)', () => {
  it('refuses the write of an approve-then-write step read again in between, and sends nothing for it', async () => {
    const c = chain();
    const hook = await mountWrite();
    // The click: the step starts in this generation.
    const flow = approvalStep();
    await ensureAllowance({
      flow,
      publicClient: c.publicClient,
      walletClient: c.walletClient,
      token: TOKEN,
      owner: ACCOUNT,
      spender: DIAMOND,
      amount: 1_000n,
    });
    expect(wallet.sent.map((s) => s.functionName)).toEqual(['approve']);
    // The read source changes before the step's second send.
    readAgain();
    await expect(hook.result.current.write(flow, 'repayLoan', [7n])).rejects.toThrow(
      new FlowReadAgainError(copy.chainOnlyCopy.figuresReadAgain),
    );
    expect(wallet.sent.map((s) => s.functionName)).toEqual(['approve']);
    await hook.unmount();
  });

  it('sends both when nothing was read again', async () => {
    const c = chain();
    const hook = await mountWrite();
    const flow = approvalStep();
    await ensureAllowance({
      flow,
      publicClient: c.publicClient,
      walletClient: c.walletClient,
      token: TOKEN,
      owner: ACCOUNT,
      spender: DIAMOND,
      amount: 1_000n,
    });
    await expect(hook.result.current.write(flow, 'repayLoan', [7n])).resolves.toMatchObject({ hash: HASH });
    expect(wallet.sent.map((s) => s.functionName)).toEqual(['approve', 'repayLoan']);
    await hook.unmount();
  });

  it('lets an approve submitted before the read-again finish its wait; the new screen sees it from the chain', async () => {
    const c = chain({ holdReceipt: true });
    const flow = approvalStep();
    const approving = ensureAllowance({
      flow,
      publicClient: c.publicClient,
      walletClient: c.walletClient,
      token: TOKEN,
      owner: ACCOUNT,
      spender: DIAMOND,
      amount: 1_000n,
    });
    await flush();
    expect(wallet.sent.map((s) => s.functionName)).toEqual(['approve']);
    // Submitted; the read-again lands while the receipt is awaited.
    readAgain();
    c.release();
    await expect(approving).resolves.toBe(HASH);
    // The new screen's own read, through the chain, shows the approval.
    const read = await c.publicClient.readContract({
      address: TOKEN,
      abi: [],
      functionName: 'allowance',
      args: [ACCOUNT, DIAMOND],
    } as never);
    expect(read).toBe(1_000n);
    // And a step started on the new screen sends.
    const hook = await mountWrite();
    await expect(hook.result.current.write(beginFlow(), 'repayLoan', [7n])).resolves.toMatchObject({ hash: HASH });
    await hook.unmount();
  });

  it('refuses a stale step in the guard itself, and passes the same step in the hosted app', async () => {
    const { assertFiguresReadThroughWallet } = await import('./walletReads');
    const flow = approvalStep();
    readAgain();
    expect(() => assertFiguresReadThroughWallet({ chain: { id: 1 } }, flow)).toThrow(copy.chainOnlyCopy.figuresReadAgain);
    expect(() => assertFiguresReadThroughWallet({ chain: { id: 1 } }, beginFlow())).not.toThrow();
    expect(() => assertFiguresReadThroughWallet({ chain: { id: 1 } }, flow, {})).not.toThrow();
  });
});
