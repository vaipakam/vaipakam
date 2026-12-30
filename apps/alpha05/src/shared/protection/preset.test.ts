import { describe, expect, it } from 'vitest';
import { idleChangeWaits, meets, presetMet, stepsToward, STRONG_DEFAULT_IDLE_SECONDS, type PostureFacts } from './preset';
import { waitingChanges, waitingComplete, type ReadyPosture } from './presetRead';
import type { DestinationFacts } from './destinations';
import VaultABI from '@vaipakam/contracts/abis/VaipakamVaultImplementation.json';
import VaultProtectionReadsABI from '@vaipakam/contracts/abis/VaultProtectionReads.json';
import { NO_VAULT_PENDING as NONE, VAULT_PENDING_VIEWS, type SafetyFacts } from './safety';
import type { SignerFacts } from './signers';

const DAY = 86_400;
const base: PostureFacts = {
  enabled: true,
  retired: false,
  recoveryInForce: true,
  recoveryPendingAt: 0,
  recovered: false,
  locked: false,
  requireCosign: false,
  signers: 0,
  pendingSigners: 0,
  readyIdleSeconds: 0,
  readyIdleBounds: { min: DAY, max: 30 * DAY },
  readyHeld: [],
  readyPending: [],
  readyComplete: true,
};
const USDC = '0x00000000000000000000000000000000000000c1' as const;
const f = (o: Partial<PostureFacts>): PostureFacts => ({ ...base, ...o });

describe('presetMet (#3345)', () => {
  it('reads off and unknown before any preset', () => {
    expect(presetMet(f({ enabled: false }))).toEqual({ kind: 'off' });
    expect(presetMet(f({ enabled: null }))).toEqual({ kind: 'unknown' });
  });
  it('meets Basic with the mode on and no Ready expiry', () => {
    expect(presetMet(base)).toEqual({ kind: 'preset', preset: 'basic' });
  });
  it('meets Strong with a signer and an idle period in bounds', () => {
    expect(presetMet(f({ signers: 1, readyIdleSeconds: 7 * DAY }))).toEqual({ kind: 'preset', preset: 'strong' });
  });
  it('meets Maximum with two signers and co-sign, whatever the Ready idle period', () => {
    expect(presetMet(f({ signers: 2, requireCosign: true, readyIdleSeconds: 0 }))).toEqual({ kind: 'preset', preset: 'maximum' });
    expect(presetMet(f({ signers: 3, requireCosign: true, readyIdleSeconds: 3 * DAY }))).toEqual({ kind: 'preset', preset: 'maximum' });
  });
  it('never meets Maximum on one signer, since co-sign on one key blocks every payout if it is lost', () => {
    expect(presetMet(f({ signers: 1, requireCosign: true, readyIdleSeconds: 3 * DAY }))).toEqual({ kind: 'preset', preset: 'strong' });
  });
  it('counts no signer preset without a recovery address in force', () => {
    expect(presetMet(f({ recoveryInForce: false, signers: 1, readyIdleSeconds: 7 * DAY }))).toEqual({ kind: 'custom' });
    expect(presetMet(f({ recoveryInForce: null, signers: 1, readyIdleSeconds: 7 * DAY }))).toEqual({ kind: 'unknown' });
  });
  it('reads custom when the mode is on but no preset fits', () => {
    expect(presetMet(f({ signers: 0, readyIdleSeconds: 7 * DAY }))).toEqual({ kind: 'custom' });
  });
  it('never claims a preset an unread fact could change', () => {
    expect(presetMet(f({ signers: 2, readyIdleSeconds: 7 * DAY, requireCosign: null }))).toEqual({ kind: 'unknown' });
    expect(presetMet(f({ readyIdleSeconds: null, signers: 0 }))).toEqual({ kind: 'unknown' });
    expect(meets('strong', f({ signers: 1, readyIdleSeconds: 7 * DAY, readyIdleBounds: null }))).toBeNull();
  });
});

describe('idleChangeWaits', () => {
  it('applies turning on or shortening at once, and waits for lengthening or turning off', () => {
    expect(idleChangeWaits(0, 7 * DAY)).toBe(false);
    expect(idleChangeWaits(10 * DAY, 7 * DAY)).toBe(false);
    expect(idleChangeWaits(7 * DAY, 7 * DAY)).toBe(false);
    expect(idleChangeWaits(7 * DAY, 10 * DAY)).toBe(true);
    expect(idleChangeWaits(7 * DAY, 0)).toBe(true);
  });
});

describe('stepsToward', () => {
  it('is empty when the target is met', () => {
    expect(stepsToward('basic', base)).toEqual([]);
    expect(stepsToward('maximum', f({ signers: 2, requireCosign: true }))).toEqual([]);
  });
  it('lists every step from protected mode off to Maximum, recovery address first', () => {
    expect(stepsToward('maximum', f({ enabled: false, recoveryInForce: false, readyHeld: [{ asset: USDC, amount: 5n }] }))).toEqual([
      { kind: 'recovery', pendingAt: 0 },
      { kind: 'enable' },
      { kind: 'inviteSigner', more: 2, waiting: 0 },
      { kind: 'cosignOn' },
      { kind: 'releaseReady' },
    ]);
  });
  it('asks for a recovery address before switching protected mode on, even toward Basic', () => {
    expect(stepsToward('basic', f({ enabled: false, recoveryInForce: false }))).toEqual([{ kind: 'recovery', pendingAt: 0 }, { kind: 'enable' }]);
    // A waiting address is enough to switch on; a signer still needs it in force.
    expect(stepsToward('basic', f({ enabled: false, recoveryInForce: false, recoveryPendingAt: 99 }))).toEqual([{ kind: 'enable' }]);
    expect(stepsToward('strong', f({ enabled: false, recoveryInForce: false, recoveryPendingAt: 99, readyIdleSeconds: 7 * DAY })).slice(0, 2)).toEqual([
      { kind: 'enable' },
      { kind: 'recovery', pendingAt: 99 },
    ]);
  });
  it('keeps an unread step at Maximum when not every vault asset could be checked for Ready', () => {
    expect(stepsToward('maximum', f({ signers: 2, requireCosign: true, readyComplete: false }))).toEqual([{ kind: 'unread' }]);
  });
  it('shows a recovery request that already waits with its date', () => {
    expect(stepsToward('strong', f({ recoveryInForce: false, recoveryPendingAt: 1234, signers: 0, readyIdleSeconds: 7 * DAY }))[0]).toEqual({ kind: 'recovery', pendingAt: 1234 });
  });
  it('asks only for the missing second signer toward Maximum', () => {
    expect(stepsToward('maximum', f({ signers: 1, requireCosign: true }))).toEqual([{ kind: 'inviteSigner', more: 1, waiting: 0 }]);
  });
  it('sets Strong’s default idle period at once from no expiry', () => {
    expect(stepsToward('strong', f({ signers: 1 }))).toEqual([{ kind: 'readyIdle', seconds: STRONG_DEFAULT_IDLE_SECONDS, waits: false }]);
  });
  it('says a step toward a weaker preset waits the delay', () => {
    expect(stepsToward('basic', f({ signers: 1, requireCosign: true, readyIdleSeconds: 7 * DAY }))).toEqual([
      { kind: 'cosignOff' },
      { kind: 'readyIdle', seconds: 0, waits: true },
    ]);
  });
  it('treats an open nomination as a signer still on its way, and extra signers never block Basic', () => {
    expect(stepsToward('strong', f({ pendingSigners: 1, readyIdleSeconds: 7 * DAY }))).toEqual([{ kind: 'inviteSigner', more: 1, waiting: 1 }]);
    expect(stepsToward('basic', f({ signers: 3 }))).toEqual([]);
  });
  it('cancels a waiting top-up rather than releasing it', () => {
    expect(stepsToward('maximum', f({ signers: 2, requireCosign: true, readyPending: [{ asset: USDC, amount: 3n }] }))).toEqual([{ kind: 'cancelTopUp' }]);
    expect(
      stepsToward('maximum', f({ signers: 2, requireCosign: true, readyHeld: [{ asset: USDC, amount: 5n }], readyPending: [{ asset: USDC, amount: 3n }] })),
    ).toEqual([{ kind: 'releaseReady' }, { kind: 'cancelTopUp' }]);
  });
  it('asks for an unlock before anything else on a locked account', () => {
    expect(stepsToward('strong', f({ locked: true, readyIdleSeconds: 7 * DAY }))).toEqual([{ kind: 'unlockFirst' }, { kind: 'inviteSigner', more: 1, waiting: 0 }]);
  });
  it('switches protected mode on for a locked account without an unlock first', () => {
    expect(stepsToward('basic', f({ enabled: false, locked: true }))).toEqual([{ kind: 'enable' }]);
  });
  it('reads a replaced wallet as retired, never as off, and lists no step for it', () => {
    expect(presetMet(f({ retired: true }))).toEqual({ kind: 'retired' });
    expect(stepsToward('strong', f({ retired: true }))).toEqual([{ kind: 'retired' }]);
  });
  it('never offers an unlock to a recovered account, whose lock never lifts', () => {
    expect(stepsToward('strong', f({ locked: true, recovered: true, readyIdleSeconds: 7 * DAY }))).toEqual([{ kind: 'lockedForGood' }]);
    expect(stepsToward('maximum', f({ locked: true, recovered: true, signers: 1 }))).toEqual([{ kind: 'lockedForGood' }, { kind: 'cosignOn' }]);
    expect(stepsToward('strong', f({ locked: true, recovered: null, readyIdleSeconds: 7 * DAY }))).toEqual([{ kind: 'inviteSigner', more: 1, waiting: 0 }, { kind: 'unread' }]);
  });
  it('asks for no unlock when only tightening steps remain', () => {
    expect(stepsToward('maximum', f({ locked: true, signers: 2 }))).toEqual([{ kind: 'cosignOn' }]);
    expect(stepsToward('maximum', f({ locked: true, signers: 2, requireCosign: true }))).toEqual([]);
  });
  it('says once that a fact was unread, never guessing a step', () => {
    expect(stepsToward('strong', f({ signers: null, readyIdleSeconds: null }))).toEqual([{ kind: 'unread' }]);
    expect(stepsToward('maximum', f({ signers: 2, requireCosign: true, readyHeld: null }))).toEqual([{ kind: 'unread' }]);
    expect(stepsToward('basic', f({ locked: null }))).toEqual([{ kind: 'unread' }]);
  });
});

describe('waitingChanges', () => {
  it('lists a signer joining and one leaving, and is incomplete while signers are unread', () => {
    const signers = { pending: [{ signer: USDC, maturesAt: 300, accepted: true }], signers: [{ signer: USDC, removeAt: 200 }, { signer: USDC, removeAt: 0 }] } as unknown as SignerFacts;
    expect(waitingChanges(null, null, signers, null)).toEqual([
      { kind: 'signerRemove', at: 200 },
      { kind: 'signerAdd', at: 300 },
    ]);
    expect(waitingComplete(null, null, signers, null)).toBe(false);
  });

  it('lists a position-token unlock, and is incomplete while the token lock is unread', () => {
    const mode = { enabled: true, nftLock: true, nftUnlockAt: 500, pendingDelayAt: 0, pendingDisableAt: 0, pendingUnlockAt: 0, pendingCosignOffAt: 0 };
    const safety = { mode, recovery: { pending: false }, vaultPending: NONE } as unknown as SafetyFacts;
    expect(waitingChanges(safety, null, null, null)).toContainEqual({ kind: 'nftUnlock', at: 500 });
    const unread = { mode: { ...mode, nftLock: null, nftUnlockAt: 0 }, recovery: { pending: false }, vaultPending: NONE } as unknown as SafetyFacts;
    expect(waitingChanges(unread, null, null, null)).not.toContainEqual(expect.objectContaining({ kind: 'nftUnlock' }));
    const all = { idle: 0, held: [], complete: true } as unknown as ReadyPosture;
    const signers = { pending: [], signers: [] } as unknown as SignerFacts;
    const dests = { mode: 'absent' } as unknown as DestinationFacts;
    expect(waitingComplete(safety, all, signers, dests)).toBe(true);
    expect(waitingComplete(unread, all, signers, dests)).toBe(false);
  });
  it('lists the vault\'s own waiting operations, and is incomplete while they are unread', () => {
    const mode = { enabled: true, nftLock: false, nftUnlockAt: 0, pendingDelayAt: 0, pendingDisableAt: 0, pendingUnlockAt: 0, pendingCosignOffAt: 0 };
    const v = { replacementAt: 700, claimSettingAt: 800, claimRunnableAt: 600, positionMoveAt: 900 };
    const safety = { mode, recovery: { pending: false }, vaultPending: v } as unknown as SafetyFacts;
    expect(waitingChanges(safety, null, null, null)).toEqual([
      { kind: 'claim', at: 600 },
      { kind: 'replacement', at: 700 },
      { kind: 'claimSetting', at: 800 },
      { kind: 'positionMove', at: 900 },
    ]);
    const none = { ...safety, vaultPending: NONE } as unknown as SafetyFacts;
    expect(waitingChanges(none, null, null, null)).toEqual([]);
    const all = { idle: 0, held: [], complete: true } as unknown as ReadyPosture;
    const signers = { pending: [], signers: [] } as unknown as SignerFacts;
    const dests = { mode: 'absent' } as unknown as DestinationFacts;
    expect(waitingComplete(none, all, signers, dests)).toBe(true);
    expect(waitingComplete({ ...safety, vaultPending: null } as unknown as SafetyFacts, all, signers, dests)).toBe(false);
  });
  it('covers every vault view that reports a waiting operation', () => {
    // A view whose output carries a date or a pending value is a waiting
    // operation; each must be named where it is read.
    const views = ([...VaultABI, ...VaultProtectionReadsABI] as { type: string; name?: string; stateMutability?: string; outputs?: { name: string }[] }[])
      .filter((e) => e.type === 'function' && e.stateMutability === 'view')
      .filter((e) => (e.outputs ?? []).some((o) => /^pending|readyAt$|runnableAt$|pendingAt$/i.test(o.name) || /^(allowlist|signers)$/.test(o.name) && /pending/i.test(e.name ?? '')))
      .map((e) => e.name);
    expect([...new Set(views)].sort()).toEqual(Object.keys(VAULT_PENDING_VIEWS).sort());
  });
});
