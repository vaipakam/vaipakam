/**
 * #3379 (B3 part 2c-3a) — the owner's `Reserve` commitment for adding to a
 * basket loan's top-up reserve.
 *
 * `fundBorrowingReserve` carries a proof that the owner, as the owner of
 * their own vault, agreed to exactly this addition. The vault rebuilds the
 * commitment from the call's own arguments and from the asset the protocol
 * reads for the reserve. On a basket borrowing that is the leg the owner
 * named (`setReserveLeg`), never the loan's single collateral asset, which a
 * basket leaves empty. The borrowing and the loan are signed as the call
 * names them. The shared `topUpFund` builds that one value for both the
 * signature and the call, so the two cannot differ.
 *
 * It is a signature in the vault's own EIP-712 domain, built by the shared
 * builder (`@vaipakam/lib/vaultFundingCommitment`). It moves nothing and
 * approves nothing, and is good once, until its deadline.
 */
import { signatureProofTypedData } from '@vaipakam/lib/offerPostCommitment';
import { reserveCommitment, type ReserveFund } from '@vaipakam/lib/vaultFundingCommitment';
import { proveCommitment, type CommitIo, type Proved } from '../post/vaultCommit';

type Hex = `0x${string}`;

/** The typed data the owner signs for `fund`, in its vault's domain. */
export function reserveTypedData(chainId: number, vault: Hex, fund: ReserveFund, nonce: bigint, deadline: bigint) {
  return signatureProofTypedData(reserveCommitment(fund, { nonce, deadline }), chainId, vault);
}

/** The send step's proof for `fund`, good until `deadline`. */
export function proveReserve(io: CommitIo<ReturnType<typeof reserveTypedData>>, fund: ReserveFund, deadline: bigint): Promise<Proved> {
  return proveCommitment(io, (vault, nonce, until) => reserveTypedData(io.chainId, vault, fund, nonce, until), deadline);
}
