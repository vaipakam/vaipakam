/**
 * What a due-date message said about a loan, read again just before it goes.
 *
 * A message is assembled from one block, so its parts agree with each other.
 * Messages then go one at a time, so by the time one is sent the loan may have
 * moved on: its borrower position transferred, its due date extended, a plan
 * switched off, the loan closed. This is the one check, shared by the
 * pre-grace warning and the automatic-step notice, that what the message says
 * is still so. Anything else, a failed read included, means it is not sent
 * and not recorded, and the next run assembles it afresh.
 */
import type { Abi, Address } from 'viem';
import {
  AutoLifecycleSettingsFacetABI,
  BorrowingFacetABI,
  LoanClockFacetABI,
} from '@vaipakam/contracts/abis';
import { batchedRead, type BatchResult, type ReadClient } from './batchRead';
import { positionHolderCalls, positionHolderFrom, positionNftForDiamond } from './positionNft';

const SETTINGS_ABI = AutoLifecycleSettingsFacetABI as Abi;
const BORROWING_ABI = BorrowingFacetABI as Abi;
const CLOCK_ABI = LoanClockFacetABI as Abi;

/** What a message says about one loan. A field left out is one the message
 *  does not depend on, and is not read. */
export interface SaidOfLoan {
  loanId: bigint;
  /** The due date. Read through `getDueWindow`, which refuses a loan that is
   *  no longer Active, so a closed loan never confirms. */
  maturity: bigint;
  /** The borrower position and the wallet the message goes to. */
  recipient?: { borrowerTokenId: bigint; holder: Address };
  /** Whether auto-refinance is set for the present holder. */
  refinance?: boolean;
  /** Whether the borrower's automatic extension is set. */
  extend?: boolean;
  /** The borrowing the loan counts in; 0n for none. */
  borrowingId?: bigint;
}

/** What a message says about one borrowing. */
export interface SaidOfBorrowing {
  borrowingId: bigint;
  repayAtDue: boolean;
}

type Check = { call: unknown; holds: (r: unknown) => boolean };

/** Whether everything the message says still holds at the chain's head. One
 *  request, whatever happens; false when any part changed or did not read. */
export async function stillSo(
  client: ReadClient,
  diamond: Address,
  loans: readonly SaidOfLoan[],
  borrowings: readonly SaidOfBorrowing[],
  label: string,
): Promise<boolean> {
  const checks: Check[] = [];
  const on = (abi: Abi, functionName: string, id: bigint, holds: (r: unknown) => boolean) =>
    checks.push({ call: { address: diamond, abi, functionName, args: [id] }, holds });
  const enabledIs = (want: boolean) => (r: unknown) => (r as { enabled: boolean }).enabled === want;

  for (const l of loans) {
    on(CLOCK_ABI, 'getDueWindow', l.loanId, (r) => (r as readonly bigint[])[2] === l.maturity);
    if (l.refinance !== undefined) on(SETTINGS_ABI, 'getAutoRefinanceCaps', l.loanId, enabledIs(l.refinance));
    if (l.extend !== undefined) on(SETTINGS_ABI, 'getAutoExtendBorrowerCaps', l.loanId, enabledIs(l.extend));
    if (l.borrowingId !== undefined) on(BORROWING_ABI, 'borrowingOf', l.loanId, (r) => BigInt(r as bigint) === l.borrowingId);
    if (l.recipient) {
      const { borrowerTokenId, holder } = l.recipient;
      const calls = positionHolderCalls(positionNftForDiamond(diamond), borrowerTokenId);
      const same = (owner: Address, retired: boolean) =>
        positionHolderFrom(owner, retired).toLowerCase() === holder.toLowerCase();
      checks.push({ call: calls.owner, holds: (r) => same(r as Address, false) });
      checks.push({ call: calls.retired, holds: (r) => same(holder, r as boolean) });
    }
  }
  for (const b of borrowings) {
    on(
      BORROWING_ABI,
      'getBorrowing',
      b.borrowingId,
      (r) => Boolean((r as { instructions: { repayAtDue: boolean } }).instructions.repayAtDue) === b.repayAtDue,
    );
  }

  const results: BatchResult[] = await batchedRead(client, checks.map((c) => c.call), `${label} recheck`, undefined, 'unread');
  return checks.every((c, i) => results[i]?.status === 'success' && c.holds(results[i].result));
}
