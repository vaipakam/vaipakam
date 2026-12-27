import { ContractFunctionZeroDataError } from 'viem';
import { describe, expect, it } from 'vitest';
import { callerBar, frozenRefusal, frozenState, isFrozenRefusal, readOpeningState, readSanctionsPosture, recordedRefusal, type SanctionsPosture } from './posture';

const p = (over: Partial<SanctionsPosture>): SanctionsPosture => ({ configured: true, read: 'clean', barred: false, ...over });
const copy = { text: (k: string) => k };

describe('frozen state (RB-FROZEN)', () => {
  it('freezes nothing where no screen is configured, and a clean wallet', () => {
    expect(frozenState(p({ configured: false, read: null, barred: null }))).toBeNull();
    expect(frozenState(p({}))).toBeNull();
  });
  it('takes the bar from the protocol and the reason from the screen', () => {
    expect(frozenState(p({ read: 'flagged', barred: true }))).toBe('flagged');
    expect(frozenState(p({ read: 'unavailable', barred: true }))).toBe('outage');
    expect(frozenState(p({ read: 'unavailable', barred: false }))).toBeNull();
  });
  it('says unknown when either could not be read, never assumes', () => {
    expect(frozenState(null)).toBe('unknown');
    expect(frozenState(undefined)).toBe('unknown');
    expect(frozenState(p({ configured: null, read: null, barred: null }))).toBe('unknown');
    expect(frozenState(p({ read: null }))).toBe('unknown');
    expect(frozenState(p({ read: 'unavailable', barred: null }))).toBe('unknown');
    expect(frozenState(p({ read: 'flagged', barred: null }))).toBe('unknown');
  });
  it('reads the bar from the protocol, so a source its vault is barred for counts (VLT-173)', async () => {
    const answers: Record<string, unknown> = {
      getSanctionsOracle: '0x00000000000000000000000000000000000000ff',
      sanctionsStatus: 2,
      isSanctionsConfirmedFlagged: false,
      isRecipientBarred: true,
    };
    const client = { readContract: async (q: { functionName: string }) => answers[q.functionName] } as never;
    const read = await readSanctionsPosture(client, '0x00000000000000000000000000000000000000d1', '0x00000000000000000000000000000000000000aa', 9n);
    expect(frozenState(read)).toBe('outage');
  });
  it('names the refusals a claim gives a frozen party, in one set of words', () => {
    expect(isFrozenRefusal({ code: 'SanctionedAddress' })).toBe(true);
    expect(isFrozenRefusal({ code: 'SanctionsOracleUnavailable' })).toBe(true);
    expect(isFrozenRefusal({ code: 'EnforcedPause' })).toBe(false);
    expect(isFrozenRefusal(null)).toBe(false);
    expect(frozenRefusal('recorded', copy).reason).toBe('frozen.claimRecorded');
    expect(frozenRefusal('outage', copy).code).toBe('SanctionedAddress');
    expect(recordedRefusal({ code: 'SanctionedAddress' }, copy).reason).toBe('frozen.claimRecorded');
    expect(recordedRefusal({ code: 'SanctionsOracleUnavailable' }, copy).reason).toBe('frozen.claimRecordedOutage');
  });
  it('bars a flagged wallet and one flagged before in an outage, and nobody on an unread standing', () => {
    expect(callerBar('flagged')).toBe('flagged');
    expect(callerBar('outage')).toBe('outage');
    expect(callerBar('unknown')).toBeNull();
    expect(callerBar(null)).toBeNull();
    expect(callerBar(undefined)).toBeNull();
  });
});

describe('the screen for an opening step (PLT-065, PLT-067)', () => {
  const D = '0x00000000000000000000000000000000000000d1';
  const W = '0x00000000000000000000000000000000000000aa';
  const chain = (answers: Record<string, unknown>) => ({ readContract: async (q: { functionName: string }) => answers[q.functionName] }) as never;
  const opening = (status: number) => readOpeningState(chain({ openingSanctionsStatus: status }), D, W, 9n);

  it('passes on the one answer that passes, also where no screen is set', async () => {
    expect(await opening(0)).toBeNull();
  });
  it('is refused when flagged and when the screen cannot be read', async () => {
    expect(await opening(1)).toBe('flagged');
    expect(await opening(2)).toBe('unavailable');
  });
  it('says unknown when the protocol gives no answer, or one it does not define', async () => {
    const none = { readContract: async () => Promise.reject(new ContractFunctionZeroDataError({ functionName: 'openingSanctionsStatus' })) } as never;
    expect(await readOpeningState(none, D, W, 9n)).toBe('unknown');
    expect(await opening(7)).toBe('unknown');
  });
  it('refuses an opening without freezing the wallet’s own money', async () => {
    const c = chain({ getSanctionsOracle: '0x00000000000000000000000000000000000000ff', sanctionsStatus: 0, isRecipientBarred: false, openingSanctionsStatus: 1 });
    expect(await readOpeningState(c, D, W, 9n)).toBe('flagged');
    expect(frozenState(await readSanctionsPosture(c, D, W, 9n))).toBeNull();
  });
});
