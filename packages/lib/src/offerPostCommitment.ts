/**
 * The creator's commitment to an offer post, built off-chain (#3379 B3 part
 * 2c, #4557) — the one builder for every app and test harness that posts an
 * offer.
 *
 * An offer is posted only under its creator's commitment, which the
 * creator's own vault checks (`LibOfferCommitment`, `VaultCommitments`). The
 * commitment is an EIP-712 `OfferPost` (or, for an offer that takes over a
 * named loan's obligation, a `TakeoverPost`): a header naming what the post
 * sets aside in the creator's vault, then every field of the offer exactly as
 * it is sent. The creator proves it one of three ways this module builds:
 *
 * - a signature (proof kind 1) over the commitment in the VAULT's domain
 *   (name "Vaipakam Vault", version "1", the chain, the vault's address). An
 *   ERC-20 stake then reaches the vault through the Diamond's own deposit,
 *   which draws on the wallet's allowance to the Diamond; an NFT stake must
 *   already be free in the vault;
 * - the send itself (proof kind 2), for an NFT: the owner sends the NFT from
 *   the wallet to the vault with the commitment's hash in the send's data
 *   ({@link nftSendData}), and the post then names that send. No approval and
 *   no signature. On a protected account it is the only proof for an NFT;
 * - a Permit2 witness transfer (proof kind 3) with the VAULT as spender and
 *   the commitment as the witness. The vault pulls the stake itself, so the
 *   one signature both proves the commitment and moves the stake. An ERC-20
 *   stake only, and never a zero one.
 *
 * The header follows `LibOfferCreate.creatorStake`, mirrored here
 * ({@link offerStake}): a copy that drifts is refused by the vault on every
 * post, never accepted on different terms. The type strings are pinned to the
 * contract's own by this module's test.
 */
import { concat, getContractAddress, hashStruct, numberToHex, pad, zeroHash, type Address, type Hex } from 'viem';

/** The vault proof kinds the protocol knows (`LibVaultCommitmentTypes`). */
export const PROOF_CALL = 0;
export const PROOF_SIG = 1;
export const PROOF_SEND = 2;
export const PROOF_PERMIT = 3;

/** Canonical Permit2 (the same address on every supported chain). */
export const PERMIT2 = '0x000000000022D473030F116dDEE9F6B43aC78BA3' as const;

/** The vault's EIP-712 domain name and version (`VaultCommitments`). */
export const VAULT_DOMAIN_NAME = 'Vaipakam Vault';
export const VAULT_DOMAIN_VERSION = '1';

/** The `CreateOfferParams` fields, in the struct's order, with their EIP-712
 *  types (enums as uint8). The order is the encoding: never sort it. */
export const CREATE_OFFER_PARAMS_FIELDS = [
  { name: 'offerType', type: 'uint8' },
  { name: 'lendingAsset', type: 'address' },
  { name: 'amount', type: 'uint256' },
  { name: 'interestRateBps', type: 'uint256' },
  { name: 'collateralAsset', type: 'address' },
  { name: 'collateralAmount', type: 'uint256' },
  { name: 'durationDays', type: 'uint256' },
  { name: 'assetType', type: 'uint8' },
  { name: 'tokenId', type: 'uint256' },
  { name: 'quantity', type: 'uint256' },
  { name: 'creatorRiskAndTermsConsent', type: 'bool' },
  { name: 'prepayAsset', type: 'address' },
  { name: 'collateralAssetType', type: 'uint8' },
  { name: 'collateralTokenId', type: 'uint256' },
  { name: 'collateralQuantity', type: 'uint256' },
  { name: 'allowsPartialRepay', type: 'bool' },
  { name: 'amountMax', type: 'uint256' },
  { name: 'interestRateBpsMax', type: 'uint256' },
  { name: 'collateralAmountMax', type: 'uint256' },
  { name: 'periodicInterestCadence', type: 'uint8' },
  { name: 'expiresAt', type: 'uint64' },
  { name: 'fillMode', type: 'uint8' },
  { name: 'allowsPrepayListing', type: 'bool' },
  { name: 'allowsParallelSale', type: 'bool' },
  { name: 'refinanceTargetLoanId', type: 'uint256' },
  { name: 'useFullTermInterest', type: 'bool' },
  { name: 'lifecycleFlex', type: 'uint8' },
  { name: 'integrator', type: 'address' },
  { name: 'linkKind', type: 'uint8' },
  { name: 'linkMarginBps', type: 'int16' },
  { name: 'rateFarFromAverageAcknowledged', type: 'bool' },
  { name: 'minLiquidationLtvBps', type: 'uint16' },
  { name: 'maxLiqDiscountBps', type: 'uint16' },
  // #4734 — a borrower request's due-by date (unix seconds, 0 = none).
  { name: 'dueBy', type: 'uint64' },
] as const;

/** The header every vault commitment starts with (`LibVaultCommitmentTypes`):
 *  its nonce, its deadline and what it sets aside in the vault. */
export const VAULT_COMMITMENT_HEADER_FIELDS = [
  { name: 'nonce', type: 'uint256' },
  { name: 'deadline', type: 'uint256' },
  { name: 'setAsideAsset', type: 'address' },
  { name: 'setAsideTokenId', type: 'uint256' },
  { name: 'setAsideAmount', type: 'uint256' },
] as const;

/** EIP-712 types of the two post commitments. */
export const OFFER_POST_TYPES = {
  OfferPost: [...VAULT_COMMITMENT_HEADER_FIELDS, ...CREATE_OFFER_PARAMS_FIELDS],
} as const;
export const TAKEOVER_POST_TYPES = {
  TakeoverPost: [...VAULT_COMMITMENT_HEADER_FIELDS, { name: 'loanId', type: 'uint256' }, ...CREATE_OFFER_PARAMS_FIELDS],
} as const;

/** The offer fields the builder reads: the `createOffer` payload. Numeric
 *  fields may be numbers or bigints, as viem accepts them. */
export type CreateOfferParamsLike = {
  [K in Exclude<(typeof CREATE_OFFER_PARAMS_FIELDS)[number]['name'], 'dueBy'>]: unknown;
} & {
  /** #4734 — the due-by date; absent reads as 0 (none). */
  dueBy?: number | bigint;
  offerType: number | bigint;
  lendingAsset: string;
  amount: bigint;
  collateralAsset: string;
  collateralAmount: bigint;
  durationDays: number | bigint;
  assetType: number | bigint;
  tokenId: bigint;
  quantity: bigint;
  prepayAsset: string;
  collateralAssetType: number | bigint;
  collateralTokenId: bigint;
  collateralQuantity: bigint;
  amountMax: bigint;
  collateralAmountMax: bigint;
};

/** What a post sets aside in the creator's vault: the commitment's header. */
export interface OfferStake {
  asset: Address;
  /** Whether the asset is an ERC-20. An NFT may carry token id 0, so the
   *  id never says which kind this is. */
  erc20: boolean;
  tokenId: bigint;
  amount: bigint;
}

/** The stake of a commitment that sets nothing aside (its header is empty).
 *  It names no asset, so it is no ERC-20 and no Permit2 proof carries it. */
export const NO_STAKE: OfferStake = {
  asset: '0x0000000000000000000000000000000000000000',
  erc20: false,
  tokenId: 0n,
  amount: 0n,
};

/** `LibVaipakam.OfferType` / `AssetType` values the stake rule reads. */
const OFFER_TYPE_LENDER = 0;
const ASSET_ERC20 = 0;
const ASSET_ERC721 = 1;

function nftUnits(kind: number, quantity: bigint): bigint {
  return kind === ASSET_ERC721 ? 1n : quantity;
}

/**
 * What posting `params` sets aside, by `LibOfferCreate.creatorStake`:
 *
 * - a lender offer of an ERC-20: the lending asset, `amountMax` (or `amount`
 *   when no range);
 * - a lender offer of an NFT: the NFT, one (ERC-721) or its quantity;
 * - a rental request (a borrower offer for an NFT): the prepay asset, the
 *   prepay total (`amount` × days) plus the rental buffer in force;
 * - a borrower offer pledging an NFT: the NFT, one or its quantity;
 * - a carry-over refinance request: the collateral asset, nothing new;
 * - any other borrower offer: the collateral, `collateralAmountMax` (or
 *   `collateralAmount`).
 *
 * @param opts.carryOver The post is a refinance request that carries the
 *        target loan's collateral over (the protocol decides it at creation:
 *        `LibAutoRefinanceCheck.isCarryOver`). Required for a refinance-
 *        tagged borrower offer, whatever its collateral; ignored otherwise.
 * @param opts.rentalBufferBps The protocol's rental buffer in force
 *        (`getRiskConfig().rentalBufferBps`). Required for a rental request.
 */
export function offerStake(
  params: CreateOfferParamsLike,
  opts: { carryOver?: boolean; rentalBufferBps?: bigint | number } = {},
): OfferStake {
  const assetType = Number(params.assetType);
  const erc20Loan = assetType === ASSET_ERC20;
  if (Number(params.offerType) === OFFER_TYPE_LENDER) {
    if (erc20Loan) {
      return {
        asset: params.lendingAsset as Address,
        erc20: true,
        tokenId: 0n,
        amount: params.amountMax === 0n ? params.amount : params.amountMax,
      };
    }
    return {
      asset: params.lendingAsset as Address,
      erc20: false,
      tokenId: params.tokenId,
      amount: nftUnits(assetType, params.quantity),
    };
  }
  if (!erc20Loan) {
    if (opts.rentalBufferBps === undefined) {
      throw new Error('offerStake: a rental request needs the rental buffer in force');
    }
    const prepay = params.amount * BigInt(params.durationDays);
    return {
      asset: params.prepayAsset as Address,
      erc20: true,
      tokenId: 0n,
      amount: prepay + (prepay * BigInt(opts.rentalBufferBps)) / 10_000n,
    };
  }
  const collateralType = Number(params.collateralAssetType);
  const nft = collateralType !== ASSET_ERC20;
  if (BigInt(params.refinanceTargetLoanId as bigint | number) !== 0n && opts.carryOver === undefined) {
    throw new Error('offerStake: a refinance request needs its carry-over decision');
  }
  if (opts.carryOver) {
    return { asset: params.collateralAsset as Address, erc20: !nft, tokenId: nft ? params.collateralTokenId : 0n, amount: 0n };
  }
  if (nft) {
    return {
      asset: params.collateralAsset as Address,
      erc20: false,
      tokenId: params.collateralTokenId,
      amount: nftUnits(collateralType, params.collateralQuantity),
    };
  }
  return {
    asset: params.collateralAsset as Address,
    erc20: true,
    tokenId: 0n,
    amount: params.collateralAmountMax === 0n ? params.collateralAmount : params.collateralAmountMax,
  };
}

/** The commitment's own figures: a fresh nonce and the deadline it may be
 *  used by (the transaction's `validUntil` is the natural choice: the post
 *  cannot land after it anyway). */
export interface CommitmentWindow {
  nonce: bigint;
  deadline: bigint;
}

/** A random 256-bit nonce. The vault refuses a commitment used once, and a
 *  Permit2 proof spends this as its unordered nonce. */
export function randomCommitmentNonce(): bigint {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  return n;
}

function offerFields(params: CreateOfferParamsLike): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of CREATE_OFFER_PARAMS_FIELDS) out[f.name] = f.name === 'dueBy' ? (params.dueBy ?? 0n) : params[f.name];
  return out;
}

/** Any vault commitment as signed: its EIP-712 primary type and types, the
 *  message (the header first), and what it sets aside. The offer post, the
 *  lending balance and the borrowing reserve builders all return one, so
 *  the proof builders below serve every kind. */
export interface VaultCommitment {
  primaryType: string;
  types: Readonly<Record<string, readonly { name: string; type: string }[]>>;
  message: Record<string, unknown>;
  stake: OfferStake;
}

/** What is signed: `OfferPost` (no loan) or `TakeoverPost` (`loanId`). */
export interface OfferPostCommitment extends VaultCommitment {
  primaryType: 'OfferPost' | 'TakeoverPost';
  types: typeof OFFER_POST_TYPES | typeof TAKEOVER_POST_TYPES;
  message: Record<string, unknown>;
  stake: OfferStake;
}

/**
 * The commitment for posting `params` with `window`; a takeover post when
 * `takeoverLoanId` is given (`createTakeoverOffer`).
 */
export function offerPostCommitment(
  params: CreateOfferParamsLike,
  stake: OfferStake,
  window: CommitmentWindow,
  takeoverLoanId?: bigint,
): OfferPostCommitment {
  const header = {
    nonce: window.nonce,
    deadline: window.deadline,
    setAsideAsset: stake.asset,
    setAsideTokenId: stake.tokenId,
    setAsideAmount: stake.amount,
  };
  if (takeoverLoanId === undefined) {
    return {
      primaryType: 'OfferPost',
      types: OFFER_POST_TYPES,
      message: { ...header, ...offerFields(params) },
      stake,
    };
  }
  return {
    primaryType: 'TakeoverPost',
    types: TAKEOVER_POST_TYPES,
    message: { ...header, loanId: takeoverLoanId, ...offerFields(params) },
    stake,
  };
}

/**
 * The address of `owner`'s vault, whether or not it exists yet (#3393): the
 * Diamond creates every vault by CREATE2, salted by the owner's address, of
 * a proxy for the vault beacon, so the address is fixed before the vault is.
 * `proxyInitCodeHash` is the beacon's `PROXY_INIT_CODE_HASH()` (the beacon
 * is the Diamond's `getVaultBeacon()`); the vault's own `vaultAddressOf`
 * states the same derivation on chain.
 *
 * This is what lets a first-time creator sign a post in its vault's domain
 * before the vault exists: `createOffer` creates the vault in the same
 * transaction, before the vault checks the signature against its own
 * address.
 */
export function predictVaultAddress(diamond: Address, owner: Address, proxyInitCodeHash: Hex): Address {
  return getContractAddress({
    opcode: 'CREATE2',
    from: diamond,
    salt: pad(owner, { size: 32 }),
    bytecodeHash: proxyInitCodeHash,
  });
}

/** The vault's EIP-712 domain. */
export function vaultCommitmentDomain(chainId: number, vault: Address) {
  return {
    name: VAULT_DOMAIN_NAME,
    version: VAULT_DOMAIN_VERSION,
    chainId,
    verifyingContract: vault,
  } as const;
}

/** Typed data for a signature proof: sign it with the creator's wallet
 *  (`signTypedData`) and send {@link vaultProof}(PROOF_SIG, …). */
export function signatureProofTypedData(c: VaultCommitment, chainId: number, vault: Address) {
  return {
    domain: vaultCommitmentDomain(chainId, vault),
    types: c.types,
    primaryType: c.primaryType,
    message: c.message,
  } as const;
}

const TOKEN_PERMISSIONS = [
  { name: 'token', type: 'address' },
  { name: 'amount', type: 'uint256' },
] as const;

/** Whether a stake can travel by Permit2: an ERC-20, above zero. The one
 *  rule for the apps' choice of route and for the proof itself. */
export function permitCanCarry(stake: OfferStake): boolean {
  return stake.erc20 && stake.amount > 0n;
}

/**
 * Typed data for a Permit2 proof: a `PermitWitnessTransferFrom` of the
 * stake, with the creator's VAULT as spender, the commitment's nonce and
 * deadline as the permit's, and the commitment as the witness. Refuses a
 * stake Permit2 cannot carry (an NFT, or nothing), as the vault would.
 */
export function permitProofTypedData(c: VaultCommitment, chainId: number, vault: Address) {
  if (!permitCanCarry(c.stake)) {
    throw new Error('permitProofTypedData: a Permit2 proof carries an ERC-20 stake above zero only');
  }
  const witnessType = c.primaryType;
  return {
    domain: { name: 'Permit2', chainId, verifyingContract: PERMIT2 },
    types: {
      PermitWitnessTransferFrom: [
        { name: 'permitted', type: 'TokenPermissions' },
        { name: 'spender', type: 'address' },
        { name: 'nonce', type: 'uint256' },
        { name: 'deadline', type: 'uint256' },
        { name: 'witness', type: witnessType },
      ],
      TokenPermissions: TOKEN_PERMISSIONS,
      ...c.types,
    },
    primaryType: 'PermitWitnessTransferFrom',
    message: {
      permitted: { token: c.stake.asset, amount: c.stake.amount },
      spender: vault,
      nonce: c.message.nonce,
      deadline: c.message.deadline,
      witness: c.message,
    },
  } as const;
}

/** The `VaultProof` argument `createOffer` / `createTakeoverOffer` take. */
export interface VaultProof {
  proof: number;
  nonce: bigint;
  deadline: bigint;
  sig: Hex;
}

/** The commitment's hash as the vault keeps it: its EIP-712 struct hash,
 *  without the domain. What the owner's send of an NFT names. */
export function commitmentHash(c: VaultCommitment): Hex {
  return hashStruct({
    data: c.message,
    primaryType: c.primaryType,
    types: c.types as Record<string, { name: string; type: string }[]>,
  });
}

/**
 * The data of the owner's own send of an NFT to its vault
 * (`VaultNftArrival`): empty for an NFT that is simply added; the hash of the
 * one commitment it authorizes; or that hash (zero for none) followed by the
 * version of the vault's settings the owner was shown. A vault whose settings
 * were ever loosened (version above 0) takes only a send that states the
 * version.
 */
export function nftSendData(commitment: VaultCommitment | null, settingsVersion: bigint): Hex {
  const hash = commitment === null ? null : commitmentHash(commitment);
  if (settingsVersion === 0n) return hash ?? '0x';
  return concat([hash ?? zeroHash, numberToHex(settingsVersion, { size: 32 })]);
}

/** The proof argument for commitment `c`, proven by `proof` with `sig`. */
export function vaultProof(c: VaultCommitment, proof: number, sig: Hex): VaultProof {
  return {
    proof,
    nonce: c.message.nonce as bigint,
    deadline: c.message.deadline as bigint,
    sig,
  };
}

/**
 * Runtime code that answers every call with its own 4-byte selector,
 * left-aligned in one word: `PUSH1 0 CALLDATALOAD PUSH1 0xe0 SHR PUSH1 0xe0
 * SHL PUSH1 0 MSTORE PUSH1 0x20 PUSH1 0 RETURN`.
 *
 * Every callback a post makes to its creator is answered by returning the
 * function's own selector, so the one rule answers them all: ERC-1271
 * `isValidSignature` (`0x1626ba7e`, the vault's signature check, which
 * `SignatureChecker` asks an account with code), and the ERC-721 / ERC-1155
 * receipt checks (`onERC721Received` `0x150b7a02`, `onERC1155Received`
 * `0xf23a6e61`), which the position token's safe mint makes once the
 * creator's address has code.
 *
 * Only for a READ-ONLY dry run of a post that has not been signed yet:
 * placed at the creator's address through an `eth_call` state override, it
 * lets the dry run pass the signature check AND the position-token mint, so
 * it reaches every check after the proof (the lien, the book bounds, the
 * Terms rule) instead of stopping at the missing signature. Nothing is sent
 * and nothing is written; the real post carries the creator's real
 * signature.
 */
export const DRY_RUN_SIGNER_CODE = '0x60003560e01c60e01b60005260206000f3' as const;

/** A placeholder signature proof for such a dry run (any bytes pass the
 *  stand-in signer above). */
export function dryRunProof(window: CommitmentWindow): VaultProof {
  return { proof: PROOF_SIG, nonce: window.nonce, deadline: window.deadline, sig: '0x00' };
}
