import { BaseError, ContractFunctionRevertedError, parseAbi } from 'viem';
import { describe, expect, it } from 'vitest';
import { escapeRecovery, escapingNow, ownWithdrawRoute, readWithdrawExit, type WithdrawExit } from './ownWithdrawal';

const ME = '0x00000000000000000000000000000000000000aa' as const;
const SAVED = '0x00000000000000000000000000000000000000bb' as const;
const VAULT = '0x00000000000000000000000000000000000000cc' as const;
const DIAMOND = '0x00000000000000000000000000000000000000d1' as const;
const ZERO = '0x0000000000000000000000000000000000000000' as const;
const off = { enabled: false, locked: false, delaySeconds: 0, requireCosign: false, retired: false, controller: ZERO };
const on = { ...off, enabled: true, delaySeconds: 3600 };
const locked = { ...on, locked: true };
const exit = (over: Partial<WithdrawExit> = {}): WithdrawExit => ({ escaping: true, recovery: null, ...over });

describe('where the account’s own withdrawal goes', () => {
  it('follows protected mode alone outside an open escape route', () => {
    const x = exit({ escaping: false });
    expect(ownWithdrawRoute(off, ME, x)).toBe('wallet');
    expect(ownWithdrawRoute(on, ME, x)).toBe('queued');
    expect(ownWithdrawRoute(locked, ME, x)).toBe('held');
    expect(ownWithdrawRoute(null, ME, x)).toBe('unknown');
  });
  it('through an open escape route pays the recovery address in force, whatever the mode or lock', () => {
    for (const p of [off, on, locked]) expect(ownWithdrawRoute(p, ME, exit({ recovery: SAVED }))).toBe('recovery');
    expect(escapeRecovery(exit({ recovery: SAVED }))).toBe(SAVED);
    expect(escapeRecovery(exit({ recovery: 'unread' }))).toBeNull();
    expect(escapeRecovery(exit({ escaping: false, recovery: SAVED }))).toBeNull();
  });
  it('without one pays the wallet, and takes nothing new from a protected account', () => {
    expect(ownWithdrawRoute(off, ME, exit())).toBe('wallet');
    expect(ownWithdrawRoute(on, ME, exit())).toBe('closed');
    expect(ownWithdrawRoute(locked, ME, exit())).toBe('closed');
    expect(ownWithdrawRoute(null, ME, exit())).toBe('unknown');
    expect(ownWithdrawRoute(off, ME, exit({ recovery: 'unread' }))).toBe('unknown');
  });
});

describe('readWithdrawExit', () => {
  const client = (over: Record<string, unknown> = {}) => {
    const asked: string[] = [];
    const answers: Record<string, unknown> = { getUserVaultAddress: VAULT, protectionRecovery: [SAVED, ZERO, 0n, false, 0n], ...over };
    const c = {
      readContract: ({ functionName, blockNumber }: { functionName: string; blockNumber?: bigint }) => {
        asked.push(`${functionName}@${blockNumber}`);
        const a = answers[functionName];
        return a === undefined
          ? Promise.reject(new BaseError('reverted', { cause: new ContractFunctionRevertedError({ abi: parseAbi(['function f()']), functionName: 'f' }) }))
          : Promise.resolve(a);
      },
    } as never;
    return { c, asked };
  };
  it('asks for the recovery address only under an open escape route, at the review’s block', async () => {
    const { c, asked } = client();
    expect(await readWithdrawExit(c, DIAMOND, ME, { paused: true, escapeOpen: false }, 7n)).toEqual({ escaping: false, recovery: null });
    expect(asked).toEqual([]);
    expect(await readWithdrawExit(c, DIAMOND, ME, { paused: true, escapeOpen: true }, 7n)).toEqual({ escaping: true, recovery: SAVED });
    expect(asked).toEqual(['getUserVaultAddress@7', 'protectionRecovery@7']);
  });
  it('reads none in force, or no vault, as none, and no answer as unread', async () => {
    const open = { paused: true, escapeOpen: true };
    expect((await readWithdrawExit(client({ protectionRecovery: [ZERO, SAVED, 9n, false, 0n] }).c, DIAMOND, ME, open, 1n)).recovery).toBeNull();
    expect((await readWithdrawExit(client({ getUserVaultAddress: ZERO }).c, DIAMOND, ME, open, 1n)).recovery).toBeNull();
    expect((await readWithdrawExit(client({ protectionRecovery: undefined }).c, DIAMOND, ME, open, 1n)).recovery).toBe('unread');
  });
  it('does not know whether the escape is open when the pause was not read', () => {
    expect(escapingNow({ paused: null, escapeOpen: true })).toBeNull();
    expect(escapingNow({ paused: true, escapeOpen: null })).toBeNull();
    expect(escapingNow({ paused: false, escapeOpen: null })).toBe(false);
  });
});
