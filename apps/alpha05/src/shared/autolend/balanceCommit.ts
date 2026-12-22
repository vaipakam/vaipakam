/**
 * #3379 (B3 part 2c-3a) — the owner's `LendingBalance` commitment.
 *
 * `addLendingBalance` now carries a proof that the owner, as the owner of
 * their own vault, agreed to exactly this addition: the lending asset, the
 * amount, and the renewal terms the balance will stand under
 * (`./renewal`). The vault rebuilds the commitment from the call's own
 * arguments, checks the proof against its owner, uses it once, and only
 * then widens the balance's row. Without a valid proof the addition is
 * refused (`CommitmentNotProven`).
 *
 * alpha05 proves it with a signature (proof kind 1) in the vault's own
 * EIP-712 domain, built by the shared builder
 * (`@vaipakam/lib/vaultFundingCommitment`, whose test pins the type string
 * to the contract's `LENDING_BALANCE_TYPE`). It moves nothing and approves
 * nothing; it is good for this one addition, once, until its deadline. A
 * review's dry run assumes it (`../post/vaultCommit` `assumedProof` and
 * `assumeSignedOverride`), so the prompt comes only after the owner decides.
 */
import { signatureProofTypedData } from '@vaipakam/lib/offerPostCommitment';
import { lendingBalanceCommitment, type LendingBalanceAdd } from '@vaipakam/lib/vaultFundingCommitment';
import { proveCommitment, type CommitIo, type Proved } from '../post/vaultCommit';

type Hex = `0x${string}`;

/** The typed data the owner signs for `add`, in its vault's domain. */
export function lendingBalanceTypedData(chainId: number, vault: Hex, add: LendingBalanceAdd, nonce: bigint, deadline: bigint) {
  return signatureProofTypedData(lendingBalanceCommitment(add, { nonce, deadline }), chainId, vault);
}

/** How a send step proves the commitment. */
export type BalanceProveIo = CommitIo<ReturnType<typeof lendingBalanceTypedData>>;

/** The send step's proof for `add`, good until `deadline` (the transaction's
 *  own, so the commitment lapses with it). */
export function proveLendingBalance(io: BalanceProveIo, add: LendingBalanceAdd, deadline: bigint): Promise<Proved> {
  return proveCommitment(io, (vault, nonce, until) => lendingBalanceTypedData(io.chainId, vault, add, nonce, until), deadline);
}
