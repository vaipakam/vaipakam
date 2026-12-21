import { describe, expect, it } from 'vitest';
import { floorInput, ownerStatus, parseHf, setWaits, type SharedTopUpRaw, type SharedTopUpState } from './sharedTopUp';
import { coverLines } from '../components/SharedTopUpCard';

const E = 10n ** 18n;
const OFF = { on: false, keepHf: 0n };
const raw = (over: Partial<SharedTopUpRaw> = {}): SharedTopUpRaw => ({
  owner: '0x00000000000000000000000000000000000000aa',
  enabled: true,
  live: OFF,
  pending: OFF,
  pendingAt: 0n,
  lapsed: false,
  inForce: OFF,
  keepFloorHf: (17n * E) / 10n,
  ...over,
});

describe('ownerStatus (#4534)', () => {
  it('reads nothing set as off', () => {
    expect(ownerStatus(raw(), 100n)).toEqual({ kind: 'off' });
  });
  it('reads the live setting in force as on', () => {
    const s = { on: true, keepHf: 2n * E };
    expect(ownerStatus(raw({ live: s, inForce: s }), 100n)).toEqual({ kind: 'on', keepHf: 2n * E });
  });
  it('reads a change whose time has not come as waiting, the current setting kept', () => {
    const live = { on: true, keepHf: 2n * E };
    const v = raw({ live, inForce: live, pending: { on: true, keepHf: (18n * E) / 10n }, pendingAt: 200n });
    expect(ownerStatus(v, 100n)).toEqual({ kind: 'waiting', next: (18n * E) / 10n, at: 200n, current: live });
  });
  it('reads a due change as the setting in force', () => {
    const next = { on: true, keepHf: (18n * E) / 10n };
    const v = raw({ pending: next, pendingAt: 200n, inForce: next });
    expect(ownerStatus(v, 200n)).toEqual({ kind: 'on', keepHf: next.keepHf });
  });
  it('reads a setting a lock ended as lapsed, never on', () => {
    const live = { on: true, keepHf: 2n * E };
    expect(ownerStatus(raw({ live, inForce: OFF, lapsed: true }), 100n)).toEqual({ kind: 'lapsed' });
  });
});

describe('setWaits (#4534)', () => {
  const rec = { enabled: true, retired: false, delaySeconds: 3600, locked: false };
  it('is unknown while the record is unread', () => {
    expect(setWaits(null, OFF, 2n * E)).toBeNull();
  });
  it('waits when turning on or lowering the keep level on a protected account', () => {
    expect(setWaits(rec, OFF, 2n * E)?.waits).toBe(true);
    expect(setWaits(rec, { on: true, keepHf: 2n * E }, (19n * E) / 10n)?.waits).toBe(true);
  });
  it('applies at once when raising the keep level', () => {
    expect(setWaits(rec, { on: true, keepHf: 2n * E }, 3n * E)?.waits).toBe(false);
  });
  it('applies at once without protection or delay; a retired record still governs', () => {
    expect(setWaits({ ...rec, enabled: false }, OFF, 2n * E)?.waits).toBe(false);
    expect(setWaits({ ...rec, delaySeconds: 0 }, OFF, 2n * E)?.waits).toBe(false);
    expect(setWaits({ ...rec, enabled: false, retired: true }, OFF, 2n * E)?.waits).toBe(true);
  });
});

describe('parseHf / floorInput (#4534)', () => {
  it('parses two-decimal health factors and refuses the rest', () => {
    expect(parseHf('1.8')).toBe((18n * E) / 10n);
    expect(parseHf(' 2.05 ')).toBe((205n * E) / 100n);
    expect(parseHf('3')).toBe(3n * E);
    expect(parseHf('0')).toBeNull();
    expect(parseHf('1.234')).toBeNull();
    expect(parseHf('abc')).toBeNull();
  });
  it('rounds the floor up, so the pre-filled level is never refused', () => {
    expect(floorInput((17n * E) / 10n)).toBe('1.70');
    expect(floorInput((17n * E) / 10n + 1n)).toBe('1.71');
  });
});

describe('coverLines (#4534)', () => {
  const cover = { on: true, borrowingId: 7n, keepHf: (17n * E) / 10n };
  const ready = (enabled: boolean): SharedTopUpState => ({
    kind: 'ready',
    enabled,
    borrowingId: 7n,
    cover,
    view: raw(),
    manager: '0x00000000000000000000000000000000000000aa',
    topUpTriggerHf: 0n,
    topUpTargetHf: 0n,
    countedLoans: [1n, 2n],
    nowSec: 0n,
  });
  it('states the keep level and that no tokens leave the vault', () => {
    const lines = coverLines(ready(true));
    expect(lines[0]).toContain('1.70');
    expect(lines[0]).toContain('#7');
    expect(lines).toHaveLength(2);
  });
  it('states the switch when it is off', () => {
    expect(coverLines(ready(false))).toHaveLength(3);
  });
  it('never reads a failed or missing read as off', () => {
    const unknown = coverLines({ kind: 'unknown' })[0];
    const unsupported = coverLines({ kind: 'unsupported' })[0];
    const off = coverLines({ kind: 'noBorrowing', enabled: true, cover: { on: false, borrowingId: 0n, keepHf: 0n } })[0];
    expect(new Set([unknown, unsupported, off]).size).toBe(3);
    expect(coverLines(undefined)[0]).toBe(unknown);
  });
});
