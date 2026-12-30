/**
 * One side's agreement to new terms for an open loan (#4192), as the owner
 * proves it to their own vault. The one builder for every app and test harness
 * that sends `agreeLoanChange`.
 *
 * The header names no asset and no amount: an agreement sets nothing aside.
 * What may leave the borrower side's vault at the change is `maxPayment`,
 * which the OWNER reads and confirms; the lender's side pays nothing and
 * states 0. `loanMark` is the loan's two position tokens as they stand
 * (`getLoanChange`): when either changes hands the agreement ends.
 *
 * Proven by the owner's own call or a signature in the vault's domain. A
 * Permit2 proof does not apply, because nothing is transferred.
 *
 * The type string is pinned to `LibVaultCommitmentTypes.LOAN_CHANGE_TYPE` by
 * this module's test.
 */
import { zeroAddress, type Hex } from 'viem';
import {
  NO_STAKE,
  VAULT_COMMITMENT_HEADER_FIELDS,
  type CommitmentWindow,
  type VaultCommitment,
} from './offerPostCommitment';

/** `LibVaultCommitmentTypes.KIND_LOAN_CHANGE`. */
export const KIND_LOAN_CHANGE = 9;

/** `LibLoanConsent.MAX_STANDING`: the longest an agreement may stand. */
export const LOAN_CHANGE_MAX_STANDING_SECONDS = 14n * 86_400n;

/** EIP-712 types of the loan-change commitment. */
export const LOAN_CHANGE_TYPES = {
  LoanChange: [
    ...VAULT_COMMITMENT_HEADER_FIELDS,
    { name: 'loanId', type: 'uint256' },
    { name: 'lenderSide', type: 'bool' },
    { name: 'rateBps', type: 'uint256' },
    { name: 'addedDays', type: 'uint256' },
    { name: 'loanMark', type: 'bytes32' },
    { name: 'until', type: 'uint64' },
    { name: 'maxPayment', type: 'uint256' },
    { name: 'rateFarFromAverageAcknowledged', type: 'bool' },
  ],
} as const;

/** The `agreeLoanChange` arguments the commitment covers. */
export interface LoanChangeAgreement {
  loanId: bigint;
  lenderSide: boolean;
  /** The rate from the change on. */
  rateBps: bigint;
  /** Whole days the due date moves later; 0 = it stays. */
  addedDays: bigint;
  loanMark: Hex;
  /** Unix seconds: the last moment the agreement counts. */
  until: bigint;
  /** The most that may leave the borrower side's vault; 0 on the lender's. */
  maxPayment: bigint;
  rateFarFromAverageAcknowledged: boolean;
}

/** The commitment for `agreeLoanChange(loanId, lenderSide, terms, limits,
 *  proof)`. */
export function loanChangeCommitment(a: LoanChangeAgreement, window: CommitmentWindow): VaultCommitment {
  return {
    primaryType: 'LoanChange',
    types: LOAN_CHANGE_TYPES,
    message: {
      nonce: window.nonce,
      deadline: window.deadline,
      setAsideAsset: zeroAddress,
      setAsideTokenId: 0n,
      setAsideAmount: 0n,
      loanId: a.loanId,
      lenderSide: a.lenderSide,
      rateBps: a.rateBps,
      addedDays: a.addedDays,
      loanMark: a.loanMark,
      until: a.until,
      maxPayment: a.maxPayment,
      rateFarFromAverageAcknowledged: a.rateFarFromAverageAcknowledged,
    },
    stake: NO_STAKE,
  };
}

/** The `agreeLoanChange` arguments before the proof, in the call's order. */
export function loanChangeArgs(a: LoanChangeAgreement) {
  return [
    a.loanId,
    a.lenderSide,
    { rateBps: a.rateBps, addedDays: a.addedDays, loanMark: a.loanMark },
    { until: a.until, maxPayment: a.maxPayment, rateFarFromAverageAcknowledged: a.rateFarFromAverageAcknowledged },
  ] as const;
}
