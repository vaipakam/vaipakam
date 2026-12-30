/**
 * #3379 (B3 part 2c) — the creator's `OfferPost` commitment.
 *
 * `createOffer` now carries a proof that the creator, as the owner of their
 * own vault, agreed to exactly this offer and to what it sets aside. The
 * vault rebuilds the commitment's hash from the offer's own fields and the
 * set-aside the protocol's rule names, checks the proof against its owner,
 * uses it once, and only then holds the set-aside for the offer. Without a
 * valid proof the post is refused (`CommitmentNotProven`), so nothing can
 * be set aside in a vault on terms its owner did not sign.
 *
 * alpha05 proves an ERC-20's commitment, and that of an NFT already resting in
 * an unprotected vault, with a signature (proof kind 1): the wallet
 * signs `OfferPost` in the vault's own EIP-712 domain ("Vaipakam Vault",
 * "1", the chain, the vault's address). A contract wallet (a passkey Safe)
 * answers through ERC-1271, which the vault asks too. The signature moves
 * nothing and approves nothing; it is good for this one offer, once, until
 * its deadline, and only the protocol can present it.
 *
 * An NFT the wallet still holds is proven by the owner's own send instead
 * (proof kind 2, #4988): the send carries the commitment's EIP-712 struct
 * hash as its data, the vault records that the send named it, and the post
 * then carries no signature. The vault rebuilds the same hash from the post,
 * so the nonce and the deadline are fixed before the send and the post uses
 * the same two.
 *
 * The typed data's fields are taken from the compiled ABI of `createOffer`
 * (the set-aside header first, then every `CreateOfferParams` field in
 * order), so the message cannot drift from the struct the call sends. The
 * test pins the type string to the contract's `OFFER_POST_TYPE`.
 *
 * The review's dry run cannot have the signature yet (asking for it there
 * would be a prompt before the creator decides). It asks the protocol with
 * the signature assumed: the creator's address answers ERC-1271 "valid" in
 * that one simulation, by a state override (`eth_call`'s third argument,
 * as `../tx/allowanceOverride` does for an allowance). Nothing is sent and
 * nothing on chain changes, and every other check runs as it will. The
 * send-time dry run carries the real signature and is the full verdict.
 */
import { hashStruct, type Abi, type PublicClient, type StateOverride, type TypedDataParameter } from 'viem';
import { OfferCreateFacetABI, VaultFactoryFacetABI } from '@vaipakam/contracts/abis';
import type { CreateOfferParams } from '../abi/contractStructs';
import type { UndatedCreateOfferParams } from './postModel';
import { readVault } from '../offers/reads';
import { rentalCost } from '../rent/rental';

type Hex = `0x${string}`;

const CREATE = OfferCreateFacetABI as Abi;

/** The vault's EIP-712 domain name and version. */
export const VAULT_DOMAIN_NAME = 'Vaipakam Vault';
export const VAULT_DOMAIN_VERSION = '1';

/** The vault's proof kinds (`LibVaultCommitmentTypes.PROOF_*`). */
export const PROOF_SIG = 1;
/** The owner's own send of the NFT named the commitment. */
export const PROOF_SEND = 2;

/** `LibVaultCommitmentTypes.VaultProof`. */
export interface VaultProof {
  proof: number;
  nonce: bigint;
  deadline: bigint;
  sig: Hex;
}

/** The commitment header: what the post sets aside, with its nonce and
 *  deadline (`LibVaultCommitmentTypes` header words, in order). */
const HEADER: readonly TypedDataParameter[] = [
  { name: 'nonce', type: 'uint256' },
  { name: 'deadline', type: 'uint256' },
  { name: 'setAsideAsset', type: 'address' },
  { name: 'setAsideTokenId', type: 'uint256' },
  { name: 'setAsideAmount', type: 'uint256' },
];

/** `CreateOfferParams`' fields as the compiled ABI states them. */
function offerFields(): TypedDataParameter[] {
  const fn = CREATE.find((i) => i.type === 'function' && i.name === 'createOffer');
  if (!fn || fn.type !== 'function') throw new Error('createOffer is missing from the offer ABI');
  const params = fn.inputs[0] as { components?: readonly { name: string; type: string }[] };
  if (!params.components) throw new Error('createOffer takes no offer struct');
  return params.components.map((c) => ({ name: c.name, type: c.type }));
}

/** The typed data's types: `OfferPost` = header, then the offer's fields. */
export const OFFER_POST_TYPES = { OfferPost: [...HEADER, ...offerFields()] } as const;

/** What a post sets aside in the creator's vault. */
export interface SetAside {
  asset: Hex;
  tokenId: bigint;
  amount: bigint;
}

const LENDER = 0;
const ERC20 = 0;
const ERC721 = 1;

/**
 * The set-aside the protocol's rule names for `p` (`LibOfferCreate.creatorStake`,
 * the same rule `contracts/script/lib/OfferPostCommit.stake` copies):
 * a lender's ERC-20 is its largest amount; a lent NFT is the token (one for
 * an ERC-721, else the quantity); a rental request is the rent for the whole
 * term plus the buffer at `rentalBufferBps`; a borrower's NFT collateral is
 * the token; a borrower's ERC-20 collateral is its largest amount. A
 * carry-over refinance request (which alpha05 does not post) sets aside
 * nothing new and is not covered here.
 */
export function offerSetAside(p: UndatedCreateOfferParams, rentalBufferBps: bigint): SetAside {
  const erc20Loan = Number(p.assetType) === ERC20;
  if (Number(p.offerType) === LENDER) {
    if (erc20Loan) return { asset: p.lendingAsset, tokenId: 0n, amount: p.amountMax === 0n ? p.amount : p.amountMax };
    return { asset: p.lendingAsset, tokenId: p.tokenId, amount: Number(p.assetType) === ERC721 ? 1n : p.quantity };
  }
  if (!erc20Loan) {
    // The rent for the whole term plus the buffer: the app's one rental
    // cost rule, the same sum the protocol takes.
    return { asset: p.prepayAsset, tokenId: 0n, amount: rentalCost(p.amount, p.durationDays, rentalBufferBps, rentalBufferBps).total };
  }
  if (Number(p.collateralAssetType) !== ERC20) {
    return { asset: p.collateralAsset, tokenId: p.collateralTokenId, amount: Number(p.collateralAssetType) === ERC721 ? 1n : p.collateralQuantity };
  }
  return { asset: p.collateralAsset, tokenId: 0n, amount: p.collateralAmountMax === 0n ? p.collateralAmount : p.collateralAmountMax };
}

/** Whether `p` sets aside a rental's prepay, the one case whose amount
 *  needs the protocol's buffer share. */
export function needsRentalBuffer(p: CreateOfferParams): boolean {
  return Number(p.offerType) !== LENDER && Number(p.assetType) !== ERC20;
}

/** The commitment message for `p`, with `nonce` and `deadline`. */
export function offerPostMessage(p: CreateOfferParams, setAside: SetAside, nonce: bigint, deadline: bigint) {
  return {
    nonce,
    deadline,
    setAsideAsset: setAside.asset,
    setAsideTokenId: setAside.tokenId,
    setAsideAmount: setAside.amount,
    ...p,
  };
}

/** The typed data the creator signs, in its vault's domain. */
export function offerPostTypedData(chainId: number, vault: Hex, p: CreateOfferParams, setAside: SetAside, nonce: bigint, deadline: bigint) {
  return {
    domain: { name: VAULT_DOMAIN_NAME, version: VAULT_DOMAIN_VERSION, chainId, verifyingContract: vault },
    types: OFFER_POST_TYPES,
    primaryType: 'OfferPost' as const,
    message: offerPostMessage(p, setAside, nonce, deadline),
  };
}

/** The commitment's EIP-712 struct hash: what a send names. It holds no
 *  domain, so it is the same for every vault; the vault it is sent to is
 *  the one that records it. */
export function offerPostHash(p: UndatedCreateOfferParams, setAside: SetAside, nonce: bigint, deadline: bigint): Hex {
  return hashStruct({ data: offerPostMessage(p, setAside, nonce, deadline), primaryType: 'OfferPost', types: OFFER_POST_TYPES as unknown as Record<string, TypedDataParameter[]> });
}

/** The proof of a commitment the owner's own send named. */
export function sendProof(nonce: bigint, deadline: bigint): VaultProof {
  return { proof: PROOF_SEND, nonce, deadline, sig: '0x' };
}

/** A fresh nonce: random, so no two posts share one. The vault refuses a
 *  commitment it has used, and the hash includes the nonce. */
export function freshNonce(): bigint {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return BigInt(`0x${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`);
}

/**
 * The creator's vault address: the one the factory recorded, or, before the
 * first post, the one the post's own setup step will create (the factory's
 * `getOrCreateUserVault` asked as a simulation from the creator: it creates the
 * vault at a fixed address, so the answer is that address). Throws when
 * neither can be read: a signature in an unknown domain would only be refused.
 */
export async function readCommitVault(c: PublicClient, diamond: Hex, account: Hex): Promise<Hex> {
  const known = await readVault(c, diamond, account);
  if (!/^0x0{40}$/i.test(known)) return known;
  const sim = await c.simulateContract({ address: diamond, abi: VaultFactoryFacetABI as Abi, functionName: 'getOrCreateUserVault', args: [account], account });
  return sim.result as Hex;
}

/** The signature proof for a signed commitment. */
export function signedProof(nonce: bigint, deadline: bigint, sig: Hex): VaultProof {
  return { proof: PROOF_SIG, nonce, deadline, sig };
}

/**
 * Runtime code that answers every call with its own selector, left-aligned
 * in a 32-byte word: `PUSH1 0 CALLDATALOAD PUSH1 e0 SHR PUSH1 e0 SHL
 * PUSH1 0 MSTORE PUSH1 20 PUSH1 0 RETURN`. Each hook the post reaches on
 * the creator's address is answered by returning its own selector:
 * ERC-1271 `isValidSignature` (`0x1626ba7e`, the signature is taken as
 * valid) and the token receipt hook `onERC1155Received` (`0xf23a6e61`). The
 * mint of a position token asks the creator's address nothing.
 */
const ASSUME_VALID_SIGNER = '0x60003560e01c60e01b60005260206000f3' as const;

/** The proof a review's dry run carries: a signature proof whose
 *  signature the override below answers as valid. */
export function assumedProof(deadline: bigint): VaultProof {
  return { proof: PROOF_SIG, nonce: 0n, deadline, sig: '0x' };
}

/** The state override under which the creator's signature is assumed
 *  given, for one simulation only. */
export function assumeSignedOverride(account: Hex): StateOverride {
  return [{ address: account, code: ASSUME_VALID_SIGNER }];
}

/** How a send step proves a commitment: it reads the vault, names the
 *  prompt, then asks the wallet to sign. */
export interface CommitIo<T> {
  chainId: number;
  readVault: () => Promise<Hex>;
  say: () => void;
  sign: (typed: T) => Promise<Hex>;
}

export type ProveIo = CommitIo<ReturnType<typeof offerPostTypedData>>;

export type Proved = { kind: 'proved'; proof: VaultProof } | { kind: 'no-vault'; error: unknown } | { kind: 'not-signed'; error: unknown };

/**
 * The one way a send step proves any vault commitment, good until
 * `deadline`. The vault is read before any prompt, so an unread vault stops
 * with nothing signed; a fresh nonce makes the commitment this step's alone.
 * `typedFor` builds what is signed in that vault's domain.
 */
export async function proveCommitment<T>(io: CommitIo<T>, typedFor: (vault: Hex, nonce: bigint, deadline: bigint) => T, deadline: bigint): Promise<Proved> {
  let vault: Hex;
  try {
    vault = await io.readVault();
  } catch (error) {
    return { kind: 'no-vault', error };
  }
  const nonce = freshNonce();
  io.say();
  try {
    return { kind: 'proved', proof: signedProof(nonce, deadline, await io.sign(typedFor(vault, nonce, deadline))) };
  } catch (error) {
    return { kind: 'not-signed', error };
  }
}

/** The send step's proof of the commitment for `p`, good until `deadline`
 *  (the transaction's own deadline, so the commitment lapses with it). */
export function proveOfferPost(io: ProveIo, p: UndatedCreateOfferParams, rentalBufferBps: bigint, deadline: bigint): Promise<Proved> {
  return proveCommitment(io, (vault, nonce, until) => offerPostTypedData(io.chainId, vault, p, offerSetAside(p, rentalBufferBps), nonce, until), deadline);
}
