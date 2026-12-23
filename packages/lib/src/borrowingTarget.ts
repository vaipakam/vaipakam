/**
 * #3808 / #4537 — which borrowing an owner's reserve or instruction step acts
 * on. The one rule for every signature and call that names a
 * `(borrowingId, loanId)` pair: the reserves a loan's payments draw, the
 * collateral reserve, its named leg and the standing instructions.
 */
import type { Address, PublicClient } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';

/**
 * @notice The pair a step sends for what was reviewed. The contract takes
 *         exactly one of the two (`BorrowingOrLoanRequired`). A borrowing the
 *         review showed is named itself, so the step acts on that one
 *         wherever the loan counts by then. Only a loan that counts in none
 *         (0) is named as the loan, which opens a borrowing for it.
 */
export function borrowingTarget(borrowingId: bigint, loanId: bigint): readonly [borrowingId: bigint, loanId: bigint] {
  return borrowingId !== 0n ? [borrowingId, 0n] : [0n, loanId];
}

/**
 * @notice Whether `loanId` still counts in the borrowing the review showed
 *         (0 = in none). Asked right before a signature: a loan named as the
 *         loan joins whichever borrowing it counts in when the call runs, and
 *         a borrowing named itself no longer helps a loan that has left it.
 *         Throws when the chain does not answer.
 */
export async function borrowingUnchanged(
  client: Pick<PublicClient, 'readContract'>,
  diamond: Address,
  loanId: bigint,
  reviewed: bigint,
): Promise<boolean> {
  const now = (await client.readContract({ address: diamond, abi: DIAMOND_ABI_VIEM, functionName: 'borrowingOf', args: [loanId] } as never)) as bigint;
  return BigInt(now) === reviewed;
}
