/**
 * #4192 — one side's proof, to its own vault, that it agreed to exactly these
 * new terms. The shared `loanChangeCommitment` builds the one value that both
 * the signature and the call are made from, so the two cannot differ. It is a
 * signature in the vault's own EIP-712 domain: it moves nothing, approves
 * nothing and sets nothing aside, and is good once, until its deadline.
 */
import { loanChangeCommitment, type LoanChangeAgreement } from '@vaipakam/lib/loanChangeCommitment';
import { signatureProofTypedData } from '@vaipakam/lib/offerPostCommitment';
import { proveCommitment, type CommitIo, type Proved } from '../post/vaultCommit';

type Hex = `0x${string}`;

/** The typed data the side signs for `a`, in its vault's domain. */
export function changeTypedData(chainId: number, vault: Hex, a: LoanChangeAgreement, nonce: bigint, deadline: bigint) {
  return signatureProofTypedData(loanChangeCommitment(a, { nonce, deadline }), chainId, vault);
}

/** The send step's proof for `a`, good until `deadline`. */
export function proveChange(io: CommitIo<ReturnType<typeof changeTypedData>>, a: LoanChangeAgreement, deadline: bigint): Promise<Proved> {
  return proveCommitment(io, (vault, nonce, until) => changeTypedData(io.chainId, vault, a, nonce, until), deadline);
}
