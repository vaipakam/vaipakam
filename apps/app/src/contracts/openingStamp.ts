/**
 * #4475 — the borrower's bound on a loan's opening stamp, as the accept
 * review shows it and the accept signers sign it.
 *
 * A loan on liquid collateral records two figures when it opens and keeps
 * them for its whole life: the liquidation line (the loan-to-value at which
 * it may be liquidated) and the liquidation discount (how much below the
 * price a discounted liquidation may buy the collateral; none when that
 * route is closed for the collateral). Both come from market depth, which
 * can move between the review and the transaction, including inside it. So
 * a borrower who accepts a lender's offer signs a bound: the lowest line and
 * the largest discount they accept. A loan whose stamp falls outside it does
 * not open (`OpeningStampBelowBound`).
 *
 * The review reads the figures the loan would record now
 * (`CollateralConcentrationFacet.getOpeningStamp`), shows them, and the
 * signer signs exactly those as the bound. A lender accepting a borrower's
 * offer binds nothing here: the borrower's own offer carries their bound.
 */
import type { Address, PublicClient } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { copy } from '../content/copy';
import { formatBpsAsPercent } from '../lib/format';

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
const OFFER_TYPE_LENDER = 0; // LibVaipakam.OfferType.Lender
const ASSET_TYPE_ERC20 = 0; // LibVaipakam.AssetType.ERC20

/** The figures a loan on a collateral would record if it opened now. */
export interface OpeningStamp {
  /** The liquidation line, in basis points of the collateral's value. */
  liquidationLtvBps: number;
  /** The liquidation discount, in basis points; 0 when the discounted
   *  route would be closed for the loan. */
  liqDiscountBps: number;
}

/** The two signed `AcceptTerms` fields that carry the bound. */
export interface StampBound {
  minLiquidationLtvBps: number;
  maxLiqDiscountBps: number;
}

/** The bound that accepts any stamp. Signed whenever the acceptor binds
 *  nothing (a lender acceptor, a collateral that stamps nothing). */
export const NO_STAMP_BOUND: StampBound = { minLiquidationLtvBps: 0, maxLiqDiscountBps: 10_000 };

/** The offer fields that decide whether the acceptor's bound is read. */
export interface StampBindingFields {
  offerType: number | bigint;
  collateralAssetType: number | bigint;
  collateralAsset: string;
}

/** True when the acceptor's bound is the one the loan's stamp is checked
 *  against: the acceptor is the borrower (the offer is a lender's) and the
 *  collateral is an ERC-20, the only kind of collateral that can be liquid
 *  and so stamp a line and a discount. A rental names no collateral, so it
 *  binds nothing either. */
export function acceptorBindsStamp(t: StampBindingFields): boolean {
  return (
    Number(t.offerType) === OFFER_TYPE_LENDER &&
    Number(t.collateralAssetType) === ASSET_TYPE_ERC20 &&
    t.collateralAsset.toLowerCase() !== ZERO_ADDRESS
  );
}

/** True when the live stamp is worse for the borrower than the reviewed one
 *  (a lower line or a larger discount): a loan opened now would fall outside
 *  the bound the review showed. A better stamp still meets the bound. */
export function stampMovedAgainst(reviewed: OpeningStamp, live: OpeningStamp): boolean {
  return (
    live.liquidationLtvBps < reviewed.liquidationLtvBps ||
    live.liqDiscountBps > reviewed.liqDiscountBps
  );
}

/** The bound a reviewed stamp signs as: exactly the figures shown. */
export function boundFromStamp(stamp: OpeningStamp): StampBound {
  return {
    minLiquidationLtvBps: stamp.liquidationLtvBps,
    maxLiqDiscountBps: stamp.liqDiscountBps,
  };
}

/** Read what a loan on `collateralAsset` would stamp now. Throws on a failed
 *  read: the review shows nothing and the signer signs nothing on an
 *  unknown. */
export async function readOpeningStamp(
  client: Pick<PublicClient, 'readContract'>,
  diamond: Address,
  collateralAsset: Address,
): Promise<OpeningStamp> {
  const [line, discount] = (await client.readContract({
    address: diamond,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'getOpeningStamp',
    args: [collateralAsset],
  })) as readonly [number | bigint, number | bigint];
  return { liquidationLtvBps: Number(line), liqDiscountBps: Number(discount) };
}

/** What the accept signers need to decide the bound. */
export interface StampBoundInput extends StampBindingFields {
  /** The stamp the review showed; null when it showed none. */
  reviewed: OpeningStamp | null;
  /** The collateral reads illiquid now. Such a collateral stamps neither
   *  figure and meets any bound, so the signer signs none for it; the
   *  signers' own illiquid-leg check refuses one the review did not show
   *  as illiquid. */
  collateralIlliquidNow: boolean;
  /** Reads the live stamp. Called only when the acceptor binds one. */
  readLive: () => Promise<OpeningStamp>;
}

/** The bound to sign, or a refusal. Refuses (`termsChanged`) when the
 *  acceptor binds a stamp the review did not show, and when the live stamp
 *  has moved against the one shown, so the review is shown again with the
 *  new figures instead of signing a bound the loan cannot meet. A failed
 *  live read propagates: nothing is signed on an unknown. */
export async function stampBoundToSign(input: StampBoundInput): Promise<StampBound> {
  if (!acceptorBindsStamp(input) || input.collateralIlliquidNow) return NO_STAMP_BOUND;
  if (input.reviewed === null) throw new Error(copy.match.termsChanged);
  const live = await input.readLive();
  if (stampMovedAgainst(input.reviewed, live)) throw new Error(copy.match.termsChanged);
  return boundFromStamp(input.reviewed);
}

/** One row of the review's stamp list. */
export interface OpeningStampRow {
  label: string;
  value: string;
}

/** The stamp as review rows, in the same words on every accept review. */
export function openingStampRows(stamp: OpeningStamp): OpeningStampRow[] {
  const t = copy.acceptTerms;
  return [
    {
      label: t.stampLineLabel,
      value: t.stampLine(formatBpsAsPercent(stamp.liquidationLtvBps)),
    },
    {
      label: t.stampDiscountLabel,
      value:
        stamp.liqDiscountBps === 0
          ? t.stampDiscountNone
          : t.stampDiscount(formatBpsAsPercent(stamp.liqDiscountBps)),
    },
  ];
}
