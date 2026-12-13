import { describe, expect, it } from 'vitest';
import { dueRunStep } from './due';
import { overdueAt } from './steps';

const GRACE = 1_000_000n;
const PERIOD_GRACE = 2_000_000n;
const schedule = { cadence: 30, periodEndAt: 1n, graceEndsAt: PERIOD_GRACE, expected: 5n, paid: 0n, shortfall: 5n, canSettleNow: true };
const base = {
  defaultable: false as boolean | null,
  deadlines: { maturity: 0n, graceEnd: GRACE, pauseCredit: 0n, periodic: null },
  schedule: null as typeof schedule | null,
  periodicOn: true as boolean | null,
  paused: false as boolean | null,
  chainNow: 0n as bigint | null,
};

describe('which step a party may run themselves', () => {
  it('offers the default only once it is overdue on the chain clock', () => {
    const at = overdueAt('default', GRACE);
    expect(dueRunStep({ ...base, defaultable: true, chainNow: at - 1n })).toBeNull();
    expect(dueRunStep({ ...base, defaultable: true, chainNow: at })).toEqual({ step: 'default', dueAt: GRACE });
  });

  it('offers nothing once the step ran (the loan is no longer defaultable)', () => {
    expect(dueRunStep({ ...base, defaultable: false, chainNow: overdueAt('default', GRACE) + 100n })).toBeNull();
  });

  it('offers nothing when the verdict or the clock is unread', () => {
    expect(dueRunStep({ ...base, defaultable: null, schedule, chainNow: 10n ** 9n })).toBeNull();
    expect(dueRunStep({ ...base, defaultable: true, chainNow: null })).toBeNull();
  });

  it('offers an overdue period settlement when the protocol says it is callable', () => {
    const at = overdueAt('settle', PERIOD_GRACE);
    expect(dueRunStep({ ...base, schedule, chainNow: at - 1n })).toBeNull();
    expect(dueRunStep({ ...base, schedule, chainNow: at })).toEqual({ step: 'settle', dueAt: PERIOD_GRACE });
  });

  it('does not offer a settlement while paused, switched off, or not callable', () => {
    const chainNow = overdueAt('settle', PERIOD_GRACE);
    expect(dueRunStep({ ...base, schedule, chainNow, paused: true })).toBeNull();
    expect(dueRunStep({ ...base, schedule, chainNow, paused: null })).toBeNull();
    expect(dueRunStep({ ...base, schedule, chainNow, periodicOn: false })).toBeNull();
    expect(dueRunStep({ ...base, schedule: { ...schedule, canSettleNow: false }, chainNow })).toBeNull();
  });

  it('prefers the default over a period of a loan that may be defaulted', () => {
    const chainNow = overdueAt('default', GRACE) + overdueAt('settle', PERIOD_GRACE);
    expect(dueRunStep({ ...base, defaultable: true, schedule, chainNow })?.step).toBe('default');
  });
});
