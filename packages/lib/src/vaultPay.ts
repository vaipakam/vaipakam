/**
 * #4211 — paying a loan step from the payer's own vault instead of the
 * wallet: a full or part repayment (`repayLoanFromVault`,
 * `repayPartialFromVault`) and a collateral top-up (`addCollateralFromVault`).
 *
 * Who may pay from the vault is the contract's rule (`VaultRepayFacet`,
 * `AddCollateralFacet`): an ERC-20 loan, the caller holds its borrower side,
 * and the loan's collateral sits in the caller's own vault (the stored
 * borrower is the caller). When it opens is the outflow policy's one guard,
 * read through `holderStepBlocker(loanId, payer)`: a locked account pays only
 * from a wallet, and a repayment from the vault waits until the borrower side
 * has been held for the withdrawal delay. A top-up waits for nothing but the
 * lock.
 *
 * How much the vault can pay is the owner's own balance only: the
 * depository holding, never more than the balance free of every lien, and,
 * for a protected account, never more than its Ready balance. That is the
 * contract's `LibOwnSpend.available`, read here as the smallest of its three
 * public views.
 *
 * A read that fails is unknown, never a guess: the vault is then not offered,
 * and the wallet stays open. The contract still decides at the send.
 *
 * The rule only: each app reads the facts its own way and words the answer in
 * its own copy.
 */

type Hex = `0x${string}`;

/** Where a payment comes from. */
export type PaySource = 'wallet' | 'vault';

/** Which step the vault would pay: only a repayment owes the wait. */
export type VaultPayStep = 'repay' | 'collateral';

/** `holderStepBlocker`'s codes. */
export const BLOCKER_OPEN = 0;
export const BLOCKER_LOCKED = 1;
export const BLOCKER_NEWLY_HELD = 2;

/** The guard's answer: `opensAt` is when the wait ends (unix seconds), 0
 *  when no holding time is recorded, and for a lock. */
export interface HolderStepBlocker {
  code: number;
  opensAt: bigint;
}

/** The vault's side of a review; each `null` is a read that had no answer. */
export interface VaultPayFacts {
  blocker: HolderStepBlocker | null;
  spendable: bigint | null;
}

/** Whether the vault can pay the step now, and if not, why. */
export type VaultPayAvailability =
  | { kind: 'open' }
  | { kind: 'unread' }
  | { kind: 'notErc20' }
  | { kind: 'notHolder' }
  | { kind: 'collateralElsewhere' }
  | { kind: 'locked' }
  | { kind: 'newlyHeld'; opensAt: bigint }
  | { kind: 'short'; short: bigint };

export interface VaultPayInputs {
  step: VaultPayStep;
  payer: Hex;
  /** The loan's lending asset type (0 = ERC-20). */
  assetType: number;
  /** The borrower side's holder now; `'gone'` when the chain says the token
   *  is no longer an open position, null when unread. */
  holder: Hex | 'gone' | null;
  /** The stored borrower: the owner of the vault that holds the collateral. */
  storedBorrower: Hex;
  /** A top-up moves a running loan's collateral into the holder's vault
   *  before it takes anything (`consolidateToHolder`), so the stored
   *  borrower does not stop it then; a repayment never moves it. */
  consolidates?: boolean;
  facts: VaultPayFacts;
  /** What the step takes now. */
  need: bigint;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * The step's availability from the vault, in the contract's order: the
 * loan's kind, the holder and the collateral's vault (checked by the entry
 * before anything moves), then the guard (the lock first), then the balance.
 * A top-up ignores the newly-held wait.
 */
export function vaultPayAvailability(i: VaultPayInputs): VaultPayAvailability {
  if (i.assetType !== 0) return { kind: 'notErc20' };
  if (i.holder === null) return { kind: 'unread' };
  if (i.holder === 'gone' || !same(i.holder, i.payer)) return { kind: 'notHolder' };
  if (!i.consolidates && !same(i.storedBorrower, i.payer)) return { kind: 'collateralElsewhere' };
  const b = i.facts.blocker;
  if (b === null) return { kind: 'unread' };
  if (b.code === BLOCKER_LOCKED) return { kind: 'locked' };
  if (b.code === BLOCKER_NEWLY_HELD) {
    if (i.step === 'repay') return { kind: 'newlyHeld', opensAt: b.opensAt };
  } else if (b.code !== BLOCKER_OPEN) return { kind: 'unread' };
  if (i.facts.spendable === null) return { kind: 'unread' };
  if (i.facts.spendable < i.need) return { kind: 'short', short: i.need - i.facts.spendable };
  return { kind: 'open' };
}

/** Whether the vault is offered at all on this step: a rental, and a payer
 *  who does not hold the borrower side, are not shown the choice. */
export function vaultPayOffered(a: VaultPayAvailability): boolean {
  return a.kind !== 'notErc20' && a.kind !== 'notHolder';
}

/** What the owner may pay from the vault in `asset` now: the smallest of
 *  the three views the contract's rule is made of. */
export function ownSpendable(holding: bigint, free: bigint, ready: bigint): bigint {
  let m = holding;
  if (free < m) m = free;
  if (ready < m) m = ready;
  return m;
}

/** Whether two reads of the vault's side state the same thing for a review:
 *  the guard's answer and whether the balance covers `need`. */
export function sameVaultPay(a: VaultPayFacts | null, b: VaultPayFacts | null, need: bigint): boolean {
  if (a === null || b === null) return a === b;
  const covered = (f: VaultPayFacts) => (f.spendable === null ? null : f.spendable >= need);
  return a.blocker?.code === b.blocker?.code && a.blocker?.opensAt === b.blocker?.opensAt && covered(a) === covered(b);
}

/** `LibVaipakam.LoanStatus.Active`: the one state a top-up consolidates in. */
const STATUS_ACTIVE = 0;

/** Whether a step on a loan in `status` moves the collateral into the
 *  holder's vault first: a top-up on a running loan. */
export function topUpConsolidates(step: VaultPayStep, status: number): boolean {
  return step === 'collateral' && status === STATUS_ACTIVE;
}
