import { loanEndTimeOf, type LoanLive } from '../contracts/loanLive';
import type { IndexedOffer } from '../data/indexer';
import { offerTermNow } from './dueBy';
import { AssetType } from './types';

/** The collateral a request to take over a loan pledges, or the loan's own. */
interface Pledge {
  collateralAsset: string;
  collateralAssetType: number;
  collateralAmount: bigint | string;
  collateralTokenId: bigint | string;
  collateralQuantity: bigint | string;
}

/** Whether a loan against this kind of collateral can be handed over at all.
 *  The new borrower pledges the loan's own token id, and a single NFT has one
 *  holder, so nobody else can pledge it. */
export function handoverPossible(collateralAssetType: number): boolean {
  return collateralAssetType !== AssetType.ERC721;
}

/** The contract's rule for a handover's collateral, the one place the app
 *  states it: the same asset and type; for an ERC-20 not less of it; for an
 *  ERC-1155 the same token id and not fewer units (its amount field is not
 *  read). */
export function pledgeCoversLoan(offer: Pledge, loan: Pledge): boolean {
  if (offer.collateralAsset.toLowerCase() !== loan.collateralAsset.toLowerCase()) return false;
  if (offer.collateralAssetType !== loan.collateralAssetType) return false;
  if (!handoverPossible(loan.collateralAssetType)) return false;
  if (loan.collateralAssetType === AssetType.ERC20)
    return BigInt(offer.collateralAmount) >= BigInt(loan.collateralAmount);
  return (
    BigInt(offer.collateralTokenId) === BigInt(loan.collateralTokenId) &&
    BigInt(offer.collateralQuantity) >= BigInt(loan.collateralQuantity)
  );
}

/** Mirror of the contract's candidate admission: what the picker
 *  lists. The submit-time check repeats it on live values. */
export function offerEligible(
  o: IndexedOffer,
  loanId: number,
  live: LoanLive,
  chainNow: bigint,
  myAddress: string,
): boolean {
  if (o.offerType !== 1) return false; // Borrower offers only
  // #3844 — only an offer posted for this loan can take it over. An
  // indexer that predates the field reports none, so nothing is offered
  // rather than a pick the contract would refuse.
  if (o.takeoverLoanId !== loanId) return false;
  if (o.status !== 'active') return false;
  if (o.isSaleVehicle) return false;
  if (o.assetType !== AssetType.ERC20) return false;
  if (o.lendingAsset.toLowerCase() !== live.principalAsset.toLowerCase())
    return false;
  if (!pledgeCoversLoan(o, live)) return false;
  if (o.prepayAsset.toLowerCase() !== live.prepayAsset.toLowerCase())
    return false;
  if (BigInt(o.amountFilled) !== 0n) return false;
  const amt = BigInt(o.amount);
  const amtMax = BigInt(o.amountMax);
  if (amtMax === 0n) {
    if (amt !== live.principal) return false;
  } else if (amt > live.principal || live.principal > amtMax) {
    return false;
  }
  if (chainNow + BigInt(offerTermNow(o)) * 86_400n > loanEndTimeOf(live, chainNow))
    return false;
  if (o.creator.toLowerCase() === myAddress.toLowerCase()) return false;
  if (o.expiresAt && BigInt(o.expiresAt) !== 0n && BigInt(o.expiresAt) <= chainNow)
    return false;
  return true;
}
