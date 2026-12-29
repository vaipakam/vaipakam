/**
 * #4537 — adding to and taking back from one named asset of a basket loan:
 * what the review stands on, read at one block through the wallet's
 * connection, the receipt it is confirmed against, and the outcome measured
 * from the transaction's own record.
 *
 * Three steps, all the borrower position holder's alone and only while the
 * loan runs. No other asset of the loan moves in any of them:
 *
 * - `wallet`: add from the wallet (`addBasketCollateral`; the wallet
 *   approves exactly the amount when its standing approval does not cover
 *   it). Open under the protocol's pause and under an asset's own: a
 *   borrower can always lower their risk.
 * - `vault`: add from the holder's own vault balance
 *   (`addBasketCollateralFromVault`): no token moves, the amount joins what
 *   is locked to the loan. What may be spent is what could be withdrawn now,
 *   and for a protected account only its ready balance.
 * - `back`: take some back (`withdrawBasketCollateral`), into the holder's
 *   own vault. The protocol judges the whole loan at what would be left, and
 *   `maxBasketWithdrawable` states the most it allows for each asset.
 *
 * What no read states (a sale listing that freezes the collateral, a flagged
 * wallet, a locked account) is refused by the protocol's dry run, whose own
 * words the review shows.
 */
import { erc20Abi, parseEventLogs, type Abi, type Log, type PublicClient } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import type { OwnStateClient } from '../../chain/ownRail';
import { claimOutcomes } from '../claims/claimOutcome';
import type { CopyAccess } from '../copy/useCopy';
import { refusalFromError } from '../eligibility/refusal';
import { LOCK_SWAP_INTENT, swapOrderKey } from '../eligibility/repay';
import type { Refusal } from '../eligibility/types';
import { readTakeBackHold } from './takeBackHold';
import { moved } from '../offers/acceptOutcome';
import { ZERO_ADDRESS } from '../offers/acceptTerms';
import { readVault, tokenAcceptsApproval } from '../offers/reads';
import type { LoanDetails } from '../positions/loanView';
import { LOAN_STATUS_ACTIVE } from '../positions/model';
import { ORDER_STEP, readBorrowerRoute, readLiveHolderOrNull } from '../positions/positionNft';
import { readProtection, type Protection } from '../protection/payout';
import { payoutLegs, routedDestination, routeNotes } from '../protection/payoutCopy';
import { answerOrNull } from '../reads/answer';
import type { Receipt } from '../receipt/types';
import { frozenRefusal, isFrozenRefusal } from '../sanctions/posture';
import { allowanceSteps } from '../tx/approval';
import { missing, type LegOutcome } from '../tx/outcome';
import { askThrough } from '../tx/simulate';
import { formatScaled } from '../ui/format';

type Hex = `0x${string}`;
type Copy = Pick<CopyAccess, 'text' | 'format'>;

const DIAMOND = DIAMOND_ABI_VIEM as Abi;
/** `CollateralKind.Basket`. */
const KIND_BASKET = 1;

export type LegAction = 'wallet' | 'vault' | 'back';
export interface LegChoice {
  action: LegAction;
  asset: Hex;
  amount: bigint;
}

/** One asset the loan holds. */
export interface LegHeld {
  asset: Hex;
  amount: bigint;
  /** The most the protocol would let be taken back of it now; null when
   *  unread. */
  max: bigint | null;
  /** Why that most is zero, when it is not the loan needing it all. */
  hold: Refusal | null;
}

/** What the card states, and every review rests on. */
export interface BasketLegsRead {
  loan: LoanDetails;
  legs: readonly LegHeld[];
  /** The borrower position's holder; null when unread or gone. */
  holder: Hex | null;
  lock: number | null;
  swapOrderDead: boolean | null;
  paused: boolean | null;
  refinanceLive: boolean | null;
  /** 1e18-scaled; null when the protocol cannot compute it now. */
  healthFactor: bigint | null;
}

export interface LegReview {
  identity: string;
  loanId: bigint;
  choice: LegChoice;
  /** Null when the loan is not a basket loan. */
  read: BasketLegsRead | null;
  /** What the amount is drawn from: the wallet's balance, or what the holder
   *  may spend from the vault. Null for a take-back, or when unread. */
  balance: bigint | null;
  allowance: bigint | null;
  approvalSteps: number;
  /** For a take-back: the holder's vault, where its credit is measured, and
   *  the account's protection, which the receipt speaks of. */
  vault: Hex | null;
  protection: Protection | null;
  /** The protocol's dry run now: null when it passes, its refusal, 'unread',
   *  or 'after' when it can run only once the approval is in place. */
  dryRun: Refusal | null | 'unread' | 'after';
  readAt: number;
}

const same = (a: string | null | undefined, b: string | null | undefined) => a != null && b != null && a.toLowerCase() === b.toLowerCase();

/** The loan's assets and what decides the three steps, at one block. Null for
 *  a loan with one collateral. */
export async function readBasketLegs(c: PublicClient, diamond: Hex, loanId: bigint, block?: bigint): Promise<BasketLegsRead | null> {
  const blockNumber = block ?? (await c.getBlockNumber({ cacheTime: 0 }));
  const read = <T>(functionName: string, args: readonly unknown[] = []) => c.readContract({ address: diamond, abi: DIAMOND, functionName, args, blockNumber }) as Promise<T>;
  const [[kind, rows], loan] = await Promise.all([
    read<readonly [number, readonly { asset: Hex; amount: bigint }[]]>('getLoanCollateral', [loanId]),
    read<LoanDetails>('getLoanDetails', [loanId]),
  ]);
  if (Number(kind) !== KIND_BASKET) return null;
  const [holder, route, paused, refinance, health, most] = await Promise.all([
    readLiveHolderOrNull(c, diamond, loan.borrowerTokenId, blockNumber),
    readBorrowerRoute(c, diamond, loan.borrowerTokenId, { loanId, step: ORDER_STEP.CollateralAdded, by: loan.borrower }, blockNumber),
    answerOrNull(read<boolean>('paused')),
    answerOrNull(read<readonly [bigint, boolean]>('getRefinanceRequest', [loanId])),
    answerOrNull(read<readonly [bigint, bigint, bigint]>('basketHealthFactor', [loanId])),
    Promise.all(rows.map(async (l) => ({ asset: l.asset, amount: l.amount, max: await answerOrNull(read<bigint>('maxBasketWithdrawable', [loanId, l.asset])) }))),
  ]);
  const legs = await Promise.all(
    most.map(async (l): Promise<LegHeld> => ({ ...l, hold: l.max === 0n && holder !== null ? await readTakeBackHold(c, diamond, loanId, holder, blockNumber, l.asset) : null })),
  );
  return { loan, legs, holder, lock: route.lock, swapOrderDead: route.swapOrderDead, paused, refinanceLive: refinance === null ? null : refinance[1], healthFactor: health === null ? null : health[0] };
}

/** What `wallet` could add of `asset` from its own vault now: what it could
 *  withdraw, and no more than a protected account's ready balance (all its
 *  free balance when the account is not protected). */
export async function readVaultSpendable(c: PublicClient, diamond: Hex, wallet: Hex, asset: Hex, blockNumber?: bigint): Promise<bigint> {
  const read = (functionName: string, args: readonly unknown[]) => c.readContract({ address: diamond, abi: DIAMOND, functionName, args, blockNumber }) as Promise<bigint>;
  const [own, ready] = await Promise.all([read('withdrawableNow', [wallet, 0, asset, 0n]), read('readySpendable', [wallet, asset])]);
  return own < ready ? own : ready;
}

export function legCall(loanId: bigint, c: LegChoice) {
  const functionName = c.action === 'wallet' ? ('addBasketCollateral' as const) : c.action === 'vault' ? ('addBasketCollateralFromVault' as const) : ('withdrawBasketCollateral' as const);
  return { abi: DIAMOND, functionName, args: [loanId, c.asset, c.amount] as const };
}

export async function readLegReview(own: OwnStateClient, diamond: Hex, loanId: bigint, choice: LegChoice, identity: string): Promise<LegReview> {
  const wallet = own.account;
  const facts = await own
    .read(async (c: PublicClient) => {
      const blockNumber = await c.getBlockNumber({ cacheTime: 0 });
      const read = await readBasketLegs(c, diamond, loanId, blockNumber);
      const erc20 = (functionName: 'balanceOf' | 'allowance', args: readonly Hex[]) => c.readContract({ address: choice.asset, abi: erc20Abi as Abi, functionName, args, blockNumber }) as Promise<bigint>;
      const [balance, allowance, vault, protection] = await Promise.all([
        choice.action === 'wallet' ? erc20('balanceOf', [wallet]) : choice.action === 'vault' ? answerOrNull(readVaultSpendable(c, diamond, wallet, choice.asset, blockNumber)) : null,
        choice.action === 'wallet' ? erc20('allowance', [wallet, diamond]) : null,
        choice.action === 'back' ? answerOrNull(readVault(c, diamond, wallet)).then((v) => (v === null || same(v, ZERO_ADDRESS) ? null : v)) : null,
        choice.action === 'back' ? readProtection(c, diamond, wallet, blockNumber) : null,
      ]);
      return { read, balance, allowance, vault, protection };
    })
    .then((x) => x.value);
  let approvalSteps = 0;
  if (facts.allowance !== null && facts.allowance < choice.amount)
    approvalSteps = (await allowanceSteps({ accepts: (v) => own.read((c) => tokenAcceptsApproval(c, choice.asset, wallet, diamond, v)).then((x) => x.value) }, facts.allowance, choice.amount)).length;
  const base: LegReview = { identity, loanId, choice, ...facts, approvalSteps, dryRun: null, readAt: Date.now() };
  if (legRefusal(base, wallet) !== null) return base;
  if (approvalSteps > 0) return { ...base, dryRun: 'after' };
  const dry = await askThrough(own, (c) => c.simulateContract({ address: diamond, ...legCall(loanId, choice), account: wallet } as never));
  return { ...base, dryRun: dry.kind === 'reverted' ? refusalFromError(dry.error) : dry.kind === 'unreadable' ? 'unread' : null };
}

/** Why a step is closed on this loan whatever the amount, or null when it is
 *  open. The card offers a step, and the review allows it, by this one rule. */
export type StepClosed = 'notActive' | 'unread' | 'notHolder' | 'swapOrder' | 'paused' | 'refinance';

export function stepClosed(r: BasketLegsRead, action: LegAction, wallet: Hex): StepClosed | null {
  if (Number(r.loan.status) !== LOAN_STATUS_ACTIVE) return 'notActive';
  if (r.holder === null || r.lock === null) return 'unread';
  if (!same(r.holder, wallet)) return 'notHolder';
  if (r.lock === LOCK_SWAP_INTENT) return 'swapOrder';
  if (action !== 'back') return null;
  if (r.paused === null || r.refinanceLive === null) return 'unread';
  if (r.paused) return 'paused';
  return r.refinanceLive ? 'refinance' : null;
}

export function closedReason(why: StepClosed, action: LegAction, r: Pick<BasketLegsRead, 'swapOrderDead'>, copy: Copy): string {
  const back = action === 'back';
  switch (why) {
    case 'notActive':
      return copy.text(back ? 'takeBack.notRunning' : 'repay.notRunning');
    case 'unread':
      return copy.text(back ? 'takeBack.unread' : 'addColl.unread');
    case 'notHolder':
      return copy.text(back ? 'takeBack.notBorrower' : 'addColl.notBorrower');
    case 'swapOrder':
      return copy.text(back ? swapOrderKey('takeBack', r.swapOrderDead) : swapOrderKey('addColl', r.swapOrderDead));
    case 'paused':
      return copy.text('takeBack.paused');
    case 'refinance':
      return copy.text('takeBack.refinanceLive');
  }
}

type LegRefusal = { kind: 'notBasket' } | { kind: 'closed'; why: StepClosed } | { kind: 'notHeld' } | { kind: 'amount'; why: AmountRefusal };

/** Why an amount does not fit: nothing, more than the wallet or vault has,
 *  more than the protocol lets go, nothing it lets go at all, or a figure
 *  the check rests on that could not be read. */
export type AmountRefusal = { code: 'zero' | 'unread' } | { code: 'nothing'; hold: Refusal | null } | { code: 'over'; limit: bigint };

export function checkLegAmount(action: LegAction, amount: bigint, limit: bigint | null, hold: Refusal | null = null): AmountRefusal | null {
  if (amount <= 0n) return { code: 'zero' };
  if (limit === null) return { code: 'unread' };
  if (action === 'back' && limit === 0n) return { code: 'nothing', hold };
  return amount > limit ? { code: 'over', limit } : null;
}

export function amountReason(action: LegAction, why: AmountRefusal, amountText: (v: bigint) => string, copy: Copy): string {
  if (why.code === 'over')
    return action === 'back' ? copy.format('takeBack.overLimit', { max: amountText(why.limit) }) : copy.format(action === 'wallet' ? 'addColl.amountOver' : 'basketLeg.overVault', { balance: amountText(why.limit) });
  if (why.code === 'nothing') return why.hold?.reason ?? copy.text('basketLeg.nothingBack');
  if (why.code === 'unread') return copy.text('basketLeg.limitUnread');
  return copy.text(action === 'back' ? 'takeBack.amountZero' : 'addColl.amountZero');
}

function legRefusal(r: LegReview, wallet: Hex): LegRefusal | null {
  if (r.read === null) return { kind: 'notBasket' };
  const closed = stepClosed(r.read, r.choice.action, wallet);
  if (closed !== null) return { kind: 'closed', why: closed };
  const leg = legOf(r);
  if (leg === null) return { kind: 'notHeld' };
  const why = checkLegAmount(r.choice.action, r.choice.amount, r.choice.action === 'back' ? leg.max : r.balance, leg.hold);
  return why === null ? null : { kind: 'amount', why };
}

/** The chosen asset as the loan holds it. */
export const legOf = (r: Pick<LegReview, 'read' | 'choice'>): LegHeld | null => r.read?.legs.find((l) => same(l.asset, r.choice.asset)) ?? null;

/** What stops the review here, in words (empty when nothing does). */
export function legBlockers(r: LegReview, wallet: Hex, amountText: (v: bigint) => string, copy: Copy): string[] {
  const own = legRefusal(r, wallet);
  if (own?.kind === 'notBasket') return [copy.text('basketLeg.notBasket')];
  if (own?.kind === 'notHeld') return [copy.text('basketLeg.notHeld')];
  if (own?.kind === 'closed') return [closedReason(own.why, r.choice.action, r.read!, copy)];
  if (own?.kind === 'amount') return [amountReason(r.choice.action, own.why, amountText, copy)];
  if (r.dryRun === 'unread') return [copy.text('basketLeg.dryRunUnread')];
  if (r.dryRun === null || r.dryRun === 'after') return [];
  // A sanctions refusal is said in the frozen-proceeds words (RB-FROZEN).
  if (isFrozenRefusal(r.dryRun)) return [frozenRefusal(r.dryRun.code === 'SanctionsOracleUnavailable' ? 'outage' : 'flagged', copy).reason];
  return [copy.format('repay.dryRunRefused', { reason: r.dryRun.reason })];
}

/** What a re-read found changed of what the review states, or null. The
 *  health factor and the most that can be taken back move with prices: they
 *  are restated, and a limit that falls below the amount blocks the review
 *  instead of reopening it. */
export function legChanged(a: LegReview, b: LegReview, copy: Pick<CopyAccess, 'text'>): string | null {
  const [x, y] = [a.read, b.read];
  if ((x === null) !== (y === null)) return copy.text('repay.changedLoan');
  if (x !== null && y !== null) {
    if (Number(x.loan.status) !== Number(y.loan.status) || x.legs.map((l) => `${l.asset}:${l.amount}`).join('|') !== y.legs.map((l) => `${l.asset}:${l.amount}`).join('|')) return copy.text('repay.changedLoan');
    if (x.holder?.toLowerCase() !== y.holder?.toLowerCase() || x.lock !== y.lock || x.swapOrderDead !== y.swapOrderDead || x.paused !== y.paused || x.refinanceLive !== y.refinanceLive)
      return copy.text('repay.changedHolders');
  }
  const short = (r: LegReview) => r.balance !== null && r.balance < r.choice.amount;
  if (a.allowance !== b.allowance || a.approvalSteps !== b.approvalSteps || short(a) !== short(b)) return copy.text('repay.changedFunds');
  return null;
}

/** The approval's steps, then the step itself. */
export const legPromptCount = (r: Pick<LegReview, 'approvalSteps'>): number => r.approvalSteps + 1;

export function legReceipt(r: LegReview, w: { symbol: (a: Hex) => string; amount: (a: Hex, v: bigint) => string }, copy: Copy): Receipt {
  const { text, format } = copy;
  const { action, asset, amount } = r.choice;
  const unknown = { kind: 'unknown' as const, why: text('receipt.unknown') };
  const leg = legOf(r);
  const back = action === 'back';
  const held = leg?.amount ?? null;
  const hf = r.read?.healthFactor ?? null;
  const to = back ? routedDestination('credit', r.protection, copy) : null;
  const rows: Receipt['rows'][number][] = [
    { label: text(back ? 'takeBack.rowAmount' : 'addColl.rowAmount'), value: { kind: 'amount', asset, amount }, binding: true, ...(action === 'wallet' ? { movesOut: true } : {}) },
    { label: format('basketLeg.rowNow', { symbol: w.symbol(asset) }), value: held === null ? unknown : { kind: 'amount', asset, amount: held }, binding: false },
    // An amount above what is held is refused, so it is never shown negative.
    { label: format('basketLeg.rowAfter', { symbol: w.symbol(asset) }), value: held === null || (back && held < amount) ? unknown : { kind: 'amount', asset, amount: back ? held - amount : held + amount }, binding: true },
    ...(r.read?.legs ?? [])
      .filter((l) => !same(l.asset, asset))
      .map((l) => ({ label: format('basketLeg.rowOther', { symbol: w.symbol(l.asset) }), value: { kind: 'amount' as const, asset: l.asset, amount: l.amount }, binding: false })),
    back
      ? { label: text('takeBack.rowTo'), value: to === null ? unknown : { kind: 'text', text: to }, binding: true }
      : { label: text('addColl.rowHeld'), value: { kind: 'text', text: text('addColl.held') }, binding: true },
    { label: text('addColl.rowHfNow'), value: hf === null ? unknown : { kind: 'text', text: formatScaled(hf) }, binding: false },
  ];
  if (back) rows.push({ label: text('takeBack.rowMax'), value: leg?.max == null ? unknown : { kind: 'amount', asset, amount: leg.max }, binding: false });
  else rows.push({ label: text(action === 'wallet' ? 'repay.rowBalance' : 'basketLeg.rowVaultBalance'), value: r.balance === null ? unknown : { kind: 'amount', asset, amount: r.balance }, binding: false });
  if (action === 'wallet')
    rows.push({
      label: text('repay.rowApproval'),
      value: { kind: 'text', text: format(r.approvalSteps === 0 ? 'addColl.approvalCovers' : 'addColl.approvalNeeded', { amount: w.amount(asset, amount) }) },
      binding: false,
      movesOut: r.approvalSteps > 0,
    });
  const paused = r.read?.paused ?? null;
  const consequences = back
    ? [text('basketLeg.closer'), ...routeNotes('credit', r.protection, copy), text('takeBack.limitMoves'), text('basketLeg.afterHf'), text('takeBack.pauseHolds')]
    : [
        text('basketLeg.canLose'),
        ...(action === 'vault' ? [text('basketLeg.fromVault')] : []),
        text('basketLeg.afterHf'),
        text('addColl.takeBackLimit'),
        text(paused === null ? 'addColl.pauseUnread' : paused ? 'addColl.pausedOpen' : 'addColl.pauseOpen'),
        ...(r.approvalSteps > 0 ? [text('addColl.approvalBack')] : []),
      ];
  return { title: format(back ? 'takeBack.title' : 'addColl.title', { id: r.loanId.toString() }), rows, consequences, prompts: legPromptCount(r), readAt: r.readAt };
}

/** What the transaction did to the asset, from the Diamond's own record of
 *  this loan and asset, or null when it recorded nothing. */
export function legMoved(logs: readonly Log[], diamond: Hex, loanId: bigint, c: Pick<LegChoice, 'action' | 'asset'>): { amount: bigint; left: bigint; healthFactor: bigint; fromVault: boolean } | null {
  const own = logs.filter((l) => same(l.address, diamond));
  const events = parseEventLogs({ abi: DIAMOND, logs: [...own], eventName: c.action === 'back' ? 'BasketCollateralWithdrawn' : 'BasketCollateralAdded' }) as unknown as {
    args: { loanId: bigint; asset: Hex; amount: bigint; newLegAmount: bigint; newHf: bigint; fromVault?: boolean };
  }[];
  const a = events.map((e) => e.args).filter((x) => x.loanId === loanId && same(x.asset, c.asset)).at(-1);
  return a ? { amount: a.amount, left: a.newLegAmount, healthFactor: a.newHf, fromVault: a.fromVault === true } : null;
}

/** The finish card, from the transaction's own logs: what the loan then holds
 *  of the asset, the health factor after, and what left the wallet or was
 *  credited to the vault. */
export function measureLeg(r: LegReview, logs: readonly Log[], diamond: Hex, account: Hex, w: { amount: (a: Hex, v: bigint) => string; exact: (a: Hex, v: bigint) => string }, copy: Copy): LegOutcome[] {
  const { text, format } = copy;
  const { action, asset, amount } = r.choice;
  const back = action === 'back';
  const held = legOf(r)?.amount ?? 0n;
  const expected = back ? held - amount : held + amount;
  const done = legMoved(logs, diamond, r.loanId, r.choice);
  const legs: LegOutcome[] = [];
  const leftKey = back ? 'takeBack.legLeft' : 'addColl.legAdded';
  if (done === null) legs.push(missing(format(leftKey, { amount: w.exact(asset, expected) }), text(back ? 'takeBack.notTaken' : 'addColl.notAdded')));
  else {
    const label = format(leftKey, { amount: w.amount(asset, done.left) });
    legs.push(
      done.left === expected
        ? { status: 'done', label }
        : { status: 'done', label, note: format(back ? 'takeBack.leftOther' : 'addColl.addedOther', { amount: w.exact(asset, done.left), expected: w.exact(asset, expected) }) },
    );
    legs.push(
      done.healthFactor === 0n
        ? { status: 'unknown', label: text('addColl.rowHfNow'), reason: text(back ? 'takeBack.hfAfterNone' : 'addColl.hfAfterNone') }
        : { status: 'done', label: format('basketLeg.legHf', { hf: formatScaled(done.healthFactor) }) },
    );
  }
  if (action === 'vault') {
    if (done !== null) legs.push(done.fromVault && done.amount === amount ? { status: 'done', label: format('basketLeg.legFromVault', { amount: w.amount(asset, amount) }) } : { status: 'unknown', label: format('basketLeg.legFromVault', { amount: w.amount(asset, amount) }), reason: text('receipt.unknown') });
    return legs;
  }
  if (action === 'wallet') {
    const paid = moved(logs, asset, account, null);
    const label = format('addColl.legMoved', { amount: w.amount(asset, paid) });
    legs.push(paid === amount ? { status: 'done', label } : { status: 'unknown', label, reason: format('addColl.movedOther', { amount: w.exact(asset, paid), expected: w.exact(asset, amount) }) });
    return legs;
  }
  // Credited to the holder's own vault as free balance (#3710); without the
  // vault's address the credit cannot be measured.
  if (r.vault === null) return [...legs, { status: 'unknown', label: format('payout.legCredit', { what: w.amount(asset, amount) }), reason: text('payout.vaultUnread') }];
  return [
    ...legs,
    ...payoutLegs(
      {
        outcomes: claimOutcomes(logs, diamond, account, r.vault, asset, [r.loanId]),
        wallet: moved(logs, asset, null, account),
        expected: amount,
        protection: r.protection,
        what: (v) => w.amount(asset, v),
        exact: (v) => w.exact(asset, v),
        walletLeg: (what) => format('takeBack.legReceived', { amount: what }),
        walletOther: (got, want) => format('takeBack.receivedOther', { amount: got, expected: want }),
        none: (what) => format('payout.legCredit', { what }),
      },
      copy,
    ),
  ];
}
