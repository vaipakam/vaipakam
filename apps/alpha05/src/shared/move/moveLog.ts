/** #4533 — what a repayment paid by selling a vault token did, read from the
 *  Diamond's own `RepaidWithVaultAsset` for the loan. */
import { parseEventLogs, type Abi, type Log } from 'viem';
import { VaultAssetRepayFacetABI } from '@vaipakam/contracts/abis';

type Hex = `0x${string}`;

export interface SoldAndRepaid {
  sold: bigint;
  received: bigint;
  repaid: bigint;
  leftover: bigint;
  full: boolean;
}

export function soldAndRepaid(logs: readonly Log[], diamond: Hex, loanId: bigint): SoldAndRepaid | null {
  const own = logs.filter((l) => l.address.toLowerCase() === diamond.toLowerCase());
  const events = parseEventLogs({ abi: VaultAssetRepayFacetABI as Abi, logs: own, eventName: 'RepaidWithVaultAsset' }) as unknown as { args: SoldAndRepaid & { loanId: bigint } }[];
  const e = events.map((x) => x.args).filter((a) => a.loanId === loanId).at(-1);
  return e === undefined ? null : { sold: e.sold, received: e.received, repaid: e.repaid, leftover: e.leftover, full: e.full };
}
