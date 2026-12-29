/**
 * #3640 — whether a loan may still be repaid, in full or in part, as the
 * protocol answers it (`repaymentWindow`).
 *
 * A token loan is repaid in full until a default or another close lands, also
 * after its grace period, and in part up to the grace end. A loan priced at
 * opening takes part payments after that too while a close-out cannot price
 * one of its assets, or while its last sale runs. Either can end in any block, so nothing here is worked out from a date: a page offers a repayment
 * on this answer, and the protocol checks again when it is sent.
 */
import type { Abi, PublicClient } from 'viem';
import { LastSaleViewFacetABI } from '@vaipakam/contracts/abis';
import { refusalFromError } from '../eligibility/refusal';
import type { RepayWindow } from '../eligibility/repay';
import { isContractAnswer } from '../reads/answer';

type Hex = `0x${string}`;

const VIEW = LastSaleViewFacetABI as Abi;

/** `ILastSale.RepaymentWindow`, in its order. */
const WINDOWS = ['none', 'beforeGraceEnd', 'waitsForPrice', 'fullOnly', 'fallback', 'closed'] as const satisfies readonly RepayWindow[];

/** The protocol's answer; `byDate` where this network's contracts have no
 *  such wait, so the grace end alone decides; null when it could not be read. */
export async function readRepayWindow(c: PublicClient, diamond: Hex, loanId: bigint, blockNumber?: bigint): Promise<RepayWindow | null> {
  try {
    const answer = (await c.readContract({ address: diamond, abi: VIEW, functionName: 'repaymentWindow', args: [loanId], blockNumber })) as number;
    return WINDOWS[Number(answer)] ?? null;
  } catch (e) {
    if (!isContractAnswer(e)) throw e;
    return refusalFromError(e).code === 'FunctionDoesNotExist' ? 'byDate' : null;
  }
}

type WindowFacts = { graceEnd: bigint | null; repayWindow: RepayWindow | null };

/** The last moment a part payment is quoted at: the grace end, unless the
 *  loan is past it and still takes one, when no date ends that. */
export function partCap(f: WindowFacts): bigint | null {
  return f.repayWindow === 'waitsForPrice' ? null : f.graceEnd;
}

/** The last moment a full repayment is quoted at: none, since only a default
 *  or another close ends it; the grace end where the network goes by date. */
export function fullCap(f: WindowFacts): bigint | null {
  return f.repayWindow === 'byDate' || f.repayWindow === 'closed' ? f.graceEnd : null;
}
