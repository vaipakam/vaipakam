import { describe, expect, it } from 'vitest';
import { vaultPayMost, vaultPayNote, type VaultPaySide } from './vaultPay';

const ME = '0x00000000000000000000000000000000000000a3' as const;
const OTHER = '0x00000000000000000000000000000000000000b4' as const;

describe('vaultPayMost', () => {
  const side: VaultPaySide = { step: 'collateral', payer: ME, assetType: 0, holder: ME, storedBorrower: ME, consolidates: false, facts: { blocker: { code: 0, opensAt: 0n }, spendable: 50n } };
  it('is what the vault can spend while the rule lets it pay', () => {
    expect(vaultPayMost(side)).toBe(50n);
    // A running loan's collateral moves to the holder's vault first.
    expect(vaultPayMost({ ...side, storedBorrower: OTHER, consolidates: true })).toBe(50n);
  });
  it('is nothing where the vault cannot pay', () => {
    expect(vaultPayMost(null)).toBeNull();
    expect(vaultPayMost({ ...side, storedBorrower: OTHER })).toBeNull();
    expect(vaultPayMost({ ...side, holder: OTHER })).toBeNull();
    expect(vaultPayMost({ ...side, facts: { ...side.facts, blocker: { code: 1, opensAt: 0n } } })).toBeNull();
    expect(vaultPayMost({ ...side, facts: { ...side.facts, spendable: 0n } })).toBeNull();
    expect(vaultPayMost({ ...side, facts: { ...side.facts, spendable: null } })).toBeNull();
  });
});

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
