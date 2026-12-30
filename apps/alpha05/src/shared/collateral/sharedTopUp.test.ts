import { describe, expect, it } from 'vitest';
import { encodeAbiParameters, encodeEventTopics, type Abi, type Log } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { clearSharedCall, setSharedCall, sharedOutcome } from './sharedTopUp';
import { coverLines } from '../../pages/position/SharedTopUpCard';

const DIAMOND = '0x00000000000000000000000000000000000000d1' as const;
const OWNER = '0x00000000000000000000000000000000000000aa' as const;
const E = 10n ** 18n;

function log(eventName: string, borrowingId: bigint, data: `0x${string}`, address: `0x${string}` = DIAMOND): Log {
  const topics = encodeEventTopics({ abi: DIAMOND_ABI_VIEM as Abi, eventName, args: { borrowingId, owner: OWNER } as never });
  return { address, topics, data } as unknown as Log;
}

describe('sharedOutcome (#4534)', () => {
  const setData = encodeAbiParameters([{ type: 'address' }, { type: 'uint64' }, { type: 'uint64' }], [OWNER, 2n * E, 1n]);
  const clearData = encodeAbiParameters([{ type: 'address' }, { type: 'uint64' }], [OWNER, 2n]);
  it('reads the change the transaction recorded for this borrowing', () => {
    expect(sharedOutcome([log('SharedTopUpSet', 3n, setData)], DIAMOND, 3n)).toBe('set');
    expect(sharedOutcome([log('SharedTopUpCleared', 3n, clearData)], DIAMOND, 3n)).toBe('cleared');
  });
  it('ignores another borrowing and another contract', () => {
    expect(sharedOutcome([log('SharedTopUpSet', 4n, setData)], DIAMOND, 3n)).toBeNull();
    expect(sharedOutcome([log('SharedTopUpSet', 3n, setData, '0x00000000000000000000000000000000000000d2')], DIAMOND, 3n)).toBeNull();
  });
  it('builds the two calls', () => {
    expect(setSharedCall(3n, 2n * E).args).toEqual([3n, 2n * E]);
    expect(clearSharedCall(3n).functionName).toBe('clearSharedTopUp');
  });
});

describe('coverLines (#4534)', () => {
  const copy = { text: (k: string) => k, format: (k: string, v: Readonly<Record<string, string>>) => `${k}:${Object.values(v).join(',')}` };
  const cover = { on: true, borrowingId: 7n, keepHf: (17n * E) / 10n };
  it('states the keep level, the vault, and the switch when off', () => {
    const base = { kind: 'noBorrowing' as const, enabled: false, cover };
    const lines = coverLines(base, null, copy as never);
    expect(lines[0]).toBe('sharedTopUp.coverOn:7,1.70');
    expect(lines).toContain('sharedTopUp.noTokensMove');
    expect(lines).toContain('sharedTopUp.coverSwitchOff');
  });
  it('never reads a failed or missing read as off', () => {
    expect(coverLines(null, 'rpc', copy as never)).toEqual(['sharedTopUp.coverUnknown:rpc']);
    expect(coverLines({ kind: 'unsupported' }, null, copy as never)).toEqual(['sharedTopUp.unsupported']);
  });
  it('says nothing on a basket loan, whose borrowing the protocol refuses it on', () => {
    expect(coverLines({ kind: 'basket' }, null, copy as never)).toEqual([]);
  });
});
