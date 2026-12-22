import { describe, expect, it } from 'vitest';
import type { SharedTopUpRaw, SharedTopUpState } from './sharedTopUp';
import { coverLines } from '../components/SharedTopUpCard';

const E = 10n ** 18n;
const OFF = { on: false, keepHf: 0n };
const raw = (): SharedTopUpRaw => ({
  owner: '0x00000000000000000000000000000000000000aa',
  enabled: true,
  live: OFF,
  pending: OFF,
  pendingAt: 0n,
  lapsed: false,
  inForce: OFF,
  keepFloorHf: (17n * E) / 10n,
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
