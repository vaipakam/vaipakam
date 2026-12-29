import { describe, expect, it } from 'vitest';
import { autoLendDraft, inputFromIntent, type IntentRecord } from '../autolend/autoLend';
import type { EffectivePreset } from '../autolend/preset';
import { NO_RENEWAL } from '../autolend/renewal';
import {
  EMPTY_SETUP,
  balanceChange,
  closingDay,
  exposureSum,
  firstRowOver,
  firstRowPastLimits,
  nextRowId,
  parseRow,
  rowPick,
  rowSteps,
  rowView,
  setupBatch,
  setupRenewal,
  shareLine,
  type RowPlan,
  type RowTyped,
} from './plan';

type Hex = `0x${string}`;
const USDC = '0x1111111111111111111111111111111111111111' as Hex;
const A = '0x2222222222222222222222222222222222222222' as Hex;
const B = '0x3333333333333333333333333333333333333333' as Hex;
const E6 = 10n ** 6n;
const DAY = 86_400n;
const TODAY = '2027-01-10';
const PROOF = { proof: 1, nonce: 7n, deadline: 99n, sig: '0x12' as Hex };
const ON: EffectivePreset = { proRata: true, fills: true, renewal: false, takeover: true, relend: 'on', relendStep: true };

const RECORD: IntentRecord = {
  active: true,
  maxExposure: 2000n * E6,
  minRateBps: 550n,
  maxInitLtvBps: 6000,
  maxDurationDays: 60,
  minFillAmount: 200n * E6,
  requiresKeeperAuth: false,
  termsSetAt: 1n,
  lendUntil: 0n,
  acceptsProRata: true,
  linkKind: 0,
  linkMarginBps: 0,
};

const typed = (over: RowTyped = {}): RowTyped => ({ exposure: '1000', ltv: '60', days: '30', rate: '8', ...over });

function plan(collateral: Hex, over: Partial<RowPlan> = {}, t: RowTyped = typed()): RowPlan {
  const p = parseRow(rowView(t, null), 6, 365, TODAY, false);
  if (!p.ok) throw new Error(JSON.stringify(p.errors));
  return { draft: autoLendDraft(USDC, collateral, p.parsed), base: null, effective: ON, minFill: 100n * E6, calm: true, calmNow: true, ...over };
}
const names = (steps: readonly { functionName: string }[]) => steps.map((s) => s.functionName);

describe('the balance as a difference', () => {
  it('adds what is typed, or only what is missing to the balance to reach', () => {
    expect(balanceChange({ basis: 'add', money: '500' }, 6, 200n * E6)).toEqual({ ok: true, change: { now: 200n * E6, added: 500n * E6, after: 700n * E6 } });
    expect(balanceChange({ basis: 'reach', money: '500' }, 6, 200n * E6)).toEqual({ ok: true, change: { now: 200n * E6, added: 300n * E6, after: 500n * E6 } });
  });

  it('adds nothing for a balance already reached, and takes nothing out', () => {
    expect(balanceChange({ basis: 'reach', money: '100' }, 6, 200n * E6)).toEqual({ ok: true, change: { now: 200n * E6, added: 0n, after: 200n * E6 } });
  });

  it('takes empty or zero money only where a balance is already there', () => {
    expect(balanceChange({ basis: 'add', money: '' }, 6, 1n)).toMatchObject({ ok: true, change: { added: 0n } });
    expect(balanceChange({ basis: 'add', money: '0' }, 6, 1n)).toMatchObject({ ok: true, change: { added: 0n } });
    expect(balanceChange({ basis: 'add', money: '' }, 6, 0n)).toEqual({ ok: false, error: 'empty' });
    expect(balanceChange({ basis: 'add', money: 'x' }, 6, 5n)).toMatchObject({ ok: false });
  });

  it('asks for the renewal limit only when money is added', () => {
    expect(setupRenewal(EMPTY_SETUP, 0n, 6, TODAY)).toEqual({ ok: true, terms: NO_RENEWAL });
    expect(setupRenewal(EMPTY_SETUP, 1n, 6, TODAY)).toMatchObject({ ok: false, errors: { renewCeiling: 'empty' } });
    expect(setupRenewal({ renewCeiling: '0' }, 1n, 6, TODAY)).toEqual({ ok: true, terms: NO_RENEWAL });
  });
});

describe('a row', () => {
  it('opens with no figure filled in and its switches on', () => {
    expect(rowView({}, null)).toEqual({ exposure: '', ltv: '', days: '', rate: '', minFill: '', setPeriod: false, lendUntil: '', proRata: true, fills: true, takeover: true, calm: true });
  });

  it('shows the recorded figures of the slot it changes, with what was typed over them', () => {
    const base = { input: inputFromIntent(RECORD, 6), consents: { fills: false, takeover: true } };
    expect(rowView({ rate: '7' }, base)).toMatchObject({ exposure: '2000', ltv: '60', rate: '7', days: '60', minFill: '200', fills: false, takeover: true });
    // Emptied on purpose stays empty: it is not filled in again.
    expect(rowView({ rate: '' }, base).rate).toBe('');
  });

  it('asks for its largest exposure, beside every other figure left open', () => {
    const p = parseRow(rowView({}, null), 6, 365, TODAY, false);
    expect(!p.ok && p.errors).toMatchObject({ exposure: 'empty', rate: 'empty', ltv: 'empty' });
  });

  it('keeps the rate link of a record it replaces, and is a fixed rate otherwise', () => {
    const at = (replaces: boolean) => {
      const p = parseRow(rowView(typed(), null), 6, 365, TODAY, replaces);
      return p.ok ? p.parsed.pricing : null;
    };
    expect(at(true)).not.toEqual(at(false));
  });

  it('refuses the asset lent and a collateral another row already has', () => {
    const rows = [
      { id: 1, collateral: A, typed: {} },
      { id: 2, collateral: A.toUpperCase().replace('0X', '0x') as Hex, typed: {} },
      { id: 3, collateral: USDC, typed: {} },
      { id: 4, collateral: null, typed: {} },
    ];
    expect(rows.map((r) => rowPick({ lending: USDC, rows }, r))).toEqual(['ok', 'twice', 'same-as-lending', 'none']);
    expect(nextRowId(rows)).toBe(5);
  });
});

describe('two rows on one balance', () => {
  it('states what the first may take and what is then left', () => {
    expect(shareLine({ exposure: 600n, lent: 0n }, 1000n)).toEqual({ first: 600n, left: 400n });
    expect(shareLine({ exposure: 600n, lent: 200n }, 1000n)).toEqual({ first: 400n, left: 600n });
    expect(shareLine({ exposure: 5000n, lent: 0n }, 1000n)).toEqual({ first: 1000n, left: 0n });
    expect(shareLine({ exposure: 100n, lent: 300n }, 1000n)).toEqual({ first: 0n, left: 1000n });
  });

  it('adds up the largest exposures', () => {
    expect(exposureSum([plan(A), plan(B)])).toBe(2000n * E6);
  });
});

describe('the batch', () => {
  it('adds the money first, then sets each row', () => {
    const steps = setupBatch({ lending: USDC, added: 5n, renewal: NO_RENEWAL }, [plan(A), plan(B)], 9n, PROOF);
    expect(names(steps)).toEqual(['addLendingBalance', 'setLenderIntent', 'setInstantSlot', 'setRelendReturns', 'setLenderIntent', 'setInstantSlot', 'setRelendReturns']);
    expect(steps[0]!.args[1]).toBe(5n);
  });

  it('leaves the addition out where nothing is added or nothing proves it yet', () => {
    expect(names(setupBatch({ lending: USDC, added: 0n, renewal: NO_RENEWAL }, [plan(A)], 9n, PROOF))[0]).toBe('setLenderIntent');
    expect(names(setupBatch({ lending: USDC, added: 5n, renewal: NO_RENEWAL }, [plan(A)], 9n, null))[0]).toBe('setLenderIntent');
  });

  it('sends the pause for a moving price only where it differs or could not be read', () => {
    const last = (r: RowPlan) => names(rowSteps(r, 9n)).at(-1);
    expect(last(plan(A))).toBe('setRelendReturns');
    expect(last(plan(A, { calm: false }))).toBe('setIntentCalmCheck');
    expect(last(plan(A, { calmNow: null }))).toBe('setIntentCalmCheck');
  });

  it('names the first row that no longer fits in one transaction', () => {
    const four = { calm: false };
    const seven = Array.from({ length: 7 }, () => plan(A, four));
    expect(firstRowOver(1n, seven)).toBeNull(); // 1 + 28
    expect(firstRowOver(1n, [...seven, plan(A, four)])).toBe(7);
  });
});

describe('the limits per lending asset', () => {
  const now = 1000n * DAY;
  const until = (d: bigint) => (1000n + d) * DAY + 100n;
  const row = (collateral: Hex, lendUntil = 0n, slot = 0) => ({ collateral, slot, lendUntil });

  it('counts a new slot, and not one that is changed', () => {
    const running = [row(A)];
    expect(firstRowPastLimits([row(A), row(B)], running, { maxSlots: 2, maxClosingDays: 4 }, now)).toBeNull();
    expect(firstRowPastLimits([row(A), row(B)], running, { maxSlots: 1, maxClosingDays: 4 }, now)).toEqual({ row: 1, limit: 'slots' });
  });

  it('counts each day an end date closes on once, and never one without an end', () => {
    const limits = { maxSlots: 9, maxClosingDays: 1 };
    expect(firstRowPastLimits([row(A, until(5n)), row(B, until(5n))], [], limits, now)).toBeNull();
    expect(firstRowPastLimits([row(A, until(5n)), row(B)], [], limits, now)).toBeNull();
    expect(firstRowPastLimits([row(A, until(5n)), row(B, until(6n))], [], limits, now)).toEqual({ row: 1, limit: 'closing-days' });
  });

  it('frees the day a changed slot no longer closes on', () => {
    expect(firstRowPastLimits([row(A, until(6n))], [row(A, until(5n))], { maxSlots: 9, maxClosingDays: 1 }, now)).toBeNull();
    // A day already past counts for nothing.
    expect(firstRowPastLimits([row(B, until(6n))], [row(A, until(-5n))], { maxSlots: 9, maxClosingDays: 1 }, now)).toBeNull();
    expect(closingDay(0n)).toBe(0n);
  });
});
