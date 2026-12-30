import type { CopyAccess } from '../copy/useCopy';
import { ASSET_ERC20 } from '../positions/model';
import { assetAmount } from '../positions/assetAmount';
import { tokenAmount, type TokenMetaMap } from '../reads/tokens';
import { formatBps, shortAddress } from '../ui/format';
import type { CollectionCollateral, ListedCollateral, OfferLeg } from './offerCollateral';

type Hex = `0x${string}`;

/**
 * The collateral an offer asks for or pledges, in words. A borrower request
 * may pledge a range, so a ranged one reads "floor to ceiling", and one whose
 * ceiling the source has not read says the floor is all that is known: the
 * floor alone would read as the whole commitment (RB-OFFER-BOOK).
 *
 * A basket names every asset: a borrower's with its amount, a lender's with
 * the lender's own limit on it. A lender's offer against a set of tokens says
 * which tokens and for how many loans, never one token's number.
 */
export function collateralWords(t: ListedCollateral, meta: TokenMetaMap | null, format: CopyAccess['format']): string {
  if (t.collateralKind === 'unread') return format('offerBook.collateralUnread', {});
  if (t.collateralKind === 'nft') return format('offerBook.collateralNftUnsaid', { collection: shortAddress(t.collateralAsset) });
  if (t.collateralKind === 'basket') return basketWords(t.legs, meta, format);
  if (t.collateralKind === 'collection') {
    const tokens = collectionWords(t, format);
    return format('offerBook.collateralSet', { tokens, loans: String(t.loans) });
  }
  if (t.collateralAssetType !== ASSET_ERC20) {
    return assetAmount({ asset: t.collateralAsset, assetType: t.collateralAssetType, amount: 0n, tokenId: t.collateralTokenId, quantity: t.collateralQuantity }, meta, format);
  }
  const min = tokenAmount(t.collateralAmount, t.collateralAsset, meta, format);
  if (t.collateralAmountMax === null) return format('offerBook.collateralFloor', { min });
  if (t.collateralAmountMax > t.collateralAmount) return format('offerBook.collateralRange', { min, max: tokenAmount(t.collateralAmountMax, t.collateralAsset, meta, format) });
  return min;
}

function basketWords(legs: readonly OfferLeg[] | null, meta: TokenMetaMap | null, format: CopyAccess['format']): string {
  if (legs === null) return format('offerBook.basketUnread', {});
  const symbol = (a: Hex) => meta?.[a.toLowerCase()]?.symbol ?? shortAddress(a);
  const list = legs
    .map((l) =>
      l.amount > 0n
        ? tokenAmount(l.amount, l.asset, meta, format)
        : l.lenderCapBps > 0
          ? format('offerBook.basketLegCap', { asset: symbol(l.asset), cap: formatBps(BigInt(l.lenderCapBps)) })
          : symbol(l.asset),
    )
    .join(', ');
  // A borrower's basket is all of its assets; a lender's of three takes any
  // two of them or all three.
  return legs.length > 2 && legs.every((l) => l.amount === 0n) ? format('offerBook.basketChoice', { assets: list }) : format('offerBook.basketAll', { assets: list });
}

/** Which tokens a collection offer takes, for one loan. */
function collectionWords(t: CollectionCollateral, format: CopyAccess['format']): string {
  const collection = shortAddress(t.collateralAsset);
  const one =
    t.set.kind === 'whole'
      ? format('offerBook.setWhole', { collection })
      : t.set.kind === 'range'
        ? format('offerBook.setRange', { collection, low: t.set.low.toString(), high: t.set.high.toString() })
        : format('offerBook.setListed', { collection, count: String(t.set.count) });
  const some = t.set.kind !== 'listed' && t.set.exclusions.length > 0 ? format('offerBook.setExcept', { tokens: one, ids: t.set.exclusions.map((x) => `#${x}`).join(', ') }) : one;
  return t.collateralQuantity > 1n ? format('offerBook.setUnits', { tokens: some, units: t.collateralQuantity.toString() }) : some;
}
