/**
 * One side's proof, to its own vault, of its agreement to new terms for a
 * loan (#4192): the `LoanChange` commitment signed in the vault's EIP-712
 * domain (proof kind 1), built by the one shared builder
 * (`@vaipakam/lib/loanChangeCommitment`). The signature moves nothing and
 * sets nothing aside: it is good once, until the transaction's own deadline.
 */
import type { VaultProof } from '@vaipakam/lib/offerPostCommitment';
import { randomCommitmentNonce } from '@vaipakam/lib/offerPostCommitment';
import { loanChangeCommitment, type LoanChangeAgreement } from '@vaipakam/lib/loanChangeCommitment';
import { signCommitment, type SignFundingInput } from './vaultFundingProof';

/** Sign the `LoanChange` commitment for `agreement`. */
export function signLoanChangeProof(input: SignFundingInput, agreement: LoanChangeAgreement): Promise<VaultProof> {
  return signCommitment(input, loanChangeCommitment(agreement, { nonce: randomCommitmentNonce(), deadline: input.deadline }));
}
