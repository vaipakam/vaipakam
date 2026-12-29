import { BaseError, ContractFunctionRevertedError, parseAbi } from 'viem';
import { describe, expect, it } from 'vitest';
import { escapeRecovery, limitAtOnce, ownWithdrawRoute, queueWait, readWithdrawExit, withdrawPayee, type WithdrawExit } from './ownWithdrawal';

const ME = '0x00000000000000000000000000000000000000aa' as const;
const SAVED = '0x00000000000000000000000000000000000000bb' as const;
const VAULT = '0x00000000000000000000000000000000000000cc' as const;
const DIAMOND = '0x00000000000000000000000000000000000000d1' as const;
const TOKEN = '0x00000000000000000000000000000000000000a1' as const;
const ZERO = '0x0000000000000000000000000000000000000000' as const;
const off = { enabled: false, locked: false, delaySeconds: 0, requireCosign: false, retired: false, controller: ZERO };
const on = { ...off, enabled: true, delaySeconds: 3600 };
const exit = (over: Partial<WithdrawExit> = {}): WithdrawExit => ({ limit: { waits: false, delaySeconds: 60, payableNow: 5n }, escaping: false, recovery: null, ...over });
const holds = { waits: true, delaySeconds: 60, payableNow: 5n };

describe('where the account’s own withdrawal goes', () => {
  it('is paid at once unless the platform’s limit makes the whole of it wait', () => {
    expect(ownWithdrawRoute(off, ME, exit())).toBe('wallet');
    expect(ownWithdrawRoute(off, ME, exit({ limit: holds }))).toBe('limited');
    expect(ownWithdrawRoute(off, ME, exit({ limit: null }))).toBe('unknown');
    expect(ownWithdrawRoute(off, ME, exit({ limit: { ...holds, waits: null } }))).toBe('unknown');
  });
  it('is always queued for a protected account, whatever the limit says', () => {
    expect(ownWithdrawRoute(on, ME, exit())).toBe('queued');
    expect(ownWithdrawRoute(on, ME, exit({ limit: null }))).toBe('queued');
    expect(ownWithdrawRoute({ ...on, locked: true }, ME, exit())).toBe('held');
    expect(ownWithdrawRoute(null, ME, exit())).toBe('unknown');
  });
  it('under an open escape route never waits on the limit, and pays the recovery address when one is in force', () => {
    expect(ownWithdrawRoute(off, ME, exit({ escaping: true, limit: holds }))).toBe('wallet');
    expect(ownWithdrawRoute(off, ME, exit({ escaping: true, recovery: SAVED }))).toBe('recovery');
    expect(ownWithdrawRoute(on, ME, exit({ escaping: true, recovery: SAVED }))).toBe('recovery');
    expect(ownWithdrawRoute(on, ME, exit({ escaping: true }))).toBe('queued');
    expect(ownWithdrawRoute(off, ME, exit({ escaping: true, recovery: 'unread' }))).toBe('unknown');
    expect(ownWithdrawRoute(null, ME, exit({ escaping: true }))).toBe('unknown');
  });
  it('pays nothing from a locked account, an open escape route and a recovery address included', () => {
    for (const x of [exit(), exit({ escaping: true }), exit({ escaping: true, recovery: SAVED }), exit({ escaping: true, recovery: 'unread' })])
      expect(ownWithdrawRoute({ ...on, locked: true }, ME, x)).toBe('held');
  });
  it('names the recovery address as paid only under an open escape route', () => {
    expect(escapeRecovery(exit({ escaping: true, recovery: 'unread' }))).toBeNull();
    expect(withdrawPayee(exit({ escaping: true, recovery: SAVED }), ME)).toBe(SAVED);
    expect(withdrawPayee(exit({ recovery: SAVED }), ME)).toBe(ME);
    expect(withdrawPayee(exit({ escaping: true }), ME)).toBe(ME);
    expect(withdrawPayee(null, ME)).toBe(ME);
  });
  it('waits for the later of the two', () => {
    expect(queueWait(on, holds)).toBe(3600);
    expect(queueWait(on, { ...holds, delaySeconds: 9999 })).toBe(9999);
    expect(queueWait(on, { ...holds, waits: null, delaySeconds: 9999 })).toBe(3600);
    expect(queueWait(on, null)).toBe(3600);
  });
  it('says what could be paid at once only when it was read', () => {
    expect(limitAtOnce(exit(), (v) => `${v}`)).toBe('5');
    expect(limitAtOnce(exit({ limit: { ...holds, payableNow: null } }), (v) => `${v}`)).toBeNull();
    expect(limitAtOnce(null, (v) => `${v}`)).toBeNull();
  });
});

describe('readWithdrawExit', () => {
  const answers: Record<string, unknown> = { wouldWait: [1, 0n, 7200n], withdrawWindow: [0n, 0n, 0n, 3600n], payableNow: 3n };
  const client = (over: Record<string, unknown> = {}) => {
    const asked: string[] = [];
    const c = {
      readContract: ({ functionName }: { functionName: string }) => {
        asked.push(functionName);
        const a = { ...answers, ...over }[functionName];
        return a === undefined ? Promise.reject(new BaseError('reverted', { cause: new ContractFunctionRevertedError({ abi: parseAbi(['function payableNow()']), functionName: 'payableNow' }) })) : Promise.resolve(a);
      },
    } as never;
    return { c, asked };
  };
  const ask = { kind: 0, asset: TOKEN, amount: 9n };
  it('asks the limit about this withdrawal, and takes the wait it answers', async () => {
    const { c } = client();
    expect(await readWithdrawExit(c, DIAMOND, ME, ask, { paused: false, escapeOpen: false }, 1n)).toEqual({ limit: { waits: true, delaySeconds: 7200, payableNow: 3n }, escaping: false, recovery: null });
  });
  it('leaves the limit unread when either answer is missing, never as no wait', async () => {
    for (const k of ['wouldWait', 'withdrawWindow'])
      expect((await readWithdrawExit(client({ [k]: undefined }).c, DIAMOND, ME, ask, { paused: false, escapeOpen: false }, 1n)).limit).toBeNull();
  });
  it('under an open escape route asks for the recovery address and not the limit', async () => {
    const { c, asked } = client();
    const x = await readWithdrawExit(c, DIAMOND, ME, ask, { paused: true, escapeOpen: true }, 1n);
    expect(x).toMatchObject({ escaping: true, recovery: 'unread' });
    expect(asked).not.toContain('wouldWait');
  });
  it('does not know whether the escape route is open when the pause was not read', async () => {
    expect((await readWithdrawExit(client().c, DIAMOND, ME, ask, { paused: null, escapeOpen: true }, 1n)).escaping).toBeNull();
  });
  it('reads the recovery address in force at the review’s block; none, or no vault, is none', async () => {
    const vault = { getUserVaultAddress: VAULT, protectionRecovery: [SAVED, ZERO, 0n, false, 0n] };
    const read = async (over: Record<string, unknown>) => (await readWithdrawExit(client({ ...vault, ...over }).c, DIAMOND, ME, null, { paused: true, escapeOpen: true }, 7n)).recovery;
    expect(await read({})).toBe(SAVED);
    expect(await read({ protectionRecovery: [ZERO, SAVED, 9n, false, 0n] })).toBeNull();
    expect(await read({ getUserVaultAddress: ZERO })).toBeNull();
    expect(await read({ protectionRecovery: undefined })).toBe('unread');
  });
});
