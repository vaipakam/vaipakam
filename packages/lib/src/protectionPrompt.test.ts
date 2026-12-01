import { describe, expect, it } from 'vitest';
import {
  PROTECTION_REMINDER_THRESHOLD_NUMERAIRE as T,
  offerProtectionAtDeposit,
  showProtectionReminder,
} from './protectionPrompt';

describe('offerProtectionAtDeposit (#4064)', () => {
  it('offers only at the first deposit with protection off', () => {
    expect(offerProtectionAtDeposit({ isFirstDeposit: true, protectionOn: false })).toBe(true);
    expect(offerProtectionAtDeposit({ isFirstDeposit: false, protectionOn: false })).toBe(false);
    expect(offerProtectionAtDeposit({ isFirstDeposit: true, protectionOn: true })).toBe(false);
  });
});

describe('showProtectionReminder (#4064)', () => {
  const base = { protectionOn: false, reminderAlreadyShown: false };
  it('is $1,000 on the 1e18 scale', () => {
    expect(T).toBe(1000n * 10n ** 18n);
  });
  it('fires at or above the threshold', () => {
    expect(showProtectionReminder({ ...base, vaultValueNumeraire: T })).toBe(true);
    expect(showProtectionReminder({ ...base, vaultValueNumeraire: T - 1n })).toBe(false);
  });
  it('fires once', () => {
    expect(showProtectionReminder({ ...base, reminderAlreadyShown: true, vaultValueNumeraire: T * 5n })).toBe(false);
  });
  it('never fires with protection on or an unknown value', () => {
    expect(showProtectionReminder({ ...base, protectionOn: true, vaultValueNumeraire: T })).toBe(false);
    expect(showProtectionReminder({ ...base, vaultValueNumeraire: null })).toBe(false);
  });
});
