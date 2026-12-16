/**
 * wagmi v2 + ConnectKit configuration for app.
 *
 * Mirrors the hard-won choices from apps/defi/src/lib/wagmiConfig.ts
 * (see the history notes there before changing connector behaviour):
 *   - transports use the SAME env-configurable RPC URLs as our read
 *     layer, so wallet writes and UI reads observe one node;
 *   - WalletConnect is wired only when a project id is configured,
 *     with `metadata.redirect` carrying ONLY `universal` (an empty
 *     `native` breaks WC-v2 pairing-URI generation);
 *   - wagmi's `metaMask()` SDK connector is deliberately NOT used
 *     (broken extension detection on desktop) — injected target only.
 */
import { createConfig, fallback, http, webSocket } from 'wagmi';
import { watchAccount } from 'wagmi/actions';
import type { Transport } from 'viem';
import { coinbaseWallet, injected, safe, walletConnect } from 'wagmi/connectors';
import {
  mainnet,
  base,
  baseSepolia,
  bsc,
  bscTestnet,
  arbitrum,
  arbitrumSepolia,
  optimism,
  type Chain,
} from 'wagmi/chains';
import { getDefaultConfig } from 'connectkit';
import { SUPPORTED_CHAINS } from './chains';
import { RPC_PROXY_MAX_BATCH } from '@vaipakam/lib/rpcProxyPolicy';
import { ensMainnetRpcEndpoints, type RpcEndpoint } from '../lib/endpoints';
import { connectionGeneration } from '../lib/dataRights';
import { probeTransport } from '../lib/readProbe';
import {
  countedPublic,
  generationFenced,
  setWalletReadSource,
  walletFirst,
  type ReadProvider,
} from '../chainOnly/walletReads';

const WC_PROJECT_ID =
  (import.meta.env.VITE_WALLETCONNECT_PROJECT_ID as string | undefined)?.trim() ||
  '';

const APP_NAME = 'Vaipakam';
const APP_DESCRIPTION =
  'Lend, borrow, and rent NFTs directly with other people. ' +
  'Your assets stay in your own on-chain vault.';
const APP_URL =
  typeof window !== 'undefined' ? window.location.origin : 'https://app.vaipakam.com';
const APP_ICON = `${APP_URL}/logo.svg`;

/** viem chain objects for every chainId app can support. Keep in
 *  sync with CHAIN_META in chains.ts when adding a chain. */
const CHAIN_BY_ID: Record<number, Chain> = {
  [mainnet.id]: mainnet,
  [base.id]: base,
  [baseSepolia.id]: baseSepolia,
  [bsc.id]: bsc,
  [bscTestnet.id]: bscTestnet,
  [arbitrum.id]: arbitrum,
  [arbitrumSepolia.id]: arbitrumSepolia,
  [optimism.id]: optimism,
};

const chains = SUPPORTED_CHAINS.map((c) => CHAIN_BY_ID[c.chainId]).filter(
  (c): c is Chain => Boolean(c),
);

if (chains.length === 0) {
  throw new Error(
    'app wagmi: no supported chain maps to a viem chain object — ' +
      'extend CHAIN_BY_ID when adding a chain.',
  );
}

// A deployed chain missing from CHAIN_BY_ID would be "supported" with
// no RPC client behind it — every read silently disabled, every write
// throwing. Fail loudly at module load instead.
for (const c of SUPPORTED_CHAINS) {
  if (!CHAIN_BY_ID[c.chainId]) {
    throw new Error(
      `app wagmi: deployed chain ${c.chainId} (${c.name}) has no viem ` +
        'chain object — extend CHAIN_BY_ID.',
    );
  }
}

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

// #4431 — the chain-only copy reads through the connected wallet first
// (`chainOnly/walletReads.ts`), then the public endpoints. It has no
// socket: the copy build refuses one.
const transports: Record<number, Transport> = {};
for (const c of SUPPORTED_CHAINS) {
  const httpTransport = httpTransports(c.rpcEndpoints);
  transports[c.chainId] = probeTransport(
    __CHAIN_ONLY__
      ? generationFenced(fallback([walletFirst(c.chainId), countedPublic(c.chainId, httpTransport)]))
      : c.wsUrl
        ? fallback([webSocket(c.wsUrl), httpTransport])
        : httpTransport,
    c.chainId,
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
const chainsWithEns = chains.some((c) => c.id === mainnet.id)
  ? chains
  : [...chains, mainnet];
//
// #4431 — in the chain-only copy the name lookup is a read like any other
// (Codex #4636 r7): through the wallet when it is on Ethereum, else the
// public endpoints, counted, so the banner names the endpoint that saw the
// addresses looked up (`ChainOnlyBanner` resolves its host from the same
// `ensMainnetRpcEndpoints`, since Ethereum is not a deployed network).
if (!transports[mainnet.id]) {
  const ensHttp = httpTransports(ensMainnetRpcEndpoints(import.meta.env));
  transports[mainnet.id] = probeTransport(
    __CHAIN_ONLY__
      ? generationFenced(fallback([walletFirst(mainnet.id), countedPublic(mainnet.id, ensHttp)]))
      : ensHttp,
    mainnet.id,
  );
}

type NonEmptyChains = readonly [Chain, ...Chain[]];

/** The Coinbase Wallet connector, telemetry off (UX-033). `options`
 *  picks which Coinbase wallets it offers. */
function coinbaseConnector(options: 'all' | 'eoaOnly') {
  return coinbaseWallet({
    appName: APP_NAME,
    appLogoUrl: APP_ICON,
    preference: { options, telemetry: false },
  });
}

/** WalletConnect, only when this build has a project id. */
function walletConnectConnectors() {
  if (!WC_PROJECT_ID) return [];
  return [
    walletConnect({
      projectId: WC_PROJECT_ID,
      showQrModal: false,
      // UX-033 — WalletConnect's Core `telemetryEnabled` threads
      // through the EthereumProvider → SignClient → Core chain;
      // false stops the pulse.walletconnect.org event beacons.
      telemetryEnabled: false,
      metadata: {
        name: APP_NAME,
        description: APP_DESCRIPTION,
        url: APP_URL,
        icons: [APP_ICON],
        redirect: { universal: APP_URL },
      },
    }),
  ];
}

function hostedConfig() {
  return createConfig({
    ...getDefaultConfig({
      chains: chainsWithEns as unknown as NonEmptyChains,
      transports,
      walletConnectProjectId: WC_PROJECT_ID,
      appName: APP_NAME,
      appDescription: APP_DESCRIPTION,
      appUrl: APP_URL,
      appIcon: APP_ICON,
      // No third-party smart-wallet CTA in Vaipakam's connect modal
      // (same opt-out as apps/defi).
      enableAaveAccount: false,
      ssr: false,
    }),
    connectors: [
      injected({ target: 'metaMask' }),
      // UX-033 — turn OFF the SDK's own analytics phone-home. The
      // Coinbase Wallet SDK's `preference.telemetry` flag gates its
      // functional-metrics beacons; keeping `options: 'all'` preserves
      // the current (default) wallet-selection behaviour so this is a
      // telemetry-only change, not a smart-wallet-mode change. Naive
      // users didn't opt into third-party analytics, and the beacons
      // also spam the console on locked-down networks.
      coinbaseConnector('all'),
      ...walletConnectConnectors(),
      // Safe-App connector — auto-connects the Safe as signer when
      // app is embedded in a Safe multisig UI; a documented no-op
      // outside a Safe iframe (see apps/defi wagmiConfig).
      safe({
        allowedDomains: [/app\.safe\.global$/, /safe\.global$/],
        debug: false,
        // #1862 Part 2 round 3 P1 — WITHOUT this the Safe connector cannot be
        // disconnected in any way that survives a reload. `@wagmi/connectors`
        // defaults `shimDisconnect` to false for `safe()`, so its `disconnect`
        // only drops wagmi's in-memory connection and `isAuthorized` goes on
        // answering yes for as long as the page is embedded in a Safe — the
        // next mount reconnects. That is fine for a user who never asked to
        // leave, and wrong for one who deleted their data and was told they
        // had been signed out. With the shim, disconnecting writes
        // `safe.disconnected` and `isAuthorized` honours it, which is the same
        // contract `injected()` has had here all along (its default is true).
        shimDisconnect: true,
      }),
    ],
  });
}

/**
 * #4431 — the chain-only copy's wallets: ONLY the browser wallets that
 * announce themselves through EIP-6963 (wagmi's discovery), a fixed rule
 * in code (Security, 2026-12-16). Nothing comes from the address, storage
 * or a remote list. The WalletConnect and Coinbase SDKs are left out: both
 * inject style elements at runtime, which the copy's page policy refuses,
 * and so does ConnectKit's modal (`walletModal.tsx`; the build replaces
 * that package with a stub). A mobile user opens the copy in their
 * wallet's own browser, where the wallet announces itself the same way.
 * `__CHAIN_ONLY__` is a build constant, so the hosted connectors fold out
 * of the copy's bundle.
 */
function chainOnlyConfig() {
  return createConfig({
    chains: chainsWithEns as unknown as NonEmptyChains,
    transports,
    ssr: false,
    // #4431 (Codex #4636 r4): no block-number answer is kept between calls,
    // so none read before a read-again is handed to a reader after it.
    cacheTime: 0,
    multiInjectedProviderDiscovery: true,
    connectors: [],
  });
}

export const wagmiConfig = __CHAIN_ONLY__ ? chainOnlyConfig() : hostedConfig();

// #4431 — in the copy, keep the wallet read source on the connected
// wallet's provider and chain. A newer change supersedes a provider lookup
// still in flight, so a late answer never restores a wallet that left.
if (__CHAIN_ONLY__) {
  let generation = 0;
  watchAccount(wagmiConfig, {
    onChange(account) {
      const mine = ++generation;
      const { connector, chainId, address } = account;
      if (account.status !== 'connected' || !connector || chainId === undefined || !address) {
        setWalletReadSource(null);
        return;
      }
      setWalletReadSource(null);
      void connector.getProvider().then(
        (provider) => {
          if (mine === generation) setWalletReadSource({ provider: provider as ReadProvider, chainId, account: address });
        },
        () => {
          if (mine === generation) setWalletReadSource(null);
        },
      );
    },
  });
}

// #1862 Part 2 round 16 P2 — the data-rights erasure's reconnect fence is fed
// from here, and it has to be, because everything inside React has too short a
// life. The fence's question is "did a connection happen AFTER the erase
// request?", and it must stay answerable for as long as an abandoned wallet
// teardown can still settle — which is unbounded, and certainly longer than
// the page that started it. Erasing in a non-English locale resets the
// language first, `LanguageRemount` remounts the page tree on that event, and
// a subscription owned by the page is unsubscribed mid-erasure. The counter
// then freezes at the request's value, agrees with the stale `disconnected`
// that `@wagmi/core@2.22.1` publishes when a late teardown settles against its
// captured connections map, and lets the cleanup delete a session the user
// created in the replacement tree.
//
// Module scope, next to the config it observes: one subscription for the life
// of the tab, above the router and every remount, and no component to forget
// to mount. See `connectionGeneration` in `lib/dataRights.ts` for what it
// counts and why an event count rather than a status read.
wagmiConfig.subscribe(
  (state) => state.connections,
  (connections, previous) =>
    connectionGeneration.observe(connections, previous),
);
