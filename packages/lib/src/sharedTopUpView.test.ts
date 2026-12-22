import { describe, expect, it } from 'vitest';
import { floorInput, hfTwoDecimals, ownerStatus, parseHf, readSharedTopUpWith, setWaits, type SharedTopUpRaw } from './sharedTopUpView';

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

describe('readSharedTopUpWith (#4534)', () => {
  const io = (answers: Record<string, unknown>, missing: string[] = []) => ({
    read: async <T,>(fn: string): Promise<T> => {
      if (missing.includes(fn)) throw new Error('missing');
      if (!(fn in answers)) throw new Error('rpc');
      return answers[fn] as T;
    },
    blockTime: async () => 500n,
    isMissing: (e: unknown) => e instanceof Error && e.message === 'missing',
  });
  it('reads a Diamond without the step as unsupported, a failed read as unknown', async () => {
    expect(await readSharedTopUpWith(io({}, ['sharedTopUpEnabled']), 1n)).toEqual({ kind: 'unsupported' });
    expect(await readSharedTopUpWith(io({}), 1n)).toEqual({ kind: 'unknown' });
  });
  it('reads a basket loan as one, before any setting of its borrowing', async () => {
    expect(await readSharedTopUpWith(io({ sharedTopUpEnabled: true, getLoanCollateral: [1, []] }), 1n)).toEqual({ kind: 'basket' });
  });
  it('throws when the collateral kind could not be read, so a basket is never drawn as an ordinary loan', async () => {
    await expect(readSharedTopUpWith(io({ sharedTopUpEnabled: true, sharedTopUpCoverOf: [false, 0n, 0n] }), 1n)).rejects.toThrow('rpc');
  });
  it('stops at a loan in no borrowing', async () => {
    const r = await readSharedTopUpWith(io({ sharedTopUpEnabled: false, getLoanCollateral: [0, []], sharedTopUpCoverOf: [false, 0n, 0n] }), 1n);
    expect(r).toEqual({ kind: 'noBorrowing', enabled: false, cover: { on: false, borrowingId: 0n, keepHf: 0n } });
  });
  it('takes the owner as manager on a Diamond without protected accounts', async () => {
    const r = await readSharedTopUpWith(
      io(
        {
          sharedTopUpEnabled: true,
          sharedTopUpCoverOf: [true, 4n, 2n * E],
          getSharedTopUp: raw(),
          getBorrowing: { instructions: { topUpTriggerHf: E, topUpTargetHf: 2n * E }, countedLoans: [1n, 2n] },
        },
        ['protectionManagerOf', 'getLoanCollateral'],
      ),
      1n,
    );
    expect(r.kind === 'ready' && r.manager).toBe(raw().owner);
    expect(r.kind === 'ready' && r.nowSec).toBe(500n);
  });
  it('writes a health factor as two decimals', () => {
    expect(hfTwoDecimals((175n * E) / 100n)).toBe('1.75');
  });
});
