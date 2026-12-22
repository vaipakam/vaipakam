import { describe, expect, it } from 'vitest';
import {
  formatHealthFactor,
  HF_ONE,
  parseHealthFactor,
  topUpBoundsRefusal,
  topUpInstructionInput,
  topUpSteps,
  type BasketTopUpFacts,
} from './basketTopUp';

const W = '0x00000000000000000000000000000000000000aa';
const A = '0x00000000000000000000000000000000000000a1';
const B = '0x00000000000000000000000000000000000000b2';

const facts = (over: Partial<BasketTopUpFacts> = {}): BasketTopUpFacts => ({
  loanId: 7n,
  holdsBorrowerPosition: true,
  active: true,
  legs: [
    { asset: A, amount: 10n, priced: true },
    { asset: B, amount: 5n, priced: false },
  ],
  borrowingId: 3n,
  owner: W,
  countedLoans: [7n],
  reserveLeg: null,
  reserved: 0n,
  triggerHf: 0n,
  targetHf: 0n,
  principalPriced: true,
  ...over,
});

describe('topUpSteps', () => {
  it('offers only priced legs, and the leg step first', () => {
    const s = topUpSteps(facts(), W);
    expect(s.leg).toEqual({ open: true });
    expect(s.legChoices.map((l) => l.asset)).toEqual([A]);
    expect(s.fund).toEqual({ open: false, why: 'noLeg' });
    expect(s.arm).toEqual({ open: false, why: 'noLeg' });
    expect(s.clear).toEqual({ open: false, why: 'nothingSet' });
    expect(s.withdraw).toEqual({ open: false, why: 'nothingReserved' });
  });

  it('opens the leg step on a loan with no borrowing yet (the step opens one)', () => {
    const s = topUpSteps(facts({ borrowingId: 0n, owner: null, countedLoans: [] }), W);
    expect(s.leg.open).toBe(true);
  });

  it('opens funding and arming once a priced leg is named', () => {
    const s = topUpSteps(facts({ reserveLeg: A.toUpperCase().replace('0X', '0x') }), W);
    expect(s.fund.open).toBe(true);
    expect(s.arm.open).toBe(true);
  });

  it('closes the leg change while the reserve holds anything, and offers the withdrawal', () => {
    const s = topUpSteps(facts({ reserveLeg: A, reserved: 4n }), W);
    expect(s.leg).toEqual({ open: false, why: 'reserveHeld' });
    expect(s.withdraw.open).toBe(true);
  });

  it('refuses a borrowing that counts another loan', () => {
    const s = topUpSteps(facts({ countedLoans: [7n, 8n], reserveLeg: A }), W);
    expect(s.leg).toEqual({ open: false, why: 'sharedBorrowing' });
    expect(s.fund).toEqual({ open: false, why: 'sharedBorrowing' });
    expect(s.arm).toEqual({ open: false, why: 'sharedBorrowing' });
  });

  it('states an unread price as unknown, never as open', () => {
    const s = topUpSteps(facts({ reserveLeg: A, legs: [{ asset: A, amount: 1n, priced: null }] }), W);
    expect(s.fund).toEqual({ open: false, why: 'legPriceUnread' });
    expect(topUpSteps(facts({ reserveLeg: A, principalPriced: null }), W).arm).toEqual({ open: false, why: 'principalPriceUnread' });
  });

  it('says no leg is priced only when every leg answered', () => {
    const leg = (...priced: (boolean | null)[]) =>
      topUpSteps(facts({ legs: priced.map((p, i) => ({ asset: i === 0 ? A : B, amount: 1n, priced: p })) }), W).leg;
    expect(leg(false, null)).toEqual({ open: false, why: 'legPricesUnread' });
    expect(leg(null, null)).toEqual({ open: false, why: 'legPricesUnread' });
    expect(leg(false, false)).toEqual({ open: false, why: 'noPricedLeg' });
    expect(leg(false, true)).toEqual({ open: true });
  });

  it('closes every step but the withdrawal for someone other than the owner', () => {
    const s = topUpSteps(facts({ owner: B, reserved: 2n }), W);
    expect(s.leg).toEqual({ open: false, why: 'notOwner' });
    expect(s.withdraw.open).toBe(true);
  });

  it('is closed on a single-collateral loan', () => {
    expect(topUpSteps(facts({ legs: [] }), W).leg).toEqual({ open: false, why: 'notBasket' });
  });
});

describe('levels', () => {
  const bounds = { triggerMinHf: (105n * HF_ONE) / 100n, triggerMaxHf: (145n * HF_ONE) / 100n, targetMaxHf: 2n * HF_ONE, minMarginHf: HF_ONE / 20n };
  it('applies the contract bounds', () => {
    expect(topUpBoundsRefusal(parseHealthFactor('1.2')!, parseHealthFactor('1.4')!, bounds)).toBeNull();
    expect(topUpBoundsRefusal(parseHealthFactor('1.0')!, parseHealthFactor('1.4')!, bounds)).toBe('triggerLow');
    expect(topUpBoundsRefusal(parseHealthFactor('1.5')!, parseHealthFactor('1.8')!, bounds)).toBe('triggerHigh');
    expect(topUpBoundsRefusal(parseHealthFactor('1.2')!, parseHealthFactor('1.24')!, bounds)).toBe('marginShort');
    expect(topUpBoundsRefusal(parseHealthFactor('1.2')!, parseHealthFactor('2.1')!, bounds)).toBe('targetHigh');
  });
  it('parses and prints a health factor without rounding', () => {
    expect(parseHealthFactor('1.25')).toBe((125n * HF_ONE) / 100n);
    expect(parseHealthFactor('1,2')).toBeNull();
    expect(parseHealthFactor('-1')).toBeNull();
    expect(parseHealthFactor('1.' + '1'.repeat(19))).toBeNull();
    expect(formatHealthFactor((125n * HF_ONE) / 100n)).toBe('1.25');
    expect(formatHealthFactor(2n * HF_ONE)).toBe('2');
  });
  it('sets the top-up alone', () => {
    expect(topUpInstructionInput(1n, 2n)).toEqual({ topUpTriggerHf: 1n, topUpTargetHf: 2n, payInterest: false, repayAtDue: false, repayLeadSeconds: 0 });
  });
});
