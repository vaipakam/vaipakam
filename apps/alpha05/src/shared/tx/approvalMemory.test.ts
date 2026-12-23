import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { askedApprovals, rememberApproval } from './approvalMemory';

const ME = '0xAAaAaAaaAaAaAaaAaAAAAAAAAaaaAaAaAaaAaaAa' as const;
const YOU = '0x2222222222222222222222222222222222222222' as const;
const T = '0x1111111111111111111111111111111111111111' as const;

const mem = new Map<string, string>();
beforeEach(() => {
  mem.clear();
  vi.stubGlobal('localStorage', { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) });
});
afterEach(() => vi.unstubAllGlobals());

describe('what this device asked the wallet to approve', () => {
  it('is kept per wallet and network, newest first and once each', () => {
    rememberApproval(1, ME, T);
    rememberApproval(1, ME, T, 7n);
    rememberApproval(1, ME, T);
    expect(askedApprovals(1, ME.toLowerCase() as typeof ME)).toEqual([{ asset: T, tokenId: null }, { asset: T, tokenId: '7' }]);
    expect(askedApprovals(2, ME)).toEqual([]);
    expect(askedApprovals(1, YOU)).toEqual([]);
  });
  it('drops none for its age', () => {
    for (let i = 0n; i < 300n; i++) rememberApproval(1, ME, T, i);
    expect(askedApprovals(1, ME)).toHaveLength(300);
    expect(askedApprovals(1, ME).at(-1)).toEqual({ asset: T, tokenId: '0' });
  });
  it('sits under the app’s own prefix, so the export and the erase cover it', () => {
    rememberApproval(1, ME, T);
    expect([...mem.keys()].every((k) => k.startsWith('alpha05.'))).toBe(true);
  });
  it('drops a row that is not one, and reads nothing from unreadable storage', () => {
    mem.set(`alpha05.askedApprovals.1.${ME.toLowerCase()}`, JSON.stringify([{ asset: 'x', tokenId: null }, { asset: T, tokenId: '-1' }, null, { asset: T, tokenId: null }]));
    expect(askedApprovals(1, ME)).toEqual([{ asset: T, tokenId: null }]);
    mem.set(`alpha05.askedApprovals.1.${ME.toLowerCase()}`, '{');
    expect(askedApprovals(1, ME)).toEqual([]);
    vi.stubGlobal('localStorage', undefined);
    expect(() => rememberApproval(1, ME, T)).not.toThrow();
    expect(askedApprovals(1, ME)).toEqual([]);
  });
});
