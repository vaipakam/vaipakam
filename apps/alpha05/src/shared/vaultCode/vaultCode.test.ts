import { describe, expect, it } from 'vitest';
import { ContractFunctionZeroDataError, encodeAbiParameters, encodeEventTopics, type Log } from 'viem';
import { needsAttention, effectSentence } from './VaultCodeSection';
import { BEACON, readVaultCodeFacts, pendingFrom, pinCall, pinChoices, pinRecorded, pinRefusals, proposalEffect, proposalFrom, type VaultCodeFacts } from './vaultCode';

type Hex = `0x${string}`;
const ACCOUNT: Hex = '0x00000000000000000000000000000000000000a1';
const VAULT: Hex = '0x00000000000000000000000000000000000000b2';
const BEACON_AT: Hex = '0x00000000000000000000000000000000000000c3';
const DIAMOND: Hex = '0x00000000000000000000000000000000000000d4';
const EXP = 1_900_000_000n;
const OTHER_VAULT: Hex = '0x00000000000000000000000000000000000000e5';

const facts = (over: Partial<VaultCodeFacts> = {}): VaultCodeFacts => ({
  account: ACCOUNT,
  beacon: BEACON_AT,
  vault: VAULT,
  current: 3,
  resolved: 3,
  pinned: 0,
  pinnedStatus: null,
  pinDelay: 0,
  pendingDelay: null,
  maxPinDelay: 2592000,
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

describe('raw reads', () => {
  it('reads a zero pending pin as none, and a set one with its target', () => {
    expect(pendingFrom([0n, 0n])).toBeNull();
    expect(pendingFrom([0n, 50n])).toEqual({ target: 0, executableAt: 50 });
    expect(pendingFrom([4n, 50n])).toEqual({ target: 4, executableAt: 50 });
  });
  it('reads the registry proposal by kind', () => {
    expect(proposalFrom([0, 0n, 0n, 0n])).toBeNull();
    expect(proposalFrom([1, 4n, 0n, 99n])).toEqual({ kind: 'current', id: 4, executableAt: 99 });
    expect(proposalFrom([2n, 3n, 4n, 99n])).toEqual({ kind: 'revoke', id: 3, successorId: 4, executableAt: 99 });
  });
});

describe('proposalEffect', () => {
  it('a new current version moves a following vault', () => {
    expect(proposalEffect(facts({ proposal: { kind: 'current', id: 4, executableAt: 9 } }))).toEqual({ kind: 'follows', to: 4, at: 9 });
  });
  it('a new current version leaves a kept version where it is', () => {
    const f = facts({ pinned: 2, pinnedStatus: 'registered', resolved: 2, proposal: { kind: 'current', id: 4, executableAt: 9 } });
    expect(proposalEffect(f)).toEqual({ kind: 'staysPinned', on: 2, to: 4, at: 9, patch: false });
  });
  it('withdrawing the kept version sends the vault to the current version', () => {
    const f = facts({ pinned: 2, pinnedStatus: 'registered', resolved: 2, proposal: { kind: 'revoke', id: 2, successorId: 0, executableAt: 9 } });
    expect(proposalEffect(f)).toEqual({ kind: 'pinWithdrawn', from: 2, to: 3, at: 9, patch: false });
  });
  it('withdrawing a kept version that is also current names its successor', () => {
    const f = facts({ pinned: 3, pinnedStatus: 'registered', proposal: { kind: 'revoke', id: 3, successorId: 4, executableAt: 9 } });
    expect(proposalEffect(f)).toEqual({ kind: 'pinWithdrawn', from: 3, to: 4, at: 9, patch: false });
  });
  it('withdrawing a kept version onto its security patch sends the vault to the patch, not the current version (VLT-224)', () => {
    const f = facts({ pinned: 2, pinnedStatus: 'registered', resolved: 2, proposal: { kind: 'revoke', id: 2, successorId: 5, executableAt: 9 } });
    expect(proposalEffect(f)).toEqual({ kind: 'pinWithdrawn', from: 2, to: 5, at: 9, patch: false });
  });
  it('a vault on the patch of a withdrawn pin stays on it when a new current version comes', () => {
    const f = facts({ pinned: 2, pinnedStatus: 'revoked', resolved: 5, proposal: { kind: 'current', id: 6, executableAt: 9 } });
    expect(proposalEffect(f)).toEqual({ kind: 'staysPinned', on: 5, to: 6, at: 9, patch: true });
  });
  it('withdrawing the patch a vault runs names the next patch, or else the current version', () => {
    const base = { pinned: 2, pinnedStatus: 'revoked' as const, resolved: 5 };
    expect(proposalEffect(facts({ ...base, proposal: { kind: 'revoke', id: 5, successorId: 7, executableAt: 9 } }))).toEqual({ kind: 'pinWithdrawn', from: 5, to: 7, at: 9, patch: true });
    expect(proposalEffect(facts({ ...base, proposal: { kind: 'revoke', id: 5, successorId: 0, executableAt: 9 } }))).toEqual({ kind: 'pinWithdrawn', from: 5, to: 3, at: 9, patch: true });
    expect(proposalEffect(facts({ ...base, proposal: { kind: 'revoke', id: 3, successorId: 4, executableAt: 9 } }))).toEqual({ kind: 'other', at: 9 });
  });
  it('a withdrawn pin resolving to the current number cannot say what a new current version does', () => {
    const base = { pinned: 2, pinnedStatus: 'revoked' as const, resolved: 3 };
    expect(proposalEffect(facts({ ...base, proposal: { kind: 'current', id: 6, executableAt: 9 } }))).toEqual({ kind: 'uncertain', at: 9 });
    expect(proposalEffect(facts({ ...base, proposal: { kind: 'revoke', id: 3, successorId: 4, executableAt: 9 } }))).toEqual({ kind: 'currentWithdrawn', from: 3, to: 4, at: 9 });
    expect(proposalEffect(facts({ ...base, resolved: null, proposal: { kind: 'current', id: 6, executableAt: 9 } }))).toBeNull();
  });
  it('withdrawing the current version moves a following vault to the successor', () => {
    expect(proposalEffect(facts({ proposal: { kind: 'revoke', id: 3, successorId: 4, executableAt: 9 } }))).toEqual({ kind: 'currentWithdrawn', from: 3, to: 4, at: 9 });
  });
  it('a change elsewhere does not touch this vault, and an unread proposal says nothing', () => {
    expect(proposalEffect(facts({ proposal: { kind: 'revoke', id: 1, successorId: 0, executableAt: 9 } }))).toEqual({ kind: 'other', at: 9 });
    expect(proposalEffect(facts({ proposal: undefined }))).toBeNull();
  });
  it('an unread standing of the kept version states no effect', () => {
    expect(proposalEffect(facts({ pinned: 2, pinnedStatus: null, proposal: { kind: 'current', id: 4, executableAt: 9 } }))).toBeNull();
  });
  it('an unread pin or current version leaves the effect unknown, never "other"', () => {
    expect(proposalEffect(facts({ pinned: null, proposal: { kind: 'current', id: 4, executableAt: 9 } }))).toBeNull();
    expect(proposalEffect(facts({ pinned: null, proposal: { kind: 'revoke', id: 3, successorId: 4, executableAt: 9 } }))).toBeNull();
    expect(proposalEffect(facts({ current: null, proposal: { kind: 'revoke', id: 3, successorId: 4, executableAt: 9 } }))).toBeNull();
  });
  it('the banner shows a proposal whose effect is unknown', () => {
    expect(needsAttention(facts({ pinned: null, proposal: { kind: 'current', id: 4, executableAt: 9 } }), 1000)).toBe(true);
  });
});

describe('pinChoices', () => {
  it('offers keep to a following vault', () => {
    expect(pinChoices(facts(), 1000)).toEqual(['pin']);
  });
  it('offers update and follow to a vault keeping an older version', () => {
    expect(pinChoices(facts({ pinned: 2, pinnedStatus: 'registered', resolved: 2 }), 1000)).toEqual(['update', 'unpin']);
  });
  it('offers keep and follow when the kept version was withdrawn', () => {
    expect(pinChoices(facts({ pinned: 2, pinnedStatus: 'revoked' }), 1000)).toEqual(['pin', 'unpin']);
  });
  it('offers only cancel while a request waits, and apply once it is due', () => {
    const f = facts({ pendingPin: { target: 3, executableAt: 2000 } });
    expect(pinChoices(f, 1000)).toEqual(['cancel']);
    expect(pinChoices(f, 2000)).toEqual(['apply', 'cancel']);
  });
  it('offers nothing on an unread fact or with no vault', () => {
    expect(pinChoices(facts({ pendingPin: undefined }), 1000)).toEqual([]);
    expect(pinChoices(facts({ vault: null }), 1000)).toEqual([]);
    expect(pinChoices(facts({ current: null }), 1000)).toEqual([]);
    expect(pinChoices(facts({ pinned: 2, pinnedStatus: null }), 1000)).toEqual([]);
    expect(pinRefusals('unpin', facts({ pinned: 2, pinnedStatus: null }), 1000)).toEqual([{ key: 'vaultCode.unread' }]);
  });
});

describe('pinRefusals', () => {
  it('refuses with no registry, no vault, or an unread fact', () => {
    expect(pinRefusals('pin', facts({ beacon: null }), 1000)).toEqual([{ key: 'vaultCode.noRegistry' }]);
    expect(pinRefusals('pin', facts({ vault: null }), 1000)).toEqual([{ key: 'vaultCode.noVault' }]);
    expect(pinRefusals('pin', facts({ resolved: null }), 1000)).toEqual([{ key: 'vaultCode.unread' }]);
  });
  it('refuses a locked account, a cool-down and a change already made, but never a pause (VLT-232)', () => {
    for (const enabled of [true, false]) expect(pinRefusals('pin', facts({ posture: { enabled, locked: true, cooldownUntil: 0 } }), 1000)).toEqual([{ key: 'vaultCode.locked' }]);
    expect(pinRefusals('pin', facts({ posture: { enabled: true, locked: false, cooldownUntil: 5000 } }), 1000)).toEqual([{ key: 'vaultCode.cooldown', at: 5000 }]);
    expect(pinRefusals('pin', facts({ paused: true }), 1000)).toEqual([]);
    expect(pinRefusals('pin', facts({ paused: null }), 1000)).toEqual([]);
    expect(pinRefusals('unpin', facts(), 1000)).toEqual([{ key: 'vaultCode.nothingToChange' }]);
  });
  it('refuses a new request while one waits, but lets a cancel through even when paused', () => {
    const f = facts({ pendingPin: { target: 3, executableAt: 2000 }, paused: true });
    expect(pinRefusals('pin', f, 1000)).toContainEqual({ key: 'vaultCode.pendingWaits' });
    expect(pinRefusals('cancel', f, 1000)).toEqual([]);
  });
  it('refuses an apply before it is due, and with nothing waiting', () => {
    expect(pinRefusals('apply', facts({ pendingPin: { target: 3, executableAt: 2000 } }), 1000)).toEqual([{ key: 'vaultCode.notDue', at: 2000 }]);
    expect(pinRefusals('apply', facts(), 1000)).toEqual([{ key: 'vaultCode.noPending' }]);
  });
});

describe('pinCall', () => {
  const where = { account: ACCOUNT, vault: VAULT, beacon: BEACON_AT };
  it('sends a keep and an update through the Diamond, signed', () => {
    expect(pinCall('pin', where, DIAMOND, 3, '0x01', EXP)).toMatchObject({ address: DIAMOND, functionName: 'pinVaultVersion', args: [ACCOUNT, 3n, EXP, '0x01'] });
    expect(pinCall('update', where, DIAMOND, 4, '0x01', EXP)).toMatchObject({ address: DIAMOND, functionName: 'pinVaultVersion', args: [ACCOUNT, 4n, EXP, '0x01'] });
  });
  it('sends a follow through the Diamond for the account', () => {
    expect(pinCall('unpin', where, DIAMOND, 0, '0x01', EXP)).toMatchObject({ address: DIAMOND, functionName: 'unpinVaultVersion', args: [ACCOUNT, EXP, '0x01'] });
  });
  it('sends a cancel and an apply to the registry', () => {
    expect(pinCall('cancel', where, DIAMOND, null, '0x01', EXP)).toMatchObject({ address: BEACON_AT, functionName: 'cancelPin', args: [VAULT, EXP, '0x01'] });
    expect(pinCall('apply', where, DIAMOND, null, null, null)).toMatchObject({ address: BEACON_AT, functionName: 'executePin', args: [VAULT] });
  });
  it('refuses to build a signed call without its signature', () => {
    expect(() => pinCall('pin', where, DIAMOND, 3, null, EXP)).toThrow();
    expect(() => pinCall('pin', where, DIAMOND, 3, '0x01', null)).toThrow();
    expect(() => pinCall('cancel', where, DIAMOND, null, null, EXP)).toThrow();
  });
});

const log = (address: Hex, eventName: string, args: Record<string, unknown>, data: Hex = '0x'): Log =>
  ({
    address,
    topics: encodeEventTopics({ abi: BEACON, eventName, args } as never),
    data,
    blockHash: null,
    blockNumber: null,
    logIndex: null,
    transactionHash: null,
    transactionIndex: null,
    removed: false,
  }) as unknown as Log;

describe('pinRecorded', () => {
  it('reads an applied pin over the request that carried it', () => {
    const logs = [
      log(BEACON_AT, 'VaultPinRequested', { vault: VAULT, target: 3n }, encodeAbiParameters([{ type: 'uint256' }], [1000n])),
      log(BEACON_AT, 'VaultVersionPinned', { vault: VAULT, id: 3n }),
    ];
    expect(pinRecorded(logs, BEACON_AT, VAULT)).toEqual({ kind: 'pinned', id: 3 });
  });
  it('reads a request waiting its delay', () => {
    const logs = [log(BEACON_AT, 'VaultPinRequested', { vault: VAULT, target: 0n }, encodeAbiParameters([{ type: 'uint256' }], [5000n]))];
    expect(pinRecorded(logs, BEACON_AT, VAULT)).toEqual({ kind: 'requested', target: 0, executableAt: 5000 });
  });
  it("tells the owner's cancel from a lapse the registry made", () => {
    expect(pinRecorded([log(BEACON_AT, 'VaultPinCancelled', { vault: VAULT, target: 3n, by: ACCOUNT })], BEACON_AT, VAULT)).toEqual({ kind: 'cancelled', target: 3 });
    expect(pinRecorded([log(BEACON_AT, 'VaultPinCancelled', { vault: VAULT, target: 3n, by: BEACON_AT })], BEACON_AT, VAULT)).toEqual({ kind: 'lapsed', target: 3 });
  });
  it('ignores another vault and another contract', () => {
    const logs = [
      log(BEACON_AT, 'VaultVersionUnpinned', { vault: OTHER_VAULT }),
      log(DIAMOND, 'VaultVersionUnpinned', { vault: VAULT }),
    ];
    expect(pinRecorded(logs, BEACON_AT, VAULT)).toEqual({ kind: 'none' });
  });
});

describe('section helpers', () => {
  const copy = { format: (k: string, v: Record<string, string>) => `${k}:${JSON.stringify(v)}` } as never;
  it('points the owner at the section only when their vault would move or a request is due', () => {
    expect(needsAttention(facts(), 1000)).toBe(false);
    expect(needsAttention(facts({ proposal: { kind: 'current', id: 4, executableAt: 9 } }), 1000)).toBe(true);
    expect(needsAttention(facts({ pinned: 2, pinnedStatus: 'registered', resolved: 2 }), 1000)).toBe(true);
    expect(needsAttention(facts({ pinned: 3, pinnedStatus: 'registered', proposal: { kind: 'current', id: 3, executableAt: 9 } }), 1000)).toBe(false);
    expect(needsAttention(facts({ pendingPin: { target: 3, executableAt: 2000 } }), 1000)).toBe(false);
    expect(needsAttention(facts({ pendingPin: { target: 3, executableAt: 2000 } }), 2000)).toBe(true);
  });
  it('says a kept version stays, naming both versions', () => {
    expect(effectSentence({ kind: 'staysPinned', on: 2, to: 4, at: 0, patch: false }, copy)).toContain('"to":"4","on":"2"');
  });
});

describe('readVaultCodeFacts', () => {
  const client = (answers: Record<string, unknown>) =>
    ({
      getBlock: async () => ({ number: 1n, timestamp: 1000n }),
      readContract: async ({ functionName }: { functionName: string }) => {
        const a = answers[functionName];
        if (a instanceof Error) throw a;
        return a;
      },
    }) as never;
  const revert = new ContractFunctionZeroDataError({ functionName: 'x' });
  it('never reads an unread registry or vault address as none', async () => {
    await expect(readVaultCodeFacts(client({ getVaultBeacon: revert, getUserVaultAddress: VAULT, paused: false }), DIAMOND, ACCOUNT)).rejects.toThrow();
    await expect(readVaultCodeFacts(client({ getVaultBeacon: BEACON_AT, getUserVaultAddress: revert, paused: false }), DIAMOND, ACCOUNT)).rejects.toThrow();
  });
  const whole = { getVaultBeacon: BEACON_AT, getUserVaultAddress: VAULT, paused: false, currentVersionId: 3n, pendingProposal: [0, 0n, 0n, 0n], MIN_CODE_DELAY: 1n, resolvedVersionOf: 3n, pinnedVersion: 0n, pinDelay: 0n, pendingPinOf: [0n, 0n], pendingPinDelayOf: [0n, 0n], MAX_PIN_DELAY: 2592000n, guardian: '0x0000000000000000000000000000000000000000', getProtection: revert };
  it('fails the whole read when a fact the section rests on is unread, naming it', async () => {
    await expect(readVaultCodeFacts(client({ ...whole, currentVersionId: revert }), DIAMOND, ACCOUNT)).rejects.toThrow(/current version/);
    await expect(readVaultCodeFacts(client({ ...whole, pinDelay: revert }), DIAMOND, ACCOUNT)).rejects.toThrow(/change delay/);
    await expect(readVaultCodeFacts(client({ ...whole, pinnedVersion: 2n, versionOf: revert }), DIAMOND, ACCOUNT)).rejects.toThrow(/standing/);
  });
});
