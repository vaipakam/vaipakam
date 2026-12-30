/**
 * #4358 — the Vaipakam positions one wallet holds, checked network by
 * network, for the public position lookup.
 *
 * Two steps per network:
 *
 *   1. CANDIDATES from the indexer: the loans and open offers whose position
 *      NFT the wallet holds by the indexer's record
 *      (`/loans/by-current-holder`, `/offers/by-current-holder`). The
 *      PositionNFT has no on-chain list of a wallet's tokens, so this is the
 *      only way to find them; the indexer can trail the chain, which the
 *      page states.
 *   2. A CHECK on chain, at one block, as ONE multicall per network through
 *      the app's read transport (the read proxy first; never the visitor's
 *      wallet): for every candidate its owner, whether it was retired, its
 *      position summary and its open route, plus the holder's own lock. A
 *      candidate is shown only when the chain says this wallet holds it now.
 *
 * Nothing here is a guess. A network is "checked" only when both steps
 * answered; otherwise it is "unavailable", with the reason, and the page
 * never shows it as empty.
 */
import type { PublicClient } from 'viem';
import { DIAMOND_ABI_VIEM } from '../contracts/diamond';
import {
  POSITION_NFT_ABI,
  positionHolderCalls,
  positionHolderFrom,
  positionRouteCall,
  type PositionNftSurface,
} from '../contracts/positionNft';
import { getJsonOutcome } from './indexer';
import { readAggregate, type AggregateRead, type AggregateSlot } from '../contracts/aggregate';

/** Rows asked for per indexer page (the indexer's own maximum is 200). */
export const HOLDER_PAGE_LIMIT = 200;
/** Indexer pages read per route per network before the list is called cut short. */
export const HOLDER_MAX_PAGES = 3;
/** Tokens checked on chain per network, in one multicall. */
export const MAX_TOKENS_CHECKED = 100;

/** `LibVaipakam.LoanPositionStatus`. */
export const POSITION_STATUS = {
  None: 0,
  OfferCreated: 1,
  LoanInitiated: 2,
  LoanRepaid: 3,
  LoanDefaulted: 4,
  LoanLiquidated: 5,
  LoanClosed: 6,
  LoanFallbackPending: 7,
} as const;

/** One position the chain confirmed this wallet holds. */
export interface WalletPosition {
  chainId: number;
  tokenId: string;
  /** null when the position summary could not be read. */
  isLender: boolean | null;
  loanId: string | null;
  offerId: string | null;
  /** `LoanPositionStatus`; null when the summary could not be read. */
  status: number | null;
  /** The open route's ordinal (0 = none); null when the read failed. */
  route: number | null;
}

export type NetworkCheck =
  | {
      chainId: number;
      state: 'checked';
      positions: WalletPosition[];
      /** Candidates whose on-chain check failed: neither shown nor counted as none. */
      unverified: number;
      /** More candidates than one check covers; the list is the first ones. */
      truncated: boolean;
      /** Whether the holder's position NFTs are held in place, by the holder's
       *  own lock or by their vault; null = unread. */
      holderLocked: boolean | null;
    }
  | {
      chainId: number;
      state: 'unavailable';
      /** `limited`: the indexer refused this visitor for now (too many checks). */
      reason: 'limited' | 'failed';
    };

interface HolderLoanRow {
  lenderTokenId?: string | null;
  borrowerTokenId?: string | null;
  lenderCurrentOwner?: string | null;
  borrowerCurrentOwner?: string | null;
}
interface HolderOfferRow {
  positionTokenId?: string | null;
}
interface HolderPage<T> {
  loans?: T[];
  offers?: T[];
  nextBefore: number | null;
}

type PageWalk<T> = { rows: T[]; complete: boolean } | 'limited' | 'failed';

async function walkHolderRoute<T>(
  route: 'loans' | 'offers',
  chainId: number,
  holder: string,
): Promise<PageWalk<T>> {
  const rows: T[] = [];
  let before: number | null = null;
  for (let page = 0; page < HOLDER_MAX_PAGES; page++) {
    const params = new URLSearchParams({ chainId: String(chainId), limit: String(HOLDER_PAGE_LIMIT) });
    if (before !== null) params.set('before', String(before));
    const outcome = await getJsonOutcome<HolderPage<T>>(
      `/${route}/by-current-holder/${holder.toLowerCase()}?${params}`,
    );
    if (!outcome.ok) return outcome.status === 429 ? 'limited' : 'failed';
    const list = (route === 'loans' ? outcome.value.loans : outcome.value.offers) ?? [];
    rows.push(...list);
    before = outcome.value.nextBefore;
    if (before === null) return { rows, complete: true };
  }
  return { rows, complete: false };
}

/** The token ids the indexer says `holder` holds on one network. */
export function candidateTokenIds(
  holder: string,
  loans: readonly HolderLoanRow[],
  offers: readonly HolderOfferRow[],
): bigint[] {
  const me = holder.toLowerCase();
  const ids = new Set<string>();
  for (const l of loans) {
    if (l.lenderCurrentOwner?.toLowerCase() === me && l.lenderTokenId) ids.add(l.lenderTokenId);
    if (l.borrowerCurrentOwner?.toLowerCase() === me && l.borrowerTokenId) ids.add(l.borrowerTokenId);
  }
  for (const o of offers) if (o.positionTokenId) ids.add(o.positionTokenId);
  return [...ids]
    .filter((id) => /^[1-9]\d*$/.test(id))
    .map((id) => BigInt(id))
    .sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));
}

/** The answer of one call in the aggregate. */
type CallAnswer = AggregateSlot;

interface Summary {
  loanId: bigint;
  offerId: bigint;
  isLender: boolean;
  nftStatus: number;
}

/** `PositionNFT.holdOf(holder)`: whether the holder's tokens are held in place
 *  now, and by what. The token contract also holds them while the holder's
 *  vault does not answer it. */
export type HoldAnswer = readonly [held: boolean, ownLock: boolean, vaultHolds: boolean, vaultUnread: boolean];

/** Held, not held, or null when only an unanswered vault holds them: whether
 *  that vault would hold them is then not known. */
export function holderHeld([held, ownLock, vaultHolds]: HoldAnswer): boolean | null {
  if (!held) return false;
  return ownLock || vaultHolds ? true : null;
}

/**
 * Sort one multicall's answers into confirmed positions. Pure, so the rules
 * are tested without a chain:
 *   - an owner that is someone else (or nobody: a token never minted), or a
 *     retired token, is dropped;
 *   - an owner or retired read that failed leaves the token UNVERIFIED, never
 *     shown and never dropped in silence: the read never reverts of itself.
 */
export function sortCheckAnswers(
  chainId: number,
  holder: string,
  tokenIds: readonly bigint[],
  answers: readonly CallAnswer[],
): { positions: WalletPosition[]; unverified: number; holderLocked: boolean | null } {
  const me = holder.toLowerCase();
  const positions: WalletPosition[] = [];
  let unverified = 0;
  tokenIds.forEach((id, i) => {
    const [owner, retired, summary, route] = answers.slice(i * 4, i * 4 + 4);
    if (!owner || owner.status !== 'success') {
      unverified += 1;
      return;
    }
    if (String(owner.result).toLowerCase() !== me) return;
    if (!retired || retired.status !== 'success') {
      unverified += 1;
      return;
    }
    if (positionHolderFrom(owner.result as `0x${string}`, retired.result === true) === 'gone') return;
    const s = summary?.status === 'success' ? (summary.result as Summary) : null;
    positions.push({
      chainId,
      tokenId: id.toString(),
      isLender: s ? s.isLender : null,
      loanId: s && s.loanId !== 0n ? s.loanId.toString() : null,
      offerId: s && s.offerId !== 0n ? s.offerId.toString() : null,
      status: s ? Number(s.nftStatus) : null,
      route: route?.status === 'success' ? Number(route.result) : null,
    });
  });
  const lock = answers[tokenIds.length * 4];
  return {
    positions,
    unverified,
    holderLocked: lock?.status === 'success' ? holderHeld(lock.result as HoldAnswer) : null,
  };
}

/** Check one wallet on one network. Never throws. */
export async function checkWalletOnNetwork(
  client: PublicClient | undefined,
  chain: { chainId: number; diamondAddress: `0x${string}`; positionNft: PositionNftSurface },
  holder: `0x${string}`,
): Promise<NetworkCheck> {
  const { chainId } = chain;
  if (!client) return { chainId, state: 'unavailable', reason: 'failed' };
  const [loans, offers] = await Promise.all([
    walkHolderRoute<HolderLoanRow>('loans', chainId, holder),
    walkHolderRoute<HolderOfferRow>('offers', chainId, holder),
  ]);
  if (loans === 'limited' || offers === 'limited') return { chainId, state: 'unavailable', reason: 'limited' };
  if (loans === 'failed' || offers === 'failed') return { chainId, state: 'unavailable', reason: 'failed' };
  const all = candidateTokenIds(holder, loans.rows, offers.rows);
  const tokenIds = all.slice(0, MAX_TOKENS_CHECKED);
  const truncated = !loans.complete || !offers.complete || all.length > tokenIds.length;
  // Nothing to check: the chain is not asked, and the wallet's lock is not
  // shown with no position beside it.
  if (tokenIds.length === 0) {
    return { chainId, state: 'checked', positions: [], unverified: 0, truncated, holderLocked: null };
  }
  try {
    const contracts = [
      ...tokenIds.flatMap((id) => {
        const holderCalls = positionHolderCalls(chain.positionNft, id);
        return [
          holderCalls.owner,
          holderCalls.retired,
          {
            address: chain.diamondAddress,
            abi: DIAMOND_ABI_VIEM,
            functionName: 'getNFTPositionSummary',
            args: [id],
          },
          positionRouteCall(chain.positionNft, id),
        ];
      }),
      { address: chain.positionNft.nft, abi: POSITION_NFT_ABI, functionName: 'holdOf', args: [holder] },
    ];
    const blockNumber = await client.getBlockNumber();
    // ONE Multicall3 aggregate, one eth_call, at one block. A provider
    // failure rejects the whole read (the network is then unavailable); a
    // call that reverted comes back as that call's failure alone.
    const answers = await readAggregate(client, contracts as AggregateRead[], blockNumber);
    return { chainId, state: 'checked', truncated, ...sortCheckAnswers(chainId, holder, tokenIds, answers) };
  } catch {
    return { chainId, state: 'unavailable', reason: 'failed' };
  }
}
