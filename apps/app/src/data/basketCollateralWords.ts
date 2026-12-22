import type { IndexedOffer } from './indexer';
import { useTokenMeta } from '../contracts/erc20';
import { copy } from '../content/copy';
import { formatTokenAmount } from '../lib/format';
import { basketCollateralText, offerBasketShape } from './basketLegs';

/**
 * The collateral words of a listed basket offer, or null when the offer has
 * single collateral. Every list that shows an offer's collateral asks this
 * first: a basket's single-collateral columns are empty.
 */
export function useBasketCollateralText(offer: IndexedOffer): string | null {
  const basket = offerBasketShape(offer);
  const legs = basket.kind === 'basket' ? basket.legs : null;
  // Fixed hook count: three leg slots.
  const metas = [
    useTokenMeta(legs?.[0]?.asset as `0x${string}` | undefined),
    useTokenMeta(legs?.[1]?.asset as `0x${string}` | undefined),
    useTokenMeta(legs?.[2]?.asset as `0x${string}` | undefined),
  ];
  if (basket.kind !== 'basket') return null;
  return basketCollateralText({
    legs,
    isLending: offer.offerType === 0,
    metaOf: (asset) => {
      const i = (legs ?? []).findIndex((l) => l.asset.toLowerCase() === asset.toLowerCase());
      const m = i >= 0 && i < 3 ? metas[i]?.data : undefined;
      return m ? { symbol: m.symbol, decimals: m.decimals } : undefined;
    },
    formatAmount: formatTokenAmount,
    labels: {
      notRead: copy.offers.collateralBasketNotRead,
      accepts: copy.offers.collateralBasketAccepts,
      pledges: copy.offers.collateralBasketPledges,
    },
  });
}
