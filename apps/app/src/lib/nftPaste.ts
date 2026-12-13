/**
 * #4358 — what the position lookup's one paste box was given.
 *
 * The box takes one of two things and nothing else:
 *   - a token link from a marketplace or a block explorer, read into the
 *     network, the contract and the token id it names; or
 *   - a wallet address, checked against its EIP-55 checksum when it carries
 *     one (mixed case). An all-lowercase address carries no checksum and is
 *     taken as it is.
 *
 * A bare token id is NOT accepted. Token ids repeat on every network and on
 * every NFT contract, so an id alone cannot say which token was offered; a
 * link names the contract, and the contract is what makes a token a
 * Vaipakam position.
 *
 * Pure: no network, no chain catalogue. The page decides what a parsed link
 * means (`resolveTokenLink` below takes the deployed contracts as input).
 */
import { getAddress, isAddress } from 'viem';

export type PasteReading =
  | { kind: 'empty' }
  | { kind: 'wallet'; address: `0x${string}` }
  /** Mixed case that fails the EIP-55 checksum: a typo, or an altered address. */
  | { kind: 'badChecksum' }
  | { kind: 'link'; chainId: number; contract: `0x${string}`; tokenId: string; site: string }
  /** A plain number: we ask for the link instead. */
  | { kind: 'bareTokenId' }
  /** A web address we do not know how to read a token from. */
  | { kind: 'unknownLink'; site: string }
  | { kind: 'unreadable' };

/** Etherscan-family explorers: `/nft/<contract>/<id>` and `/token/<contract>?a=<id>`. */
const ETHERSCAN_HOSTS: Record<string, number> = {
  'etherscan.io': 1,
  'sepolia.etherscan.io': 11155111,
  'basescan.org': 8453,
  'sepolia.basescan.org': 84532,
  'arbiscan.io': 42161,
  'sepolia.arbiscan.io': 421614,
  'optimistic.etherscan.io': 10,
  'sepolia-optimism.etherscan.io': 11155420,
  'bscscan.com': 56,
  'testnet.bscscan.com': 97,
  'polygonscan.com': 137,
};

/** Blockscout explorers: `/token/<contract>/instance/<id>`. */
const BLOCKSCOUT_HOSTS: Record<string, number> = {
  'eth.blockscout.com': 1,
  'eth-sepolia.blockscout.com': 11155111,
  'base.blockscout.com': 8453,
  'base-sepolia.blockscout.com': 84532,
  'arbitrum.blockscout.com': 42161,
  'arbitrum-sepolia.blockscout.com': 421614,
  'optimism.blockscout.com': 10,
  'polygon.blockscout.com': 137,
};

/** Network names marketplaces put in their token links. */
const MARKET_SLUGS: Record<string, number> = {
  ethereum: 1,
  eth: 1,
  base: 8453,
  arbitrum: 42161,
  optimism: 10,
  bsc: 56,
  polygon: 137,
  matic: 137,
  sepolia: 11155111,
  base_sepolia: 84532,
  'base-sepolia': 84532,
  arbitrum_sepolia: 421614,
  'arbitrum-sepolia': 421614,
  bsc_testnet: 97,
  'bsc-testnet': 97,
};

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const TOKEN_ID = /^[1-9]\d{0,77}$/;

function link(chainId: number | undefined, contract: string | undefined, tokenId: string | undefined, site: string): PasteReading | null {
  if (chainId === undefined || !contract || !tokenId) return null;
  if (!ADDRESS.test(contract) || !TOKEN_ID.test(tokenId)) return null;
  return { kind: 'link', chainId, contract: getAddress(contract.toLowerCase()), tokenId, site };
}

/** Read a token out of a URL, or null when its shape is not one we know. */
function readTokenUrl(url: URL): PasteReading | null {
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);

  if (host in ETHERSCAN_HOSTS) {
    const chainId = ETHERSCAN_HOSTS[host];
    if (parts[0] === 'nft') return link(chainId, parts[1], parts[2], host);
    if (parts[0] === 'token' && parts.length === 2) {
      return link(chainId, parts[1], url.searchParams.get('a') ?? undefined, host);
    }
    return null;
  }
  if (host in BLOCKSCOUT_HOSTS) {
    if (parts[0] === 'token' && parts[2] === 'instance') {
      return link(BLOCKSCOUT_HOSTS[host], parts[1], parts[3], host);
    }
    return null;
  }
  if (host === 'opensea.io' || host === 'testnets.opensea.io') {
    // `/assets/<network>/<contract>/<id>` and `/item/<network>/<contract>/<id>`,
    // optionally after a language segment (`/en/assets/...`).
    const at = parts.findIndex((p) => p === 'assets' || p === 'item');
    if (at < 0) return null;
    const [slug, contract, tokenId] = parts.slice(at + 1);
    return link(MARKET_SLUGS[slug?.toLowerCase() ?? ''], contract, tokenId, host);
  }
  if (host === 'magiceden.io') {
    if (parts[0] !== 'item-details') return null;
    return link(MARKET_SLUGS[parts[1]?.toLowerCase() ?? ''], parts[2], parts[3], host);
  }
  if (host === 'rarible.com' || host === 'testnet.rarible.com') {
    if (parts[0] !== 'token') return null;
    // `/token/<contract>:<id>` (Ethereum) or `/token/<network>/<contract>:<id>`.
    const [slug, pair] = parts.length === 2 ? ['ethereum', parts[1]] : [parts[1], parts[2]];
    const [contract, tokenId] = (pair ?? '').split(':');
    return link(MARKET_SLUGS[slug?.toLowerCase() ?? ''], contract, tokenId, host);
  }
  return null;
}

/** Read what was pasted. Never throws. */
export function readPaste(raw: string): PasteReading {
  const text = raw.trim();
  if (text === '') return { kind: 'empty' };
  if (ADDRESS.test(text)) {
    return isAddress(text, { strict: true })
      ? { kind: 'wallet', address: getAddress(text.toLowerCase()) }
      : { kind: 'badChecksum' };
  }
  if (/^#?\d+$/.test(text)) return { kind: 'bareTokenId' };
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return { kind: 'unreadable' };
  }
  if (!url.hostname.includes('.')) return { kind: 'unreadable' };
  let token: PasteReading | null;
  try {
    token = readTokenUrl(url);
  } catch {
    // A malformed percent escape in the path (`decodeURIComponent` throws):
    // nothing a token can be read from.
    return { kind: 'unreadable' };
  }
  return token ?? { kind: 'unknownLink', site: url.hostname.toLowerCase().replace(/^www\./, '') };
}

/** The deployed position-NFT contract on one network, as the page knows it. */
export interface DeployedPositionContract {
  chainId: number;
  nft: `0x${string}`;
}

export type LinkVerdict =
  /** The link names our contract on a network this build serves. */
  | { kind: 'ours'; chainId: number; tokenId: string }
  /** The link names some other contract on a network we serve. */
  | { kind: 'foreignContract'; chainId: number; contract: `0x${string}`; ours: `0x${string}` }
  /** The link names a network this build has no Vaipakam contracts on. */
  | { kind: 'foreignNetwork'; chainId: number; contract: `0x${string}` };

/** What a parsed link means against the contracts this build serves. */
export function resolveTokenLink(
  reading: Extract<PasteReading, { kind: 'link' }>,
  deployed: readonly DeployedPositionContract[],
): LinkVerdict {
  const here = deployed.find((d) => d.chainId === reading.chainId);
  if (!here) return { kind: 'foreignNetwork', chainId: reading.chainId, contract: reading.contract };
  if (here.nft.toLowerCase() !== reading.contract.toLowerCase()) {
    return { kind: 'foreignContract', chainId: reading.chainId, contract: reading.contract, ours: here.nft };
  }
  return { kind: 'ours', chainId: reading.chainId, tokenId: reading.tokenId };
}

/** Names for networks a link can name that the chain catalogue may not list. */
const OTHER_NETWORK_NAMES: Record<number, string> = {
  1: 'Ethereum',
  10: 'Optimism',
  56: 'BNB Chain',
  97: 'BNB Testnet',
  137: 'Polygon',
  8453: 'Base',
  42161: 'Arbitrum',
  84532: 'Base Sepolia',
  421614: 'Arbitrum Sepolia',
  11155111: 'Sepolia',
  11155420: 'OP Sepolia',
};

/** A display name for any network a link can name. */
export function linkNetworkName(chainId: number): string {
  return OTHER_NETWORK_NAMES[chainId] ?? `chain ${chainId}`;
}
