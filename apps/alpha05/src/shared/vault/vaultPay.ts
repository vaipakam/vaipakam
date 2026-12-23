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
 */
import type { Abi, PublicClient } from 'viem';
import { LoanFacetABI, ReadyBalanceFacetABI, VaultDepositoryFacetABI, VaultOutflowFacetABI } from '@vaipakam/contracts/abis';
import type { CopyAccess } from '../copy/useCopy';
import { readLiveHolderOrNull } from '../positions/positionNft';
import { answerOrNull } from '../reads/answer';
import { formatUtc } from '../ui/format';

type Hex = `0x${string}`;

const DEPOSITORY = VaultDepositoryFacetABI as Abi;
const READY = ReadyBalanceFacetABI as Abi;
const OUTFLOW = VaultOutflowFacetABI as Abi;
const LOAN = LoanFacetABI as Abi;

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
  /** The borrower side's holder now; null when unread. */
  holder: Hex | null;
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
  if (!same(i.holder, i.payer)) return { kind: 'notHolder' };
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

/** Why the vault cannot pay the step, in words; null when it can. */
export function vaultPayNote(a: VaultPayAvailability, copy: Pick<CopyAccess, 'text' | 'format'>, amountText: (v: bigint) => string): string | null {
  const { text, format } = copy;
  switch (a.kind) {
    case 'open':
      return null;
    case 'notErc20':
      return text('vaultPay.notErc20');
    case 'notHolder':
      return text('vaultPay.notHolder');
    case 'unread':
      return text('vaultPay.unread');
    case 'locked':
      return text('vaultPay.locked');
    case 'collateralElsewhere':
      return text('vaultPay.collateralElsewhere');
    case 'newlyHeld':
      return a.opensAt === 0n ? text('vaultPay.newlyHeldNoTime') : format('vaultPay.newlyHeld', { time: formatUtc(Number(a.opensAt)) });
    case 'short':
      return format('vaultPay.short', { amount: amountText(a.short) });
  }
}

/** What the owner may pay from the vault in `asset` now: the smallest of
 *  the three views the contract's rule is made of. */
export function ownSpendable(holding: bigint, free: bigint, ready: bigint): bigint {
  let m = holding;
  if (free < m) m = free;
  if (ready < m) m = ready;
  return m;
}

/**
 * The vault's side of a review for `payer` on `loanId` in `asset`, at
 * `blockNumber` when given. A revert (a Diamond without the route, say) is
 * an unread fact; a source that fails throws, so the own rail moves on.
 */
export async function readVaultPayFacts(c: PublicClient, diamond: Hex, loanId: bigint, payer: Hex, asset: Hex, blockNumber?: bigint): Promise<VaultPayFacts> {
  const at = blockNumber === undefined ? {} : { blockNumber };
  const [blocker, holding, free, ready] = await Promise.all([
    answerOrNull(c.readContract({ address: diamond, abi: OUTFLOW, functionName: 'holderStepBlocker', args: [loanId, payer], ...at }) as Promise<readonly [number | bigint, bigint]>),
    answerOrNull(c.readContract({ address: diamond, abi: DEPOSITORY, functionName: 'getDepositoryHolding', args: [payer, asset, 0n], ...at }) as Promise<bigint>),
    answerOrNull(c.readContract({ address: diamond, abi: DEPOSITORY, functionName: 'freeHolding', args: [payer, 0, asset, 0n], ...at }) as Promise<bigint>),
    answerOrNull(c.readContract({ address: diamond, abi: READY, functionName: 'readySpendable', args: [payer, asset], ...at }) as Promise<bigint>),
  ]);
  return {
    blocker: blocker === null ? null : { code: Number(blocker[0]), opensAt: blocker[1] },
    spendable: holding === null || free === null || ready === null ? null : ownSpendable(holding, free, ready),
  };
}

/** Whether two reads of the vault's side state the same thing for a review:
 *  the guard's answer and whether the balance covers `need`. */
export function sameVaultPay(a: VaultPayFacts | null, b: VaultPayFacts | null, need: bigint): boolean {
  if (a === null || b === null) return a === b;
  const covered = (f: VaultPayFacts) => (f.spendable === null ? null : f.spendable >= need);
  return a.blocker?.code === b.blocker?.code && a.blocker?.opensAt === b.blocker?.opensAt && covered(a) === covered(b);
}

/**
 * The live gate before a step paid from the vault: the loan, its borrower
 * side's holder and the vault's side, all read again now, at `blockNumber`
 * when given, and judged by the one rule above. A source that fails throws.
 */
export async function readVaultPayLive(
  c: PublicClient,
  diamond: Hex,
  step: VaultPayStep,
  loanId: bigint,
  payer: Hex,
  need: bigint,
  blockNumber?: bigint,
): Promise<VaultPayAvailability> {
  const at = blockNumber === undefined ? {} : { blockNumber };
  const loan = (await c.readContract({ address: diamond, abi: LOAN, functionName: 'getLoanDetails', args: [loanId], ...at })) as {
    borrower: Hex;
    status: number;
    assetType: number;
    principalAsset: Hex;
    collateralAsset: Hex;
    borrowerTokenId: bigint;
  };
  const asset = step === 'repay' ? loan.principalAsset : loan.collateralAsset;
  const [holder, facts] = await Promise.all([readLiveHolderOrNull(c, diamond, loan.borrowerTokenId, blockNumber), readVaultPayFacts(c, diamond, loanId, payer, asset, blockNumber)]);
  return vaultPayAvailability({ step, payer, assetType: Number(loan.assetType), holder, storedBorrower: loan.borrower, consolidates: topUpConsolidates(step, Number(loan.status)), facts, need });
}

/** `LibVaipakam.LoanStatus.Active`: the one state a top-up consolidates in. */
const STATUS_ACTIVE = 0;

/** Whether a step on a loan in `status` moves the collateral into the
 *  holder's vault first: a top-up on a running loan. */
export function topUpConsolidates(step: VaultPayStep, status: number): boolean {
  return step === 'collateral' && status === STATUS_ACTIVE;
}
