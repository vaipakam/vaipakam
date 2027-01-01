/**
 * #3538 — whether a sale of an open loan's collateral failed recently, and
 * when another failure may move the loan to settlement in kind.
 *
 * A liquidation or default whose swap routes all fail moves nothing: the sale
 * is undone and recorded, and only a sale that fails once an earlier failure
 * is old enough opens settlement in kind. `getFallbackGate` reports that
 * record and its time; neither is worked out here.
 */
import type { PublicClient } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { isFunctionDoesNotExistRevert } from '@vaipakam/lib/contractRevert';
import { readLoanLive } from '../contracts/loanLive';
import { LoanStatus } from '../lib/types';

/** `opensAt` is null once the time has come: the next failed sale opens it. */
export type FailedSaleNotice = { opensAt: number | null } | null;

/**
 * The notice for `loanId`, every fact read at one block. Null when nothing is
 * on record, when the loan is not active on the chain (a loan already in
 * settlement keeps its record for a while), or on a Diamond without the read.
 * Any other failure throws, so the page can say it could not check.
 */
export async function readFailedSaleNotice(
  client: PublicClient,
  diamond: `0x${string}`,
  loanId: bigint,
): Promise<FailedSaleNotice> {
  const block = await client.getBlock({ blockTag: 'latest' });
  try {
    const [live, [failedSales, , opensAt]] = await Promise.all([
      readLoanLive(client, diamond, loanId, block.number),
      client.readContract({
        address: diamond,
        abi: DIAMOND_ABI_VIEM,
        functionName: 'getFallbackGate',
        args: [loanId],
        blockNumber: block.number,
      }) as Promise<readonly [bigint, bigint, bigint]>,
    ]);
    if (live.status !== LoanStatus.Active || failedSales === 0n) return null;
    return { opensAt: block.timestamp >= opensAt ? null : Number(opensAt) };
  } catch (e) {
    if (isFunctionDoesNotExistRevert(e)) return null;
    throw e;
  }
}
