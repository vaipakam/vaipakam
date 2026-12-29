/**
 * #4211 — this app's reads and words for paying a loan step from the payer's
 * own vault. The rule itself (who may, when it opens, how much the vault can
 * pay) is `@vaipakam/lib/vaultPay`, shared with the other app.
 */
import type { Abi, PublicClient } from 'viem';
import { LoanFacetABI, ReadyBalanceFacetABI, VaultDepositoryFacetABI, VaultOutflowFacetABI } from '@vaipakam/contracts/abis';
import { ownSpendable, topUpConsolidates, vaultPayAvailability, type VaultPayAvailability, type VaultPayFacts, type VaultPayInputs, type VaultPayStep } from '@vaipakam/lib/vaultPay';
import type { CopyAccess } from '../copy/useCopy';
import { readLiveHolderOrNull } from '../positions/positionNft';
import { answerOrNull } from '../reads/answer';
import { formatUtc } from '../ui/format';

type Hex = `0x${string}`;

const DEPOSITORY = VaultDepositoryFacetABI as Abi;
const READY = ReadyBalanceFacetABI as Abi;
const OUTFLOW = VaultOutflowFacetABI as Abi;
const LOAN = LoanFacetABI as Abi;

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

/**
 * The vault's side of a review for `payer` on `loanId` in `asset`, at
 * `blockNumber` when given. A revert (a Diamond without the route, say) is
 * an unread fact; a source that fails throws, so the own rail moves on.
 */
export async function readVaultPayFacts(c: PublicClient, diamond: Hex, loanId: bigint, payer: Hex, asset: Hex, blockNumber?: bigint): Promise<VaultPayFacts> {
  const at = blockNumber === undefined ? {} : { blockNumber };
  const [blocker, holding, free, ready] = await Promise.all([
    answerOrNull(c.readContract({ address: diamond, abi: OUTFLOW, functionName: 'holderStepBlockerFor', args: [loanId, payer, payer], ...at }) as Promise<readonly [number | bigint, bigint]>),
    answerOrNull(c.readContract({ address: diamond, abi: DEPOSITORY, functionName: 'getDepositoryHolding', args: [payer, asset, 0n], ...at }) as Promise<bigint>),
    answerOrNull(c.readContract({ address: diamond, abi: DEPOSITORY, functionName: 'freeHolding', args: [payer, 0, asset, 0n], ...at }) as Promise<bigint>),
    answerOrNull(c.readContract({ address: diamond, abi: READY, functionName: 'readySpendable', args: [payer, asset], ...at }) as Promise<bigint>),
  ]);
  return {
    blocker: blocker === null ? null : { code: Number(blocker[0]), opensAt: blocker[1] },
    spendable: holding === null || free === null || ready === null ? null : ownSpendable(holding, free, ready),
  };
}

/** Everything the rule asks but the amount. */
export type VaultPaySide = Omit<VaultPayInputs, 'need'>;

/**
 * The facts the rule judges, read together now, at `blockNumber` when given:
 * the loan, its borrower side's holder and the vault's side. A form that has
 * no amount yet asks this, then the rule for each amount. A source that fails
 * throws.
 */
export async function readVaultPaySide(c: PublicClient, diamond: Hex, step: VaultPayStep, loanId: bigint, payer: Hex, blockNumber?: bigint): Promise<VaultPaySide> {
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
  return { step, payer, assetType: Number(loan.assetType), holder, storedBorrower: loan.borrower, consolidates: topUpConsolidates(step, Number(loan.status)), facts };
}

/** The live gate before a step paid from the vault: the facts read again now
 *  and judged by the one rule. */
export async function readVaultPayLive(
  c: PublicClient,
  diamond: Hex,
  step: VaultPayStep,
  loanId: bigint,
  payer: Hex,
  need: bigint,
  blockNumber?: bigint,
): Promise<VaultPayAvailability> {
  return vaultPayAvailability({ ...(await readVaultPaySide(c, diamond, step, loanId, payer, blockNumber)), need });
}

/** The most the vault can pay on this step now; null when it cannot pay at
 *  all, holds nothing for it, or could not be read. */
export function vaultPayMost(side: VaultPaySide | null): bigint | null {
  if (side === null || vaultPayAvailability({ ...side, need: 1n }).kind !== 'open') return null;
  return side.facts.spendable;
}
