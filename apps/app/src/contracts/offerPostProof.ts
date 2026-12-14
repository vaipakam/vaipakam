/**
 * The creator's proof for an offer post (#3379 B3 part 2c, #4557).
 *
 * `createOffer` (and `createTakeoverOffer`) take a trailing `VaultProof`: the
 * creator's commitment to the exact post, which the creator's own vault
 * checks. The app proves it one of two ways, built by the one shared builder
 * (`@vaipakam/lib/offerPostCommitment`):
 *
 * - **signature** — an EIP-712 `OfferPost` signed in the creator's VAULT
 *   domain. The stake still reaches the vault through the Diamond's deposit,
 *   on the wallet's ERC-20 allowance to the Diamond (or its NFT approval), so
 *   this route is one signature prompt more than before;
 * - **Permit2** — a witness transfer with the VAULT as spender: one signature
 *   both proves the commitment and lets the vault pull the stake, so no
 *   allowance to the Diamond is needed. ERC-20 stakes above zero only.
 *
 * The vault must exist before anything is signed, because its address is
 * the signature's domain. A wallet without one creates it first
 * ({@link ensureCreatorVault}: one transaction, which opens nothing).
 */
import type { Address, Hex, PublicClient, WalletClient } from 'viem';
import { useReadContract } from 'wagmi';
import {
  DRY_RUN_SIGNER_CODE,
  PROOF_PERMIT,
  PROOF_SIG,
  dryRunProof,
  offerPostCommitment,
  offerStake,
  permitProofTypedData,
  randomCommitmentNonce,
  signatureProofTypedData,
  vaultProof,
  type CreateOfferParamsLike,
  type OfferStake,
  type VaultProof,
} from '@vaipakam/lib/offerPostCommitment';
import { DIAMOND_ABI_VIEM } from './diamond';
import { PREVIEW_VALID_UNTIL } from './txDeadline';

export type { VaultProof, OfferStake };
export { offerStake };

const ZERO = '0x0000000000000000000000000000000000000000';

/** The creator's vault, or null when the wallet has none yet. */
export async function readCreatorVault(
  publicClient: PublicClient,
  diamond: Address,
  owner: Address,
): Promise<Address | null> {
  const vault = (await publicClient.readContract({
    address: diamond,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'getUserVaultAddress',
    args: [owner],
  })) as Address;
  return vault.toLowerCase() === ZERO ? null : vault;
}

/**
 * The creator's vault, created first when the wallet has none: the signature
 * names the vault, so it has to exist before the post is signed. `create`
 * sends `getOrCreateUserVault(owner)` through the caller's own write (so the
 * caller's progress counter and Terms gate see it); `onPrompt` fires just
 * before that wallet prompt.
 */
export async function ensureCreatorVault(opts: {
  publicClient: PublicClient;
  diamond: Address;
  owner: Address;
  create: () => Promise<unknown>;
  onPrompt?: () => void;
}): Promise<Address> {
  const existing = await readCreatorVault(opts.publicClient, opts.diamond, opts.owner);
  if (existing) return existing;
  opts.onPrompt?.();
  await opts.create();
  const created = await readCreatorVault(opts.publicClient, opts.diamond, opts.owner);
  if (!created) throw new Error('Your vault could not be read after it was created. Try again.');
  return created;
}

export interface SignPostInput {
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
  const sig = (await input.walletClient.signTypedData({
    ...(td as unknown as Parameters<WalletClient['signTypedData']>[0]),
    account: input.owner,
  })) as Hex;
  return vaultProof(c, PROOF_SIG, sig);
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
  const sig = (await input.walletClient.signTypedData({
    ...(td as unknown as Parameters<WalletClient['signTypedData']>[0]),
    account: input.owner,
  })) as Hex;
  return vaultProof(c, PROOF_PERMIT, sig);
}

/** Whether a post's stake can travel by Permit2 (an ERC-20 above zero). */
export function permitCanCarry(stake: OfferStake): boolean {
  return stake.tokenId === 0n && stake.amount > 0n;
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

/**
 * The connected wallet's vault for the prompt roadmap: `undefined` while
 * the read is in flight (or failed), `null` when the wallet has none, so
 * posting will create it first (one more transaction).
 */
export function useCreatorVault(
  chainId: number | undefined,
  diamond: Address | undefined,
  owner: Address | undefined,
): Address | null | undefined {
  const read = useReadContract({
    chainId,
    address: diamond,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'getUserVaultAddress',
    args: owner ? [owner] : undefined,
    query: { enabled: Boolean(chainId && diamond && owner) },
  });
  if (read.data === undefined) return undefined;
  const v = read.data as Address;
  return v.toLowerCase() === ZERO ? null : v;
}
