import { describe, expect, it } from 'vitest';
import { encodeEventTopics, type Log } from 'viem';
import { measurePin } from './VaultCodeAction';
import { BEACON, type VaultCodeFacts } from './vaultCode';
import { pinReceipt } from './vaultCodeReceipt';

type Hex = `0x${string}`;
const VAULT: Hex = '0x00000000000000000000000000000000000000b2';
const BEACON_AT: Hex = '0x00000000000000000000000000000000000000c3';
const copy = { text: (k: string) => k, format: (k: string, v: Record<string, string>) => `${k}:${JSON.stringify(v)}` } as never;

const facts = (over: Partial<VaultCodeFacts> = {}): VaultCodeFacts => ({
  account: '0x00000000000000000000000000000000000000a1',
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
const log = (eventName: string, args: Record<string, unknown>): Log =>
  ({ address: BEACON_AT, topics: encodeEventTopics({ abi: BEACON, eventName, args } as never), data: '0x' }) as unknown as Log;
const review = (action: 'pin' | 'unpin' | 'cancel' | 'apply', f = facts()) => ({ action, facts: f, identity: 'x', readAt: 0 });

describe('measurePin', () => {
  it('reports a kept version from the registry event', () => {
    expect(measurePin(review('pin'), [log('VaultVersionPinned', { vault: VAULT, id: 3n })], copy)).toEqual([{ status: 'done', label: 'vaultCode.legPinned:{"version":"3"}' }]);
  });
  it('reports nothing done when the record shows no change', () => {
    expect(measurePin(review('pin'), [], copy)[0]).toMatchObject({ status: 'not-done', reason: 'vaultCode.legNone' });
  });
  it('reports a lapse on an apply as not done, with its reason', () => {
    const f = facts({ pendingPin: { target: 2, executableAt: 500 } });
    expect(measurePin(review('apply', f), [log('VaultPinCancelled', { vault: VAULT, target: 2n, by: BEACON_AT })], copy)[0]).toMatchObject({ status: 'not-done', reason: 'vaultCode.legLapsed' });
  });
  it('reports a different change by what it did', () => {
    const f = facts({ pinned: 2, pinnedStatus: 'registered', resolved: 2 });
    expect(measurePin(review('unpin', f), [log('VaultVersionPinned', { vault: VAULT, id: 2n })], copy)[0]).toMatchObject({ status: 'not-done' });
  });
});

describe('pinReceipt', () => {
  it('states that an apply asks no signature, and a keep asks one', () => {
    const apply = pinReceipt(review('apply', facts({ pendingPin: { target: 3, executableAt: 500 } })), copy);
    expect(apply.consequences).toContain('vaultCode.applyNoSig');
    expect(apply.prompts).toBe(1);
    const keep = pinReceipt(review('pin'), copy);
    expect(keep.consequences).toContain('vaultCode.signs');
    expect(keep.prompts).toBe(2);
  });
  it('says a version change stays open while the protocol is paused (VLT-232)', () => {
    expect(pinReceipt(review('pin', facts({ paused: true })), copy).consequences).toContain('vaultCode.pausedOpen');
    expect(pinReceipt(review('pin'), copy).consequences).not.toContain('vaultCode.pausedOpen');
  });
});
