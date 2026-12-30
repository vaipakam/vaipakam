/**
 * #4427 A1 — the position tokens a wallet holds, read from the chain alone,
 * for when the index cannot name a wallet's loans.
 *
 * The PositionNFT is ERC-721 Enumerable, and its enumeration lists retired
 * tokens too: a token retired by a sale or a handover stays with its holder
 * as a receipt. So a wallet's tokens name the loans it sold (a retired
 * lender token) and the loans it borrowed on (a borrower token, live or
 * retired), which is what the seller-claim and reserve lists need when the
 * index is down. Every read is taken at one block.
 *
 * What this cannot find, and the pages say so: a receipt the wallet moved
 * to another wallet, and anything beyond the cap below.
 */
import type { Abi, PublicClient } from 'viem';
import { PositionWorthFacetABI, VaipakamNFTFacetABI } from '@vaipakam/contracts/abis';
import { POSITION_ERC721_ABI } from '@vaipakam/lib/positionNft';
import { positionNftForDiamond } from '../positions/positionNft';
import { answerOrNull } from './answer';
import { mapLimit } from './mapLimit';

type Hex = `0x${string}`;

const WORTH = PositionWorthFacetABI as Abi;
const NFT_FACET = VaipakamNFTFacetABI as Abi;

/** How many of a wallet's tokens one walk reads. */
export const WALK_MAX_TOKENS = 200;
/** Tokens read at once. */
const WALK_READS = 12;

/** One token the wallet holds, as the chain describes it. */
export interface WalkedToken {
  tokenId: bigint;
  /** Zero for an offer's token that never became a loan's. */
  loanId: bigint;
  isLender: boolean;
  retired: boolean;
}

export interface PositionWalk {
  /** The tokens read and described; a token the chain gave no answer for is
   *  left out and counted in `unanswered`. */
  tokens: WalkedToken[];
  /** How many tokens the wallet holds. */
  held: number;
  /** How many of them were read (at most `WALK_MAX_TOKENS`). */
  read: number;
  /** Tokens read whose description the chain did not give. */
  unanswered: number;
  block: bigint;
}

interface SummaryTuple {
  loanId: bigint;
  isLender: boolean;
}

/** The wallet's position tokens at one block, read from the end of its
 *  list (where a token it receives is added), up to `max`.
 *  A failed source throws (the own rail moves on to its next one); a token
 *  the contract gives no answer for is counted, not guessed. */
export async function walkPositionTokens(c: PublicClient, diamond: Hex, wallet: Hex, max = WALK_MAX_TOKENS): Promise<PositionWalk> {
  const nft = positionNftForDiamond(diamond).nft;
  const block = await c.getBlockNumber({ cacheTime: 0 });
  const at = { blockNumber: block };
  const held = Number((await c.readContract({ address: nft, abi: POSITION_ERC721_ABI, functionName: 'balanceOf', args: [wallet], ...at })) as bigint);
  const count = Math.min(held, max);
  const indexes = Array.from({ length: count }, (_, i) => BigInt(held - 1 - i));
  const described = await mapLimit(indexes, WALK_READS, async (index) => {
    const tokenId = (await c.readContract({ address: nft, abi: POSITION_ERC721_ABI, functionName: 'tokenOfOwnerByIndex', args: [wallet, index], ...at })) as bigint;
    const [summary, retired] = await Promise.all([
      answerOrNull(c.readContract({ address: diamond, abi: WORTH, functionName: 'getNFTPositionSummary', args: [tokenId], ...at }) as Promise<SummaryTuple>),
      answerOrNull(c.readContract({ address: diamond, abi: NFT_FACET, functionName: 'isPositionRetired', args: [tokenId], ...at }) as Promise<boolean>),
    ]);
    return summary === null || retired === null ? null : { tokenId, loanId: summary.loanId, isLender: summary.isLender, retired };
  });
  const tokens = described.filter((t): t is WalkedToken => t !== null);
  return { tokens, held, read: count, unanswered: count - tokens.length, block };
}

/** Whether the walk read every token the wallet holds and each answered. */
export function walkComplete(w: Pick<PositionWalk, 'held' | 'read' | 'unanswered'>): boolean {
  return w.read === w.held && w.unanswered === 0;
}

const unique = (ids: bigint[]) => [...new Set(ids.map(String))].map(BigInt);

/** Loans whose lender position this wallet sold: a retired lender token on
 *  a loan (a cancel or a match retires only an offer's token, loan zero;
 *  the final claim retires a token the holder kept, which the seller-claim
 *  read then shows as owing nothing). */
export function soldLoanIds(w: Pick<PositionWalk, 'tokens'>): bigint[] {
  return unique(w.tokens.filter((t) => t.isLender && t.retired && t.loanId > 0n).map((t) => t.loanId));
}

/** Loans this wallet holds or held the borrower position of. */
export function borrowedLoanIds(w: Pick<PositionWalk, 'tokens'>): bigint[] {
  return unique(w.tokens.filter((t) => !t.isLender && t.loanId > 0n).map((t) => t.loanId));
}
