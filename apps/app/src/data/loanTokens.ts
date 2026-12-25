/**
 * The tokens a loan is in, read from the loan itself.
 *
 * An amount typed on the loan page becomes base units through its token's
 * decimals, and the contract applies those units to the loan's own token. So
 * the page takes that token from the loan's record on chain and from nowhere
 * else: the indexed row still supplies the rest, and no token details are
 * asked for, shown or typed against until this read answers.
 *
 * A loan's collateral can be exchanged for another token while it is open
 * (`swapCollateral`, an obligation handover), so the read is kept live: it is
 * filed under the loan's own query, and every signal that refreshes the loan
 * refreshes it. When its latest refresh failed the tokens are unread, never the
 * last ones heard (`freshData`). A step that sends a typed collateral amount
 * also reads them again just before it asks for a signature
 * (`assertCollateralTokenLive`).
 */
import { useQuery } from '@tanstack/react-query';
import { tipAware } from '../chain/railHealth';
import { copy } from '../content/copy';
import { usePublicClient } from 'wagmi';
import type { Address, PublicClient } from 'viem';
import { useActiveChain } from '../chain/useActiveChain';
import { DIAMOND_ABI_VIEM } from '../contracts/diamond';
import { freshData } from '../lib/freshData';
import type { IndexedLoan } from './indexer';

const REFRESH_MS = 30_000;

export type LoanTokens = Pick<
  IndexedLoan,
  'lendingAsset' | 'assetType' | 'tokenId' | 'collateralAsset' | 'collateralAssetType' | 'collateralTokenId'
> & {
  /** What the loan holds of that collateral, in the same read: an amount means
   *  nothing without its token's decimals, so the two are never mixed. */
  collateralAmount: string;
};

export async function readLoanTokens(client: PublicClient, diamond: Address, loanId: number): Promise<LoanTokens> {
  const d = (await client.readContract({
    address: diamond,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'getLoanDetails',
    args: [BigInt(loanId)],
  } as never)) as Record<string, unknown>;
  return {
    lendingAsset: String(d.principalAsset),
    assetType: Number(d.assetType),
    tokenId: String(d.tokenId),
    collateralAsset: String(d.collateralAsset),
    collateralAssetType: Number(d.collateralAssetType),
    collateralTokenId: String(d.collateralTokenId),
    collateralAmount: String(d.collateralAmount),
  };
}

export function useLoanTokens(loanId: number | undefined) {
  const { readChain } = useActiveChain();
  const client = usePublicClient({ chainId: readChain.chainId });
  const q = useQuery({
    // Under the loan's own key, so what refreshes the loan refreshes this.
    queryKey: ['loan', readChain.chainId, loanId, 'tokens'],
    enabled: loanId !== undefined && Boolean(client),
    refetchInterval: tipAware('loan', REFRESH_MS, Boolean(readChain.wsUrl)),
    queryFn: () => readLoanTokens(client as PublicClient, readChain.diamondAddress as Address, loanId!),
  });
  return { ...q, data: freshData(q) };
}

/**
 * Refuse, before any signature, a step on the loan's collateral when the loan
 * no longer holds the token the amount was typed for. A read that fails stops
 * the step as well.
 */
export async function assertCollateralTokenLive(p: {
  client: PublicClient;
  diamond: Address;
  loanId: number;
  expected: Pick<LoanTokens, 'collateralAsset' | 'collateralAssetType'>;
  /** Refresh what the page shows, so the refusal is followed by the new token. */
  onChanged: () => void;
}): Promise<void> {
  const now = await readLoanTokens(p.client, p.diamond, p.loanId);
  if (!sameCollateral(now, p.expected)) {
    p.onChanged();
    throw new Error(copy.errors.collateralTokenChanged);
  }
}

/** Whether two records name the same collateral, so an amount from one may be
 *  shown under the other's token. */
export function sameCollateral(
  a: Pick<LoanTokens, 'collateralAsset' | 'collateralAssetType'>,
  b: Pick<LoanTokens, 'collateralAsset' | 'collateralAssetType'>,
): boolean {
  return a.collateralAsset.toLowerCase() === b.collateralAsset.toLowerCase() && a.collateralAssetType === b.collateralAssetType;
}

/** The row with the loan's own tokens in place of its own. The row keeps its
 *  own collateral amount while it names the same collateral; a row recorded
 *  before the collateral was exchanged takes the amount read with the token. */
export function withLoanTokens<T extends LoanTokens | null | undefined>(row: T, tokens: LoanTokens | undefined): T {
  if (!row || !tokens) return row;
  return { ...row, ...tokens, collateralAmount: sameCollateral(row, tokens) ? row.collateralAmount : tokens.collateralAmount };
}

/** The ERC-20 whose details each side's amounts use: absent until the loan's
 *  own tokens are read, and for a side that is not an ERC-20. */
export function amountTokens(tokens: LoanTokens | undefined): { principal?: Address; collateral?: Address } {
  if (!tokens) return {};
  return {
    principal: tokens.assetType === 0 ? (tokens.lendingAsset as Address) : undefined,
    collateral: tokens.collateralAssetType === 0 ? (tokens.collateralAsset as Address) : undefined,
  };
}
