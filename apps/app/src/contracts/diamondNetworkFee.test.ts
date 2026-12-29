// @vitest-environment jsdom
/**
 * #4321 — the write path's network fee pause, driven through the real
 * `useDiamondWrite`. On a network whose chain setting is on, a loan step
 * waits for the card's answer before the wallet is asked; Cancel sends
 * nothing. With the setting off there is no card and no extra step.
 */
import { createElement, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flush, renderHook } from '../test/renderHook';

const HASH = `0x${'ab'.repeat(32)}` as const;
const ACCOUNT = `0x${'01'.repeat(20)}` as const;
const DIAMOND = `0x${'02'.repeat(20)}` as const;
const ASSET = `0x${'03'.repeat(20)}` as const;

const writeContract = vi.fn(async () => HASH);
const estimateContractGas = vi.fn(async () => 100_000n);
let chainSetting = true;

vi.mock('wagmi', () => ({
  useWalletClient: () => ({ data: { writeContract, chain: { id: 1 } } }),
  usePublicClient: () => ({ estimateContractGas }),
}));
vi.mock('../chain/useActiveChain', () => ({
  useActiveChain: () => ({
    walletChain: {
      chainId: 1,
      diamondAddress: DIAMOND,
      nativeGasSymbol: 'ETH',
      networkFeeConfirm: chainSetting,
      l1DataFee: false,
    },
    onSupportedChain: true,
    address: ACCOUNT,
  }),
}));
vi.mock('./ownReceipt', async (real) => ({
  ...(await real<object>()),
  assertSettled: vi.fn(async () => ({ transactionHash: HASH })),
}));
vi.mock('../chain/receiptSync', () => ({ publishReceiptInvalidation: vi.fn() }));

import { useDiamondWrite } from './diamond';
import { getNetworkFeeConfirm, NetworkFeeCancelledError } from '../data/networkFeeConfirm';
import { beginFlow } from '../chainOnly/walletReads';

const loanStep = { loan: { asset: ASSET, amount: 10n ** 18n } };

async function mount() {
  const client = new QueryClient();
  return renderHook(() => useDiamondWrite(), {
    initialProps: undefined,
    wrapper: (children: ReactNode) => createElement(QueryClientProvider, { client }, children),
  });
}

beforeEach(() => {
  writeContract.mockClear();
  chainSetting = true;
});
afterEach(() => {
  getNetworkFeeConfirm()?.answer(false);
});

describe('network fee pause in the write path', () => {
  it('on chain 1 waits for the card, then sends on Continue', async () => {
    const flow = beginFlow();
    const hook = await mount();
    const sent = hook.result.current.write(flow, 'repayLoan', [7n], { loanStep });
    await flush();
    const pending = getNetworkFeeConfirm();
    expect(pending?.step).toMatchObject({ functionName: 'repayLoan', args: [7n], loan: loanStep.loan });
    expect(writeContract).not.toHaveBeenCalled();
    pending!.answer(true);
    await expect(sent).resolves.toMatchObject({ hash: HASH });
    expect(writeContract).toHaveBeenCalledTimes(1);
    await hook.unmount();
  });

  it('on chain 1 sends nothing when the user cancels on the card', async () => {
    const flow = beginFlow();
    const hook = await mount();
    const sent = hook.result.current.write(flow, 'repayLoan', [7n], { loanStep });
    await flush();
    getNetworkFeeConfirm()!.answer(false);
    await expect(sent).rejects.toBeInstanceOf(NetworkFeeCancelledError);
    expect(writeContract).not.toHaveBeenCalled();
    await hook.unmount();
  });

  it('with the setting off shows no card and adds no step', async () => {
    const flow = beginFlow();
    chainSetting = false;
    const hook = await mount();
    const sent = hook.result.current.write(flow, 'repayLoan', [7n], { loanStep });
    await expect(sent).resolves.toMatchObject({ hash: HASH });
    expect(getNetworkFeeConfirm()).toBeNull();
    expect(writeContract).toHaveBeenCalledTimes(1);
    await hook.unmount();
  });

  it('never pauses a step that does not open or change a loan', async () => {
    const flow = beginFlow();
    const hook = await mount();
    await expect(hook.result.current.write(flow, 'repayLoan', [7n])).resolves.toMatchObject({ hash: HASH });
    expect(getNetworkFeeConfirm()).toBeNull();
    await hook.unmount();
  });
});
