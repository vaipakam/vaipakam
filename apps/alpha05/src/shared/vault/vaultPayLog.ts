/**
 * #4211 — what a step paid from the vault took from it, read from the
 * transaction's own Diamond logs for this loan and payer:
 * `RepaymentPaidFromVault` (a full or part repayment) and
 * `CollateralAddedFromVault` (a top-up). Nothing of it left the wallet, so
 * the outcome states what left the vault, from the event, never a balance
 * difference another transaction in the block could move.
 */
import { parseEventLogs, type Abi, type Log } from 'viem';
import { AddCollateralFacetABI, VaultRepayFacetABI } from '@vaipakam/contracts/abis';

type Hex = `0x${string}`;

const VAULT_REPAY = VaultRepayFacetABI as Abi;
const ADD_COLLATERAL = AddCollateralFacetABI as Abi;

type Args = Record<string, bigint | boolean | string | undefined>;

function own(logs: readonly Log[], diamond: Hex): Log[] {
  return logs.filter((l) => l.address.toLowerCase() === diamond.toLowerCase());
}

function mine(events: { args: Args }[], loanId: bigint, payer: Hex): Args[] {
  return events.map((e) => e.args).filter((a) => a.loanId === loanId && typeof a.payer === 'string' && a.payer.toLowerCase() === payer.toLowerCase());
}

/** What this transaction's repayment of `loanId` took from `payer`'s vault,
 *  and whether it was the whole repayment; null when it recorded none. */
export function repaidFromVault(logs: readonly Log[], diamond: Hex, loanId: bigint, payer: Hex): { amount: bigint; full: boolean } | null {
  const events = parseEventLogs({ abi: VAULT_REPAY, logs: own(logs, diamond), eventName: 'RepaymentPaidFromVault', strict: false }) as unknown as { args: Args }[];
  const hits = mine(events, loanId, payer).filter((a) => typeof a.amount === 'bigint');
  const last = hits[hits.length - 1];
  return last ? { amount: last.amount as bigint, full: last.fullRepayment === true } : null;
}

/** What this transaction's top-up of `loanId` took from `payer`'s vault;
 *  null when it recorded none. */
export function addedFromVault(logs: readonly Log[], diamond: Hex, loanId: bigint, payer: Hex): bigint | null {
  const events = parseEventLogs({ abi: ADD_COLLATERAL, logs: own(logs, diamond), eventName: 'CollateralAddedFromVault', strict: false }) as unknown as { args: Args }[];
  const hits = mine(events, loanId, payer).filter((a) => typeof a.amount === 'bigint');
  const last = hits[hits.length - 1];
  return last ? (last.amount as bigint) : null;
}
