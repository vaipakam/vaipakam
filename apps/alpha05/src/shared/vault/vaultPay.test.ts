import { describe, expect, it } from 'vitest';
import { ownSpendable, sameVaultPay, topUpConsolidates, vaultPayAvailability, vaultPayNote, vaultPayOffered, type VaultPayInputs } from './vaultPay';

const ME = '0x00000000000000000000000000000000000000aa' as const;
const OTHER = '0x00000000000000000000000000000000000000bb' as const;

const base: VaultPayInputs = {
  step: 'repay',
  payer: ME,
  assetType: 0,
  holder: ME,
  storedBorrower: ME,
  facts: { blocker: { code: 0, opensAt: 0n }, spendable: 100n },
  need: 100n,
};

describe('vaultPayAvailability (#4211)', () => {
  it('opens for the holder whose vault holds the collateral, with the guard open and the balance enough', () => {
    expect(vaultPayAvailability(base)).toEqual({ kind: 'open' });
  });
  it('follows the contract’s order: loan kind, holder, collateral vault, guard, balance', () => {
    expect(vaultPayAvailability({ ...base, assetType: 1, holder: null })).toEqual({ kind: 'notErc20' });
    expect(vaultPayAvailability({ ...base, holder: null })).toEqual({ kind: 'unread' });
    expect(vaultPayAvailability({ ...base, holder: OTHER })).toEqual({ kind: 'notHolder' });
    expect(vaultPayAvailability({ ...base, storedBorrower: OTHER })).toEqual({ kind: 'collateralElsewhere' });
    expect(vaultPayAvailability({ ...base, facts: { blocker: { code: 1, opensAt: 0n }, spendable: 0n } })).toEqual({ kind: 'locked' });
    expect(vaultPayAvailability({ ...base, facts: { blocker: null, spendable: 100n } })).toEqual({ kind: 'unread' });
    expect(vaultPayAvailability({ ...base, facts: { blocker: { code: 0, opensAt: 0n }, spendable: null } })).toEqual({ kind: 'unread' });
    expect(vaultPayAvailability({ ...base, facts: { blocker: { code: 0, opensAt: 0n }, spendable: 99n } })).toEqual({ kind: 'short', short: 1n });
  });
  it('compares addresses without regard to case', () => {
    expect(vaultPayAvailability({ ...base, holder: ME.toUpperCase().replace('0X', '0x') as `0x${string}` })).toEqual({ kind: 'open' });
  });
  it('makes a repayment wait while the borrower side is newly held, and says when it opens', () => {
    const held = { ...base, facts: { blocker: { code: 2, opensAt: 5_000n }, spendable: 100n } };
    expect(vaultPayAvailability(held)).toEqual({ kind: 'newlyHeld', opensAt: 5_000n });
  });
  it('lets a top-up on a running loan pass a stale stored borrower, since it consolidates first', () => {
    expect(vaultPayAvailability({ ...base, step: 'collateral', storedBorrower: OTHER, consolidates: true })).toEqual({ kind: 'open' });
    expect(vaultPayAvailability({ ...base, step: 'collateral', storedBorrower: OTHER, consolidates: false })).toEqual({ kind: 'collateralElsewhere' });
    expect(topUpConsolidates('collateral', 0)).toBe(true);
    expect(topUpConsolidates('collateral', 4)).toBe(false);
    expect(topUpConsolidates('repay', 0)).toBe(false);
  });
  it('lets a top-up ignore the newly-held wait, but never the lock', () => {
    const held = { ...base, step: 'collateral' as const, facts: { blocker: { code: 2, opensAt: 5_000n }, spendable: 100n } };
    expect(vaultPayAvailability(held)).toEqual({ kind: 'open' });
    expect(vaultPayAvailability({ ...held, facts: { blocker: { code: 1, opensAt: 0n }, spendable: 100n } })).toEqual({ kind: 'locked' });
  });
  it('reads a code it does not know as unread, never as open', () => {
    expect(vaultPayAvailability({ ...base, facts: { blocker: { code: 7, opensAt: 0n }, spendable: 100n } })).toEqual({ kind: 'unread' });
  });
  it('offers the choice to the borrower side only, and on a token loan only', () => {
    expect(vaultPayOffered({ kind: 'notHolder' })).toBe(false);
    expect(vaultPayOffered({ kind: 'notErc20' })).toBe(false);
    expect(vaultPayOffered({ kind: 'locked' })).toBe(true);
    expect(vaultPayOffered({ kind: 'collateralElsewhere' })).toBe(true);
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

describe('ownSpendable and sameVaultPay', () => {
  it('is the smallest of the holding, the free balance and the Ready balance', () => {
    expect(ownSpendable(10n, 7n, 9n)).toBe(7n);
    expect(ownSpendable(5n, 7n, 9n)).toBe(5n);
    expect(ownSpendable(10n, 7n, 2n)).toBe(2n);
  });
  it('compares the guard and whether the balance covers what is needed, not the balance itself', () => {
    const a = { blocker: { code: 0, opensAt: 0n }, spendable: 150n };
    expect(sameVaultPay(a, { ...a, spendable: 120n }, 100n)).toBe(true);
    expect(sameVaultPay(a, { ...a, spendable: 90n }, 100n)).toBe(false);
    expect(sameVaultPay(a, { ...a, blocker: { code: 2, opensAt: 9n } }, 100n)).toBe(false);
    expect(sameVaultPay(a, null, 100n)).toBe(false);
    expect(sameVaultPay(null, null, 100n)).toBe(true);
  });
});
