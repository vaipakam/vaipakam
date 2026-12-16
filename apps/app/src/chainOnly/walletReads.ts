/**
 * #4431 — the chain-only copy reads through the user's own wallet first.
 *
 * Ruling A: reads go to the wallet's provider, then to the keyless public
 * defaults. Any figure the copy puts into a transaction should come from
 * the wallet's provider, and the screen says when a public endpoint
 * answered instead (`ChainOnlyBanner`).
 *
 * Each chain's transport in the copy is `fallback([walletFirst(id), public])`.
 * `walletFirst` answers through the connected wallet only while that wallet
 * is on the same chain and the method is a read; otherwise it throws a plain
 * error, which viem's fallback treats as "try the next transport". A real
 * answer from the wallet, including a revert, is final: viem does not fall
 * back on an execution error.
 */
import { custom, type Transport } from 'viem';

/** The part of an EIP-1193 provider the copy reads through. */
export interface ReadProvider {
  request(args: { method: string; params?: unknown }): Promise<unknown>;
}

interface WalletReadSource {
  provider: ReadProvider;
  chainId: number;
}

let current: WalletReadSource | null = null;
const listeners = new Set<() => void>();

/** Sets (or clears) the wallet the copy reads through. */
export function setWalletReadSource(source: WalletReadSource | null): void {
  current = source;
  for (const l of listeners) l();
}

/** The chain the connected wallet answers reads for, or null. */
export function walletReadChainId(): number | null {
  return current?.chainId ?? null;
}

/** For `useSyncExternalStore`: re-render when the read source changes. */
export function subscribeWalletReadSource(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** JSON-RPC methods the copy sends to the wallet: reads, never signing. */
export const WALLET_READ_METHODS: ReadonlySet<string> = new Set([
  'eth_blockNumber',
  'eth_call',
  'eth_chainId',
  'eth_estimateGas',
  'eth_feeHistory',
  'eth_gasPrice',
  'eth_getBalance',
  'eth_getBlockByHash',
  'eth_getBlockByNumber',
  'eth_getCode',
  'eth_getLogs',
  'eth_getStorageAt',
  'eth_getTransactionByHash',
  'eth_getTransactionCount',
  'eth_getTransactionReceipt',
  'eth_maxPriorityFeePerGas',
]);

/** The error that sends a read on to the public endpoint. */
export class NoWalletReadSource extends Error {
  constructor(chainId: number, method: string) {
    super(`[chain-only] no wallet on chain ${chainId} for ${method}; reading from a public endpoint`);
    this.name = 'NoWalletReadSource';
  }
}

/** A transport that reads through the connected wallet on `chainId` only. */
export function walletFirst(chainId: number): Transport {
  return custom(
    {
      request: async ({ method, params }: { method: string; params?: unknown }) => {
        const source = current;
        if (!source || source.chainId !== chainId || !WALLET_READ_METHODS.has(method)) {
          throw new NoWalletReadSource(chainId, method);
        }
        return source.provider.request({ method, params });
      },
    },
    { key: 'wallet', name: 'Your wallet', retryCount: 0 },
  );
}
