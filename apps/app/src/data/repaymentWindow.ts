/**
 * Whether a loan can still be repaid, on the chain's word (#3640).
 *
 * `LastSaleViewFacet.repaymentWindow(loanId)` is the contract's one rule. It
 * answers two questions, and every repay path asks the one it needs:
 *
 *  - IN FULL ({@link takesWhole}): a loan of tokens until a default or another
 *    close has landed, also after its grace period and in its fallback.
 *  - IN PART ({@link takesPart}): until the grace period ends, and after it
 *    only while the loan can't be closed out for want of a price.
 *
 * No date the app works out can say either, so no path compares dates. The
 * answer is a reading, not a promise: past the grace period a default can land
 * in any block, and the contract asks again when the repayment is paid.
 */
import type { Address, PublicClient } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { graceEndOf, type LoanLive } from '../contracts/loanLive';
import { isFunctionDoesNotExistRevert, readLoanGraceSecondsLive } from '../contracts/preflights';

/** `ILastSaleTypes.RepaymentWindow`, in the contract's order. */
export const WINDOWS = ['none', 'before-grace-end', 'waits-for-price', 'full-only', 'fallback', 'closed'] as const;
export type RepaymentWindow = (typeof WINDOWS)[number];

/** Whether a repayment of the whole debt is taken. */
export const takesWhole = (w: RepaymentWindow): boolean => w !== 'none' && w !== 'closed';

/** Whether a repayment of a part of it is taken. */
export const takesPart = (w: RepaymentWindow): boolean => w === 'before-grace-end' || w === 'waits-for-price';

/** The window at a block, or null on a Diamond without the read. Any other
 *  failure throws, and so does an answer this build has no name for. */
export async function readRepaymentWindow(
  client: PublicClient,
  diamond: Address,
  loanId: number,
  blockNumber?: bigint,
): Promise<RepaymentWindow | null> {
  let raw: unknown;
  try {
    raw = await client.readContract({
      address: diamond,
      abi: DIAMOND_ABI_VIEM,
      functionName: 'repaymentWindow',
      args: [BigInt(loanId)],
      ...(blockNumber === undefined ? {} : { blockNumber }),
    });
  } catch (e) {
    if (isFunctionDoesNotExistRevert(e)) return null;
    throw e;
  }
  const w = WINDOWS[Number(raw)];
  if (w === undefined) throw new Error('unknown repayment window');
  return w;
}

/**
 * What the contract takes for an ERC-20 loan now. A Diamond that predates the
 * read closes both at the end of the grace period, so its answer comes from
 * the live terms.
 */
export async function repaymentTakenNow(opts: {
  client: PublicClient;
  diamond: Address;
  loanId: number;
  live: LoanLive;
  chainNow: bigint;
}): Promise<{ whole: boolean; part: boolean }> {
  const { client, diamond, loanId, live, chainNow } = opts;
  const window = await readRepaymentWindow(client, diamond, loanId);
  if (window !== null) return { whole: takesWhole(window), part: takesPart(window) };
  const graceSec = await readLoanGraceSecondsLive({
    publicClient: client,
    diamondAddress: diamond,
    loan: live,
  });
  const inTime = chainNow <= graceEndOf(live, graceSec, chainNow);
  return { whole: inTime, part: inTime };
}
