/**
 * The acceptor's commitment to a BASKET accept, built off-chain (#4537
 * part B) — the one builder for every app and test harness that accepts a
 * basket offer.
 *
 * Like a single accept ({@link acceptTypedData}), a basket accept is proven
 * to the acceptor's OWN vault: the acceptor signs an EIP-712 `BasketAccept`
 * in the vault's domain (name "Vaipakam Vault", version "1", the chain, the
 * vault's address). Its fields are the single accept's (the vault header,
 * then every committed `AcceptTerms` field, in the struct's order), then the
 * basket's legs in three fixed slots of asset, amount, cap and lowest line
 * (`LibVaultCommitmentTypes.BASKET_ACCEPT_TYPE`). A slot the basket does not
 * use is all zero. Every single-collateral field of the terms is zero, so
 * the header ({@link acceptStake}) names nothing.
 *
 * `acceptBasketOffer` still carries the whole `BasketAcceptTerms` struct
 * (the terms and the legs as an array); only the signature changes. A bad
 * signature is refused by the vault (`CommitmentNotProven`), never accepted
 * on other terms. The type string is pinned to the contract's own by this
 * module's test.
 */
import type { Address } from 'viem';
import { ACCEPT_COMMITMENT_FIELDS, acceptCommitmentMessage, type AcceptTermsLike } from './acceptCommitment';
import { VAULT_COMMITMENT_HEADER_FIELDS, vaultCommitmentDomain } from './offerPostCommitment';

/** The leg slots a `BasketAccept` carries (`BASKET_LEG_SLOTS`). */
export const BASKET_ACCEPT_LEG_SLOTS = 3;

/** One leg as the acceptor signs it (`LibBasketAcceptTerms.CollateralLeg`). */
export interface BasketAcceptLegLike {
  asset: Address;
  amount: bigint;
  capBps: number;
  minLineBps: number;
}

/** The basket acceptance `acceptBasketOffer` takes. */
export interface BasketAcceptLike {
  terms: AcceptTermsLike;
  legs: readonly BasketAcceptLegLike[];
}

function legFields(slot: number) {
  return [
    { name: `leg${slot}Asset`, type: 'address' },
    { name: `leg${slot}Amount`, type: 'uint256' },
    { name: `leg${slot}CapBps`, type: 'uint16' },
    { name: `leg${slot}MinLineBps`, type: 'uint16' },
  ] as const;
}

/** EIP-712 types of the basket accept commitment. The order is the
 *  encoding: never sort it. */
export const BASKET_ACCEPT_COMMITMENT_TYPES = {
  BasketAccept: [
    ...VAULT_COMMITMENT_HEADER_FIELDS,
    ...ACCEPT_COMMITMENT_FIELDS,
    ...legFields(1),
    ...legFields(2),
    ...legFields(3),
  ],
} as const;

const ZERO = '0x0000000000000000000000000000000000000000' as Address;

/** The single accept's fields a basket accept signs as zero. The last two are
 *  bounds, not collateral, and are easy to miss: on a single accept "any
 *  discount" is `maxLiqDiscountBps` 10000, while on a basket each leg carries
 *  its own line bound, so the single bound is 0 on every basket accept, the
 *  purchase of a listed basket loan included. */
export const BASKET_ACCEPT_ZERO_TERMS = [
  'collateralAsset',
  'collateralAmount',
  'collateralTokenId',
  'collateralQuantity',
  'collateralAssetType',
  'acknowledgedIlliquidCollateralAsset',
  'minLiquidationLtvBps',
  'maxLiqDiscountBps',
] as const satisfies readonly (keyof AcceptTermsLike)[];

/** The commitment message: the single accept's message for the terms, then
 *  the legs in their slots, an unused slot all zero. Refuses more legs than
 *  there are slots, and terms that carry a single-collateral field: the
 *  contract refuses both, the second as `OfferTermsMismatch(5)`. */
export function basketAcceptCommitmentMessage(basket: BasketAcceptLike): Record<string, unknown> {
  if (basket.legs.length > BASKET_ACCEPT_LEG_SLOTS) {
    throw new Error(`a basket accept carries at most ${BASKET_ACCEPT_LEG_SLOTS} legs`);
  }
  for (const field of BASKET_ACCEPT_ZERO_TERMS) {
    if (BigInt(basket.terms[field] as bigint | number | string) !== 0n) throw new Error(`a basket accept signs ${field} as 0`);
  }
  const message = acceptCommitmentMessage(basket.terms);
  for (let i = 0; i < BASKET_ACCEPT_LEG_SLOTS; i++) {
    const leg = basket.legs[i];
    const slot = i + 1;
    message[`leg${slot}Asset`] = leg ? leg.asset : ZERO;
    message[`leg${slot}Amount`] = leg ? leg.amount : 0n;
    message[`leg${slot}CapBps`] = leg ? leg.capBps : 0;
    message[`leg${slot}MinLineBps`] = leg ? leg.minLineBps : 0;
  }
  return message;
}

/**
 * Typed data for the acceptor's signature: sign it with the acceptor's
 * wallet (`signTypedData`) and send the signature as `acceptBasketOffer`'s
 * signature argument. `vault` is the acceptor's vault, or the address the
 * accept will create it at (`predictVaultAddress`).
 */
export function basketAcceptTypedData(basket: BasketAcceptLike, chainId: number, vault: Address) {
  return {
    domain: vaultCommitmentDomain(chainId, vault),
    types: BASKET_ACCEPT_COMMITMENT_TYPES,
    primaryType: 'BasketAccept' as const,
    message: basketAcceptCommitmentMessage(basket),
  } as const;
}
