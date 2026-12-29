/**
 * #4537 — buying the lender position of a BASKET loan from its listing.
 *
 * A basket has no single collateral amount for the buyer's signature to
 * bind, so the buyer signs `BasketAcceptTerms`: the ordinary terms with
 * every single-collateral field zero, then each asset the loan holds, in
 * the loan's order, with the least of it the loan must hold and the highest
 * opening limit the buyer accepts. `BasketAcceptFacet.acceptBasketOffer`
 * takes them, and the buyer's own vault checks the signature.
 *
 * A signed limit of 0 means "any limit" to the protocol. This app never
 * signs it: the limit an asset opened at is recorded on the loan and does
 * not change, so the buyer signs exactly the figure shown, and a limit that
 * could not be read is a loan that cannot be bought here.
 *
 * `previewAccept` and the single-pair risk previews refuse a basket. This
 * module asks `previewBasketAccept` instead (each pair's risk access, a
 * paused asset, whether the position may be sold now) and states the few
 * refusals that preview leaves out and the loan's own reads settle. What
 * neither covers is refused by the dry run before the purchase is sent.
 */
import type { Abi, PublicClient } from 'viem';
import { AdminFacetABI, BasketAcceptFacetABI, BasketLoanFacetABI } from '@vaipakam/contracts/abis';
import { basketAcceptTypedData, type BasketAcceptLegLike } from '@vaipakam/lib/basketAcceptCommitment';
import type { AcceptTermsLike } from '@vaipakam/lib/acceptCommitment';
import { readOpeningClass, type AssetClass } from '../offers/assets';
import type { AcceptTermsMessage, StoredOffer } from '../offers/acceptTerms';
import { readLinkedLoanId, readTermsAge, termsWaitSec, type AcceptErrorName } from '../offers/reads';
import { erc20Pair, type RiskPair } from '../risk/riskAccess';
import { readSaleFacts, type SaleCollateral, type SaleFacts } from './saleFacts';

type Hex = `0x${string}`;

const BASKET_LOAN = BasketLoanFacetABI as Abi;
const BASKET_ACCEPT = BasketAcceptFacetABI as Abi;
const ADMIN = AdminFacetABI as Abi;

/** The legs the buyer signs: the loan's assets in its order, each with the
 *  amount it holds as reviewed (the least the buyer accepts) and the limit
 *  it opened at (the highest). Null for a loan with one collateral. */
export function signedBasketLegs(c: SaleCollateral): BasketAcceptLegLike[] | null {
  if (c.kind === 'single') return null;
  return c.legs.map((l) => {
    if (l.openingCapBps <= 0) throw new Error('the opening limit of a collateral asset could not be read');
    return { asset: l.asset, amount: l.amount, capBps: l.openingCapBps, minLineBps: 0 };
  });
}

export interface BasketTake {
  linkedLoanId: bigint;
  sale: SaleFacts;
  /** Each asset's class now, in the loan's order. */
  classes: readonly { asset: Hex; cls: AssetClass }[];
  /** The first pair this wallet may not enter (`previewBasketAccept`'s block
   *  code and the pair), or null when it may enter every one. */
  gate: { code: number; pair: RiskPair } | null;
  /** The protocol's refusal of the purchase now, as data; null when none. */
  refusal: Hex | null;
  /** The refusals the loan's own reads settle. */
  error: AcceptErrorName;
}

interface PreviewRow {
  assets: readonly Hex[];
  acceptorBlock: readonly number[];
  refusal: Hex;
}

/** What buying the listed basket position `offerId` meets now, read at one
 *  block so the legs asked about are the legs shown. Null when the offer is
 *  not a listing of a basket loan. */
export async function readBasketTake(c: PublicClient, diamond: Hex, offer: Pick<StoredOffer, 'id' | 'creator' | 'lendingAsset'>, buyer: Hex): Promise<BasketTake | null> {
  const blockNumber = await c.getBlockNumber({ cacheTime: 0 });
  const at = { blockNumber };
  const linkedLoanId = await readLinkedLoanId(c, diamond, offer.id, at);
  if (linkedLoanId === 0n) return null;
  const sale = await readSaleFacts(c, diamond, linkedLoanId, blockNumber);
  if (sale.collateral.kind !== 'basket') return null;
  const legs = signedBasketLegs(sale.collateral)!;
  const [preview, classes, paused, age] = await Promise.all([
    c.readContract({ address: diamond, abi: BASKET_LOAN, functionName: 'previewBasketAccept', args: [offer.id, buyer, legs], ...at }) as Promise<PreviewRow>,
    Promise.all(legs.map(async (l) => ({ asset: l.asset as Hex, cls: await readOpeningClass(c, diamond, l.asset as Hex, at) }))),
    c.readContract({ address: diamond, abi: ADMIN, functionName: 'paused', ...at }) as Promise<boolean>,
    readTermsAge(c, diamond, offer.id),
  ]);
  const i = preview.acceptorBlock.findIndex((b) => Number(b) !== 0);
  return {
    linkedLoanId,
    sale,
    classes,
    gate: i === -1 ? null : { code: Number(preview.acceptorBlock[i]), pair: erc20Pair(offer.lendingAsset, preview.assets[i]!) },
    refusal: preview.refusal === '0x' ? null : preview.refusal,
    error: basketTakeError({ paused, freshSec: termsWaitSec(age), pastDue: sale.pastDue, creator: offer.creator, borrowerHolder: sale.borrowerHolder, buyer }),
  };
}

/** The refusals of an ordinary accept that `previewBasketAccept` does not
 *  report and these reads settle, first failure first, in the accept's own
 *  order. */
export function basketTakeError(f: { paused: boolean; freshSec: bigint; pastDue: boolean; creator: Hex; borrowerHolder: Hex; buyer: Hex }): AcceptErrorName {
  const buyer = f.buyer.toLowerCase();
  if (f.paused) return 'ProtocolPaused';
  if (f.freshSec > 0n) return 'TermsTooFresh';
  if (f.pastDue) return 'SaleLoanPastMaturity';
  if (f.creator.toLowerCase() === buyer) return 'SelfTrade';
  if (f.borrowerHolder.toLowerCase() === buyer) return 'SaleSelfBuy';
  return 'None';
}

/** What the wallet signs to buy: the terms and the legs, in the domain of
 *  the buyer's own vault. */
export function basketSigningRequest(terms: AcceptTermsMessage, legs: readonly BasketAcceptLegLike[], chainId: number, vault: Hex) {
  const request = basketAcceptTypedData({ terms: terms as unknown as AcceptTermsLike, legs }, chainId, vault);
  // The library types the message as plain figures; its names are the types'.
  return { ...request, message: request.message as never };
}

/** The purchase itself. */
export function basketTakeCall(offerId: bigint, terms: AcceptTermsMessage, legs: readonly BasketAcceptLegLike[], signature: Hex) {
  return { abi: BASKET_ACCEPT, functionName: 'acceptBasketOffer' as const, args: [offerId, { terms, legs }, signature] as const };
}
