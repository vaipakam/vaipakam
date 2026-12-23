import { describe, expect, it } from 'vitest';
import { stageFor, stageFormProblem, stagePlan, type TakerFields } from './takerStages';

type Hex = `0x${string}`;

const Z = `0x${'0'.repeat(40)}`;
const R0 = `0x${'0'.repeat(64)}`;
const W = '0x00000000000000000000000000000000000000a1' as Hex;
const LISTED = '0x00000000000000000000000000000000000000b2' as Hex;
const STRANGER = '0x00000000000000000000000000000000000000c3' as Hex;
const ROOT = `0x${'ab'.repeat(32)}`;
const NOW = 1_000n;
const L = 2_000n;
const E = 3_000n;
const END = 4_000n;

const f = (named: boolean, listed: boolean, listOpenAt: bigint, openToAllAt: bigint): TakerFields => ({
  allowedTaker: named ? W : Z,
  takerRoot: listed ? ROOT : R0,
  listOpenAt,
  openToAllAt,
});

describe('stagePlan — the seven forms (#4810 item 8)', () => {
  it.each([
    ['anyone', f(false, false, 0n, 0n), [{ who: 'anyone', from: null }], 0n],
    ['W', f(true, false, 0n, 0n), [{ who: 'named', from: null }], null],
    ['L', f(false, true, 0n, 0n), [{ who: 'list', from: null }], null],
    ['W then L', f(true, true, L, 0n), [{ who: 'named', from: null }, { who: 'list', from: L }], null],
    ['W then anyone', f(true, false, 0n, E), [{ who: 'named', from: null }, { who: 'anyone', from: E }], E],
    ['L then anyone', f(false, true, 0n, E), [{ who: 'list', from: null }, { who: 'anyone', from: E }], E],
    ['W, L, anyone', f(true, true, L, E), [{ who: 'named', from: null }, { who: 'list', from: L }, { who: 'anyone', from: E }], E],
  ])('%s', (_name, fields, stages, publicFrom) => {
    expect(stagePlan(fields, END, NOW)).toEqual({ stages, ends: END, publicFrom });
  });
});

describe('stagePlan — refusals', () => {
  it.each([
    ['a list time without both a named wallet and a list', f(true, false, L, 0n), 'listTimeWithoutBoth'],
    ['a list time with a list alone', f(false, true, L, 0n), 'listTimeWithoutBoth'],
    ['a named wallet and a list with no list time', f(true, true, 0n, E), 'listAndTakerWithoutListTime'],
    ['an open time with no taker rule', f(false, false, 0n, E), 'openTimeWithoutTaker'],
    ['an open time equal to the list time', f(true, true, L, L), 'openTimeNotAfterListTime'],
    ['an open time before the list time', f(true, true, E, L), 'openTimeNotAfterListTime'],
  ])('refuses %s, as the protocol does', (_name, fields, problem) => {
    expect(stageFormProblem(fields)).toBe(problem);
    expect(stagePlan(fields, END, NOW)).toEqual({ problem });
  });

  it('refuses a stage time already reached at review', () => {
    expect(stagePlan(f(true, false, 0n, NOW), END, NOW)).toEqual({ problem: 'timeNotAhead' });
    expect(stagePlan(f(true, true, NOW - 1n, E), END, NOW)).toEqual({ problem: 'timeNotAhead' });
  });

  it('refuses a stage that opens only at or after the order ends', () => {
    expect(stagePlan(f(true, false, 0n, END), END, NOW)).toEqual({ problem: 'timeAfterEnd' });
    expect(stagePlan(f(true, true, END + 1n, END + 2n), END, NOW)).toEqual({ problem: 'timeAfterEnd' });
  });

  it('reads the wire form (decimal strings) like bigints', () => {
    expect(stagePlan({ allowedTaker: W, takerRoot: ROOT, listOpenAt: String(L), openToAllAt: String(E) }, END, NOW)).toEqual(stagePlan(f(true, true, L, E), END, NOW));
  });
});

describe('stageFor — the rule as a fill applies it to one wallet', () => {
  const all = f(true, true, L, E);

  it('the named wallet: its own turn until the list joins, then open', () => {
    expect(stageFor(all, W, false, NOW)).toEqual({ kind: 'openNow', onlyUntil: L });
    expect(stageFor(all, W, false, L)).toEqual({ kind: 'openNow', onlyUntil: null });
    expect(stageFor(f(true, false, 0n, E), W, false, NOW)).toEqual({ kind: 'openNow', onlyUntil: E });
    expect(stageFor(f(true, false, 0n, 0n), W, false, NOW)).toEqual({ kind: 'openNow', onlyUntil: null });
  });

  it('a listed wallet: from the list time, at and after it', () => {
    expect(stageFor(all, LISTED, true, NOW)).toEqual({ kind: 'from', at: L });
    expect(stageFor(all, LISTED, true, L)).toEqual({ kind: 'openNow', onlyUntil: null });
    expect(stageFor(f(false, true, 0n, E), LISTED, true, NOW)).toEqual({ kind: 'openNow', onlyUntil: null });
  });

  it('anyone else: not before the open time, then open', () => {
    expect(stageFor(all, STRANGER, false, NOW)).toEqual({ kind: 'notThisWallet' });
    expect(stageFor(all, STRANGER, false, E - 1n)).toEqual({ kind: 'notThisWallet' });
    expect(stageFor(all, STRANGER, false, E)).toEqual({ kind: 'openNow', onlyUntil: null });
    expect(stageFor(f(true, false, 0n, 0n), STRANGER, false, END)).toEqual({ kind: 'notThisWallet' });
  });

  it('an order with no rule is open to anyone; a malformed one to no one', () => {
    expect(stageFor(f(false, false, 0n, 0n), STRANGER, false, NOW)).toEqual({ kind: 'openNow', onlyUntil: null });
    expect(stageFor(f(true, true, 0n, 0n), W, false, NOW)).toEqual({ kind: 'notThisWallet' });
  });
});
