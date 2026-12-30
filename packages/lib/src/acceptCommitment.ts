/**
 * The acceptor's commitment to an accept, built off-chain (#3379 B3 part
 * 2c-2) — the one builder for every app and test harness that accepts an
 * offer.
 *
 * Accepting is proven to the acceptor's OWN vault, not to the Diamond. The
 * acceptor signs an EIP-712 `Accept` in the vault's domain (name "Vaipakam
 * Vault", version "1", the chain, the vault's address): the vault header
 * (the nonce, the deadline, and what the accept sets aside in the vault),
 * then every `AcceptTerms` field except `acceptor` (the vault's owner),
 * `nonce` and `deadline` (both in the header), in the struct's order
 * (`LibVaultCommitmentTypes.ACCEPT_TYPE`). The `acceptOffer` call still
 * carries the whole `AcceptTerms` struct; only the signature changes.
 *
 * An EMPTY signature means the owner already authorized this commitment in
 * its vault earlier in the same transaction (a smart account's batch). This
 * module builds the signature route only.
 *
 * The header follows `LibAcceptTerms.stake`, mirrored here
 * ({@link acceptStake}): a copy that drifts is refused by the vault
 * (`CommitmentNotProven`) on every accept, never accepted on different
 * terms. The type string is pinned to the contract's own by this module's
 * test.
 */
import type { Address } from 'viem';
import { VAULT_COMMITMENT_HEADER_FIELDS, vaultCommitmentDomain } from './offerPostCommitment';

/** The `AcceptTerms` fields the commitment carries after its header: every
 *  struct field but `acceptor`, `nonce` and `deadline`, in the struct's
 *  order, with their EIP-712 types (enums as uint8). The order is the
 *  encoding: never sort it. */
export const ACCEPT_COMMITMENT_FIELDS = [
  { name: 'offerCreator', type: 'address' },
  { name: 'offerKey', type: 'bytes32' },
  { name: 'offerType', type: 'uint8' },
  { name: 'lendingAsset', type: 'address' },
  { name: 'collateralAsset', type: 'address' },
  { name: 'amount', type: 'uint256' },
  { name: 'collateralAmount', type: 'uint256' },
  { name: 'interestRateBps', type: 'uint256' },
  { name: 'durationDays', type: 'uint256' },
  { name: 'tokenId', type: 'uint256' },
  { name: 'collateralTokenId', type: 'uint256' },
  { name: 'quantity', type: 'uint256' },
  { name: 'collateralQuantity', type: 'uint256' },
  { name: 'assetType', type: 'uint8' },
  { name: 'collateralAssetType', type: 'uint8' },
  { name: 'prepayAsset', type: 'address' },
  { name: 'useFullTermInterest', type: 'bool' },
  { name: 'allowsPartialRepay', type: 'bool' },
  { name: 'allowsPrepayListing', type: 'bool' },
  { name: 'allowsParallelSale', type: 'bool' },
  { name: 'refinanceTargetLoanId', type: 'uint256' },
  { name: 'linkedLoanId', type: 'uint256' },
  { name: 'parallelSaleOrderHash', type: 'bytes32' },
  { name: 'periodicInterestCadence', type: 'uint8' },
  { name: 'riskAndTermsConsent', type: 'bool' },
  { name: 'acknowledgedIlliquidLendingAsset', type: 'address' },
  { name: 'acknowledgedIlliquidCollateralAsset', type: 'address' },
  { name: 'riskTermsHash', type: 'bytes32' },
  { name: 'acceptorFull', type: 'bool' },
  { name: 'acceptorMaxCStar', type: 'uint256' },
  { name: 'acceptorAllowFullDowngrade', type: 'bool' },
  { name: 'integrator', type: 'address' },
  { name: 'rateFarFromAverageAcknowledged', type: 'bool' },
  { name: 'minLiquidationLtvBps', type: 'uint16' },
  { name: 'maxLiqDiscountBps', type: 'uint16' },
  // #4734 — the offer's due-by date (unix seconds, 0 = none).
  { name: 'dueBy', type: 'uint64' },
  // The settings version the acceptor read before signing: the accept is
  // refused once a loosening change has been made since.
  { name: 'settingsVersion', type: 'uint64' },
] as const;

/** EIP-712 types of the accept commitment. */
export const ACCEPT_COMMITMENT_TYPES = {
  Accept: [...VAULT_COMMITMENT_HEADER_FIELDS, ...ACCEPT_COMMITMENT_FIELDS],
} as const;

/** The `AcceptTerms` the builder reads: the struct sent to `acceptOffer`,
 *  including `nonce` and `deadline`. Numeric fields may be numbers or
 *  bigints, as viem accepts them. */
export type AcceptTermsLike = {
  [K in Exclude<(typeof ACCEPT_COMMITMENT_FIELDS)[number]['name'], 'dueBy'>]: unknown;
} & { nonce: bigint; deadline: bigint; acceptor?: Address; /** #4734 — absent reads as 0 (none). */ dueBy?: number | bigint };

/** What an accept sets aside in the acceptor's vault. */
export interface AcceptStake {
  setAsideAsset: Address;
  setAsideTokenId: bigint;
  setAsideAmount: bigint;
}

const ZERO = '0x0000000000000000000000000000000000000000' as Address;
const OFFER_TYPE_LENDER = 0;
const ASSET_ERC20 = 0;
const ASSET_ERC721 = 1;

/**
 * `LibAcceptTerms.stake`: a borrower accepting a lender's ERC-20 offer sets
 * aside its collateral (the asset, its id, and the amount — 1 for an
 * ERC-721, the quantity for an ERC-1155), which the loan's collateral lien
 * then holds. A lender accepting a rental request sets aside the NFT it rents
 * out, which stays in its vault. A lender acceptor of an ERC-20 loan and a
 * renter set aside nothing.
 */
export function acceptStake(terms: AcceptTermsLike): AcceptStake {
  const big = (v: unknown) => BigInt((v ?? 0) as bigint | number | string);
  const lent = Number(terms.assetType);
  if (Number(terms.offerType) !== OFFER_TYPE_LENDER && lent !== ASSET_ERC20) {
    return {
      setAsideAsset: terms.lendingAsset as Address,
      setAsideTokenId: big(terms.tokenId),
      setAsideAmount: lent === ASSET_ERC721 ? 1n : big(terms.quantity),
    };
  }
  if (Number(terms.offerType) !== OFFER_TYPE_LENDER || lent !== ASSET_ERC20) {
    return { setAsideAsset: ZERO, setAsideTokenId: 0n, setAsideAmount: 0n };
  }
  const asset = terms.collateralAsset as Address;
  const kind = Number(terms.collateralAssetType);
  if (kind === ASSET_ERC20) return { setAsideAsset: asset, setAsideTokenId: 0n, setAsideAmount: big(terms.collateralAmount) };
  if (kind === ASSET_ERC721) return { setAsideAsset: asset, setAsideTokenId: big(terms.collateralTokenId), setAsideAmount: 1n };
  return { setAsideAsset: asset, setAsideTokenId: big(terms.collateralTokenId), setAsideAmount: big(terms.collateralQuantity) };
}

/** The commitment message: the header from {@link acceptStake} and the
 *  terms' own nonce and deadline, then every committed field. */
export function acceptCommitmentMessage(terms: AcceptTermsLike): Record<string, unknown> {
  const message: Record<string, unknown> = {
    nonce: terms.nonce,
    deadline: terms.deadline,
    ...acceptStake(terms),
  };
  for (const { name } of ACCEPT_COMMITMENT_FIELDS) message[name] = name === 'dueBy' ? (terms.dueBy ?? 0n) : terms[name];
  return message;
}

/**
 * Typed data for the acceptor's signature: sign it with the acceptor's
 * wallet (`signTypedData`) and send the signature as `acceptOffer`'s last
 * argument. `vault` is the acceptor's vault, or the address the accept will
 * create it at (`predictVaultAddress`): the accept creates a missing vault
 * before the vault checks the signature.
 */
export function acceptTypedData(terms: AcceptTermsLike, chainId: number, vault: Address) {
  return {
    domain: vaultCommitmentDomain(chainId, vault),
    types: ACCEPT_COMMITMENT_TYPES,
    primaryType: 'Accept' as const,
    message: acceptCommitmentMessage(terms),
  } as const;
}

