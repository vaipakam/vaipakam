/**
 * #4431 — the app's ONE read-transport factory (Security's root rule A on
 * #4636). Every chain read goes through a transport made here, and no other
 * module makes a viem or wagmi client or transport: `wagmi.ts` hands these
 * to its one config, and `chainOnly/transportRule.test.ts` fails on a maker
 * called anywhere else in the code the chain-only copy can reach.
 *
 * In the chain-only copy each transport is wallet first, then the public
 * endpoints counted (`chainOnly/walletReads.ts`), fenced to the read
 * generation; the copy's wagmi config keeps no answer between calls
 * (`cacheTime: 0`). The hosted app keeps its socket and HTTP transports.
 */
import { fallback, http, webSocket } from 'wagmi';
import { mainnet } from 'wagmi/chains';
import type { Transport } from 'viem';
import { RPC_PROXY_MAX_BATCH } from '@vaipakam/lib/rpcProxyPolicy';
import { SUPPORTED_CHAINS } from './chains';
import { ensMainnetRpcEndpoints, type RpcEndpoint } from '../lib/endpoints';
import { probeTransport } from '../lib/readProbe';
import { countedPublic, generationFenced, stopStaleWalletAttempt, walletFirst } from '../chainOnly/walletReads';

// `batch: true` folds same-tick eth_calls into one JSON-RPC batch —
// the per-row token-meta reads on list pages go from hundreds of HTTP
// requests to a handful, with zero call-site changes.
//
// When a chain has a WebSocket RPC configured, wrap it in a `fallback`
// AHEAD of HTTP: viem's block watcher then uses `eth_subscribe`
// (newHeads) for push updates that drive the live query-invalidation
// layer (`LiveChainSync`), and any WS hiccup transparently drops to the
// HTTP transport (which the block watcher polls instead). No WS URL ⇒
// plain HTTP, identical to before.
//
// Each chain's transport is passed through `probeTransport` (#1672), which
// returns it untouched unless a live-review driver installed its report
// before load. Wrapped OUTSIDE the fallback, so a request is reported once,
// with the outcome the app's code saw after viem's retries and fallbacks.
//
// #1724 — a build that reads through the read-only RPC proxy lists two HTTP
// endpoints per chain (`lib/endpoints.ts` `rpcEndpointsFor`): the proxy's
// route, then the chain's keyless public default. They go in a `fallback`
// too, so a proxy that is down, over budget or refusing a call drops the
// read to the public endpoint rather than failing it. The proxy's batches
// are capped at `RPC_PROXY_MAX_BATCH` calls, so its transport batches no
// larger, and it does not retry: a refusal from the proxy (over budget, chain
// not configured) will not change in the next second, and the public
// endpoint behind it is the retry. A direct endpoint keeps viem's defaults.
function httpTransports(endpoints: readonly RpcEndpoint[]): Transport {
  const list = endpoints.map((e) =>
    e.viaProxy
      ? http(e.url, { batch: { batchSize: RPC_PROXY_MAX_BATCH }, retryCount: 0 })
      : http(e.url, { batch: true }),
  );
  return list.length === 1 ? list[0] : fallback(list);
}

/**
 * One network's read transport. In the chain-only copy: the connected
 * wallet first, then the public endpoints, counted, the whole fenced to the
 * read generation, and no socket (the copy build refuses one).
 */
function readTransport(
  chainId: number,
  endpoints: readonly RpcEndpoint[],
  wsUrl: string | undefined,
  chainOnly: boolean,
): Transport {
  const httpTransport = httpTransports(endpoints);
  return probeTransport(
    chainOnly
      ? generationFenced(
          fallback([walletFirst(chainId), countedPublic(chainId, httpTransport)], { shouldThrow: stopStaleWalletAttempt }),
        )
      : wsUrl
        ? fallback([webSocket(wsUrl), httpTransport])
        : httpTransport,
    chainId,
  );
}

// ENS-READ-ONLY mainnet client: app doesn't deploy on Ethereum
// mainnet, but ENS reverse lookups (display sugar) resolve there —
// without a registered client, useEnsName({chainId: 1}) throws
// ChainNotConfiguredError and the feature is silently dead. The
// app's own supported-network gates derive from SUPPORTED_CHAINS
// (deployments) and are untouched: mainnet is not a working network
// here, it just backs ENS reads.
//
// The transport must be EXPLICIT: `http(undefined)` silently rides
// viem's built-in default for chain 1 (eth.merkle.io), a free shared
// endpoint that 429s under the burst a list page's first paint fires
// (one reverse lookup per distinct counterparty address). Resolve via
// the same env-overridable plumbing as every other chain
// (the proxy's chain-1 route, else VITE_ETHEREUM_RPC_URL, else the public
// default), with a second public endpoint behind it so a throttled primary
// degrades to the fallback instead of to a dropped name
// (`ENS_FALLBACK_RPC_URL`, whose choice is recorded in lib/endpoints.ts).
//
// #4431 — in the chain-only copy the name lookup is a read like any other
// (Codex #4636 r7): through the wallet when it is on Ethereum, else the
// public endpoints, counted, so the banner names the endpoint that saw the
// addresses looked up (`ChainOnlyBanner` resolves its host from the same
// `ensMainnetRpcEndpoints`, since Ethereum is not a deployed network).
/** Every network's read transport, keyed by chain id, with Ethereum's for name lookups. */
export function readTransports(chainOnly: boolean): Record<number, Transport> {
  const transports: Record<number, Transport> = {};
  for (const c of SUPPORTED_CHAINS) {
    transports[c.chainId] = readTransport(c.chainId, c.rpcEndpoints, c.wsUrl, chainOnly);
  }
  if (!transports[mainnet.id]) {
    transports[mainnet.id] = readTransport(
      mainnet.id,
      ensMainnetRpcEndpoints(import.meta.env),
      undefined,
      chainOnly,
    );
  }
  return transports;
}
