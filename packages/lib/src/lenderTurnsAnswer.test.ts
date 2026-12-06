import { describe, expect, it } from 'vitest';
import { LenderTurnsAnswerError, parseLenderTurnsAnswer, parseOfferTurnsAnswer, rateKey, turnsFor, type TurnSlot } from './lenderTurnsAnswer';

const A = '0x' + 'aa'.repeat(20);
const slot = (o: Partial<TurnSlot>): TurnSlot => ({
  owner: A, slot: 0, minRateBps: 500, linkKind: 0, linkMarginBps: null, lendUntil: 0, termsSetAt: 10, balanceWaitingSince: 5, ...o,
});

describe('lender turns', () => {
  it('compares rate terms only when the market link is recorded', () => {
    expect(rateKey(slot({}))).toBe('fixed:500');
    expect(rateKey(slot({ linkKind: 1, linkMarginBps: 25 }))).toBe('link:1:25:500');
    expect(rateKey(slot({ linkKind: null }))).toBeNull();
    expect(rateKey(slot({ linkKind: 1, linkMarginBps: null }))).toBeNull();
  });

  it('gives no place to a slot whose market link is not recorded', () => {
    const [s] = turnsFor(A, [slot({ linkKind: null })], 100);
    expect(s).toMatchObject({ linked: null, place: null, waitingSince: 10 });
  });

  it('refuses an answer whose place counts do not add up, and an unknown rule', () => {
    const base = {
      chainId: 1, lendingAsset: A, collateralAsset: A, owner: A, rule: 'lower-rate-first-then-longest-waiting',
      asOf: { block: 1, chainTime: null }, judgedAt: 1, balanceWaitingSince: null,
      slots: [{ slot: 0, minRateBps: 1, linked: false, linkMarginBps: null, termsSetAt: 1, waitingSince: 1, open: true,
        place: { ahead: 2, tied: 0, unknown: 0, atRate: 2 } }],
    };
    expect(() => parseLenderTurnsAnswer(base)).toThrow(LenderTurnsAnswerError);
    expect(() => parseLenderTurnsAnswer({ ...base, rule: 'x', slots: [] })).toThrow(LenderTurnsAnswerError);
    expect(parseLenderTurnsAnswer({ ...base, slots: [] }).slots).toEqual([]);
    expect(() => parseOfferTurnsAnswer({ ...base, offers: [], signed: [{ orderHash: '0x12', waitingSince: 1 }] })).toThrow(LenderTurnsAnswerError);
  });
});
