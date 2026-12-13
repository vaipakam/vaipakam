/**
 * app chain registry — lean by design.
 *
 * A chain is "supported" when (and only when) the consolidated
 * deployments bundle (`@vaipakam/contracts/deployments`) carries a
 * Diamond for it. The static table below is display metadata only;
 * addresses always come from the bundle, so a redeploy flows through
 * with the next build and this file never holds an address.
 *
 * This intentionally carries far less than apps/defi's ChainConfig —
 * app adds fields when a page needs them, not before.
 */
import { getDeployment } from '@vaipakam/contracts/deployments';
import { positionNftSurface, type PositionNftSurface } from '@vaipakam/lib/positionNft';
import { isMainnetChain, rpcEndpointsFor, wsUrlFor, type RpcEndpoint } from '../lib/endpoints';

/** Display metadata. Where a chain is READ from (its RPC and optional
 *  WebSocket URL) is resolved by `lib/endpoints.ts`, which the build also
 *  reads to write the page's `connect-src` (#43), so the two cannot
 *  disagree. */
interface ChainMeta {
  chainId: number;
  name: string;
  blockExplorer: string;
  nativeGasSymbol: string;
  /** #4321 — before the wallet prompt of a step that opens or changes a
   *  loan, pause on a card stating the step's estimated network fee (in
   *  the network's coin, in the unit of account and as a share of the
   *  loan amount). A per-network setting, listed on the Help page: on
   *  where the fee is large enough to weigh against the loan (Ethereum),
   *  off where it is not, since the card is an extra tap. */
  networkFeeConfirm: boolean;
  /** #4321 — the network also charges a data fee for posting the
   *  transaction to Ethereum, which the gas estimate times the gas price
   *  leaves out (the OP-stack networks). The card says so where it shows. */
  l1DataFee: boolean;
}

/** Chains app knows how to describe. Order = display order
 *  (mainnets first, then testnets). A chain only becomes selectable
 *  when its Diamond is present in the deployments bundle. */
const CHAIN_META: readonly ChainMeta[] = [
  {
    chainId: 1,
    name: 'Ethereum',
    blockExplorer: 'https://etherscan.io',
    nativeGasSymbol: 'ETH',
    networkFeeConfirm: true,
    l1DataFee: false,
  },
  {
    chainId: 8453,
    name: 'Base',
    blockExplorer: 'https://basescan.org',
    nativeGasSymbol: 'ETH',
    networkFeeConfirm: false,
    l1DataFee: true,
  },
  {
    chainId: 42161,
    name: 'Arbitrum',
    blockExplorer: 'https://arbiscan.io',
    nativeGasSymbol: 'ETH',
    networkFeeConfirm: false,
    l1DataFee: false,
  },
  {
    chainId: 10,
    name: 'Optimism',
    blockExplorer: 'https://optimistic.etherscan.io',
    nativeGasSymbol: 'ETH',
    networkFeeConfirm: false,
    l1DataFee: true,
  },
  {
    chainId: 56,
    name: 'BNB Chain',
    blockExplorer: 'https://bscscan.com',
    nativeGasSymbol: 'BNB',
    networkFeeConfirm: false,
    l1DataFee: false,
  },
  {
    chainId: 84532,
    name: 'Base Sepolia',
    blockExplorer: 'https://sepolia.basescan.org',
    nativeGasSymbol: 'ETH',
    networkFeeConfirm: false,
    l1DataFee: true,
  },
  {
    chainId: 421614,
    name: 'Arbitrum Sepolia',
    blockExplorer: 'https://sepolia.arbiscan.io',
    nativeGasSymbol: 'ETH',
    networkFeeConfirm: false,
    l1DataFee: false,
  },
  {
    chainId: 97,
    name: 'BNB Testnet',
    blockExplorer: 'https://testnet.bscscan.com',
    nativeGasSymbol: 'BNB',
    networkFeeConfirm: false,
    l1DataFee: false,
  },
];

export interface SupportedChain {
  chainId: number;
  name: string;
  /** HTTP RPC endpoints in the order the transport tries them
   *  (`rpcEndpointsFor`: the read-only proxy then the public default, or
   *  the direct URL). */
  rpcEndpoints: readonly RpcEndpoint[];
  /** WebSocket RPC URL when configured (opt-in); undefined otherwise. */
  wsUrl?: string;
  blockExplorer: string;
  testnet: boolean;
  nativeGasSymbol: string;
  /** See `ChainMeta.networkFeeConfirm` (#4321). */
  networkFeeConfirm: boolean;
  /** See `ChainMeta.l1DataFee` (#4321). */
  l1DataFee: boolean;
  diamondAddress: `0x${string}`;
  /** #3205 — this chain's PositionNFT and Diamond. Read through
   *  `contracts/positionNft`. Building it refuses a deployment record
   *  without `positionNFT` (#3321). */
  positionNft: PositionNftSurface;
  deployBlock: number;
}

/** Every chain with a live Diamond, in display order. */
export const SUPPORTED_CHAINS: readonly SupportedChain[] = CHAIN_META.flatMap(
  (meta) => {
    const deployment = getDeployment(meta.chainId);
    if (!deployment?.diamond) return [];
    return [
      {
        chainId: meta.chainId,
        name: meta.name,
        // A WebSocket URL, when configured, is preferred by the wagmi
        // transport (`eth_subscribe` newHeads drive live invalidation);
        // absent, the app polls over HTTP. Opt-in per deploy, no default.
        rpcEndpoints: rpcEndpointsFor(meta.chainId, import.meta.env),
        wsUrl: wsUrlFor(meta.chainId, import.meta.env),
        blockExplorer: meta.blockExplorer,
        // Whether a chain carries real value is stated once, beside its
        // RPC configuration, because the build's mainnet guard reads it
        // there (#1724).
        testnet: !isMainnetChain(meta.chainId),
        nativeGasSymbol: meta.nativeGasSymbol,
        networkFeeConfirm: meta.networkFeeConfirm,
        l1DataFee: meta.l1DataFee,
        diamondAddress: deployment.diamond as `0x${string}`,
        positionNft: positionNftSurface(deployment),
        deployBlock: deployment.deployBlock ?? 0,
      },
    ];
  },
);

if (SUPPORTED_CHAINS.length === 0) {
  throw new Error(
    'app chains: deployments bundle contains no chain from CHAIN_META — ' +
      'extend CHAIN_META when deploying to a new chain.',
  );
}

const BY_ID = new Map(SUPPORTED_CHAINS.map((c) => [c.chainId, c]));

export function getSupportedChain(
  chainId: number | undefined,
): SupportedChain | null {
  if (chainId === undefined) return null;
  return BY_ID.get(chainId) ?? null;
}

export function isSupportedChain(chainId: number | undefined): boolean {
  return chainId !== undefined && BY_ID.has(chainId);
}

/** Display name for ANY chain the app can describe — deliberately
 *  NOT deployment-gated like `getSupportedChain` (#2013 round 6): the
 *  support service verifies smart-account signatures on whatever
 *  chain the account lives on, deployment or not, and a confirmation
 *  naming that chain must be able to name e.g. Ethereum during the
 *  testnet phase. Null for a chain the catalog has no entry for. */
export function chainDisplayName(chainId: number | undefined): string | null {
  if (chainId === undefined) return null;
  return CHAIN_META.find((m) => m.chainId === chainId)?.name ?? null;
}

/** Where reads land when the wallet is disconnected or on an
 *  unsupported network: env override first, else the first supported
 *  mainnet, else the first supported chain (testnet phase). */
export const DEFAULT_CHAIN: SupportedChain = (() => {
  const envId = Number(import.meta.env.VITE_DEFAULT_CHAIN_ID ?? NaN);
  const fromEnv = Number.isFinite(envId) ? BY_ID.get(envId) : undefined;
  if (fromEnv) return fromEnv;
  return SUPPORTED_CHAINS.find((c) => !c.testnet) ?? SUPPORTED_CHAINS[0];
})();

/** Human list for "switch to a supported network" copy —
 *  e.g. "Base Sepolia, Arbitrum Sepolia or BNB Testnet". */
export function supportedChainNames(): string {
  const names = SUPPORTED_CHAINS.map((c) => c.name);
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`;
}
