import { readFileSync } from 'node:fs';
import type { Abi, AbiFunction } from 'viem';
import { LoanFacetABI } from '@vaipakam/contracts/abis';
import { describe, expect, it } from 'vitest';
import { copy } from '../../content/copy';
import { collateralListed, defaultVerdict, holdsASide, initFeeKey, roleOf } from './loanView';

const me = '0x00000000000000000000000000000000000000aa' as const;
const other = '0x00000000000000000000000000000000000000bb' as const;

describe('roleOf', () => {
  it('reads the role from the positions held now', () => {
    expect(roleOf({ lender: me, borrower: other }, me)).toEqual({ lender: true, borrower: false });
    expect(roleOf({ lender: other, borrower: me }, me)).toEqual({ lender: false, borrower: true });
    expect(roleOf({ lender: me, borrower: me }, me)).toEqual({ lender: true, borrower: true });
    expect(roleOf({ lender: other, borrower: other }, me)).toEqual({ lender: false, borrower: false });
  });

  it('stays confirming while either holder is unread, even when the other is the reader', () => {
    expect(roleOf({ lender: me, borrower: null }, me)).toBeNull();
    expect(roleOf({ lender: null, borrower: me }, me)).toBeNull();
    expect(roleOf({ lender: null, borrower: other }, me)).toBeNull();
  });
});

describe('holdsASide', () => {
  it('is true when the reader holds one side read, even with the other side unread (a burned token)', () => {
    expect(holdsASide({ lender: me, borrower: null }, me)).toBe(true);
    expect(holdsASide({ lender: null, borrower: me }, me)).toBe(true);
    expect(holdsASide({ lender: other, borrower: me }, me)).toBe(true);
  });

  it('is false when no side read is the reader', () => {
    expect(holdsASide({ lender: other, borrower: null }, me)).toBe(false);
    expect(holdsASide({ lender: null, borrower: null }, me)).toBe(false);
    expect(holdsASide({ lender: other, borrower: other }, me)).toBe(false);
  });
});

describe('collateralListed', () => {
  it('counts a listing posted on the loan and one that came with its offer', () => {
    expect([0, 1, 2, 3, 4, 6, null].map(collateralListed)).toEqual([false, false, false, true, false, true, false]);
  });
});

describe('initFeeKey', () => {
  it('states a recorded rate, and a recorded 0 as a fee too small to show', () => {
    expect(initFeeKey({ loanInitiationFeeBpsAtInit: 20 })).toBe('position.initFee');
    expect(initFeeKey({ loanInitiationFeeBpsAtInit: 0 })).toBe('position.initFeeTiny');
    expect(copy.position.initFeeTiny.text).toMatch(/Below 0\.01%/);
    expect(copy.rewardsTier.tableWhy.text).toMatch(/Extending a loan adds the fee/);
  });
});

describe('defaultVerdict', () => {
  const open = { timing: true, paused: false, sequencerHealthy: true, admitted: true, price: null };
  it('allows a default only when every readable gate passes', () => {
    expect(defaultVerdict(open)).toEqual({ defaultable: true, refusal: null });
    expect(defaultVerdict({ ...open, timing: false })).toEqual({ defaultable: false, refusal: null });
  });
  it('names the gate that refuses a default the timing allows', () => {
    expect(defaultVerdict({ ...open, paused: true })).toEqual({ defaultable: false, refusal: 'paused' });
    expect(defaultVerdict({ ...open, sequencerHealthy: false })).toEqual({ defaultable: false, refusal: 'sequencer' });
    expect(defaultVerdict({ ...open, admitted: false })).toEqual({ defaultable: false, refusal: 'admission' });
    expect(defaultVerdict({ ...open, price: 'price' })).toEqual({ defaultable: false, refusal: 'price' });
    expect(defaultVerdict({ ...open, price: 'lastSale' })).toEqual({ defaultable: false, refusal: 'lastSale' });
  });
  it('is unknown, never allowed, while a needed gate is unread', () => {
    expect(defaultVerdict({ ...open, timing: null }).defaultable).toBeNull();
    expect(defaultVerdict({ ...open, paused: null }).defaultable).toBeNull();
    expect(defaultVerdict({ ...open, sequencerHealthy: null }).defaultable).toBeNull();
    expect(defaultVerdict({ ...open, admitted: null }).defaultable).toBeNull();
    expect(defaultVerdict({ ...open, price: 'unread' }).defaultable).toBeNull();
  });
});

describe('LoanDetails', () => {
  // A field the contract renamed would read as undefined with no type error.
  it('names only fields the compiled getLoanDetails answers', () => {
    const fn = (LoanFacetABI as Abi).find((e) => e.type === 'function' && e.name === 'getLoanDetails') as AbiFunction;
    const compiled = new Set((fn.outputs[0] as unknown as { components: { name: string }[] }).components.map((c) => c.name));
    const source = readFileSync(new URL('./loanView.ts', import.meta.url), 'utf8');
    const body = source.slice(source.indexOf('export interface LoanDetails'), source.indexOf('\n}\n', source.indexOf('export interface LoanDetails')));
    const named = [...body.matchAll(/^ {2}(\w+)\??:/gm)].map((m) => m[1]!);
    expect(named.length).toBeGreaterThan(15);
    expect(named.filter((n) => !compiled.has(n))).toEqual([]);
  });
});
