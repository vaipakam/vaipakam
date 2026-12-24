/**
 * #5015 — what a collateral top-up's own receipt says about the loan's health.
 *
 * Adding a loan's own collateral needs no price. `CollateralAdded` carries the
 * health factor and the loan-to-value after the addition, and carries both as
 * 0 when either could not be read: 0 means unknown there, never a figure.
 */
import { parseEventLogs, type Address, type Log } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';

/** Whether the health of `loanId` was known after the top-up in `logs`. Only
 *  the Diamond's own log counts, and a receipt without one states nothing. */
export function healthKnownAfterTopUp(
  logs: readonly Log[],
  diamond: Address,
  loanId: bigint,
): boolean {
  const added = parseEventLogs({
    abi: DIAMOND_ABI_VIEM,
    eventName: 'CollateralAdded',
    logs: logs.filter((l) => l.address.toLowerCase() === diamond.toLowerCase()) as Log[],
  }) as unknown as { args: { loanId: bigint; newHf: bigint; newLtv: bigint } }[];
  const own = added.find((l) => l.args.loanId === loanId);
  return own !== undefined && own.args.newHf !== 0n && own.args.newLtv !== 0n;
}
