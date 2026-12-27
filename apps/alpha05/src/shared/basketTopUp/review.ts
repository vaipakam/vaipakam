/**
 * #4537 A4 — the standing collateral top-up on a basket loan: what each of
 * its steps' reviews stands on, read in one go at one block through the
 * wallet's connection, the receipt it is confirmed against, and its outcome
 * measured from the transaction's own record.
 *
 * The top-up moves the borrowing's collateral reserve into ONE leg of the
 * loan inside the owner's own vault. The owner takes its steps one at a
 * time, each its own signature:
 *
 * - `leg`: name the leg the reserve holds (`setReserveLeg`, one call that
 *   also opens a borrowing for a loan in none);
 * - `fund`: add to the reserve from the wallet (`fundBorrowingReserve`,
 *   kind 1; the wallet approves exactly the amount when its standing
 *   approval does not cover it, and signs the vault's `Reserve` commitment,
 *   `./reserveCommit`);
 * - `arm`: set the health factor that starts the top-up and the one it tops
 *   up to (`setStandingInstructions`);
 * - `clear`: turn the top-up off (`clearStandingInstructions`);
 * - `withdraw`: take the whole reserve back into the vault's free balance
 *   (`withdrawBorrowingReserve`, kind 1). Nothing reaches the wallet; only
 *   the account's own Withdraw takes it out (RB-PAYOUT-ROUTE).
 *
 * Which step is open is the shared rule (`@vaipakam/lib/basketTopUp`), and
 * the read is the shared one (`@vaipakam/lib/basketTopUpRead`), so this app
 * and the connected app cannot disagree. The protocol's dry run stays the
 * last word: its own refusal is what the reader sees.
 */
import { erc20Abi, type Abi, type Log, type PublicClient } from 'viem';
import { BorrowingFacetABI, LoanFacetABI, StandingInstructionFacetABI } from '@vaipakam/contracts/abis';
import { formatHealthFactor, topUpBoundsRefusal, topUpInstructionInput, topUpSteps, type BoundsRefusal, type TopUpClosed, type TopUpSteps } from '@vaipakam/lib/basketTopUp';
import {
  collateralFunded,
  collateralWithdrawn,
  readBasketTopUp,
  reserveLegSet,
  topUpCalls,
  topUpFund,
  topUpCleared,
  topUpLevelsSet,
  type BasketTopUpRead,
} from '@vaipakam/lib/basketTopUpRead';
import type { ReserveFund } from '@vaipakam/lib/vaultFundingCommitment';
import type { OwnStateClient } from '../../chain/ownRail';
import type { CopyAccess, CopyKey } from '../copy/useCopy';
import { refusalFromError } from '../eligibility/refusal';
import type { Refusal } from '../eligibility/types';
import { tokenAcceptsApproval } from '../offers/reads';
import { assumedProof, assumeSignedOverride, type VaultProof } from '../post/vaultCommit';
import { readLiveHolderOrNull } from '../positions/positionNft';
import type { LoanDetails } from '../positions/loanView';
import { LOAN_STATUS_ACTIVE } from '../positions/model';
import type { Receipt, ReceiptRow, ReceiptText } from '../receipt/types';
import { allowanceSteps } from '../tx/approval';
import { chainValidUntil } from '../tx/deadline';
import { missing, type LegOutcome } from '../tx/outcome';
import { askThrough } from '../tx/simulate';
import { formatScaled } from '../ui/format';
import { skipText } from '../runYourself/standing';

type Hex = `0x${string}`;
type Copy = Pick<CopyAccess, 'text' | 'format'>;

export const STANDING = StandingInstructionFacetABI as Abi;
const LOAN = LoanFacetABI as Abi;
const BORROWING = BorrowingFacetABI as Abi;

/** One of the top-up's steps, with what the reader chose for it. */
export type TopUpChoice =
  | { action: 'leg'; asset: Hex }
  | { action: 'fund'; amount: bigint }
  | { action: 'arm'; trigger: bigint; target: bigint }
  | { action: 'clear' }
  | { action: 'withdraw' };

export type TopUpAction = TopUpChoice['action'];

export interface TopUpReview {
  /** The wallet and network the review was read under (RB-REVIEW). */
  identity: string;
  loanId: bigint;
  choice: TopUpChoice;
  /** The shared read; null when the loan is not a basket loan. */
  read: BasketTopUpRead | null;
  /** Which steps are open, by the shared rule; null with `read`. */
  steps: TopUpSteps | null;
  /** The borrower position's holder; null when it has none. */
  holder: Hex | null;
  /** For `fund`: the wallet's balance and allowance of the reserve's asset,
   *  and the wallet prompts the approval takes (0, 1, or 2 when the token
   *  must be set to zero first). */
  balance: bigint | null;
  allowance: bigint | null;
  approvalSteps: number;
  /** The protocol's dry run of the step now: null when it passes, its
   *  refusal when it refuses, 'unread' when it could not be run, 'after'
   *  when it runs only once the approval is in place (a `fund` the standing
   *  approval does not cover). Asked only when the shared rule is open. */
  dryRun: Refusal | null | 'unread' | 'after';
  readAt: number;
}

/** The asset a step moves or names: the reserve's leg, or the chosen one. */
export function stepAsset(r: Pick<TopUpReview, 'choice' | 'read'>): Hex | null {
  if (r.choice.action === 'leg') return r.choice.asset;
  return (r.read?.facts.reserveLeg as Hex | null | undefined) ?? null;
}

/** The amount a step moves: what is added, or the whole reserve taken back. */
export function stepAmount(r: Pick<TopUpReview, 'choice' | 'read'>): bigint | null {
  if (r.choice.action === 'fund') return r.choice.amount;
  if (r.choice.action === 'withdraw') return r.read?.facts.reserved ?? null;
  return null;
}

/**
 * What a top-up run now would do, as the protocol's own plan says: the
 * amount it would move, else the plan's own reason it would move nothing
 * (`topUpSkipNow`), else the plain case (above the starting level, or
 * nothing set or reserved). Null when no reserve asset is named and the
 * plan names no skip: there is nothing to state yet.
 */
export function runNowText(read: BasketTopUpRead | null, asset: Hex | null, w: Pick<TopUpWords, 'amount'>, copy: Copy): string | null {
  if (read === null) return null;
  if (read.topUpNow && asset !== null)
    return copy.format('basketTopUp.runNow', { hf: formatScaled(read.topUpNow.healthFactor), amount: w.amount(asset, read.topUpNow.amount, false) });
  if (read.topUpSkipNow) return copy.format('basketTopUp.runNowSkipped', { reason: skipText(read.topUpSkipNow.reason, copy) });
  return asset === null ? null : copy.text('basketTopUp.runNowNone');
}

/** What a `fund` sets aside, as the call names it and the owner signs it;
 *  null for another step, or when no reserve leg is named. */
export function reviewFund(r: Pick<TopUpReview, 'choice' | 'read' | 'loanId'>): ReserveFund | null {
  const leg = r.read?.facts.reserveLeg as Hex | null | undefined;
  if (r.choice.action !== 'fund' || !leg) return null;
  return topUpFund(r.read!.facts.borrowingId, r.loanId, leg, r.choice.amount);
}

/** The call the review stands for. A `fund` carries the owner's proof of
 *  its `Reserve` commitment; without one it is never built. */
export function topUpCall(r: Pick<TopUpReview, 'choice' | 'read' | 'loanId'>, account: Hex, proof: VaultProof | null = null) {
  const b = r.read?.facts.borrowingId ?? 0n;
  const c = r.choice;
  const fund = reviewFund(r);
  if (c.action === 'fund' && (fund === null || proof === null)) throw new Error('adding to the reserve needs its token and the vault commitment');
  const call =
    c.action === 'leg'
      ? topUpCalls.setReserveLeg(b, r.loanId, c.asset)
      : c.action === 'fund'
        ? topUpCalls.fund(fund!, proof!)
        : c.action === 'arm'
          ? topUpCalls.arm(b, r.loanId, topUpInstructionInput(c.trigger, c.target))
          : c.action === 'clear'
            ? topUpCalls.clear(b)
            : topUpCalls.withdraw(account, b, r.read?.facts.reserved ?? 0n);
  return { abi: STANDING, ...call } as { abi: Abi; functionName: string; args: readonly unknown[] };
}

export async function readTopUpReview(own: OwnStateClient, diamond: Hex, loanId: bigint, choice: TopUpChoice, identity: string): Promise<TopUpReview> {
  const wallet = own.account;
  const facts = await own
    .read(async (c: PublicClient) => {
      // One block for everything the review states.
      const block = await c.getBlockNumber({ cacheTime: 0 });
      const loan = (await c.readContract({ address: diamond, abi: LOAN, functionName: 'getLoanDetails', args: [loanId], blockNumber: block })) as LoanDetails;
      const holder = await readLiveHolderOrNull(c, diamond, loan.borrowerTokenId, block);
      const read = await readBasketTopUp(
        { client: c, diamond },
        {
          loanId,
          wallet,
          holdsBorrowerPosition: holder !== null && holder.toLowerCase() === wallet.toLowerCase(),
          active: Number(loan.status) === LOAN_STATUS_ACTIVE,
          lendingAsset: loan.principalAsset,
        },
        block,
      );
      const asset = read?.facts.reserveLeg as Hex | null | undefined;
      let balance: bigint | null = null;
      let allowance: bigint | null = null;
      if (choice.action === 'fund' && asset) {
        [balance, allowance] = await Promise.all([
          c.readContract({ address: asset, abi: erc20Abi, functionName: 'balanceOf', args: [wallet], blockNumber: block }),
          c.readContract({ address: asset, abi: erc20Abi, functionName: 'allowance', args: [wallet, diamond], blockNumber: block }),
        ]);
      }
      return { holder, read, balance, allowance };
    })
    .then((x) => x.value);
  const steps = facts.read === null ? null : topUpSteps(facts.read.facts, wallet);
  const asset = facts.read?.facts.reserveLeg as Hex | null | undefined;
  let approvalSteps = 0;
  if (choice.action === 'fund' && asset && facts.allowance !== null && facts.allowance < choice.amount) {
    approvalSteps = (
      await allowanceSteps(
        { accepts: (v) => own.read((c) => tokenAcceptsApproval(c, asset, wallet, diamond, v)).then((x) => x.value) },
        facts.allowance,
        choice.amount,
      )
    ).length;
  }
  const base: TopUpReview = {
    identity,
    loanId,
    choice,
    read: facts.read,
    steps,
    holder: facts.holder,
    balance: facts.balance,
    allowance: facts.allowance,
    approvalSteps,
    dryRun: null,
    readAt: Date.now(),
  };
  if (ruleRefusal(base) !== null) return base;
  if (approvalSteps > 0) return { ...base, dryRun: 'after' };
  // #3379 B3 part 2c-3a — an addition's commitment is signed only at the
  // send: the dry run assumes it, so every other check runs as it will.
  const dry = await askThrough(own, async (c) => {
    if (choice.action !== 'fund') return c.simulateContract({ address: diamond, ...topUpCall(base, wallet), account: wallet } as never);
    const proof = assumedProof(await chainValidUntil(c, 'fundReserve'));
    return c.simulateContract({ address: diamond, ...topUpCall(base, wallet, proof), account: wallet, stateOverride: assumeSignedOverride(wallet) } as never);
  });
  return { ...base, dryRun: dry.kind === 'reverted' ? refusalFromError(dry.error) : dry.kind === 'unreadable' ? 'unread' : null };
}

/** Why the app's own rule closes the step, before the protocol is asked. */
type RuleRefusal =
  | { kind: 'notBasket' }
  | { kind: 'closed'; why: TopUpClosed }
  | { kind: 'legNotOffered' }
  | { kind: 'bounds'; why: BoundsRefusal }
  | { kind: 'zero' }
  | { kind: 'short'; short: bigint }
  | { kind: 'balanceUnread' };

function ruleRefusal(r: TopUpReview): RuleRefusal | null {
  if (r.read === null || r.steps === null) return { kind: 'notBasket' };
  const step = r.steps[r.choice.action];
  if (!step.open) return { kind: 'closed', why: step.why };
  const c = r.choice;
  if (c.action === 'leg' && !r.steps.legChoices.some((l) => l.asset.toLowerCase() === c.asset.toLowerCase())) return { kind: 'legNotOffered' };
  if (c.action === 'arm') {
    const why = topUpBoundsRefusal(c.trigger, c.target, r.read.bounds);
    if (why !== null) return { kind: 'bounds', why };
  }
  if (c.action === 'fund') {
    if (c.amount <= 0n) return { kind: 'zero' };
    if (r.balance === null || r.allowance === null) return { kind: 'balanceUnread' };
    if (r.balance < c.amount) return { kind: 'short', short: c.amount - r.balance };
  }
  return null;
}

const CLOSED_KEY: Readonly<Record<TopUpClosed, CopyKey>> = {
  notBasket: 'basketTopUp.closedNotBasket',
  notActive: 'basketTopUp.closedNotActive',
  notHolder: 'basketTopUp.closedNotHolder',
  notOwner: 'basketTopUp.closedNotOwner',
  sharedBorrowing: 'basketTopUp.closedShared',
  reserveHeld: 'basketTopUp.closedReserveHeld',
  noPricedLeg: 'basketTopUp.closedNoPricedLeg',
  legPricesUnread: 'basketTopUp.closedLegPricesUnread',
  noLeg: 'basketTopUp.closedNoLeg',
  legUnpriced: 'basketTopUp.closedLegUnpriced',
  legPriceUnread: 'basketTopUp.closedLegPriceUnread',
  principalUnpriced: 'basketTopUp.closedPrincipalUnpriced',
  principalPriceUnread: 'basketTopUp.closedPrincipalPriceUnread',
  nothingSet: 'basketTopUp.closedNothingSet',
  nothingReserved: 'basketTopUp.closedNothingReserved',
};

/** Why a step is closed, in words. */
export function closedText(why: TopUpClosed, copy: Pick<CopyAccess, 'text'>): string {
  return copy.text(CLOSED_KEY[why]);
}

const BOUNDS_KEY: Readonly<Record<BoundsRefusal, CopyKey>> = {
  triggerLow: 'basketTopUp.boundsTriggerLow',
  triggerHigh: 'basketTopUp.boundsTriggerHigh',
  marginShort: 'basketTopUp.boundsMarginShort',
  targetHigh: 'basketTopUp.boundsTargetHigh',
};

/** Why a pair of levels is outside the protocol's bounds, in words, with
 *  the bound it crosses. */
export function boundsText(why: BoundsRefusal, b: BasketTopUpRead['bounds'], copy: Copy): string {
  return copy.format(BOUNDS_KEY[why], {
    min: formatHealthFactor(b.triggerMinHf),
    max: formatHealthFactor(b.triggerMaxHf),
    margin: formatHealthFactor(b.minMarginHf),
    targetMax: formatHealthFactor(b.targetMaxHf),
  });
}

/** What stops the review here, in words (empty when nothing does). */
export function topUpBlockers(r: TopUpReview, shortText: (short: bigint) => string, copy: Copy): string[] {
  const rule = ruleRefusal(r);
  if (rule !== null) {
    switch (rule.kind) {
      case 'notBasket':
        return [copy.text('basketTopUp.closedNotBasket')];
      case 'closed':
        return [closedText(rule.why, copy)];
      case 'legNotOffered':
        return [copy.text('basketTopUp.legNotOffered')];
      case 'bounds':
        return [boundsText(rule.why, r.read!.bounds, copy)];
      case 'zero':
        return [copy.text('basketTopUp.amountZero')];
      case 'balanceUnread':
        return [copy.text('basketTopUp.balanceUnread')];
      case 'short':
        return [shortText(rule.short)];
    }
  }
  if (r.dryRun === 'unread') return [copy.text('basketTopUp.dryRunUnread')];
  if (r.dryRun !== null && r.dryRun !== 'after') return [copy.format('basketTopUp.dryRunRefused', { reason: r.dryRun.reason })];
  return [];
}

/** The first refusal's code, for the flow's recheck. */
export function blockerCode(r: TopUpReview): string {
  const rule = ruleRefusal(r);
  if (rule !== null) return rule.kind === 'closed' ? `BasketTopUp:${rule.why}` : `BasketTopUp:${rule.kind}`;
  if (r.dryRun !== null && r.dryRun !== 'after' && r.dryRun !== 'unread') return r.dryRun.code;
  return 'BasketTopUpBlocked';
}

/** Everything a review states that a re-read may move. The top-up the
 *  protocol would run now moves with prices and is restated, not reopened. */
function statedKey(r: TopUpReview): string {
  const f = r.read?.facts;
  return JSON.stringify(
    {
      holder: r.holder?.toLowerCase() ?? null,
      facts: f
        ? {
            active: f.active,
            holds: f.holdsBorrowerPosition,
            borrowingId: f.borrowingId,
            owner: f.owner?.toLowerCase() ?? null,
            loans: f.countedLoans,
            leg: f.reserveLeg?.toLowerCase() ?? null,
            reserved: f.reserved,
            trigger: f.triggerHf,
            target: f.targetHf,
            legs: f.legs.map((l) => [l.asset.toLowerCase(), l.amount, l.priced]),
            principalPriced: f.principalPriced,
          }
        : null,
      bounds: r.read?.bounds ?? null,
      allowance: r.allowance,
      approvalSteps: r.approvalSteps,
      balanceOk: r.choice.action === 'fund' && r.balance !== null ? r.balance >= r.choice.amount : null,
    },
    (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v),
  );
}

/** What a re-read found changed, in words, or null when nothing the review
 *  states moved. */
export function topUpChanged(a: TopUpReview, b: TopUpReview, copy: Pick<CopyAccess, 'text'>): string | null {
  if (statedKey(a) !== statedKey(b)) return copy.text('basketTopUp.changed');
  if (blockerCode(a) !== blockerCode(b) || (ruleRefusal(a) === null && a.dryRun !== b.dryRun && (a.dryRun === null || b.dryRun === null)))
    return copy.text('repay.changedVerdict');
  return null;
}

/** Whether the loan counts in the borrowing the review names (none, when the
 *  review opens one), read now. A step on a loan acts on one borrowing, so it
 *  is asked again right before the wallet is: a loan that counts elsewhere by
 *  then needs a fresh review. Turning the top-up off and taking the reserve
 *  back name the borrowing itself, wherever the loan counts, so nothing is
 *  asked for them. Throws when the chain can't be read. */
export async function sameBorrowingNow(c: PublicClient, diamond: Hex, r: Pick<TopUpReview, 'choice' | 'loanId' | 'read'>): Promise<boolean> {
  if (r.choice.action === 'clear' || r.choice.action === 'withdraw') return true;
  const now = (await c.readContract({ address: diamond, abi: BORROWING, functionName: 'borrowingOf', args: [r.loanId] })) as bigint;
  return r.read !== null && now === r.read.facts.borrowingId;
}

/** The wallet prompts the step takes: the approval's steps, the vault
 *  commitment's signature when adding, then the step. */
export const topUpPromptCount = (r: Pick<TopUpReview, 'approvalSteps' | 'choice'>): number => r.approvalSteps + (r.choice.action === 'fund' ? 2 : 1);

/** Amounts and assets in words, short or exact. */
export interface TopUpWords {
  amount: (asset: Hex, v: bigint, exact: boolean) => string;
  symbol: (asset: Hex) => string;
}

const TITLE_KEY: Readonly<Record<TopUpAction, CopyKey>> = {
  leg: 'basketTopUp.titleLeg',
  fund: 'basketTopUp.titleFund',
  arm: 'basketTopUp.titleArm',
  clear: 'basketTopUp.titleClear',
  withdraw: 'basketTopUp.titleWithdraw',
};

export function topUpTitle(action: TopUpAction, loanId: bigint, copy: Copy): string {
  return copy.format(TITLE_KEY[action], { id: loanId.toString() });
}

export function topUpReceipt(r: TopUpReview, w: TopUpWords, copy: Copy): Receipt {
  const { text, format } = copy;
  const unknown = { kind: 'unknown' as const, why: text('receipt.unknown') };
  const f = r.read?.facts ?? null;
  const rows: ReceiptRow[] = [];
  const consequences: ReceiptText[] = [];
  const asset = stepAsset(r);
  const borrowing: ReceiptRow = {
    label: text('basketTopUp.rowBorrowing'),
    value: f === null ? unknown : { kind: 'text', text: f.borrowingId === 0n ? text('basketTopUp.borrowingOpens') : format('basketTopUp.borrowingId', { id: f.borrowingId.toString() }) },
    binding: true,
  };
  const c = r.choice;
  switch (c.action) {
    case 'leg':
      rows.push({ label: text('basketTopUp.rowLeg'), value: { kind: 'text', text: w.symbol(c.asset) }, binding: true }, borrowing);
      consequences.push(text('basketTopUp.legLocked'));
      // #4534 step 3b: another leg than the named one ends its refill rule.
      if (f?.reserveLeg && f.reserveLeg.toLowerCase() !== c.asset.toLowerCase()) consequences.push(text('basketTopUp.legEndsRefill'));
      break;
    case 'fund':
      rows.push(
        { label: text('basketTopUp.rowAdd'), value: asset === null ? unknown : { kind: 'amount', asset, amount: c.amount }, binding: true, movesOut: true },
        { label: text('basketTopUp.rowReservedAfter'), value: asset === null || f === null ? unknown : { kind: 'amount', asset, amount: f.reserved + c.amount }, binding: true },
        { label: text('addColl.rowHeld'), value: { kind: 'text', text: text('basketTopUp.heldReserve') }, binding: true },
        {
          label: text('basketTopUp.rowApproval'),
          value:
            asset === null
              ? unknown
              : { kind: 'text', text: r.approvalSteps === 0 ? format('addColl.approvalCovers', { amount: w.amount(asset, c.amount, true) }) : format('addColl.approvalNeeded', { amount: w.amount(asset, c.amount, true) }) },
          binding: true,
          movesOut: r.approvalSteps > 0,
        },
      );
      consequences.push(text('basketTopUp.fundUse'), text('basketTopUp.fundCanLose'));
      if (r.approvalSteps > 0) consequences.push(text('addColl.approvalBack'));
      break;
    case 'arm':
      rows.push(
        { label: text('basketTopUp.rowTrigger'), value: { kind: 'text', text: formatHealthFactor(c.trigger) }, binding: true },
        { label: text('basketTopUp.rowTarget'), value: { kind: 'text', text: formatHealthFactor(c.target) }, binding: true },
        { label: text('basketTopUp.rowLeg'), value: asset === null ? unknown : { kind: 'text', text: w.symbol(asset) }, binding: true },
        { label: text('basketTopUp.rowReserved'), value: asset === null || f === null ? unknown : { kind: 'amount', asset, amount: f.reserved }, binding: false },
      );
      if (f !== null && f.triggerHf !== 0n) consequences.push(format('basketTopUp.armReplaces', { trigger: formatHealthFactor(f.triggerHf), target: formatHealthFactor(f.targetHf) }));
      consequences.push(text('basketTopUp.armRuns'), text('basketTopUp.armNoPromise'));
      break;
    case 'clear':
      rows.push({
        label: text('basketTopUp.rowLevelsNow'),
        value: f === null ? unknown : { kind: 'text', text: format('basketTopUp.levels', { trigger: formatHealthFactor(f.triggerHf), target: formatHealthFactor(f.targetHf) }) },
        binding: true,
      });
      consequences.push(text('basketTopUp.clearKeeps'));
      break;
    case 'withdraw':
      rows.push(
        { label: text('basketTopUp.rowTakeBack'), value: asset === null || f === null ? unknown : { kind: 'amount', asset, amount: f.reserved }, binding: true },
        { label: text('takeBack.rowTo'), value: { kind: 'text', text: text('basketTopUp.toFree') }, binding: true },
      );
      if (f !== null && f.triggerHf !== 0n) consequences.push(text('basketTopUp.withdrawArmed'));
      consequences.push(text('basketTopUp.withdrawWallet'));
      break;
  }
  if (c.action !== 'leg') rows.push(borrowing);
  const runNow = runNowText(r.read, asset, w, copy);
  if (runNow !== null) consequences.push(runNow);
  return { title: topUpTitle(c.action, r.loanId, copy), rows, consequences, prompts: topUpPromptCount(r), readAt: r.readAt };
}

/** RB-CONFIDENCE — the finish card, from the protocol's own record of the
 *  step in the transaction's logs, for the wallet that acted. */
export function measureTopUp(r: TopUpReview, logs: readonly Log[], diamond: Hex, account: Hex, w: TopUpWords, copy: Copy): LegOutcome[] {
  const { text, format } = copy;
  const c = r.choice;
  const label = topUpTitle(c.action, r.loanId, copy);
  const notRecorded = (): LegOutcome[] => [missing(label, text('basketTopUp.notRecorded'))];
  const step = { diamond, owner: account, borrowingId: r.read?.facts.borrowingId ?? 0n, loanId: r.loanId };
  const asset = stepAsset(r);
  switch (c.action) {
    case 'leg': {
      const set = reserveLegSet(logs, step);
      if (set === null) return notRecorded();
      const l = format('basketTopUp.legDone', { asset: w.symbol(set.asset), id: set.borrowingId.toString() });
      return [set.asset.toLowerCase() === c.asset.toLowerCase() ? { status: 'done', label: l } : { status: 'not-done', label: l, reason: text('basketTopUp.legOther'), proof: 'stated' }];
    }
    case 'fund': {
      const got = asset === null ? null : collateralFunded(logs, step, asset);
      if (got === null) return notRecorded();
      const l = format('basketTopUp.fundDone', { amount: w.amount(got.asset, got.amount, false), reserved: w.amount(got.asset, got.reserved, false) });
      return [
        got.amount === c.amount
          ? { status: 'done', label: l }
          : { status: 'not-done', label: l, reason: format('basketTopUp.fundOther', { amount: w.amount(got.asset, got.amount, true), expected: w.amount(got.asset, c.amount, true) }), proof: 'stated' },
      ];
    }
    case 'arm': {
      const set = topUpLevelsSet(logs, step);
      if (set === null) return notRecorded();
      const l = format('basketTopUp.armDone', { trigger: formatHealthFactor(set.trigger), target: formatHealthFactor(set.target) });
      return [set.trigger === c.trigger && set.target === c.target ? { status: 'done', label: l } : { status: 'not-done', label: l, reason: text('basketTopUp.armOther'), proof: 'stated' }];
    }
    case 'clear': {
      return topUpCleared(logs, step) ? [{ status: 'done', label: text('basketTopUp.clearDone') }] : notRecorded();
    }
    case 'withdraw': {
      const got = asset === null ? null : collateralWithdrawn(logs, step, asset);
      if (got === null) return notRecorded();
      const want = r.read?.facts.reserved ?? got.amount;
      const l = format('basketTopUp.withdrawDone', { amount: w.amount(got.asset, got.amount, false) });
      const legs: LegOutcome[] = [
        got.amount === want
          ? { status: 'done', label: l }
          : { status: 'not-done', label: l, reason: format('basketTopUp.fundOther', { amount: w.amount(got.asset, got.amount, true), expected: w.amount(got.asset, want, true) }), proof: 'stated' },
      ];
      // Added to again after the review: what stays reserved is said.
      if (got.reserved > 0n) legs.push({ status: 'done', label: format('basketTopUp.left', { amount: w.amount(got.asset, got.reserved, false) }) });
      return legs;
    }
  }
}
