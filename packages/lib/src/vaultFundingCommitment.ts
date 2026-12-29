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
  NO_STAKE,
  VAULT_COMMITMENT_HEADER_FIELDS,
  type CommitmentWindow,
  type VaultCommitment,
} from './offerPostCommitment';

/** `LibVaultCommitmentTypes.KIND_LENDING_BALANCE` / `KIND_RESERVE`. */
export const KIND_LENDING_BALANCE = 5;
export const KIND_RESERVE = 6;
/** `LibVaultCommitmentTypes.KIND_RESERVE_REFILL` (#4534 step 3b). */
export const KIND_RESERVE_REFILL = 8;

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

/** EIP-712 types of the reserve refill rule (#4534 step 3b). */
export const RESERVE_REFILL_TYPES = {
  ReserveRefill: [
    ...VAULT_COMMITMENT_HEADER_FIELDS,
    { name: 'borrowingId', type: 'uint256' },
    { name: 'asset', type: 'address' },
    { name: 'triggerHf', type: 'uint256' },
    { name: 'targetHf', type: 'uint256' },
    { name: 'floor', type: 'uint256' },
    { name: 'maxPerRefill', type: 'uint256' },
    { name: 'maxPerWindow', type: 'uint256' },
    { name: 'endsAt', type: 'uint64' },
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

/** The rule `setRefillRule` records (`ReserveRefillFacet.RefillRuleInput`).
 *  Health factors are 1e18-scaled, amounts in the reserve asset's units. */
export interface RefillRule {
  /** A refill is due for loans below this health factor. */
  triggerHf: bigint;
  /** It sets aside what brings them to this one. */
  targetHf: bigint;
  /** The free balance of the asset the owner keeps. */
  floor: bigint;
  maxPerRefill: bigint;
  /** The most over 24 hours, for the asset, across the vault's borrowings. */
  maxPerWindow: bigint;
  /** Unix seconds; the rule ends after it. */
  endsAt: bigint;
}

/** What `setRefillRule` covers. `asset` is the borrowing's collateral-reserve
 *  asset as the protocol reads it: the pair's collateral, or on a basket
 *  borrowing the leg its owner named. */
export interface ReserveRefillSet {
  borrowingId: bigint;
  asset: Address;
  rule: RefillRule;
}

const NO_ASSET = '0x0000000000000000000000000000000000000000' as const;

/** The commitment for `setRefillRule(borrowingId, rule, proof)`. It sets
 *  nothing aside, so its header is empty; a signature proves it (the call
 *  refuses a Permit2 proof, which would pull from the wallet). */
export function reserveRefillCommitment(set: ReserveRefillSet, window: CommitmentWindow): VaultCommitment {
  return {
    primaryType: 'ReserveRefill',
    types: RESERVE_REFILL_TYPES,
    message: {
      nonce: window.nonce,
      deadline: window.deadline,
      setAsideAsset: NO_ASSET,
      setAsideTokenId: 0n,
      setAsideAmount: 0n,
      borrowingId: set.borrowingId,
      asset: set.asset,
      triggerHf: set.rule.triggerHf,
      targetHf: set.rule.targetHf,
      floor: set.rule.floor,
      maxPerRefill: set.rule.maxPerRefill,
      maxPerWindow: set.rule.maxPerWindow,
      endsAt: set.rule.endsAt,
    },
    stake: NO_STAKE,
  };
}

/** The `setRefillRule` arguments before the proof, in the call's order. */
export function reserveRefillArgs(set: ReserveRefillSet) {
  return [set.borrowingId, set.rule] as const;
}
