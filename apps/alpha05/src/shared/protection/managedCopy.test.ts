import { describe, expect, it } from 'vitest';
import { copy } from '../../content/copy';
import { forReader, TWIN } from './managedCopy';

/** The entry a dotted key names, as its text. */
const entry = (key: string): string => {
  const v = key.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], copy);
  return v === undefined ? '' : JSON.stringify(v);
};
const vars = (s: string) => [...new Set(s.match(/\{\{\w+\}\}/g) ?? [])].sort();

describe('the words for an account the reader manages', () => {
  it('has a twin for each, with the same values, that never calls the money or the vault the reader’s', () => {
    for (const [key, twin] of Object.entries(TWIN)) {
      expect(entry(key), key).not.toBe('');
      expect(entry(twin), twin).not.toBe('');
      expect(vars(entry(twin)), twin).toEqual(vars(entry(key)));
      expect(entry(twin), twin).not.toMatch(/\b[Yy]our (vault|payout|reserve|position|side|account|borrowing)/);
    }
  });
  it('keeps the reader’s own words for the reader', () => {
    expect(forReader('loanClaim.closes', null)).toBe('loanClaim.closes');
    expect(forReader('loanClaim.closes', '0xaa')).toBe('loanClaim.mCloses');
    expect(forReader('loanClaim.pauseHolds', '0xaa')).toBe('loanClaim.pauseHolds');
  });
});
