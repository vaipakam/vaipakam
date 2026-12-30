import { describe, expect, it } from 'vitest';
import { copyEntry, type CopyKey } from '../copy/useCopy';
import { consentReceipt } from './feeDiscount';

const copy = {
  text: (k: CopyKey) => copyEntry(k).text,
  format: (k: CopyKey, vars: Readonly<Record<string, string>>) => copyEntry(k).text.replace(/\{\{(\w+)\}\}/g, (_, n: string) => vars[n] ?? ''),
};

describe('consentReceipt', () => {
  it('turning on moves no VPFI and promises no figure', () => {
    const r = consentReceipt({ target: true, readAt: 1 }, 'Base Sepolia', copy);
    expect(r.title).toBe('Turn the fee discount on');
    expect(r.rows.map((x) => x.label)).toEqual(['Setting', 'When you borrow', 'When you lend', 'Size', 'Unchanged']);
    expect(r.rows[2]!.value).toEqual({ kind: 'text', text: copyEntry('consent.lendDirect').text });
    expect(r.consequences).toEqual([]);
    expect(r.prompts).toBe(1);
  });
  it('turning off names what is lost', () => {
    const r = consentReceipt({ target: false, readAt: 1 }, 'Base Sepolia', copy);
    expect(r.rows[0]!.value).toEqual({ kind: 'text', text: 'Fee discount on Base Sepolia: off' });
    expect(r.rows.map((x) => x.label)).not.toContain('Size');
    expect(r.rows[2]!.value).toEqual({ kind: 'text', text: copyEntry('consent.lendOff').text });
    expect(r.consequences).toEqual([copyEntry('consent.loseOff').text]);
  });
});
