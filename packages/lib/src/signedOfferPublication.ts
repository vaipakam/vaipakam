/**
 * #4810 ("Scheduled publication: formats and status") — the maker's two
 * off-chain messages about whether the shared book lists a reserved signed
 * order.
 *
 * An order that names who may take it first (one wallet, a list, or both)
 * opens to everyone only at its `openToAllAt`. Anyone holding one of the
 * maker's links holds the whole signed order, so whether the book keeps it
 * and lists it is the maker's choice, made with the maker's own signature
 * and never a flag in an upload:
 *
 *  - `PublishSignedOffer(bytes32 orderHash)`: consent. The order is listed
 *    from its open time, or from when the consent arrives if that is later.
 *    The indexer refuses a reserved order without it, by name; an order that
 *    names no taker needs none.
 *  - `WithdrawSignedOfferPublication(bytes32 orderHash)`: final for that
 *    order. The book drops it, keeps only its hash and the time, and refuses
 *    the order and its consent from then on. It removes a listing only: a
 *    link holder can still take the order until the maker cancels on chain.
 *
 * Both are signed under the deployment's signing domain (the Diamond's
 * signed-offer domain: chain and contract), because the order hash is the
 * order's struct hash and binds no chain by itself. No contract reads either
 * type name, and none may be given to an on-chain verifier.
 *
 * The one statement of these messages: the indexer's checks and both apps'
 * signing paths read it.
 */
import { hashTypedData, type Hex } from 'viem';

/** The Diamond's signed-offer domain name and version (LibSignedOffer). */
export const SIGNED_OFFER_DOMAIN_NAME = 'Vaipakam SignedOffer';
export const SIGNED_OFFER_DOMAIN_VERSION = '1';

export const SIGNED_OFFER_PUBLICATION_TYPES = {
  PublishSignedOffer: [{ name: 'orderHash', type: 'bytes32' }],
  WithdrawSignedOfferPublication: [{ name: 'orderHash', type: 'bytes32' }],
} as const;

export type SignedOfferPublicationKind = keyof typeof SIGNED_OFFER_PUBLICATION_TYPES;

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
const ZERO_BYTES32 = `0x${'0'.repeat(64)}`;

/** The deployment's signing domain. */
export function signedOfferPublicationDomain(chainId: number, diamond: Hex) {
  return {
    name: SIGNED_OFFER_DOMAIN_NAME,
    version: SIGNED_OFFER_DOMAIN_VERSION,
    chainId,
    verifyingContract: diamond,
  } as const;
}

/** What a wallet is asked to sign: ready for `signTypedData`. Each message
 *  carries only its own type, so the two can never be confused. */
export function signedOfferPublicationTypedData(kind: SignedOfferPublicationKind, chainId: number, diamond: Hex, orderHash: Hex) {
  return {
    domain: signedOfferPublicationDomain(chainId, diamond),
    types: { [kind]: SIGNED_OFFER_PUBLICATION_TYPES[kind] } as Pick<typeof SIGNED_OFFER_PUBLICATION_TYPES, typeof kind>,
    primaryType: kind,
    message: { orderHash },
  };
}

/** The digest the maker signs, for the local and the contract-account check. */
export function signedOfferPublicationDigest(kind: SignedOfferPublicationKind, chainId: number, diamond: Hex, orderHash: Hex): Hex {
  return hashTypedData(signedOfferPublicationTypedData(kind, chainId, diamond, orderHash) as Parameters<typeof hashTypedData>[0]);
}

/** Whether an order names who may take it first, and so needs the maker's
 *  consent before the book keeps it. `allowedTaker` and `takerRoot` are the
 *  wire's strings (any case). */
export function needsPublicationConsent(order: { allowedTaker: string; takerRoot?: string }): boolean {
  const named = order.allowedTaker.toLowerCase() !== ZERO_ADDRESS;
  const listed = order.takerRoot !== undefined && order.takerRoot.toLowerCase() !== ZERO_BYTES32;
  return named || listed;
}
