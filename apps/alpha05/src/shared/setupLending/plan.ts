/**
 * #4102 — "Set up lending": one lending asset, one balance to add to or
 * reach, and one row per collateral, sent as one transaction
 * (`docs/DesignsAndPlans/LenderKitDesign.md` §5 and §9.1).
 *
 * Every row is one Auto-lend slot, and all of them lend from the ONE lending
 * balance the wallet has in the asset. This module holds the rules that need
 * no read: what is typed, how it is read, how the balance is stated as a
 * difference, what the rows can lend together, the protocol's limits on
 * steps, slots and closing days, and the batch itself.
 */
import {
  BALANCE,
  MIN_LEND_WINDOW_SEC,
  exposureOf,
  parseAutoLend,
  setupSteps,
  type AutoLendDraft,
  type AutoLendError,
  type AutoLendField,
  type AutoLendInput,
  type IntentRecord,
  type ParsedAutoLend,
} from '../autolend/autoLend';
import { calmCheckCall } from '../autolend/calmCheck';
import type { EffectivePreset } from '../autolend/preset';
import { NO_RENEWAL, parseRenewal, type RenewalError, type RenewalField, type RenewalInput, type RenewalTerms } from '../autolend/renewal';
import { parseAmount, type ParseError } from '../post/postModel';
import type { VaultProof } from '../post/vaultCommit';
import type { BatchStep } from '../tx/batch';
import { lendingBalanceArgs } from '@vaipakam/lib/vaultFundingCommitment';

type Hex = `0x${string}`;

/** The most steps one batch takes (`MulticallFacet.MAX_MULTICALL_CALLS`). */
export const MAX_STEPS = 30;

/** What the lender typed or switched on a row. A field left undefined has
 *  not been touched, and shows the recorded figure of the slot a row changes
 *  (or nothing, on a new one). */
export interface RowTyped {
  exposure?: string;
  ltv?: string;
  days?: string;
  rate?: string;
  minFill?: string;
  setPeriod?: boolean;
  lendUntil?: string;
  proRata?: boolean;
  fills?: boolean;
  takeover?: boolean;
  calm?: boolean;
}

export interface SetupRow {
  id: number;
  collateral: Hex | null;
  typed: RowTyped;
}

/** The whole form, kept as typed. Nothing in it is filled in for the lender. */
export interface SetupInput extends RenewalInput {
  lending: Hex | null;
  /** Whether `money` is what to add or the balance to reach. */
  basis: 'add' | 'reach';
  money: string;
  /** Undefined until the lender touches the switch. */
  relend?: boolean;
  rows: SetupRow[];
}

export const EMPTY_SETUP: SetupInput = {
  lending: null,
  basis: 'add',
  money: '',
  renewCeiling: '',
  renewInterest: false,
  renewUntil: '',
  rows: [{ id: 1, collateral: null, typed: {} }],
};

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The id a further row takes: never one already used on the form. */
export function nextRowId(rows: readonly SetupRow[]): number {
  return rows.reduce((m, r) => Math.max(m, r.id), 0) + 1;
}

/** The balance as a difference: what is there, what is added, what it
 *  reaches. */
export interface BalanceChange {
  now: bigint;
  added: bigint;
  after: bigint;
}

/** The typed money against the balance now. A balance to reach at or below
 *  the one there adds nothing; money left empty adds nothing when there is a
 *  balance already, and is asked for when there is none. */
export function balanceChange(input: Pick<SetupInput, 'basis' | 'money'>, decimals: number, now: bigint): { ok: true; change: BalanceChange } | { ok: false; error: ParseError } {
  const typed = parseAmount(input.money, decimals);
  if (!typed.ok) {
    if (now > 0n && (typed.error === 'empty' || typed.error === 'zero')) return { ok: true, change: { now, added: 0n, after: now } };
    return { ok: false, error: typed.error };
  }
  const added = input.basis === 'add' ? typed.value : typed.value > now ? typed.value - now : 0n;
  return { ok: true, change: { now, added, after: now + added } };
}

/** The renewal terms the money added is signed under; none when nothing is
 *  added, since nothing is then signed. */
export function setupRenewal(
  input: Partial<RenewalInput>,
  added: bigint,
  decimals: number,
  today: string,
): { ok: true; terms: RenewalTerms } | { ok: false; errors: Partial<Record<RenewalField, RenewalError>> } {
  return added === 0n ? { ok: true, terms: NO_RENEWAL } : parseRenewal(input, decimals, today);
}

/** What a row opens on: the recorded figures of the slot it changes or
 *  starts again, or empty fields. `consents` are the instant-market choices
 *  recorded on a running slot; a new or restarted slot opens them on, the
 *  way the single-pair form does. */
export interface RowBase {
  input: AutoLendInput | null;
  consents: { fills: boolean; takeover: boolean } | null;
}

export interface RowView {
  exposure: string;
  ltv: string;
  days: string;
  rate: string;
  minFill: string;
  setPeriod: boolean;
  lendUntil: string;
  proRata: boolean;
  fills: boolean;
  takeover: boolean;
  /** Whether lending waits while the collateral price moves fast. On unless
   *  the lender switches it off here, on a changed slot too. */
  calm: boolean;
}

/** The row as shown: what was typed, over what it opens on. */
export function rowView(typed: RowTyped, base: RowBase | null): RowView {
  const b = base?.input ?? null;
  return {
    exposure: typed.exposure ?? b?.exposure ?? '',
    ltv: typed.ltv ?? b?.ltv ?? '',
    days: typed.days ?? b?.days ?? '',
    rate: typed.rate ?? b?.rate ?? '',
    minFill: typed.minFill ?? b?.minFill ?? '',
    setPeriod: typed.setPeriod ?? b?.setPeriod ?? false,
    lendUntil: typed.lendUntil ?? b?.lendUntil ?? '',
    proRata: typed.proRata ?? b?.proRata ?? true,
    fills: typed.fills ?? base?.consents?.fills ?? true,
    takeover: typed.takeover ?? base?.consents?.takeover ?? true,
    calm: typed.calm ?? true,
  };
}

/** The row's figures, exactly. The largest exposure is always typed here:
 *  with one balance under several rows there is no amount it could default
 *  to. A row that replaces a record keeps that record's rate link; a new row
 *  has a fixed lowest rate. */
export function parseRow(
  v: RowView,
  decimals: number,
  maxDays: number,
  today: string,
  replaces: boolean,
): { ok: true; parsed: ParsedAutoLend } | { ok: false; errors: Partial<Record<AutoLendField, AutoLendError>> } {
  const out = parseAutoLend(
    {
      amount: '',
      renewCeiling: '',
      renewInterest: false,
      renewUntil: '',
      rate: v.rate,
      pricingMode: replaces ? 'keep' : 'fixed',
      ltv: v.ltv,
      days: v.days,
      setPeriod: v.setPeriod,
      lendUntil: v.lendUntil,
      proRata: v.proRata,
      exposure: v.exposure,
      minFill: v.minFill,
    },
    decimals,
    maxDays,
    true,
    today,
    true,
  );
  if (v.exposure.trim() !== '') return out;
  return { ok: false, errors: { ...(out.ok ? {} : out.errors), exposure: 'empty' } };
}

/** Why a row's collateral cannot be used, from the form alone. */
export type RowPick = 'none' | 'same-as-lending' | 'twice' | 'ok';

export function rowPick(input: Pick<SetupInput, 'lending' | 'rows'>, row: SetupRow): RowPick {
  if (row.collateral === null) return 'none';
  if (input.lending !== null && same(input.lending, row.collateral)) return 'same-as-lending';
  const first = input.rows.find((r) => r.collateral !== null && same(r.collateral, row.collateral!));
  return first !== undefined && first.id !== row.id ? 'twice' : 'ok';
}

/** How two rows share one balance, from the lender's own figures: what may
 *  go to the first row, and what is then left for the second. */
export function shareLine(first: { exposure: bigint; lent: bigint }, after: bigint): { first: bigint; left: bigint } {
  const room = first.exposure > first.lent ? first.exposure - first.lent : 0n;
  const taken = room < after ? room : after;
  return { first: taken, left: after - taken };
}

/** One row as the batch sends it. */
export interface RowPlan {
  draft: AutoLendDraft;
  base: IntentRecord | null;
  /** What the lender's choices come to on this pair. */
  effective: EffectivePreset;
  minFill: bigint;
  /** The pause for a moving price as chosen, and as recorded now (null when
   *  it could not be read: the choice is then sent, so it is never assumed). */
  calm: boolean;
  calmNow: boolean | null;
}

export interface SetupMoney {
  lending: Hex;
  added: bigint;
  renewal: RenewalTerms;
}

/** A row's own steps: its terms, its instant-market choices, whether repaid
 *  money is lent again, and the pause for a moving price where it differs. */
export function rowSteps(r: RowPlan, validUntil: bigint): BatchStep[] {
  const steps = setupSteps(r.draft, r.minFill, true, validUntil, r.base, r.effective, null, false);
  if (r.calmNow !== r.calm) steps.push(calmCheckCall(r.draft.lending, r.draft.collateral, r.draft.slot, r.calm));
  return steps;
}

/** The whole setup: the addition first, then every row, each step required. */
export function setupBatch(money: SetupMoney, rows: readonly RowPlan[], validUntil: bigint, proof: VaultProof | null): BatchStep[] {
  const steps: BatchStep[] = [];
  if (money.added > 0n && proof !== null)
    steps.push({ abi: BALANCE, functionName: 'addLendingBalance', args: [...lendingBalanceArgs({ lendingAsset: money.lending, amount: money.added, renewal: money.renewal }), proof] });
  return [...steps, ...rows.flatMap((r) => rowSteps(r, validUntil))];
}

/** The first row whose steps no longer fit in one transaction; null when
 *  they all do. */
export function firstRowOver(added: bigint, rows: readonly RowPlan[]): number | null {
  let n = added > 0n ? 1 : 0;
  for (const [i, r] of rows.entries()) {
    n += rowSteps(r, 0n).length;
    if (n > MAX_STEPS) return i;
  }
  return null;
}

/** The day an end date closes on, as the protocol counts it; 0 for none. */
export function closingDay(lendUntil: bigint): bigint {
  if (lendUntil === 0n) return 0n;
  return (lendUntil > MIN_LEND_WINDOW_SEC ? lendUntil - MIN_LEND_WINDOW_SEC : 0n) / 86_400n + 1n;
}

export interface SlotLimits {
  maxSlots: number;
  maxClosingDays: number;
}

/** The slots running on the asset, for the limits. */
export interface RunningSlot {
  collateral: Hex;
  slot: number;
  lendUntil: bigint;
}

/** The first row the protocol's limits per lending asset would refuse, and
 *  which limit: the rows are set in order, each counted against the slots as
 *  they stand by then. */
export function firstRowPastLimits(
  rows: readonly { collateral: Hex; slot: number; lendUntil: bigint }[],
  running: readonly RunningSlot[],
  limits: SlotLimits,
  chainNow: bigint,
): { row: number; limit: 'slots' | 'closing-days' } | null {
  const slots = new Map(running.map((s) => [`${s.collateral.toLowerCase()}:${s.slot}`, s.lendUntil]));
  const today = chainNow / 86_400n;
  for (const [i, r] of rows.entries()) {
    const key = `${r.collateral.toLowerCase()}:${r.slot}`;
    if (!slots.has(key) && slots.size >= limits.maxSlots) return { row: i, limit: 'slots' };
    slots.set(key, r.lendUntil);
    const days = new Set<bigint>();
    for (const [k, until] of slots) {
      const d = closingDay(until);
      if (d !== 0n && (k === key || d >= today)) days.add(d);
    }
    if (days.size > limits.maxClosingDays) return { row: i, limit: 'closing-days' };
  }
  return null;
}

/** The rows' largest exposures together, beside the balance they share. */
export function exposureSum(rows: readonly Pick<RowPlan, 'draft' | 'base'>[]): bigint {
  return rows.reduce((sum, r) => sum + exposureOf(r.draft.parsed, r.base), 0n);
}
