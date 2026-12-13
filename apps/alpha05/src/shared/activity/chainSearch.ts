/**
 * #4427 A4 — searching the chain for a wallet's history when the index
 * cannot be read.
 *
 * The search walks the Diamond's and the PositionNFT's logs from the newest
 * block back to the deployment, at most `RPC_PROXY_MAX_LOG_RANGE_BLOCKS`
 * blocks a call, through the chain's configured read endpoints (the
 * read-only proxy, then the public endpoint), never through the wallet's own
 * provider. It keeps every Diamond event whose arguments name the wallet,
 * and every position token sent to the wallet (how a bought position is
 * found). It does not find an event on a loan the wallet held that does not
 * name the wallet, and it shows no amounts; the page says both.
 *
 * Every window is read at the head pinned when the search started, so the
 * search states exactly which blocks it covered. A log the app cannot decode
 * is counted and the count stated, never dropped in silence.
 */
import { decodeEventLog, type Abi, type Log, type PublicClient } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { POSITION_NFT_INDEXED_EVENTS } from '@vaipakam/lib/positionNft';
import { RPC_PROXY_MAX_LOG_RANGE_BLOCKS } from '@vaipakam/lib/rpcProxyPolicy';
import { STATED_ARGS } from './activity';

type Hex = `0x${string}`;

/** Blocks one log read covers, both ends included. */
export const SEARCH_SPAN = BigInt(RPC_PROXY_MAX_LOG_RANGE_BLOCKS);

/** An event the search found that names the wallet. */
export interface ChainHit {
  blockNumber: bigint;
  logIndex: number;
  txHash: Hex | null;
  kind: string;
  loanId: bigint | null;
  offerId: bigint | null;
  /** The yes/no the event states, for a kind whose meaning turns on one
   *  (`STATED_ARGS`); null otherwise. */
  stated: boolean | null;
}

/** A position token the chain shows was sent to the wallet. */
export interface ReceivedToken {
  tokenId: bigint;
  blockNumber: bigint;
  txHash: Hex | null;
}

export interface WindowFinds {
  hits: ChainHit[];
  received: ReceivedToken[];
  /** Logs at the searched contracts this app could not decode. */
  unreadable: number;
}

/** The next window below `below` (exclusive), newest first, never under
 *  `floor`; null once the floor has been searched. */
export function nextWindow(below: bigint, floor: bigint, span: bigint = SEARCH_SPAN): { from: bigint; to: bigint } | null {
  if (below <= floor) return null;
  const to = below - 1n;
  const from = to - span + 1n < floor ? floor : to - span + 1n;
  return { from, to };
}

/** Whether any address-typed value in `v` (an address, or a list or tuple
 *  holding one) is `wallet`. */
function names(v: unknown, wallet: string): boolean {
  if (typeof v === 'string') return v.toLowerCase() === wallet;
  if (Array.isArray(v)) return v.some((x) => names(x, wallet));
  if (v !== null && typeof v === 'object') return Object.values(v as Record<string, unknown>).some((x) => names(x, wallet));
  return false;
}

function bigArg(args: Record<string, unknown>, name: string): bigint | null {
  const v = args[name];
  return typeof v === 'bigint' ? v : null;
}

/** What one window of logs holds for `wallet`. Logs at other addresses are
 *  ignored (the read names only the two contracts). */
export function findsIn(logs: readonly Log[], diamond: Hex, nft: Hex | null, wallet: Hex): WindowFinds {
  const me = wallet.toLowerCase();
  const out: WindowFinds = { hits: [], received: [], unreadable: 0 };
  for (const log of logs) {
    const at = log.address.toLowerCase();
    const isNft = nft !== null && at === nft.toLowerCase();
    if (!isNft && at !== diamond.toLowerCase()) continue;
    let decoded: { eventName: string; args: Record<string, unknown> };
    try {
      decoded = decodeEventLog({ abi: (isNft ? POSITION_NFT_INDEXED_EVENTS : DIAMOND_ABI_VIEM) as Abi, data: log.data, topics: log.topics }) as unknown as typeof decoded;
    } catch {
      out.unreadable += 1;
      continue;
    }
    const block = log.blockNumber ?? 0n;
    const txHash = (log.transactionHash ?? null) as Hex | null;
    if (isNft) {
      if (decoded.eventName === 'Transfer' && names(decoded.args.to, me)) {
        const tokenId = bigArg(decoded.args, 'tokenId');
        if (tokenId !== null) out.received.push({ tokenId, blockNumber: block, txHash });
      }
      continue;
    }
    if (!names(decoded.args, me)) continue;
    const statedArg = STATED_ARGS[decoded.eventName];
    const statedValue = statedArg === undefined ? undefined : decoded.args[statedArg];
    out.hits.push({
      blockNumber: block,
      logIndex: log.logIndex ?? 0,
      txHash,
      kind: decoded.eventName,
      loanId: bigArg(decoded.args, 'loanId'),
      offerId: bigArg(decoded.args, 'offerId'),
      stated: typeof statedValue === 'boolean' ? statedValue : null,
    });
  }
  return out;
}

/** One window, read at the two contracts. */
export async function readWindow(c: PublicClient, diamond: Hex, nft: Hex | null, wallet: Hex, from: bigint, to: bigint): Promise<WindowFinds> {
  const logs = (await c.getLogs({ address: nft === null ? [diamond] : [diamond, nft], fromBlock: from, toBlock: to })) as Log[];
  return findsIn(logs, diamond, nft, wallet);
}

/** Newest first: by block, then by position in the block. */
export function newestFirst<T extends { blockNumber: bigint; logIndex?: number }>(a: T, b: T): number {
  if (a.blockNumber !== b.blockNumber) return a.blockNumber > b.blockNumber ? -1 : 1;
  return (b.logIndex ?? 0) - (a.logIndex ?? 0);
}

/** The loans the search shows a seller claim was recorded for this wallet
 *  on: the numbers the seller-claims list reads (`SellerInterestClaimRecorded`
 *  names the seller). */
export function soldLoansFound(hits: readonly ChainHit[]): bigint[] {
  return [...new Set(hits.filter((h) => h.kind === 'SellerInterestClaimRecorded' && h.loanId !== null).map((h) => h.loanId!.toString()))].map(BigInt);
}

/** How far a search has got. `searchedFrom` is the lowest block searched
 *  (the head plus one before the first window). */
export interface SearchState {
  status: 'idle' | 'running' | 'stopped' | 'done' | 'failed';
  head: bigint | null;
  floor: bigint;
  searchedFrom: bigint | null;
  hits: ChainHit[];
  received: ReceivedToken[];
  unreadable: number;
  error: string | null;
}

/** The share of the range searched, 0 to 100. */
export function searchedPercent(s: Pick<SearchState, 'head' | 'floor' | 'searchedFrom'>): number {
  if (s.head === null || s.searchedFrom === null) return 0;
  const total = s.head - s.floor + 1n;
  if (total <= 0n) return 100;
  return Number(((s.head - s.searchedFrom + 1n) * 100n) / total);
}
