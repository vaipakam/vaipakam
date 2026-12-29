/**
 * The owner's proof for setting money aside in their own vault outside an
 * offer or a loan (#3379 B3 part 2c-3a): here, a borrowing reserve
 * (`fundBorrowingReserve`). (The lending balance's `LendingBalance`
 * commitment is built by the same shared module; this app does not add to a
 * lending balance.)
 *
 * Each call takes a trailing `VaultProof`: the owner's commitment to exactly
 * what the call sets aside, which the owner's own vault checks before it
 * widens the row the money is held under. The app proves it with a signature
 * in the VAULT's EIP-712 domain (proof kind 1), built by the one shared
 * builder (`@vaipakam/lib/vaultFundingCommitment`). The money still reaches
 * the vault through the Diamond's deposit, on the wallet's exact approval of
 * the Diamond, as before. The signature moves nothing and approves nothing:
 * it is good once, until the transaction's own deadline.
 */
import type { Address, Hex, WalletClient } from 'viem';
import {
  PROOF_SIG,
  randomCommitmentNonce,
  signatureProofTypedData,
  vaultProof,
  type VaultCommitment,
  type VaultProof,
} from '@vaipakam/lib/offerPostCommitment';
import { reserveCommitment, reserveRefillCommitment, type ReserveFund, type ReserveRefillSet } from '@vaipakam/lib/vaultFundingCommitment';
import { assertFiguresReadThroughWallet, type ReadGeneration } from '../chainOnly/walletReads';

export interface SignFundingInput {
  /** The step's starting point (`beginFlow()`), read before its first read. */
  flow: ReadGeneration;
  walletClient: WalletClient;
  owner: Address;
  chainId: number;
  /** The owner's vault (`creatorVaultAddress`). */
  vault: Address;
  /** The commitment's last valid second: the transaction's `validUntil`. */
  deadline: bigint;
}

/** Sign `c` in the vault's domain, as every proof of kind 1 is. */
export async function signCommitment(input: SignFundingInput, c: VaultCommitment): Promise<VaultProof> {
  const td = signatureProofTypedData(c, input.chainId, input.vault);
  assertFiguresReadThroughWallet(input.walletClient, input.flow);
  const sig = (await input.walletClient.signTypedData({
    ...(td as unknown as Parameters<WalletClient['signTypedData']>[0]),
    account: input.owner,
  })) as Hex;
  return vaultProof(c, PROOF_SIG, sig);
}

/** Sign the `Reserve` commitment for `fund` (proof kind 1). */
export function signReserveProof(input: SignFundingInput, fund: ReserveFund): Promise<VaultProof> {
  return signCommitment(input, reserveCommitment(fund, { nonce: randomCommitmentNonce(), deadline: input.deadline }));
}

/** Sign the `ReserveRefill` commitment for `set` (proof kind 1): the rule
 *  `setRefillRule` records. It sets nothing aside (#4534 step 3b). */
export function signRefillProof(input: SignFundingInput, set: ReserveRefillSet): Promise<VaultProof> {
  return signCommitment(input, reserveRefillCommitment(set, { nonce: randomCommitmentNonce(), deadline: input.deadline }));
}
