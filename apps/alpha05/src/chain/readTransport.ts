/**
 * The read transport for a chain's configured endpoints (the read-only
 * proxy, then the public endpoint). viem only: the read-only link page
 * (#4207, `view.html`) reads through it and must load no wallet code, so it
 * lives apart from the wagmi configuration, which re-exports it.
 */
import { fallback, http, type Transport } from 'viem';
import { RPC_PROXY_MAX_BATCH } from '@vaipakam/lib/rpcProxyPolicy';
import type { RpcEndpoint } from './endpoints';

/** The proxy's route is batched within the proxy's cap and not retried (a
 *  refusal will not change in a second; the public endpoint behind it is the
 *  retry). A public endpoint keeps viem's defaults. */
export function httpTransports(endpoints: readonly RpcEndpoint[]): Transport {
  const list = endpoints.map((e) =>
    e.viaProxy ? http(e.url, { batch: { batchSize: RPC_PROXY_MAX_BATCH }, retryCount: 0 }) : http(e.url, { batch: true }),
  );
  return list.length === 1 ? list[0]! : fallback(list);
}
