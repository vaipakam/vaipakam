/**
 * The creator's proof for an offer post (#3379 B3 part 2c, #4557).
 *
 * `createOffer` (and `createTakeoverOffer`) take a trailing `VaultProof`: the
 * creator's commitment to the exact post, which the creator's own vault
 * checks. The app proves it one of three ways, built by the one shared builder
 * (`@vaipakam/lib/offerPostCommitment`):
 *
 * - **signature** — an EIP-712 `OfferPost` signed in the creator's VAULT
 *   domain. The stake still reaches the vault through the Diamond's deposit,
 *   on the wallet's ERC-20 allowance to the Diamond; an NFT must already be
 *   free in the vault;
 * - **the send** — the owner sends the NFT from the wallet to its vault and
 *   that send names the commitment (`nftSend.ts`), so nothing is signed;
 * - **Permit2** — a witness transfer with the VAULT as spender: one signature
 *   both proves the commitment and lets the vault pull the stake, so no
 *   allowance to the Diamond is needed. ERC-20 stakes above zero only.
 *
 * The signature names the creator's vault, which need not exist yet: its
 * address is fixed (CREATE2 by the Diamond, salted by the owner), and
 * `createOffer` creates it in the same transaction before the vault checks
 * the proof. So a first-time creator posts in one transaction, never a
 * separate vault-creation step ({@link creatorVaultAddress}).
 */
import type { Abi, Address, Hex, PublicClient, WalletClient } from 'viem';
import { VaultBeaconABI } from '@vaipakam/contracts/abis';
import {
  DRY_RUN_SIGNER_CODE,
  PROOF_PERMIT,
  PROOF_SEND,
  PROOF_SIG,
  commitmentHash,
  dryRunProof,
  offerPostCommitment,
  offerStake,
  permitCanCarry,
  permitProofTypedData,
  predictVaultAddress,
  randomCommitmentNonce,
  signatureProofTypedData,
  vaultProof,
  type CreateOfferParamsLike,
  type OfferPostCommitment,
  type OfferStake,
  type VaultProof,
} from '@vaipakam/lib/offerPostCommitment';
import { assertFiguresReadThroughWallet, type ReadGeneration } from '../chainOnly/walletReads';
import { runStepCheck } from './approvalFlow';
import { DIAMOND_ABI_VIEM } from './diamond';
import { PREVIEW_VALID_UNTIL } from './txDeadline';

export type { VaultProof, OfferStake };
export { offerStake, permitCanCarry };

const ZERO = '0x0000000000000000000000000000000000000000';

/**
 * The creator's vault address, which the post is signed against: the vault
 * the Diamond records for the owner, or, for a wallet without one, the
 * address `createOffer` will create it at (the beacon proxy's CREATE2
 * address, salted by the owner; `predictVaultAddress`). Never sends
 * anything.
 */
export async function creatorVaultAddress(
  publicClient: PublicClient,
  diamond: Address,
  owner: Address,
): Promise<Address> {
  const recorded = (await publicClient.readContract({
    address: diamond,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'getUserVaultAddress',
    args: [owner],
  })) as Address;
  if (recorded.toLowerCase() !== ZERO) return recorded;
  const beacon = (await publicClient.readContract({
    address: diamond,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'getVaultBeacon',
  })) as Address;
  if (beacon.toLowerCase() === ZERO) {
    throw new Error('This network has no vault code set, so a post cannot be signed yet.');
  }
  const initCodeHash = (await publicClient.readContract({
    address: beacon,
    abi: VaultBeaconABI as Abi,
    functionName: 'PROXY_INIT_CODE_HASH',
  })) as Hex;
  return predictVaultAddress(diamond, owner, initCodeHash);
}

export interface SignPostInput {
  /** The step's starting point (`beginFlow()`), read before its first read. */
  flow: ReadGeneration;
  walletClient: WalletClient;
  owner: Address;
  chainId: number;
  vault: Address;
  /** The exact `createOffer` payload that will be sent. */
  params: CreateOfferParamsLike;
  /** What the post sets aside (`offerStake`). */
  stake: OfferStake;
  /** The commitment's last valid second: the transaction's `validUntil`. */
  deadline: bigint;
  /** Set for `createTakeoverOffer`: the loan the offer takes over. */
  takeoverLoanId?: bigint;
}

/** Sign the post in the creator's vault domain (proof kind 1). */
export async function signOfferPostProof(input: SignPostInput): Promise<VaultProof> {
  const c = offerPostCommitment(
    input.params,
    input.stake,
    { nonce: randomCommitmentNonce(), deadline: input.deadline },
    input.takeoverLoanId,
  );
  const td = signatureProofTypedData(c, input.chainId, input.vault);
  await runStepCheck(input.flow);
  assertFiguresReadThroughWallet(input.walletClient, input.flow);
  const sig = (await input.walletClient.signTypedData({
    ...(td as unknown as Parameters<WalletClient['signTypedData']>[0]),
    account: input.owner,
  })) as Hex;
  return vaultProof(c, PROOF_SIG, sig);
}

/**
 * The commitment for a post whose NFT the owner's own send brings in, with
 * the proof the post then carries (proof kind 2) and the hash the send names.
 */
export function sendOfferPostCommitment(
  params: CreateOfferParamsLike,
  stake: OfferStake,
  deadline: bigint,
): { commitment: OfferPostCommitment; hash: Hex; proof: VaultProof } {
  const commitment = offerPostCommitment(params, stake, { nonce: randomCommitmentNonce(), deadline });
  return { commitment, hash: commitmentHash(commitment), proof: vaultProof(commitment, PROOF_SEND, '0x') };
}

/**
 * Sign the post as a Permit2 witness transfer with the vault as spender
 * (proof kind 3): the vault pulls the stake itself. The wallet must hold a
 * standing token approval to Permit2 covering `stake.amount`.
 */
export async function signOfferPostPermitProof(input: SignPostInput): Promise<VaultProof> {
  const c = offerPostCommitment(
    input.params,
    input.stake,
    { nonce: randomCommitmentNonce(), deadline: input.deadline },
    input.takeoverLoanId,
  );
  const td = permitProofTypedData(c, input.chainId, input.vault);
  await runStepCheck(input.flow);
  assertFiguresReadThroughWallet(input.walletClient, input.flow);
  const sig = (await input.walletClient.signTypedData({
    ...(td as unknown as Parameters<WalletClient['signTypedData']>[0]),
    account: input.owner,
  })) as Hex;
  return vaultProof(c, PROOF_PERMIT, sig);
}

/**
 * The proof argument for a READ-ONLY dry run of a post not yet signed. Pair
 * it with {@link dryRunStateOverride} for the creator, which answers the
 * vault's signature check, so the dry run reaches every check after the
 * proof (the lien, the book bounds, the Terms rule). Never sent.
 */
export const PREVIEW_PROOF: VaultProof = dryRunProof({ nonce: 1n, deadline: PREVIEW_VALID_UNTIL });

/** The `eth_call` state override that stands in for the creator's signature
 *  during a dry run (see {@link PREVIEW_PROOF}). */
export function dryRunStateOverride(creator: Address) {
  return [{ address: creator, code: DRY_RUN_SIGNER_CODE }] as const;
}
