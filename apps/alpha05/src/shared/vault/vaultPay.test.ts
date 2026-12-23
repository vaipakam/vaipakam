import { describe, expect, it } from 'vitest';
import { vaultPayNote } from './vaultPay';

describe('vaultPayNote', () => {
  const copy = { text: (k: string) => k, format: (k: string, v: Record<string, string>) => `${k}:${Object.values(v).join(',')}` } as never;
  it('says nothing when the vault can pay, and why otherwise', () => {
    expect(vaultPayNote({ kind: 'open' }, copy, String)).toBeNull();
    expect(vaultPayNote({ kind: 'locked' }, copy, String)).toBe('vaultPay.locked');
    expect(vaultPayNote({ kind: 'newlyHeld', opensAt: 0n }, copy, String)).toBe('vaultPay.newlyHeldNoTime');
    expect(vaultPayNote({ kind: 'newlyHeld', opensAt: 86_400n }, copy, String)).toMatch(/^vaultPay\.newlyHeld:/);
    expect(vaultPayNote({ kind: 'short', short: 3n }, copy, String)).toBe('vaultPay.short:3');
  });
});
