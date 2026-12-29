/**
 * The rate a direct accept opens at, as the review shows it and the accept
 * signers sign it (#3635 A).
 *
 * An offer with no market link opens at its typed rate, and the signature
 * must carry exactly that. A rate-linked offer's typed rates are only its
 * maker's outer limits: the loan opens at the offer's effective endpoint for
 * its term when it fills (`RateLinkFacet.originationRate`), and the rate the
 * acceptor signed is read as their own limit (`RateBeyondAcceptorLimit`).
 * Signing the typed rate would therefore be refused as soon as the link had
 * moved the endpoint, after the signature and maybe an approval were spent.
 *
 * So the review reads the endpoint, shows it, and the signer signs exactly
 * the rate shown. Before the wallet prompt it reads the endpoint again and
 * refuses when it has moved against the acceptor: the loan could not open.
 */
import type { Address, PublicClient } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { copy } from '../content/copy';
import { acceptRateFor, type RateLinkRefusal } from './basketAccept';

const OFFER_TYPE_LENDER = 0; // LibVaipakam.OfferType.Lender
const ASSET_TYPE_ERC20 = 0; // LibVaipakam.AssetType.ERC20

/** The rate terms of an offer: a stored offer's (`getOffer`) or a signed
 *  order's, normalised by {@link rateFieldsOf}. */
export interface RateFields {
  isLenderOffer: boolean;
  lendingAsset: Address;
  /** 0 when the offer has no market link. */
  linkKind: number;
  linkMarginBps: number;
  typedLoBps: bigint;
  typedHiBps: bigint;
  /** The typed rate the accept binds when there is no link: a lender's
   *  floor, a borrower's ceiling, a rental's one rate. */
  typedRoleRateBps: bigint;
}

/** What accepting opens at now, or why the link gives no rate. */
export type FillRate = { rateBps: bigint } | { refusal: RateLinkRefusal };

type Wire = string | number | bigint;

/** The offer fields the rate terms are read from. */
export interface RateSource {
  offerType: Wire;
  assetType: Wire;
  lendingAsset: string;
  interestRateBps: Wire;
  interestRateBpsMax: Wire;
  linkKind?: Wire;
  linkMarginBps?: Wire;
}

/** One reading of an offer's rate terms, whichever shape carries them. */
export function rateFieldsOf(o: RateSource): RateFields {
  const isERC20 = Number(o.assetType) === ASSET_TYPE_ERC20;
  const isLenderOffer = Number(o.offerType) === OFFER_TYPE_LENDER;
  const lo = BigInt(o.interestRateBps);
  const hi = BigInt(o.interestRateBpsMax);
  return {
    isLenderOffer,
    lendingAsset: o.lendingAsset as Address,
    // A link applies to an ERC-20 loan only; a rental never reads one.
    linkKind: isERC20 ? Number(o.linkKind ?? 0) : 0,
    linkMarginBps: Number(o.linkMarginBps ?? 0),
    typedLoBps: lo,
    typedHiBps: hi,
    typedRoleRateBps: isERC20 && !isLenderOffer ? hi : lo,
  };
}

/** Read the rate accepting opens at now for a loan of `termDays`. An offer
 *  with no link needs no read. The bounds come from the contract's own rule
 *  over the offer's VALUES (`effectiveRateBounds`), so a stored offer and a
 *  signed order that is not stored yet read the same one. Throws on a failed
 *  read: nothing is shown or signed on an unknown. */
export async function readFillRate(
  client: Pick<PublicClient, 'readContract'>,
  diamond: Address,
  f: RateFields,
  termDays: bigint,
): Promise<FillRate> {
  if (f.linkKind === 0) return { rateBps: f.typedRoleRateBps };
  const [loBps, hiBps, refusal] = (await client.readContract({
    address: diamond,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'effectiveRateBounds',
    args: [
      f.lendingAsset,
      termDays,
      f.linkKind,
      f.linkMarginBps,
      f.isLenderOffer,
      f.typedLoBps,
      f.typedHiBps,
    ],
  })) as readonly [bigint, bigint, number | bigint];
  const rate = acceptRateFor({
    isLenderOffer: f.isLenderOffer,
    linkKind: f.linkKind,
    storedRoleRateBps: f.typedRoleRateBps,
    bounds: { loBps: BigInt(loBps), hiBps: BigInt(hiBps), refusal: Number(refusal) },
  });
  // Unreachable with bounds in hand; kept so a change there fails closed.
  if (rate === null) throw new Error(copy.match.termsChanged);
  return rate;
}

/** True when the loan would now open at a rate worse for the acceptor than
 *  the one shown: higher for a borrower taking a lender's offer, lower for a
 *  lender taking a borrower's. */
export function rateMovedAgainst(
  isLenderOffer: boolean,
  reviewedBps: bigint,
  liveBps: bigint,
): boolean {
  return isLenderOffer ? liveBps > reviewedBps : liveBps < reviewedBps;
}

/** The rate to sign. No link: the offer's typed rate, which the signer then
 *  compares with the reviewed one like every other term. A link: the rate the
 *  review showed, after a live read that it still opens there or better;
 *  refused by name when the link gives no rate, and as changed terms when it
 *  has moved against the acceptor. */
export async function rateToSign(input: {
  fields: RateFields;
  reviewedBps: bigint;
  readLive: () => Promise<FillRate>;
}): Promise<bigint> {
  const { fields, reviewedBps } = input;
  if (fields.linkKind === 0) return fields.typedRoleRateBps;
  const live = await input.readLive();
  if ('refusal' in live) throw new Error(copy.errors.acceptBlocked[live.refusal]);
  if (rateMovedAgainst(fields.isLenderOffer, reviewedBps, live.rateBps)) {
    throw new Error(copy.match.termsChanged);
  }
  return reviewedBps;
}
