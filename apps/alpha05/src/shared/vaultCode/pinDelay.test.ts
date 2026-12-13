import { describe, expect, it } from 'vitest';
import { decodeFunctionData, encodeFunctionData } from 'viem';
import { delayCall, delayChoices, delayOutcome, delayRefusals, delaySigned, hoursToSeconds } from './pinDelay';
import { delayReceipt, exactDelay, outcomeLabel } from './pinDelayReceipt';
import { BEACON, pendingDelayFrom, type VaultCodeFacts } from './vaultCode';

type Hex = `0x${string}`;
const VAULT: Hex = '0x00000000000000000000000000000000000000b2';
const BEACON_AT: Hex = '0x00000000000000000000000000000000000000c3';
const SIG: Hex = '0x1234';
const EXP = 1_900_000_000n;
const copy = { text: (k: string) => k, format: (k: string, v: Record<string, string>) => `${k}:${JSON.stringify(v)}` } as never;
const DAY = 86_400;

const facts = (over: Partial<VaultCodeFacts> = {}): VaultCodeFacts => ({
  account: '0x00000000000000000000000000000000000000a1',
  beacon: BEACON_AT,
  vault: VAULT,
  current: 3,
  resolved: 3,
  pinned: 0,
  pinnedStatus: null,
  pinDelay: 2 * DAY,
  pendingDelay: null,
  maxPinDelay: 30 * DAY,
  guardian: null,
  pendingPin: null,
  proposal: null,
  codeDelay: 604800,
  posture: { enabled: false, locked: false, cooldownUntil: 0 },
  paused: false,
  chainNow: 1000,
  readAt: 0,
  ...over,
});

describe('pending delay read', () => {
  it('reads a zero time as none', () => {
    expect(pendingDelayFrom([0n, 0n])).toBeNull();
    expect(pendingDelayFrom([3600n, 50n])).toEqual({ delay: 3600, executableAt: 50 });
  });
});

describe('delayChoices', () => {
  it('offers a change only once every delay fact was read', () => {
    expect(delayChoices(facts(), 1000)).toEqual(['change']);
    expect(delayChoices(facts({ pendingDelay: undefined }), 1000)).toEqual([]);
    expect(delayChoices(facts({ maxPinDelay: null }), 1000)).toEqual([]);
    expect(delayChoices(facts({ vault: null }), 1000)).toEqual([]);
  });
  it('offers withdraw while a lowering waits, and apply once it is due', () => {
    const f = facts({ pendingDelay: { delay: 0, executableAt: 2000 } });
    expect(delayChoices(f, 1000)).toEqual(['change', 'withdraw']);
    expect(delayChoices(f, 2000)).toEqual(['apply', 'change', 'withdraw']);
  });
});

describe('delayRefusals', () => {
  it('refuses a delay above the registry bound, naming it', () => {
    expect(delayRefusals({ kind: 'set', delay: 31 * DAY }, facts(), 1000)).toEqual([{ key: 'vaultCode.delayTooLong', max: 30 * DAY }]);
  });
  it('refuses the delay the vault already has or already waits for', () => {
    expect(delayRefusals({ kind: 'set', delay: 2 * DAY }, facts(), 1000)).toEqual([{ key: 'vaultCode.delaySame' }]);
    expect(delayRefusals({ kind: 'set', delay: 0 }, facts({ pendingDelay: { delay: 0, executableAt: 9 } }), 1000)).toEqual([{ key: 'vaultCode.delaySame' }]);
  });
  it('refuses a fractional or negative delay', () => {
    expect(delayRefusals({ kind: 'set', delay: -1 }, facts(), 1000)).toEqual([{ key: 'vaultCode.delayInvalid' }]);
    expect(delayRefusals({ kind: 'set', delay: 1.5 }, facts(), 1000)).toEqual([{ key: 'vaultCode.delayInvalid' }]);
  });
  it('allows a raise and a lowering', () => {
    expect(delayRefusals({ kind: 'set', delay: 3 * DAY }, facts(), 1000)).toEqual([]);
    expect(delayRefusals({ kind: 'set', delay: 0 }, facts(), 1000)).toEqual([]);
  });
  it('says an unread delay is unread, never zero', () => {
    expect(delayRefusals({ kind: 'set', delay: 0 }, facts({ pinDelay: null }), 1000)).toEqual([{ key: 'vaultCode.unread' }]);
  });
  it('refuses an apply before its time and with nothing waiting', () => {
    expect(delayRefusals({ kind: 'apply' }, facts(), 1000)).toEqual([{ key: 'vaultCode.delayNoPending' }]);
    expect(delayRefusals({ kind: 'apply' }, facts({ pendingDelay: { delay: 0, executableAt: 2000 } }), 1000)).toEqual([{ key: 'vaultCode.notDue', at: 2000 }]);
    expect(delayRefusals({ kind: 'withdraw' }, facts(), 1000)).toEqual([{ key: 'vaultCode.delayNoPending' }]);
  });
});

describe('delayCall', () => {
  it('a withdrawal signs the delay the vault has now', () => {
    expect(delaySigned({ kind: 'withdraw' }, facts())).toBe(2 * DAY);
    expect(delaySigned({ kind: 'withdraw' }, facts({ pinDelay: null }))).toBeNull();
  });
  it('sends setPinDelay and executePinDelay to the registry', () => {
    const set = delayCall({ kind: 'set', delay: 3600 }, BEACON_AT, VAULT, 3600, SIG, EXP);
    expect(set.address).toBe(BEACON_AT);
    expect(decodeFunctionData({ abi: BEACON, data: encode(set) }).args).toEqual([VAULT, 3600n, EXP, SIG]);
    const apply = delayCall({ kind: 'apply' }, BEACON_AT, VAULT, null, null, null);
    expect(apply.functionName).toBe('executePinDelay');
    expect(() => delayCall({ kind: 'set', delay: 1 }, BEACON_AT, VAULT, null, SIG, EXP)).toThrow();
    expect(() => delayCall({ kind: 'set', delay: 1 }, BEACON_AT, VAULT, 1, SIG, null)).toThrow();
  });
});

const encode = (c: ReturnType<typeof delayCall>) => encodeFunctionData({ abi: c.abi, functionName: c.functionName, args: c.args });

describe('delayOutcome', () => {
  it('a raise is set in the transaction', () => {
    expect(delayOutcome({ kind: 'set', delay: 3 * DAY }, facts(), { delay: 3 * DAY, pending: null })).toEqual({ kind: 'set', delay: 3 * DAY });
  });
  it('a lowering is recorded as waiting, with its time', () => {
    expect(delayOutcome({ kind: 'set', delay: 0 }, facts(), { delay: 2 * DAY, pending: { delay: 0, executableAt: 99 } })).toEqual({ kind: 'requested', delay: 0, executableAt: 99 });
    expect(delayOutcome({ kind: 'set', delay: 0 }, facts(), { delay: 2 * DAY, pending: null })).toEqual({ kind: 'notDone' });
  });
  it('a withdrawal is read from the state, since it has no event', () => {
    const f = facts({ pendingDelay: { delay: 0, executableAt: 9 } });
    expect(delayOutcome({ kind: 'withdraw' }, f, { delay: 2 * DAY, pending: null })).toEqual({ kind: 'withdrawn', delay: 2 * DAY });
    expect(delayOutcome({ kind: 'withdraw' }, f, { delay: 2 * DAY, pending: { delay: 0, executableAt: 9 } })).toEqual({ kind: 'notDone' });
  });
  it('an apply sets the waited delay', () => {
    const f = facts({ pendingDelay: { delay: 3600, executableAt: 9 } });
    expect(delayOutcome({ kind: 'apply' }, f, { delay: 3600, pending: null })).toEqual({ kind: 'set', delay: 3600 });
  });
  it('an unread read-back is unknown, never not done', () => {
    expect(delayOutcome({ kind: 'apply' }, facts(), null)).toEqual({ kind: 'unknown' });
    expect(outcomeLabel({ kind: 'unknown' }, copy).status).toBe('unknown');
  });
});

describe('delayReceipt', () => {
  it('a lowering says it waits the current delay and what cancels it', () => {
    const r = delayReceipt({ action: { kind: 'set', delay: 0 }, facts: facts(), identity: 'x', readAt: 0 }, copy);
    expect(r.consequences.join('|')).toContain('vaultCode.delayLowerWaits');
    expect(r.consequences.join('|')).toContain('vaultCode.delayLowerVoided');
    expect(r.prompts).toBe(2);
  });
  it('a raise says it takes effect at once', () => {
    const r = delayReceipt({ action: { kind: 'set', delay: 3 * DAY }, facts: facts(), identity: 'x', readAt: 0 }, copy);
    expect(r.consequences).toContain('vaultCode.delayRaiseNow');
  });
  it('a withdrawal states the race with the waiting lowering', () => {
    const r = delayReceipt({ action: { kind: 'withdraw' }, facts: facts({ pendingDelay: { delay: 0, executableAt: 9 } }), identity: 'x', readAt: 0 }, copy);
    expect(r.consequences).toContain('vaultCode.delayWithdrawKeeps');
    expect(r.consequences).toContain('vaultCode.delayWithdrawRace');
  });
  it('an apply asks no signature', () => {
    const r = delayReceipt({ action: { kind: 'apply' }, facts: facts({ pendingDelay: { delay: 0, executableAt: 9 } }), identity: 'x', readAt: 0 }, copy);
    expect(r.prompts).toBe(1);
  });
});

describe('hoursToSeconds', () => {
  it('reads whole hours only', () => {
    expect(hoursToSeconds('2')).toBe(7200);
    expect(hoursToSeconds('0')).toBe(0);
    expect(hoursToSeconds('1.5')).toBeNull();
    expect(hoursToSeconds('')).toBeNull();
    expect(hoursToSeconds('-1')).toBeNull();
  });
});

describe('exactDelay', () => {
  it('never rounds an hour figure into days', () => {
    expect(exactDelay(71 * 3600)).toBe('71 hours');
    expect(exactDelay(25 * 3600)).toBe('25 hours');
    expect(exactDelay(3600)).toBe('1 hour');
    expect(exactDelay(90)).toBe('90 seconds');
    expect(exactDelay(0)).toBe('0 seconds');
  });
  it('names whole days of two or more as days', () => {
    expect(exactDelay(2 * 86_400)).toMatch(/2 days/);
  });
});
