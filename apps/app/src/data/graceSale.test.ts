import { describe, expect, it } from 'vitest';
import { shownToBuyersFor } from './graceSale';
import { checkOwnOrder, localDateTimeToSeconds } from '../components/GraceSaleCard';

const HASH = '0x' + 'ab'.repeat(32);

describe('shownToBuyersFor (#3334)', () => {
  const row = (status: string | null, orderHash = HASH) => ({
    orderHash,
    poster: '0x1',
    byAnyone: false,
    endTime: 1,
    relay: status ? { status, attempts: 1, lastAttemptAt: 1, acknowledgedAt: null, lastError: 'relay_budget' } : null,
  });

  it('reads yes only for an acknowledged record of the same order', () => {
    expect(shownToBuyersFor(row('acknowledged'), HASH.toUpperCase().replace('0X', '0x')).shown).toBe('yes');
    expect(shownToBuyersFor(row('acknowledged', '0x' + 'cd'.repeat(32)), HASH).shown).toBe('unknown');
  });

  it('never reads an absent record as listed', () => {
    expect(shownToBuyersFor(row(null), HASH).shown).toBe('unknown');
    expect(shownToBuyersFor(null, HASH).shown).toBe('unknown');
    expect(shownToBuyersFor(undefined, HASH).shown).toBe('unknown');
  });

  it('carries the failure reason', () => {
    expect(shownToBuyersFor(row('failed'), HASH)).toEqual({ shown: 'failed', lastError: 'relay_budget' });
    expect(shownToBuyersFor(row('sent'), HASH).shown).toBe('notYet');
  });
});

describe('checkOwnOrder', () => {
  const base = {
    lot: '1.5', start: '100', min: '90', end: '2030-01-01T10:00', buyer: '',
    collateralDecimals: 18, principalDecimals: 6, pledged: 2n * 10n ** 18n,
    graceEnd: localDateTimeToSeconds('2030-01-02T00:00')!, now: localDateTimeToSeconds('2029-12-31T00:00')!,
  };

  it('accepts a well-formed order inside the window', () => {
    const r = checkOwnOrder(base);
    expect(r.lot).toBe(15n * 10n ** 17n);
    expect(r.start).toBe(100_000_000n);
    expect(r.min).toBe(90_000_000n);
    expect(r.end).toBe(localDateTimeToSeconds('2030-01-01T10:00'));
    expect(r.buyer).toBeNull();
  });

  it('refuses a lot above the pledge, a least above the start, an end past grace and a bad buyer', () => {
    expect(checkOwnOrder({ ...base, lot: '3' }).lot).toBeNull();
    expect(checkOwnOrder({ ...base, lot: '0' }).lot).toBeNull();
    expect(checkOwnOrder({ ...base, min: '101' }).start).toBeNull();
    expect(checkOwnOrder({ ...base, end: '2030-01-03T00:00' }).end).toBeNull();
    expect(checkOwnOrder({ ...base, end: '2029-12-30T00:00' }).end).toBeNull();
    expect(checkOwnOrder({ ...base, buyer: '0x12' }).buyer).toBe('invalid');
    expect(checkOwnOrder({ ...base, buyer: '0x' + '11'.repeat(20) }).buyer).toBe('0x' + '11'.repeat(20));
  });
});
