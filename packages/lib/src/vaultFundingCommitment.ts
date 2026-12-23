/**
 * The owner's commitments for setting money aside in their own vault outside
 * an offer or a loan (#3379 B3 part 2c-3a): adding to a lending balance and
 * funding a borrowing reserve. The one builder for every app and test
 * harness that sends `addLendingBalance` or `fundBorrowingReserve`.
 *
 * Each call takes a trailing `VaultProof`; the caller's own vault rebuilds
 * the commitment from the call's arguments, checks the proof against its
 * owner, uses it once, and only then widens the row the money is held under.
 * A copy here that drifts is refused by the vault, never accepted on other
 * terms. The type strings are pinned to the contract's own
 * (`LibVaultCommitmentTypes.LENDING_BALANCE_TYPE`, `RESERVE_TYPE`) by this
 * module's test.
 *
 * - `LendingBalance`: the header names the lending asset and the amount
 *   added (token id 0), then the renewal terms the balance will stand under:
 *   `renewCeiling`, the most the amount set aside plus what its loans still
 *   owe may reach by keeper renewals of what those loans return (0 = no
 *   renewal; the OWNER types it, an app never fills it in); `renewInterest`,
 *   whether returned interest may be renewed as well as principal; and
 *   `renewUntil`, when renewals end. The terms are recorded; no renewal is
 *   checked against them yet (#4900).
 * - `Reserve`: the header names the reserve's asset (the borrowing's lending
 *   asset for the payment reserve, its collateral asset for the collateral
 *   reserve) and the amount added (token id 0), then the borrowing as the
 *   call names it (`borrowingId`, or 0 and a `loanId`) and the reserve kind.
 *
 * Both are proven with the proof builders of `offerPostCommitment`
 * (a signature in the vault's domain, or a Permit2 witness transfer with the
 * vault as spender), which take any {@link VaultCommitment}.
 */
import type { Address } from 'viem';
import {
  VAULT_COMMITMENT_HEADER_FIELDS,
  type CommitmentWindow,
  type VaultCommitment,
} from './offerPostCommitment';

/** `LibVaultCommitmentTypes.KIND_LENDING_BALANCE` / `KIND_RESERVE`. */
export const KIND_LENDING_BALANCE = 5;
export const KIND_RESERVE = 6;

/** The reserve kinds (`StandingInstructionFacet`): the payment reserve (the
 *  lending asset) and the collateral reserve (the collateral asset). */
export const RESERVE_PAYMENT = 0;
export const RESERVE_COLLATERAL = 1;

/** EIP-712 types of the lending-balance commitment. */
export const LENDING_BALANCE_TYPES = {
  LendingBalance: [
    ...VAULT_COMMITMENT_HEADER_FIELDS,
    { name: 'renewCeiling', type: 'uint256' },
    { name: 'renewInterest', type: 'bool' },
    { name: 'renewUntil', type: 'uint64' },
  ],
} as const;

/** EIP-712 types of the borrowing-reserve commitment. */
export const RESERVE_TYPES = {
  Reserve: [
    ...VAULT_COMMITMENT_HEADER_FIELDS,
    { name: 'borrowingId', type: 'uint256' },
    { name: 'loanId', type: 'uint256' },
    { name: 'reserveKind', type: 'uint8' },
  ],
} as const;

/** The renewal terms a lending balance stands under, as the owner set them.
 *  `ceiling` 0 means no renewal. */
export interface RenewalTerms {
  ceiling: bigint;
  interest: boolean;
  /** Unix seconds; 0 with a zero ceiling. */
  until: bigint;
}

/** No renewal: what a balance added without renewal terms signs. */
export const NO_RENEWAL: RenewalTerms = { ceiling: 0n, interest: false, until: 0n };

/** The `addLendingBalance` arguments the commitment covers. */
export interface LendingBalanceAdd {
  lendingAsset: Address;
  amount: bigint;
  renewal: RenewalTerms;
}

/** The commitment for `addLendingBalance(lendingAsset, amount, ceiling,
 *  interest, until, proof)`. */
export function lendingBalanceCommitment(add: LendingBalanceAdd, window: CommitmentWindow): VaultCommitment {
  return {
    primaryType: 'LendingBalance',
    types: LENDING_BALANCE_TYPES,
    message: {
      nonce: window.nonce,
      deadline: window.deadline,
      setAsideAsset: add.lendingAsset,
      setAsideTokenId: 0n,
      setAsideAmount: add.amount,
      renewCeiling: add.renewal.ceiling,
      renewInterest: add.renewal.interest,
      renewUntil: add.renewal.until,
    },
    stake: { asset: add.lendingAsset, erc20: true, tokenId: 0n, amount: add.amount },
  };
}

/** The `addLendingBalance` arguments before the proof, in the call's order. */
export function lendingBalanceArgs(add: LendingBalanceAdd) {
  return [add.lendingAsset, add.amount, add.renewal.ceiling, add.renewal.interest, add.renewal.until] as const;
}

/** The `fundBorrowingReserve` arguments the commitment covers. `asset` is
 *  the reserve's asset, which the protocol reads from the borrowing (the
 *  lending asset for the payment reserve, the collateral for the other). */
export interface ReserveFund {
  asset: Address;
  amount: bigint;
  borrowingId: bigint;
  loanId: bigint;
  kind: number;
}

/** The commitment for `fundBorrowingReserve(borrowingId, loanId, kind,
 *  amount, proof)`. */
export function reserveCommitment(fund: ReserveFund, window: CommitmentWindow): VaultCommitment {
  return {
    primaryType: 'Reserve',
    types: RESERVE_TYPES,
    message: {
      nonce: window.nonce,
      deadline: window.deadline,
      setAsideAsset: fund.asset,
      setAsideTokenId: 0n,
      setAsideAmount: fund.amount,
      borrowingId: fund.borrowingId,
      loanId: fund.loanId,
      reserveKind: fund.kind,
    },
    stake: { asset: fund.asset, erc20: true, tokenId: 0n, amount: fund.amount },
  };
}

/** The `fundBorrowingReserve` arguments before the proof, in the call's order. */
export function reserveArgs(fund: ReserveFund) {
  return [fund.borrowingId, fund.loanId, fund.kind, fund.amount] as const;
}
