/**
 * What an open or closed loan's collateral IS, before anything states or acts
 * on it (#4537).
 *
 * A loan holds its collateral in one of two shapes: one asset (an ERC-20
 * amount or an NFT), stated by the loan's own columns, or a basket of two or
 * three ERC-20 legs, whose single columns are empty by design. So an empty
 * single column is never read as "no collateral": the legs decide, and while
 * they cannot be read the answer is `unread`, which every surface states as
 * unknown.
 *
 * Every line of the position page that names collateral, and every action that
 * needs one collateral asset, asks this module and not the columns.
 */
import { useQuery } from '@tanstack/react-query';
import { usePublicClient } from 'wagmi';
import type { PublicClient } from 'viem';
import { DIAMOND_ABI_VIEM } from '../contracts/diamond';
import { useActiveChain } from '../chain/useActiveChain';
import { tipAware } from '../chain/railHealth';
import { useTokenMeta } from '../contracts/erc20';
import { isFunctionDoesNotExistRevert } from '@vaipakam/lib/contractRevert';
import { AssetType } from '../lib/types';
import { formatTokenAmountExact } from '../lib/format';
import type { IndexedLoan } from './indexer';
import { freshData } from '../lib/freshData';

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
/** `LibVaipakam.CollateralKind.Basket`. */
const KIND_BASKET = 1;

export interface CollateralLeg {
  asset: string;
  amount: bigint;
}

export type LoanCollateral =
  /** One asset, stated by the loan's own columns. */
  | { kind: 'single' }
  | { kind: 'basket'; legs: CollateralLeg[] }
  /** The loan holds no collateral. */
  | { kind: 'none' }
  /** Not known now. Never "no collateral". */
  | { kind: 'unread' };

type CollateralRow = Pick<
  IndexedLoan,
  'assetType' | 'collateralAsset' | 'collateralAmount' | 'collateralAssetType' | 'collateralLegs'
>;

/** Whether the row's single columns leave the shape open: an ERC-20 loan with
 *  no single collateral asset. Only then are legs read. A rental never holds
 *  a basket. */
export function singleColumnsEmpty(row: Pick<CollateralRow, 'assetType' | 'collateralAsset'>): boolean {
  return row.assetType === AssetType.ERC20 && row.collateralAsset.toLowerCase() === ZERO_ADDRESS;
}

/** The loan's collateral, from its row and (for a row whose single columns
 *  are empty) the chain's own answer. `chain` is undefined while it is not in
 *  or after it failed; the indexed legs then answer, and when they cannot
 *  either the collateral is `unread`. Pure. */
export function loanCollateralShape(row: CollateralRow, chain: LoanCollateral | undefined): LoanCollateral {
  if (!singleColumnsEmpty(row)) {
    // An NFT is named by its token, so its amount may be zero.
    const pledged =
      row.collateralAsset.toLowerCase() !== ZERO_ADDRESS &&
      (row.collateralAssetType !== AssetType.ERC20 || BigInt(row.collateralAmount) > 0n);
    return pledged ? { kind: 'single' } : { kind: 'none' };
  }
  if (chain !== undefined) return chain;
  const legs = row.collateralLegs;
  // The indexer states null for a loan it knows is no basket; an absent field
  // (a chain-read row, an older indexer) states nothing.
  if (legs === null) return { kind: 'none' };
  if (legs === undefined || legs.state === 'not-read' || legs.found === 'refused') return { kind: 'unread' };
  if (legs.found === 'single') return { kind: 'none' };
  try {
    return { kind: 'basket', legs: legs.legs.map((l) => ({ asset: l.asset, amount: BigInt(l.amount) })) };
  } catch {
    return { kind: 'unread' };
  }
}

/** The chain's answer for a loan whose single columns are empty. Throws when
 *  it could not be read. */
export async function readLoanCollateral(
  publicClient: Pick<PublicClient, 'readContract'>,
  diamond: `0x${string}`,
  loanId: number,
): Promise<LoanCollateral> {
  try {
    const [kind, legs] = (await publicClient.readContract({
      address: diamond,
      abi: DIAMOND_ABI_VIEM,
      functionName: 'getLoanCollateral',
      args: [BigInt(loanId)],
    } as never)) as readonly [number, readonly CollateralLeg[]];
    if (Number(kind) !== KIND_BASKET) return { kind: 'none' };
    return { kind: 'basket', legs: legs.map((l) => ({ asset: l.asset, amount: l.amount })) };
  } catch (e) {
    // A Diamond without the view holds no basket.
    if (isFunctionDoesNotExistRevert(e)) return { kind: 'none' };
    throw e;
  }
}

/** The chain's answer for `row` (`loanCollateralShape`'s second argument), or
 *  undefined while there is none. Read only for a row whose single columns are
 *  empty. A top-up or a sale by anyone moves the legs, so it is read again as
 *  the loan's own live reads are, and the last answer counts only while its
 *  latest read succeeded. */
export function useChainCollateral(
  row: Pick<IndexedLoan, 'loanId' | 'assetType' | 'collateralAsset'> | undefined | null,
): LoanCollateral | undefined {
  const { readChain } = useActiveChain();
  const client = usePublicClient({ chainId: readChain.chainId });
  const enabled = Boolean(row && client && singleColumnsEmpty(row));
  const read = useQuery({
    // Under 'loanLive', so every step that refreshes the loan refreshes this.
    queryKey: ['loanLive', 'collateral', readChain.chainId, row?.loanId ?? 0],
    enabled,
    queryFn: () => readLoanCollateral(client!, readChain.diamondAddress, row!.loanId),
    refetchInterval: tipAware('loanLive', 60_000, Boolean(readChain.wsUrl)),
  });
  return enabled ? freshData(read) : undefined;
}

/** A basket's legs in words, exact amounts, or "…" for a leg whose token
 *  details are not in. Null for any other shape. */
export function useBasketLegsText(collateral: LoanCollateral): string | null {
  const legs = collateral.kind === 'basket' ? collateral.legs : [];
  // Fixed hook count: a basket has at most three legs.
  const metas = [
    useTokenMeta(legs[0]?.asset as `0x${string}` | undefined),
    useTokenMeta(legs[1]?.asset as `0x${string}` | undefined),
    useTokenMeta(legs[2]?.asset as `0x${string}` | undefined),
  ];
  if (collateral.kind !== 'basket') return null;
  return legs
    .map((l, i) => {
      const m = metas[i]?.data;
      return m ? `${formatTokenAmountExact(l.amount, m.decimals)} ${m.symbol}` : '…';
    })
    .join(' + ');
}

/** A line about the collateral: the known words, the words for none, or the
 *  words for "not known now". A basket or single collateral is `known`. */
export function collateralLine(
  collateral: LoanCollateral,
  say: { known: () => string; none: string; unread: string },
): string {
  if (collateral.kind === 'unread') return say.unread;
  return collateral.kind === 'none' ? say.none : say.known();
}
