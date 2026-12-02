/**
 * Rate Desk phase 3 (#1131) — pure EIP-712 helpers for the signed-offer
 * book's POST ingest gate.
 *
 * Mirrors `contracts/src/libraries/LibSignedOffer.sol` exactly:
 *
 *   - `SIGNED_OFFER_TYPES.SignedOffer` lists the 36 fields in the SAME order
 *     as the Solidity struct / `SIGNED_OFFER_TYPEHASH` type string
 *     (LibSignedOffer.sol:39-105). Field order is load-bearing — any drift
 *     silently changes every hash. The unit test
 *     (`test/signedOfferEip712.test.ts`) pins the derived typehash against a
 *     byte-for-byte copy of the contract's canonical type string.
 *   - The domain is `{name: "Vaipakam SignedOffer", version: "1", chainId,
 *     verifyingContract: <diamond>}` (LibSignedOffer.sol:132-154).
 *   - `orderHashOf` is the STRUCT hash (`hashStruct`, NOT the full digest) —
 *     the same value `SignedOfferFacet.signedOfferOrderHash` returns and the
 *     key the on-chain `signedOfferFilled` ledger + the `signed_offers` D1
 *     table use. Domain/chain binding lives in the signature check (the
 *     digest folds in the chain-bound domain separator), matching the
 *     contract's `LibSignedOffer.verify` split.
 *
 * Everything here is side-effect-free local computation (no RPC, no D1) so
 * the route can verify signatures before spending any chain subrequest, and
 * so vitest can exercise it without a Worker runtime. The one exception is
 * `checkSignedOfferSignature`, whose chain path (a contract account's
 * signature) makes one read-only simulated call through an injectable
 * checker.
 */

import {
  hashStruct,
  hashTypedData,
  type Address,
  type Hex,
  type TypedDataDomain,
} from 'viem';
import {
  SIGNED_OFFER_FIELDS,
  SIGNED_OFFER_FIELD_NAMES,
  type SignedOrderWire,
} from '@vaipakam/lib/signedOfferWire';
import {
  signedDigest,
  signedOfferMessage,
  type SignedOfferDomain,
  type SignedOfferMessage,
  type SignedOfferPlacement,
} from '@vaipakam/lib/signedOfferSet';
import {
  approvesOnChain,
  recoversTo,
  verifyHashSignature,
  type HashSignatureChecker,
  type HashSignatureVerdict,
} from '@vaipakam/lib/hashSignature';

/** The 36-field SignedOffer typed-data description — struct order EXACTLY as
 *  `LibSignedOffer.SignedOffer` declares it (enums ⇒ uint8, GTT ⇒ uint64).
 *  The list itself is `@vaipakam/lib/signedOfferWire`'s, the one statement of
 *  the stored order the POST route and the restore converter share (#1481). */
export const SIGNED_OFFER_TYPES = { SignedOffer: SIGNED_OFFER_FIELDS } as const;

/** The 36 field names in canonical struct order, and the wire-shape order:
 *  every uint as a decimal string, addresses as lowercase 0x-40-hex, bools as
 *  booleans. That is BOTH the POST body shape and the stored `order_json`
 *  shape — takers replay it verbatim into `acceptSignedOffer`. */
export { SIGNED_OFFER_FIELD_NAMES, type SignedOrderWire };

/** The EIP-712 domain the Diamond computes in
 *  `LibSignedOffer.domainSeparator()` — name/version are constants; chainId
 *  + verifyingContract bind the signature to one deployment. */
export function signedOfferDomain(
  chainId: number,
  diamond: Address,
): SignedOfferDomain {
  return {
    name: 'Vaipakam SignedOffer',
    version: '1',
    chainId,
    verifyingContract: diamond,
  };
}

/** Convert the wire shape (decimal strings) into the bigint-typed message
 *  viem's typed-data encoder expects. Callers must have validated the wire
 *  shape first (`BigInt()` throws on malformed input by design — the route's
 *  strict per-field validation runs before any hashing). */
export function toTypedMessage(order: SignedOrderWire): SignedOfferMessage {
  return signedOfferMessage(order);
}

/** The order hash — the EIP-712 STRUCT hash (`hashStruct`), matching
 *  `SignedOfferFacet.signedOfferOrderHash`. Domain-independent: the D1 PK and
 *  the on-chain fill ledger both key on it. */
export function orderHashOf(order: SignedOrderWire): Hex {
  return hashStruct({
    data: toTypedMessage(order),
    primaryType: 'SignedOffer',
    types: SIGNED_OFFER_TYPES,
  });
}

/** The full EIP-712 digest the signer signs (`\x19\x01` ‖ domainSeparator ‖
 *  hashStruct) — matches `SignedOfferFacet.hashSignedOffer`. */
export function signedOfferDigest(
  order: SignedOrderWire,
  chainId: number,
  diamond: Address,
): Hex {
  return hashTypedData({
    domain: signedOfferDomain(chainId, diamond),
    types: SIGNED_OFFER_TYPES,
    primaryType: 'SignedOffer',
    message: toTypedMessage(order),
  });
}

/** The digest the maker signed for this (chainId, diamond) domain: the
 *  order's own when it was signed alone (`placement` null), else the digest
 *  of the set it sits in (#3327 part 2, `@vaipakam/lib/signedOfferSet`). */
export function signedOfferSignedHash(
  order: SignedOrderWire,
  chainId: number,
  diamond: Address,
  placement: SignedOfferPlacement | null = null,
): Hex {
  return signedDigest(orderHashOf(order), placement, signedOfferDomain(chainId, diamond));
}

/**
 * Local check only: does `signature` recover `order.signer` over the signed
 * digest? No RPC. Malformed bytes are a no, never a throw.
 */
export async function verifySignedOfferSignature(
  order: SignedOrderWire,
  signature: Hex,
  chainId: number,
  diamond: Address,
  placement: SignedOfferPlacement | null = null,
): Promise<boolean> {
  return recoversTo(signedOfferSignedHash(order, chainId, diamond, placement), signature, order.signer);
}

/**
 * The intake check (#4203 condition): an ordinary wallet's signature passes
 * locally; anything else is decided by one read-only simulated call on the
 * order's chain (`@vaipakam/lib/hashSignature`), which answers for a deployed
 * contract account (EIP-1271) and for an account not deployed yet
 * (EIP-6492). The contracts accept EIP-1271 but not EIP-6492, so a wrapped
 * signature passes here and does not fill on chain as posted; the route says
 * so in its answer.
 */
export async function checkSignedOfferSignature(
  order: SignedOrderWire,
  signature: Hex,
  chainId: number,
  diamond: Address,
  placement: SignedOfferPlacement | null,
  rpcUrl: string,
  checker: HashSignatureChecker = approvesOnChain,
): Promise<HashSignatureVerdict> {
  return verifyHashSignature(
    rpcUrl,
    chainId,
    order.signer as Address,
    signedOfferSignedHash(order, chainId, diamond, placement),
    signature,
    checker,
  );
}

/** The order's principal ceiling — the fully-consumed threshold. Mirrors
 *  `SignedOfferFacet._ceiling`: `amountMax == 0 ? amount : amountMax`. */
export function ceilingOf(amount: string, amountMax: string): bigint {
  const max = BigInt(amountMax);
  return max === 0n ? BigInt(amount) : max;
}
