/**
 * LN-31 — what a top-up's review stands on, read in one go through the
 * wallet's connection: the loan as stored, who holds the borrower position
 * and its lock, the loan's health factor and loan-to-value now (unknown
 * while the collateral has no price), the protocol pause (stated: it does not hold a
 * top-up), and the wallet's balance and allowance of the collateral asset.
 *
 * A top-up moves exactly the amount chosen (the protocol pulls that amount
 * and checks it all arrived), so a larger standing approval is left as it
 * is and a smaller one is raised to exactly the amount. The review
 * states the health factor now and the one the top-up leads to at today's
 * prices (`risk/riskChange`); the finish card states the protocol's own
 * figures after, from the transaction's log.
 */
import { sameVaultPay, topUpConsolidates, vaultPayAvailability, type PaySource, type VaultPayAvailability, type VaultPayFacts } from '@vaipakam/lib/vaultPay';
import { erc20Abi, type Abi, type PublicClient } from 'viem';
import { AdminFacetABI, LoanFacetABI, RiskFacetABI } from '@vaipakam/contracts/abis';
import { ORDER_STEP, readBorrowerRoute, readLiveHolderOrNull } from '../positions/positionNft';
import type { OwnStateClient } from '../../chain/ownRail';
import type { CopyAccess } from '../copy/useCopy';
import { addCollateralVerdict, checkTopUp, type TopUpCheck } from '../eligibility/addCollateral';
import { isBasketCollateral } from '../eligibility/singleCollateral';
import { STATUS_FALLBACK_PENDING } from '../eligibility/repay';
import type { Verdict } from '../eligibility/types';
import type { LoanDetails } from '../positions/loanView';
import { tokenAcceptsApproval } from '../offers/reads';
import { allowanceSteps } from '../tx/approval';
import { answerOrNull } from '../reads/answer';
import { readVaultPayFacts, vaultPayNote } from '../vault/vaultPay';

type Hex = `0x${string}`;

const LOAN = LoanFacetABI as Abi;
const ADMIN = AdminFacetABI as Abi;
const RISK = RiskFacetABI as Abi;

export interface AddReview {
  /** The wallet and network the review was read under (RB-REVIEW). */
  identity: string;
  loanId: bigint;
  amount: bigint;
  loan: LoanDetails;
  borrowerHolder: Hex | null;
  borrowerLock: number | null;
  /** #4245 — whether the pending swap-to-repay order can no longer fill;
   *  null when none is pending or unread. */
  swapOrderDead: boolean | null;
  /** Whether the pending order comes down for this step (true) or refuses it
   *  (false); null when none is pending or it was not read. */
  orderGivesWay: boolean | null;
  /** 1e18-scaled, as the protocol computes it; null when unread. */
  healthFactor: bigint | null;
  ltvBps: bigint | null;
  /** The protocol pause; null when unread. A top-up is open under it. */
  paused: boolean | null;
  balance: bigint;
  allowance: bigint;
  /** Wallet prompts the approval takes: 0 when the standing approval
   *  already covers the amount, else 1, or 2 when the token must be set to
   *  zero first. */
  approvalSteps: number;
  /** #4211 — where the top-up comes from, as the payer chose. */
  source: PaySource;
  /** #4211 — the vault's side, read only for an ERC-20 loan whose borrower
   *  side the payer holds; null otherwise. */
  vault: VaultPayFacts | null;
  /** The amount against the wallet's balance (a vault top-up is judged by
   *  `addVaultAvailability` instead). */
  amountCheck: TopUpCheck;
  verdict: Verdict;
  readAt: number;
}

export async function readAddReview(
  own: OwnStateClient,
  diamond: Hex,
  loanId: bigint,
  amount: bigint,
  identity: string,
  copy: Pick<CopyAccess, 'text'>,
  source: PaySource = 'wallet',
): Promise<AddReview> {
  const account = own.account;
  const r = <T>(fn: (c: PublicClient) => Promise<T>) => own.read(fn).then((x) => x.value);
  const facts = await r(async (c) => {
    const loan = (await c.readContract({ address: diamond, abi: LOAN, functionName: 'getLoanDetails', args: [loanId] })) as LoanDetails;
    const read = <T>(abi: Abi, functionName: string, args: readonly unknown[] = []) => answerOrNull(c.readContract({ address: diamond, abi, functionName, args }) as Promise<T>);
    const [borrowerHolder, borrowerRoute, healthFactor, ltvBps, paused] = await Promise.all([
      // #3205: through the position-NFT door (the PositionNFT); a retired
      // token has no holder.
      readLiveHolderOrNull(c, diamond, loan.borrowerTokenId),
      readBorrowerRoute(c, diamond, loan.borrowerTokenId, { loanId, step: ORDER_STEP.CollateralAdded, by: account }),
      read<bigint>(RISK, 'calculateHealthFactor', [loanId]),
      read<bigint>(RISK, 'calculateLTV', [loanId]),
      read<boolean>(ADMIN, 'paused'),
    ]);
    return { loan, borrowerHolder, borrowerLock: borrowerRoute.lock, swapOrderDead: borrowerRoute.swapOrderDead, orderGivesWay: borrowerRoute.orderGivesWay, healthFactor, ltvBps, paused };
  });
  const { loan } = facts;
  const asset = loan.collateralAsset;
  // A basket loan has no single collateral token to read; its verdict refuses.
  const [balance, allowance] = isBasketCollateral(asset)
    ? [0n, 0n]
    : await r((c) =>
        Promise.all([
          c.readContract({ address: asset, abi: erc20Abi, functionName: 'balanceOf', args: [account] }),
          c.readContract({ address: asset, abi: erc20Abi, functionName: 'allowance', args: [account, diamond] }),
        ]),
      );
  // The top-up pulls exactly `amount`: a standing approval that covers it is
  // left alone, and a smaller one is raised to exactly the amount.
  const approvalSteps =
    isBasketCollateral(asset) || allowance >= amount ? 0 : (await allowanceSteps({ accepts: (v) => r((c) => tokenAcceptsApproval(c, asset, account, diamond, v)) }, allowance, amount)).length;
  const vault =
    loan.assetType === 0 && !isBasketCollateral(asset) && facts.borrowerHolder !== null && facts.borrowerHolder.toLowerCase() === account.toLowerCase()
      ? await r((c) => readVaultPayFacts(c, diamond, loanId, account, asset))
      : null;
  const readAt = Date.now();
  const verdict = addCollateralVerdict(
    {
      status: loan.status,
      assetType: loan.assetType,
      borrowerHolder: facts.borrowerHolder,
      borrowerLock: facts.borrowerLock,
      swapOrderDead: facts.swapOrderDead,
      orderGivesWay: facts.orderGivesWay,
      collateralAssetType: loan.collateralAssetType,
      collateralAsset: loan.collateralAsset,
    },
    account,
    copy,
    readAt,
  );
  return {
    identity,
    loanId,
    amount,
    loan,
    borrowerHolder: facts.borrowerHolder,
    borrowerLock: facts.borrowerLock,
    swapOrderDead: facts.swapOrderDead,
    orderGivesWay: facts.orderGivesWay,
    healthFactor: facts.healthFactor,
    ltvBps: facts.ltvBps,
    paused: facts.paused,
    balance,
    allowance,
    approvalSteps,
    source,
    vault,
    amountCheck: checkTopUp(amount, balance),
    verdict,
    readAt,
  };
}

/** Whether the loan is in fallback, where a top-up that restores the
 *  protocol's opening limits cures it. */
export const inFallback = (r: AddReview): boolean => r.loan.status === STATUS_FALLBACK_PENDING;

/** Every loan field the receipt states: a change to any reopens the review. */
export const ADD_STATED_LOAN_FIELDS = [
  'status',
  'assetType',
  'collateralAssetType',
  'collateralAsset',
  'collateralAmount',
  'principal',
  'principalAsset',
  'borrowerTokenId',
  'borrower',
] as const satisfies readonly (keyof LoanDetails)[];

/** What a re-read found changed, in words, or null when nothing the review
 *  states moved. The health factor and loan-to-value move with prices, so
 *  they are restated without reopening the review: a top-up only raises
 *  them. */
export function addChanged(a: AddReview, b: AddReview, copy: Pick<CopyAccess, 'text'>): string | null {
  const { text } = copy;
  if (ADD_STATED_LOAN_FIELDS.some((k) => a.loan[k] !== b.loan[k])) return text('repay.changedLoan');
  if (a.borrowerHolder !== b.borrowerHolder || a.borrowerLock !== b.borrowerLock || a.swapOrderDead !== b.swapOrderDead || a.orderGivesWay !== b.orderGivesWay || a.paused !== b.paused) return text('repay.changedHolders');
  if (a.source !== b.source) return text('vaultPay.changed');
  if (a.source === 'vault') {
    if (!sameVaultPay(a.vault, b.vault, b.amount)) return text('vaultPay.changed');
  } else if (a.allowance !== b.allowance || a.approvalSteps !== b.approvalSteps || a.amountCheck.ok !== b.amountCheck.ok) return text('repay.changedFunds');
  if (a.verdict.state !== b.verdict.state || a.verdict.refusals[0]?.code !== b.verdict.refusals[0]?.code) return text('repay.changedVerdict');
  return null;
}

/** What stops the review here, in words (empty when nothing does): the
 *  verdict's own refusal, then, from the wallet, a balance short of the
 *  amount, or, from the vault, why the vault cannot pay it now.
 *  `amountText` states an amount of the collateral asset. */
export function addBlockers(r: AddReview, account: Hex, copy: Pick<CopyAccess, 'text' | 'format'>, amountText: (v: bigint) => string): string[] {
  if (r.verdict.state !== 'open') return [r.verdict.refusals[0]?.reason ?? ''];
  if (r.amount <= 0n) return [copy.text('addColl.amountZero')];
  if (r.source === 'vault') {
    const note = vaultPayNote(addVaultAvailability(r, account), copy, amountText);
    return note === null ? [] : [note];
  }
  if (!r.amountCheck.ok) return [copy.format('addColl.short', { amount: amountText(r.amount - r.balance) })];
  return [];
}

/** #4211 — whether the vault can pay this top-up now, and if not, why. A
 *  top-up waits for nothing but the lock, and on a running loan it moves
 *  the collateral to the holder's vault first. */
export function addVaultAvailability(r: AddReview, account: Hex): VaultPayAvailability {
  return vaultPayAvailability({
    step: 'collateral',
    payer: account,
    assetType: r.loan.assetType,
    holder: r.borrowerHolder,
    storedBorrower: r.loan.borrower,
    consolidates: topUpConsolidates('collateral', r.loan.status),
    facts: r.vault ?? { blocker: null, spendable: null },
    need: r.amount,
  });
}

/** The wallet prompts the top-up takes: the approval's steps, then the
 *  top-up; from the vault, the top-up alone. Nothing is put back after a
 *  top-up that took effect: it uses the whole approval it made. */
export const addPromptCount = (r: AddReview): number => (r.source === 'vault' ? 1 : r.approvalSteps + 1);
