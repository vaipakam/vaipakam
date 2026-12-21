/**
 * #4810 (Codex #4884 r3) — the off-chain copy of `LibSignedOffer.takerRule`,
 * case by case against the contract's stages.
 */
import { describe, expect, it } from 'vitest';
import { signedTakerFormProblem, signedTakerStage } from './signedOfferWire.mjs';

const ZERO = `0x${'0'.repeat(40)}`;
const NO_ROOT = `0x${'0'.repeat(64)}`;
const ROOT = `0x${'ab'.repeat(32)}`;
const NAMED = `0x${'11'.repeat(20)}`;
const OTHER = `0x${'22'.repeat(20)}`;

const rule = (p: Partial<{ allowedTaker: string; takerRoot: string; listOpenAt: string; openToAllAt: string }>) => ({
  allowedTaker: ZERO,
  takerRoot: NO_ROOT,
  listOpenAt: '0',
  openToAllAt: '0',
  ...p,
});

describe('signedTakerFormProblem', () => {
  it('accepts no rule, a named wallet, a list, and staged rules', () => {
    expect(signedTakerFormProblem(rule({}))).toBeNull();
    expect(signedTakerFormProblem(rule({ allowedTaker: NAMED }))).toBeNull();
    expect(signedTakerFormProblem(rule({ takerRoot: ROOT, openToAllAt: '100' }))).toBeNull();
    expect(
      signedTakerFormProblem(rule({ allowedTaker: NAMED, takerRoot: ROOT, listOpenAt: '50', openToAllAt: '100' })),
    ).toBeNull();
  });
  it('refuses each malformed rule by the contract name', () => {
    expect(signedTakerFormProblem(rule({ listOpenAt: '50', takerRoot: ROOT }))).toBe('ListTimeWithoutBoth');
    expect(signedTakerFormProblem(rule({ allowedTaker: NAMED, takerRoot: ROOT }))).toBe('TakerListAndTaker');
    expect(signedTakerFormProblem(rule({ openToAllAt: '100' }))).toBe('OpenTimeWithoutTaker');
    expect(
      signedTakerFormProblem(rule({ allowedTaker: NAMED, takerRoot: ROOT, listOpenAt: '100', openToAllAt: '100' })),
    ).toBe('OpenTimeNotAfterListTime');
  });
});

describe('signedTakerStage', () => {
  it('no rule: anyone', () => {
    expect(signedTakerStage(rule({}), OTHER, 0n)).toBeNull();
    expect(signedTakerStage(rule({}), undefined, 0n)).toBeNull();
  });
  it('a named wallet: that wallet always, others until the open time', () => {
    const r = rule({ allowedTaker: NAMED, openToAllAt: '100' });
    expect(signedTakerStage(r, NAMED.toUpperCase().replace('0X', '0x'), 0n)).toBeNull();
    expect(signedTakerStage(r, OTHER, 99n)).toBe('TakerNotAllowed');
    // Reached at and after the time, as the contract's expiry reads one.
    expect(signedTakerStage(r, OTHER, 100n)).toBeNull();
    expect(signedTakerStage(rule({ allowedTaker: NAMED }), OTHER, 10n ** 12n)).toBe('TakerNotAllowed');
  });
  it('a list: listed wallets, then everyone at the open time', () => {
    const r = rule({ takerRoot: ROOT, openToAllAt: '100' });
    expect(signedTakerStage(r, OTHER, 99n)).toBe('TakerNotListed');
    expect(signedTakerStage(r, OTHER, 99n, true)).toBeNull();
    expect(signedTakerStage(r, OTHER, 100n)).toBeNull();
  });
  it('staged: named wallet, then the list from its time, then everyone', () => {
    const r = rule({ allowedTaker: NAMED, takerRoot: ROOT, listOpenAt: '50', openToAllAt: '100' });
    expect(signedTakerStage(r, NAMED, 0n)).toBeNull();
    expect(signedTakerStage(r, OTHER, 49n, true)).toBe('ListNotYetOpen');
    expect(signedTakerStage(r, OTHER, 49n)).toBe('TakerNotAllowed');
    expect(signedTakerStage(r, OTHER, 50n, true)).toBeNull();
    expect(signedTakerStage(r, OTHER, 50n)).toBe('TakerNotListed');
    expect(signedTakerStage(r, OTHER, 100n)).toBeNull();
  });
  it('a malformed rule refuses every taker at every time', () => {
    const r = rule({ allowedTaker: NAMED, takerRoot: ROOT });
    expect(signedTakerStage(r, NAMED, 0n)).toBe('TakerListAndTaker');
    expect(signedTakerStage(rule({ openToAllAt: '1' }), OTHER, 5n)).toBe('OpenTimeWithoutTaker');
  });
});

describe('signedTakerStage with a fractional clock (Codex #4884 r4)', () => {
  it('floors the clock: a list that opens at a whole second is not open a fraction before it', () => {
    const order = {
      allowedTaker: '0x00000000000000000000000000000000000000c3',
      takerRoot: `0x${'ab'.repeat(32)}`,
      listOpenAt: '1800000001',
      openToAllAt: '1900000000',
    };
    expect(signedTakerStage(order, undefined, 1_800_000_000.999, true)).toBe('ListNotYetOpen');
    expect(signedTakerStage(order, undefined, 1_800_000_001.2, true)).toBeNull();
  });
});
