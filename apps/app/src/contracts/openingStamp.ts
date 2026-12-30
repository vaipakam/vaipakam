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
 * signer signs exactly those as the bound. The same holds for a borrower
 * posting an offer (on chain or signed) or a refinance request: the offer
 * carries the figures its review showed. A lender binds nothing: the
 * borrower on the other side carries the bound.
 */
import type { Address, PublicClient } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { copy } from '../content/copy';
import { formatBpsAsPercent } from '../lib/format';
import { NO_STAMP_BOUND, type StampBound } from '../lib/offerSchema';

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

// The bound's shape lives with the offer payload it is carried in.
export { NO_STAMP_BOUND, type StampBound } from '../lib/offerSchema';

/** The offer fields that decide whether a party's bound is read. */
export interface StampBindingFields {
  offerType: number | bigint;
  collateralAssetType: number | bigint;
  collateralAsset: string;
}

/** True when the collateral can stamp a line and a discount at all: an
 *  ERC-20, the only kind of collateral that can be liquid. NFT collateral
 *  and a rental (which names no collateral) stamp neither. */
function collateralCanStamp(t: Pick<StampBindingFields, 'collateralAssetType' | 'collateralAsset'>): boolean {
  return (
    Number(t.collateralAssetType) === ASSET_TYPE_ERC20 &&
    t.collateralAsset.toLowerCase() !== ZERO_ADDRESS
  );
}

/** True when the ACCEPTOR's bound is the one the loan's stamp is checked
 *  against: the acceptor is the borrower (the offer is a lender's) and the
 *  collateral can stamp. */
export function acceptorBindsStamp(t: StampBindingFields): boolean {
  return Number(t.offerType) === OFFER_TYPE_LENDER && collateralCanStamp(t);
}

/** True when the MAKER's bound is the one the loan's stamp is checked
 *  against: the offer is a borrower's (posted on chain, signed, or a
 *  refinance request) and the collateral can stamp. A lender's offer
 *  carries no bound; the borrower who accepts it signs theirs. */
export function makerBindsStamp(t: StampBindingFields): boolean {
  return Number(t.offerType) !== OFFER_TYPE_LENDER && collateralCanStamp(t);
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

/** Read what a loan of `lendingAsset` on `collateralAsset` would stamp now. Throws on a failed
 *  read: the review shows nothing and the signer signs nothing on an
 *  unknown. */
export async function readOpeningStamp(
  client: Pick<PublicClient, 'readContract'>,
  diamond: Address,
  collateralAsset: Address,
  lendingAsset: Address,
): Promise<OpeningStamp> {
  const [line, discount] = (await client.readContract({
    address: diamond,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'getOpeningStamp',
    args: [collateralAsset, lendingAsset],
  })) as readonly [number | bigint, number | bigint];
  return { liquidationLtvBps: Number(line), liqDiscountBps: Number(discount) };
}

/** What a signer or a poster needs to decide the bound. */
export interface StampBoundInput {
  /** The party signing is the borrower whose bound the stamp is checked
   *  against (`acceptorBindsStamp` / `makerBindsStamp`). */
  binds: boolean;
  /** The stamp the review showed; null when it showed none. */
  reviewed: OpeningStamp | null;
  /** The collateral reads illiquid now. Such a collateral stamps neither
   *  figure and meets any bound, so nothing is read; the reviewed bound, if
   *  any, is kept (see {@link stampBoundToSign}). The signers'
   *  own illiquid-leg checks refuse one the review did not show as
   *  illiquid. */
  collateralIlliquidNow: boolean;
  /** Reads the live stamp. Called only when a bound is signed. */
  readLive: () => Promise<OpeningStamp>;
}

/** The bound to sign, or a refusal. Refuses (`termsChanged`) when the
 *  party binds a stamp the review did not show, and when the live stamp
 *  has moved against the one shown, so the review is shown again with the
 *  new figures instead of signing a bound the loan cannot meet. A failed
 *  live read propagates: nothing is signed on an unknown. */
export async function stampBoundToSign(input: StampBoundInput): Promise<StampBound> {
  if (!input.binds) return NO_STAMP_BOUND;
  // Collateral that reads illiquid now stamps nothing and meets any bound,
  // so nothing is read. A bound the review showed is still signed: it costs
  // nothing while the collateral is illiquid, and if it turns liquid again
  // before the loan opens the borrower keeps the limits they were shown.
  if (input.collateralIlliquidNow) {
    return input.reviewed === null ? NO_STAMP_BOUND : boundFromStamp(input.reviewed);
  }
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

/** The stamp as one sentence, for a plan's notes (a refinance request),
 *  in the same figures the review rows show. */
export function openingStampSummary(stamp: OpeningStamp): string {
  const t = copy.acceptTerms;
  const line = formatBpsAsPercent(stamp.liquidationLtvBps);
  return stamp.liqDiscountBps === 0
    ? t.stampSummaryNoDiscount(line)
    : t.stampSummary(line, formatBpsAsPercent(stamp.liqDiscountBps));
}
