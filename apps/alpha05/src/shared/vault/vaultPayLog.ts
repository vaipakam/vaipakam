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
import type { CopyAccess } from '../copy/useCopy';
import type { AnchoredReader } from '../tx/anchored';
import type { LegOutcome } from '../tx/outcome';
import { formatUtc } from '../ui/format';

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

/**
 * The finish card's line for a repayment paid from the vault. The amount is
 * the protocol's own record. The review stated a figure for now and one for
 * `by`; no approval caps a vault payment, so one that confirms after `by`
 * takes the protocol's higher figure then, as the review said it may. That is
 * a payment that went through, and the line says when it confirmed. Any other
 * figure outside the two is stated as not known to be right.
 */
export async function repaidFromVaultLeg(
  p: { logs: readonly Log[]; diamond: Hex; loanId: bigint; payer: Hex; repaid: boolean; low: bigint; high: bigint; by: bigint },
  at: AnchoredReader,
  say: { amount: (v: bigint) => string; exact: (v: bigint) => string },
  copy: Pick<CopyAccess, 'text' | 'format'>,
): Promise<LegOutcome> {
  const { text, format } = copy;
  const paid = repaidFromVault(p.logs, p.diamond, p.loanId, p.payer)?.amount ?? null;
  if (paid === null) return { status: p.repaid ? 'unknown' : 'not-done', label: text('vaultPay.legPaidUnread'), reason: text('vaultPay.paidUnread') };
  const label = format('vaultPay.legPaid', { amount: say.amount(paid) });
  if (paid >= p.low && paid <= p.high) return { status: 'done', label };
  const confirmedAt = paid > p.high ? await at.read((c, b) => c.getBlock({ ...b })).then((x) => x.timestamp, () => null) : null;
  if (confirmedAt !== null && confirmedAt > p.by) return { status: 'done', label: format('vaultPay.legPaidLate', { amount: say.amount(paid), time: formatUtc(Number(p.by)) }) };
  return { status: 'unknown', label, reason: format('vaultPay.paidOther', { amount: say.exact(paid), now: say.exact(p.low), by: say.exact(p.high) }) };
}
