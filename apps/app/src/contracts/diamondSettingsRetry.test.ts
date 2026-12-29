// @vitest-environment jsdom
/**
 * Added collateral must not fail for a settings version that changed on its
 * way: the write path sends it once more by itself, and only when the first
 * send is known not to have run.
 */
import { createElement, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UserRejectedRequestError, decodeFunctionData, type Hex } from 'viem';
import { renderHook } from '../test/renderHook';

const HASH = `0x${'ab'.repeat(32)}` as const;
const ACCOUNT = `0x${'01'.repeat(20)}` as const;
const DIAMOND = `0x${'02'.repeat(20)}` as const;

const chain = vi.hoisted(() => ({ version: 2n as bigint | null }));
type Call = { functionName: string; args: readonly unknown[] };
const writeContract = vi.fn(async (_call: Call): Promise<Hex> => HASH);

vi.mock('wagmi', () => ({
  useWalletClient: () => ({ data: { writeContract, chain: { id: 1 } } }),
  usePublicClient: () => ({
    estimateContractGas: async () => 100_000n,
    readContract: async () => {
      if (chain.version === null) throw new Error('no answer');
      return chain.version;
    },
    simulateContract: async () => ({ result: [] }),
  }),
}));
vi.mock('../chain/useActiveChain', () => ({
  useActiveChain: () => ({
    walletChain: { chainId: 1, diamondAddress: DIAMOND, networkFeeConfirm: false, l1DataFee: false },
    onSupportedChain: true,
    address: ACCOUNT,
  }),
}));
const settle = vi.hoisted(() => vi.fn());
vi.mock('./ownReceipt', async (real) => ({ ...(await real<object>()), assertSettled: settle }));
vi.mock('../chain/receiptSync', () => ({ publishReceiptInvalidation: vi.fn() }));

import { DIAMOND_ABI_VIEM, useDiamondWrite } from './diamond';
import { TxNotSettledError } from './ownReceipt';
import { beginFlow } from '../chainOnly/walletReads';

const run = async (functionName: string, args: readonly unknown[]) => {
  const client = new QueryClient();
  const hook = await renderHook(() => useDiamondWrite(), {
    initialProps: undefined,
    wrapper: (children: ReactNode) => createElement(QueryClientProvider, { client }, children),
  });
  return hook.result.current.write(beginFlow(), functionName, args);
};
/** The version each send stated. */
const stated = () =>
  writeContract.mock.calls.map(([call]) => {
    const first = (call.args[0] as { callData: Hex }[])[0]!;
    return (decodeFunctionData({ abi: DIAMOND_ABI_VIEM as never, data: first.callData }) as unknown as Call).args[1];
  });
const loosened = (err: unknown) => async () => {
  chain.version = 3n;
  throw err;
};
const reverted = new TxNotSettledError('reverted', HASH, 'x');

beforeEach(() => {
  chain.version = 2n;
  writeContract.mockReset().mockResolvedValue(HASH);
  settle.mockReset().mockResolvedValue({ transactionHash: HASH });
});

describe('adding collateral when the settings version changes on the way', () => {
  it('is sent once more with the new version, after a revert or a refusal before the send', async () => {
    settle.mockImplementationOnce(loosened(reverted));
    await expect(run('addCollateral', [7n, 5n])).resolves.toMatchObject({ hash: HASH });
    expect(stated()).toEqual([2n, 3n]);

    chain.version = 2n;
    writeContract.mockClear().mockImplementationOnce(loosened(new Error('execution reverted')));
    await expect(run('addCollateral', [7n, 5n])).resolves.toMatchObject({ hash: HASH });
    expect(stated()).toEqual([2n, 3n]);
  });

  it('is never sent a third time', async () => {
    settle.mockImplementationOnce(loosened(reverted)).mockImplementationOnce(async () => {
      chain.version = 4n;
      throw reverted;
    });
    await expect(run('addCollateral', [7n, 5n])).rejects.toBe(reverted);
    expect(writeContract).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['another reason', async () => Promise.reject(reverted)],
    ['an unknown outcome', loosened(new Error('timed out'))],
    ['a cancel in the wallet', loosened(new TxNotSettledError('cancelled', HASH, 'x'))],
  ])('is not sent again after %s', async (_name, outcome) => {
    settle.mockImplementationOnce(outcome);
    await expect(run('addCollateral', [7n, 5n])).rejects.toThrow();
    expect(writeContract).toHaveBeenCalledTimes(1);
  });

  it('is not sent again when the version cannot be read after the first send', async () => {
    settle.mockImplementationOnce(async () => {
      chain.version = null;
      throw reverted;
    });
    await expect(run('addCollateral', [7n, 5n])).rejects.toBe(reverted);
    expect(stated()).toEqual([2n]);
  });

  it('does not ask again after the user refused it', async () => {
    writeContract.mockImplementationOnce(loosened(new UserRejectedRequestError(new Error('no'))));
    await expect(run('addCollateral', [7n, 5n])).rejects.toThrow();
    expect(writeContract).toHaveBeenCalledTimes(1);
  });
});
