/**
 * #4534 step 3b — the owner's refill rule on a borrowing's collateral
 * reserve: what the position page states, what each step's review stands on,
 * and its outcome measured from the transaction's own record.
 *
 * The owner signs the rule once (`setRefillRule`, proven by a `ReserveRefill`
 * signature in their vault's own domain) and ends it with a call on the vault
 * itself (`endRefillRule`), whatever the network's switch says. Neither moves
 * anything. The read, the rule's state and what the contract would refuse are
 * the shared rule (`@vaipakam/lib/reserveRefillView`), so this app and the
 * connected app cannot disagree; the protocol's dry run stays the last word.
 */
import { formatUnits, type Abi, type Log, type PublicClient } from 'viem';
import { DIAMOND_ABI_VIEM, ReserveRefillFacetABI } from '@vaipakam/contracts/abis';
import { formatHealthFactor, parseHealthFactor } from '@vaipakam/lib/basketTopUp';
import { signatureProofTypedData } from '@vaipakam/lib/offerPostCommitment';
import {
  checkRefillRule,
  effectiveLevels,
  endRefillCall,
  readReserveRefillWith,
  refillOfferRefusals,
  refillBinding,
  refillLive,
  refillRuleEnded,
  refillRuleSet,
  refillSkip,
  refillStatus,
  type RefillBinding,
  type RefillFacts,
  type RefillRefusal,
  type RefillSkip,
  type RefillState,
  type StoredRefillRule,
} from '@vaipakam/lib/reserveRefillView';
import { reserveRefillArgs, reserveRefillCommitment, type RefillRule, type ReserveRefillSet } from '@vaipakam/lib/vaultFundingCommitment';
import type { OwnStateClient } from '../../chain/ownRail';
import { lendUntilSeconds, localToday } from '../autolend/autoLend';
import type { CopyAccess, CopyKey } from '../copy/useCopy';
import { refusalFromError } from '../eligibility/refusal';
import type { Refusal } from '../eligibility/types';
import { parseAmount } from '../post/postModel';
import { assumedProof, assumeSignedOverride, proveCommitment, type CommitIo, type Proved, type VaultProof } from '../post/vaultCommit';
import { figured, textValue, type Receipt, type ReceiptRow, type ReceiptText } from '../receipt/types';
import { frozenRefusal, isFrozenRefusal } from '../sanctions/posture';
import { chainValidUntil } from '../tx/deadline';
import type { LegOutcome } from '../tx/outcome';
import { askThrough } from '../tx/simulate';
import { formatSpan, formatUtc, shortAddress } from '../ui/format';

type Hex = `0x${string}`;
type Copy = Pick<CopyAccess, 'text' | 'format'>;

const REFILL = ReserveRefillFacetABI as Abi;
const DIAMOND = DIAMOND_ABI_VIEM as Abi;

/** An amount in words: short, or with every digit. */
export type AmountText = (asset: Hex, v: bigint, exact: boolean) => string;

/** A 1e18 health factor as typed, every digit kept. */
export const hfText = formatHealthFactor;

// ─── The read ──────────────────────────────────────────────────────────

/** The shared read through alpha05's rail, at one block. */
export async function readRefill(c: PublicClient, diamond: Hex, loanId: bigint): Promise<RefillState> {
  const blockNumber = await c.getBlockNumber({ cacheTime: 0 });
  return readReserveRefillWith(
    {
      read: <T,>(functionName: string, args: readonly unknown[] = []) => c.readContract({ address: diamond, abi: DIAMOND, functionName, args, blockNumber }) as Promise<T>,
      readAt: <T,>(to: Hex, abi: Abi, functionName: string, args: readonly unknown[] = []) => c.readContract({ address: to, abi, functionName, args, blockNumber }) as Promise<T>,
      blockTime: async () => (await c.getBlock({ blockNumber })).timestamp,
      isMissing: (e) => refusalFromError(e).code === 'FunctionDoesNotExist',
    },
    loanId,
  );
}

const same = (a: string | null, b: string) => a !== null && a.toLowerCase() === b.toLowerCase();

/** Whether the page has anything to say here to `wallet`: it may record or
 *  end a rule, and there is a top-up for one to serve or a rule on record. */
export function refillShown(s: RefillState | null, wallet: string): s is Extract<RefillState, { kind: 'ready' }> {
  if (s?.kind !== 'ready') return false;
  if (!same(s.owner, wallet) && !same(s.ender, wallet)) return false;
  return s.topUpTriggerHf !== 0n || s.room.rule !== null;
}

// ─── What the page states ──────────────────────────────────────────────

/** The rule's state in one sentence. */
export function statusText(f: RefillFacts, copy: Copy): string {
  const { text, format } = copy;
  const s = refillStatus(f);
  switch (s.kind) {
    case 'none':
      return text('refill.statusNone');
    case 'ended':
      return text('refill.statusEnded');
    case 'expired':
      return format('refill.statusExpired', { when: formatUtc(s.at) });
    case 'stopped':
      return text(s.why === 'recovered' ? 'refill.statusRecovered' : 'refill.statusChanged');
    case 'locked':
      return text('refill.statusLocked');
    case 'waiting':
      return format(s.why === 'unlock' ? 'refill.statusUnlockWait' : 'refill.statusSpacing', { when: formatUtc(s.until), gap: formatSpan(Number(f.room.spacing)) });
    case 'otherAsset':
      return text('refill.statusOtherAsset');
    case 'noTopUp':
      return text('refill.statusNoTopUp');
    case 'noRoom':
      return text(s.why === 'window' ? 'refill.statusDayUsed' : 'refill.statusAtFloor');
    case 'ready':
      return text('refill.statusReady');
    case 'other':
      return format('refill.statusOther', { code: String(s.reason) });
  }
}

const BINDING_KEY: Readonly<Record<RefillBinding, CopyKey>> = {
  need: 'refill.bindNeed',
  perRefill: 'refill.bindPerRefill',
  perDay: 'refill.bindPerDay',
  floor: 'refill.bindFloor',
  spendable: 'refill.bindSpendable',
};

const SKIP_KEY: Readonly<Record<RefillSkip, CopyKey>> = {
  noRule: 'refill.skipNoRule',
  expired: 'refill.skipExpired',
  locked: 'refill.skipLocked',
  recovered: 'refill.skipRecovered',
  changed: 'refill.skipChanged',
  unlockWait: 'refill.skipWait',
  spacing: 'refill.skipWait',
  amount: 'refill.skipAmount',
  perDayUsed: 'refill.skipDayUsed',
  atFloor: 'refill.skipAtFloor',
  otherAsset: 'refill.skipOtherAsset',
  nothingSpendable: 'refill.skipSpendable',
  refused: 'refill.skipRefused',
};

/** Why no refill ran, by the contract's code, in words. */
export function refillSkipText(code: number, nextAt: number | bigint, copy: Copy): string {
  const skip = refillSkip(code);
  return skip === null ? copy.format('refill.skipOther', { code: String(code) }) : copy.format(SKIP_KEY[skip], { when: formatUtc(nextAt) });
}

/** What a refill would do if it ran now, by the platform's own plan; null
 *  while the switch is off or no rule is in force (the plan is empty then,
 *  which is not "nothing is due"). */
export function refillNowText(f: RefillFacts, amount: AmountText, copy: Copy): string | null {
  const rule = f.room.rule;
  if (!f.enabled || rule === null || f.topUpTriggerHf === 0n || !refillLive(refillStatus(f))) return null;
  const { plan } = f;
  if (plan.gap === 0n) return copy.text('refill.nowNone');
  if (plan.amount > 0n) {
    const b = refillBinding(plan.binding);
    return copy.format('refill.nowRuns', {
      amount: amount(rule.asset, plan.amount, false),
      gap: amount(rule.asset, plan.gap, false),
      limit: copy.text(b === null ? 'refill.bindOther' : BINDING_KEY[b]),
    });
  }
  const reason = refillSkipText(plan.reason, plan.nextAt, copy);
  return copy.format('refill.nowSkipped', { gap: amount(rule.asset, plan.gap, false), reason });
}

/** One refusal in words. */
export function refusalText(r: RefillRefusal, copy: Copy): string {
  const { text, format } = copy;
  switch (r.code) {
    case 'switchOff':
      return text('refill.switchOff');
    case 'notSetter':
      return r.setter === null ? text('refill.refuseReplaced') : format('refill.refuseNotOwner', { owner: shortAddress(r.setter) });
    case 'accountLocked':
      return text('refill.refuseLocked');
    case 'noTopUp':
      return text('refill.refuseNoTopUp');
    case 'legNotNamed':
      return text('refill.refuseNoLeg');
    case 'notPriced':
      return text('refill.refuseNoPrice');
    case 'collateralElsewhere':
      return format('refill.refuseElsewhere', { id: r.loanId.toString() });
    case 'targetAboveMax':
      return format('refill.errTargetMax', { max: hfText(r.maxHf) });
    case 'triggerNotBelowTarget':
      return text('refill.errOrder');
    case 'zeroLimit':
      return text(r.limit === 'perRefill' ? 'refill.errPerRefill' : 'refill.errPerDay');
    case 'endPassed':
      return text('refill.errEnd');
  }
}

// ─── The form ──────────────────────────────────────────────────────────

/** The rule as typed. Nothing is filled in for a first rule. */
export interface RefillInput {
  trigger: string;
  target: string;
  floor: string;
  perRefill: string;
  perDay: string;
  /** The last day the rule runs (`YYYY-MM-DD`). */
  until: string;
}
export type RefillField = keyof RefillInput;
export const EMPTY_REFILL: RefillInput = { trigger: '', target: '', floor: '', perRefill: '', perDay: '', until: '' };

/** Why no rule can be set by `wallet` now, whatever it would say. */
export const ruleOpenings = (f: RefillFacts, wallet: Hex): RefillRefusal[] => refillOfferRefusals(f, wallet);

/** The rule on record as the form holds it, for changing it. A rule for
 *  another token than the reserve's starts empty: its amounts are not this
 *  token's. An end that has passed is not carried over. */
export function inputFromRule(f: Pick<RefillFacts, 'asset' | 'room' | 'nowSec'>, decimals: number): RefillInput {
  const r = f.room.rule;
  if (r === null || f.asset === null || !same(r.asset, f.asset)) return EMPTY_REFILL;
  return {
    trigger: hfText(r.triggerHf),
    target: hfText(r.targetHf),
    floor: formatUnits(r.floor, decimals),
    perRefill: formatUnits(r.maxPerRefill, decimals),
    perDay: formatUnits(r.maxPerWindow, decimals),
    until: r.endsAt <= f.nowSec || r.endsAt > 253_402_300_799n ? '' : localToday(new Date(Number(r.endsAt) * 1000)),
  };
}

/** The form's steps: one decision each. */
export const REFILL_STEPS: readonly { id: string; name: CopyKey; fields: readonly RefillField[] }[] = [
  { id: 'levels', name: 'refill.stepLevels', fields: ['trigger', 'target'] },
  { id: 'limits', name: 'refill.stepLimits', fields: ['floor', 'perRefill', 'perDay'] },
  { id: 'end', name: 'refill.stepEnd', fields: ['until'] },
];

/** The typed rule, or what is wrong with each field, in words. Zero is a
 *  floor ("keep nothing"), never a limit. */
export function parseRefill(
  input: RefillInput,
  decimals: number,
  today: string,
  f: Pick<RefillFacts, 'targetMaxHf'>,
  copy: Copy,
): { rule: RefillRule | null; errors: Partial<Record<RefillField, string>> } {
  const errors: Partial<Record<RefillField, string>> = {};
  const level = (field: 'trigger' | 'target'): bigint => {
    const v = parseHealthFactor(input[field]);
    if (v === null || v === 0n) errors[field] = copy.text('refill.errLevel');
    return v ?? 0n;
  };
  const triggerHf = level('trigger');
  const targetHf = level('target');
  if (!errors.trigger && !errors.target) {
    if (targetHf > f.targetMaxHf) errors.target = refusalText({ code: 'targetAboveMax', maxHf: f.targetMaxHf }, copy);
    else if (triggerHf >= targetHf) errors.target = refusalText({ code: 'triggerNotBelowTarget' }, copy);
  }
  const amount = (field: 'floor' | 'perRefill' | 'perDay', zeroOk: boolean): bigint => {
    const p = parseAmount(input[field], decimals);
    if (p.ok) return p.value;
    if (p.error === 'zero' && zeroOk) return 0n;
    errors[field] =
      p.error === 'zero'
        ? refusalText({ code: 'zeroLimit', limit: field === 'perRefill' ? 'perRefill' : 'perDay' }, copy)
        : p.error === 'decimals'
          ? copy.format('refill.errDecimals', { decimals: String(decimals) })
          : copy.text(field === 'floor' ? 'refill.errFloor' : 'refill.errAmount');
    return 0n;
  };
  const floor = amount('floor', true);
  const maxPerRefill = amount('perRefill', false);
  const maxPerWindow = amount('perDay', false);
  const d = input.until.trim();
  let endsAt = 0n;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(Date.parse(`${d}T00:00:00Z`))) errors.until = copy.text('refill.errDate');
  else if (d <= today) errors.until = refusalText({ code: 'endPassed' }, copy);
  else endsAt = lendUntilSeconds(d);
  if (Object.keys(errors).length > 0) return { rule: null, errors };
  return { rule: { triggerHf, targetHf, floor, maxPerRefill, maxPerWindow, endsAt }, errors };
}

// ─── The review ────────────────────────────────────────────────────────

export type RefillChoice = { action: 'set'; rule: RefillRule } | { action: 'end' };

export interface RefillReview {
  /** The wallet and network the review was read under (RB-REVIEW). */
  identity: string;
  account: Hex;
  loanId: bigint;
  choice: RefillChoice;
  facts: RefillFacts;
  /** The protocol's dry run: null when it passes, 'unread' when it could not
   *  be run. Not asked when the shared rule already refuses. */
  dryRun: Refusal | null | 'unread';
  readAt: number;
}

/** What the owner signs and the call carries, as one value. */
export function refillSet(r: Pick<RefillReview, 'choice' | 'facts'>): ReserveRefillSet {
  if (r.choice.action !== 'set' || r.facts.asset === null) throw new Error('a refill rule needs its borrowing and its reserve asset');
  return { borrowingId: r.facts.borrowingId, asset: r.facts.asset, rule: r.choice.rule };
}

/** The typed data the owner signs, in their vault's domain. */
export function refillTypedData(chainId: number, vault: Hex, set: ReserveRefillSet, nonce: bigint, deadline: bigint) {
  return signatureProofTypedData(reserveRefillCommitment(set, { nonce, deadline }), chainId, vault);
}

/** The send step's proof for `set`, good until `deadline`. */
export function proveRefill(io: CommitIo<ReturnType<typeof refillTypedData>>, set: ReserveRefillSet, deadline: bigint): Promise<Proved> {
  return proveCommitment(io, (vault, nonce, until) => refillTypedData(io.chainId, vault, set, nonce, until), deadline);
}

/** The call the review stands for. A rule is never sent without its proof. */
export function refillCall(r: Pick<RefillReview, 'choice' | 'facts'>, diamond: Hex, proof: VaultProof | null): { address: Hex; abi: Abi; functionName: string; args: readonly unknown[] } {
  if (r.choice.action === 'end') return endRefillCall(r.facts.vault, r.facts.borrowingId);
  if (proof === null) throw new Error('a refill rule needs the owner’s signature');
  return { address: diamond, abi: REFILL, functionName: 'setRefillRule', args: [...reserveRefillArgs(refillSet(r)), proof] };
}

/** Why the app's own rule closes the step, before the protocol is asked. */
export function refillRefusals(r: Pick<RefillReview, 'choice' | 'facts' | 'account'>, copy: Copy): string[] {
  if (r.choice.action === 'set') return checkRefillRule(r.choice.rule, r.facts, r.account).map((x) => refusalText(x, copy));
  if (!same(r.facts.ender, r.account)) return [copy.format('refill.refuseNotEnder', { owner: shortAddress(r.facts.ender) })];
  return refillLive(refillStatus(r.facts)) ? [] : [copy.text('refill.refuseNothingToEnd')];
}

export async function readRefillReview(own: OwnStateClient, diamond: Hex, loanId: bigint, choice: RefillChoice, identity: string, copy: Copy): Promise<RefillReview> {
  const account = own.account;
  const facts = (await own.read((c) => readRefill(c, diamond, loanId))).value;
  if (facts.kind !== 'ready') throw new Error(copy.text('refill.goneBorrowing'));
  const base: RefillReview = { identity, account, loanId, choice, facts, dryRun: null, readAt: Date.now() };
  if (refillRefusals(base, copy).length > 0) return base;
  // The signature is asked for only at the send: the dry run assumes it, so
  // every other check runs as it will.
  const dry = await askThrough(own, async (c) => {
    if (choice.action === 'end') return c.simulateContract({ ...refillCall(base, diamond, null), account } as never);
    const proof = assumedProof(await chainValidUntil(c, 'setRefillRule'));
    return c.simulateContract({ ...refillCall(base, diamond, proof), account, stateOverride: assumeSignedOverride(account) } as never);
  });
  return { ...base, dryRun: dry.kind === 'reverted' ? refusalFromError(dry.error) : dry.kind === 'unreadable' ? 'unread' : null };
}

/** What stops the review here, in words (empty when nothing does). */
export function refillBlockers(r: RefillReview, copy: Copy): string[] {
  const rule = refillRefusals(r, copy);
  if (rule.length > 0) return rule;
  if (r.dryRun === 'unread') return [copy.text('basketTopUp.dryRunUnread')];
  if (r.dryRun === null) return [];
  // A sanctions refusal is said in the frozen-proceeds words (RB-FROZEN).
  if (isFrozenRefusal(r.dryRun)) return [frozenRefusal(r.dryRun.code === 'SanctionsOracleUnavailable' ? 'outage' : 'flagged', copy).reason];
  return [copy.format('basketTopUp.dryRunRefused', { reason: r.dryRun.reason })];
}

const ruleKey = (x: StoredRefillRule | null) => (x === null ? null : [x.commitment, x.ended]);

/** Everything a review states that a re-read may move. Free balance, the
 *  reserve and what a refill would do now move with every block and are
 *  restated, not reopened. */
export function refillChanged(a: RefillReview, b: RefillReview, copy: Copy): string | null {
  const key = (r: RefillReview) =>
    JSON.stringify(
      [r.facts.borrowingId, r.facts.vault, r.facts.asset, r.facts.topUpTriggerHf, r.facts.topUpTargetHf, ruleKey(r.facts.room.rule)],
      (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : typeof v === 'string' ? v.toLowerCase() : v),
    );
  if (key(a) !== key(b)) return copy.text('refill.changed');
  if (refillBlockers(a, copy).join() !== refillBlockers(b, copy).join()) return copy.text('repay.changedVerdict');
  return null;
}

/** A rule is signed, then sent; ending one is a single step. */
export const refillPrompts = (c: RefillChoice): number => (c.action === 'set' ? 2 : 1);

export function refillTitle(c: RefillChoice, borrowingId: bigint, copy: Copy): string {
  return copy.format(c.action === 'set' ? 'refill.titleSet' : 'refill.titleEnd', { id: borrowingId.toString() });
}

export function refillReceipt(r: RefillReview, amount: AmountText, symbol: (asset: Hex) => string, copy: Copy): Receipt {
  const { text, format } = copy;
  const f = r.facts;
  const c = r.choice;
  const rule: RefillRule | null = c.action === 'set' ? c.rule : f.room.rule;
  const asset = c.action === 'set' ? f.asset : (f.room.rule?.asset ?? null);
  const rows: ReceiptRow[] = [{ label: text('basketTopUp.rowBorrowing'), value: { kind: 'text', text: format('basketTopUp.borrowingId', { id: f.borrowingId.toString() }) }, binding: true }];
  if (rule !== null && asset !== null) {
    rows.push(
      { label: text('refill.rowAsset'), value: { kind: 'text', text: symbol(asset) }, binding: true },
      { label: text('refill.rowLevels'), value: { kind: 'text', text: format('refill.levels', { trigger: hfText(rule.triggerHf), target: hfText(rule.targetHf) }) }, binding: true },
      { label: text('refill.rowFloor'), value: { kind: 'amount', asset, amount: rule.floor }, binding: true },
      { label: text('refill.rowPerRefill'), value: { kind: 'amount', asset, amount: rule.maxPerRefill }, binding: true },
      { label: text('refill.rowPerDay'), value: textValue(figured((exact) => format('refill.perDayValue', { amount: amount(asset, rule.maxPerWindow, exact) }))), binding: true },
      { label: text('refill.rowEnds'), value: { kind: 'time', unixSeconds: Number(rule.endsAt) }, binding: true },
    );
  }
  const consequences: ReceiptText[] = [];
  if (c.action === 'set') {
    consequences.push(text('refill.noMoneyNow'), text('refill.staysInVault'), text('refill.canLose'));
    const e = effectiveLevels(c.rule, f.topUpTriggerHf, f.topUpTargetHf);
    if (e.triggerHf !== c.rule.triggerHf || e.targetHf !== c.rule.targetHf) consequences.push(format('refill.capped', { trigger: hfText(e.triggerHf), target: hfText(e.targetHf) }));
    if (c.rule.maxPerRefill > c.rule.maxPerWindow) consequences.push(text('refill.dayBelowRefill'));
    if (refillLive(refillStatus(f))) consequences.push(text('refill.replaces'));
    consequences.push(text('refill.whatEnds'));
    if (f.basket) consequences.push(text('refill.basketLeg'));
    consequences.push(text('refill.noPromise'));
  } else {
    consequences.push(text('refill.endNow'), text('refill.endKeeps'));
  }
  return { title: refillTitle(c, f.borrowingId, copy), rows, consequences, prompts: refillPrompts(c), readAt: r.readAt };
}

/** RB-CONFIDENCE — the outcome, from the transaction's own record: the
 *  platform's for a rule, the vault's for ending one. */
export function measureRefill(r: RefillReview, logs: readonly Log[], diamond: Hex, copy: Copy): LegOutcome[] {
  const { text } = copy;
  const done = r.choice.action === 'set' ? refillRuleSet(logs, diamond, r.facts.borrowingId) !== null : refillRuleEnded(logs, r.facts.vault, r.facts.borrowingId);
  const label = text(r.choice.action === 'set' ? 'refill.doneSet' : 'refill.doneEnd');
  return [done ? { status: 'done', label } : { status: 'not-done', label, reason: text('refill.notRecorded') }];
}
