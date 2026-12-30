import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { encodeAbiParameters, encodeEventTopics, type Abi, type Log } from 'viem';
import { ProtectedAccountFacetABI, VaultFactoryFacetABI, VaultProtectionABI } from '@vaipakam/contracts/abis';
import { DEPLOYMENTS } from '@vaipakam/contracts/deployments';
import { directAuth, protectionCall, replacementCall } from '@vaipakam/lib/protectedAccountView';
import { changeState, landedBeforeOutcome, measureSafety, pendingChanges, reviewSteps, safetyBlockers, safetyChanged, safetyLogs, safetySteps, sendSafetySteps, stepCall, toMode, UNLOCK_WAIT_OFF, unlockWaitOf, type SafetyFacts, type SafetyMode, type SafetyReview } from './safety';
import { safetyReceipt } from './safetyReceipt';
import { positionNftForDiamond } from '../positions/positionNft';
import { POSITION_HOLD_ABI } from './positionHold';
import { recoveryCall, recoveryCancelCall, type RecoveryProof } from './recovery';
import { formatUtc } from '../ui/format';

type Hex = `0x${string}`;
const DIAMOND = '0x00000000000000000000000000000000000000d1' as Hex;
const ME = '0x00000000000000000000000000000000000000e1' as Hex;
const OTHER = '0x00000000000000000000000000000000000000e2' as Hex;
const VAULT = '0x00000000000000000000000000000000000000f1' as Hex;
const RECOVERY = '0x00000000000000000000000000000000000000a1' as Hex;
const ZERO = '0x0000000000000000000000000000000000000000' as Hex;
const DAY = 86_400;
const NOW = 1_800_000_000;

const copy = {
  text: (k: string) => k,
  format: (k: string, v: Record<string, string>) => `${k}:${JSON.stringify(v)}`,
};

const OFF: SafetyMode = {
  enabled: false,
  locked: false,
  nftLock: false,
  nftVault: 'free',
  nftLockDelay: 0,
  nftUnlockAt: 0,
  nftUnlockLapsesAt: 0,
  requireCosign: false,
  retired: false,
  delaySeconds: 0,
  unlockWait: 12 * 3600,
  pendingDelay: 0,
  pendingDelayAt: 0,
  pendingDisableAt: 0,
  pendingUnlockAt: 0,
  pendingUnlockLapsesAt: 0,
  pendingCosignOffAt: 0,
  cooldownUntil: 0,
  lockedAt: 0,
  lockedBy: ZERO,
  controller: ZERO,
};
/** The clock a blocker reads: the block time moves with the reader's. */
const CLOCK = Math.floor(Date.now() / 1000);
const ON: SafetyMode = { ...OFF, enabled: true, delaySeconds: 2 * DAY, unlockWait: 2 * DAY };
const LOCKED: SafetyMode = { ...ON, locked: true, lockedAt: NOW - DAY, lockedBy: ME };
const OFF_LOCKED: SafetyMode = { ...LOCKED, enabled: false, delaySeconds: 0, unlockWait: DAY };
/** An unlock that waits: when it can be applied, and for how long. */
const unlockAsked = (at: number, window = 2 * DAY) => ({ pendingUnlockAt: at, pendingUnlockLapsesAt: at + window });

function facts(p: Partial<SafetyFacts> = {}): SafetyFacts {
  return {
    account: ME,
    vault: VAULT,
    mode: OFF,
    bounds: { min: 2 * DAY, max: 5 * DAY },
    paused: false,
    frozen: null,
    openRows: 0,
    chainNow: Math.floor(Date.now() / 1000),
    recovery: { inForce: RECOVERY, pending: null, pendingAt: 0, recovered: false },
    vaultPending: { replacementAt: 0, claimSettingAt: 0, claimRunnableAt: 0, positionMoveAt: 0 },
    platformWaits: false,
    readAt: Date.now(),
    ...p,
  };
}

function review(action: SafetyReview['action'], f: Partial<SafetyFacts> = {}, p: Partial<SafetyReview> = {}): SafetyReview {
  return { identity: 'i', action, draft: action === 'enable' ? { delaySeconds: 2 * DAY, protectNfts: false } : null, proof: null, facts: facts(f), change: null, dryRun: null, readAt: 0, ...p };
}

function eventLog(eventName: string, args: Record<string, unknown>, data: { types: { type: string }[]; values: unknown[] }, address: Hex = DIAMOND): Log {
  const abi = (address === VAULT ? VaultProtectionABI : ProtectedAccountFacetABI) as Abi;
  // Every vault event names the account it protects (indexed first).
  const topics = encodeEventTopics({ abi, eventName, args: address === VAULT ? { account: ME, ...args } : args } as never);
  return { address, topics, data: data.types.length === 0 ? '0x' : encodeAbiParameters(data.types, data.values as never) } as unknown as Log;
}

describe('pending and due changes', () => {
  it('lists every pending change, soonest first, each with the last moment it can be applied', () => {
    const m = { ...LOCKED, ...unlockAsked(NOW + 10), pendingDelayAt: NOW - 5, pendingDelay: 3 * DAY, pendingDisableAt: NOW + 99 };
    expect(pendingChanges(m).map((p) => p.change)).toEqual(['lowerDelay', 'unlock', 'disable']);
    const unlock = pendingChanges(m)[1]!;
    expect(unlock).toEqual({ change: 'unlock', at: NOW + 10, lapsesAt: NOW + 10 + 2 * DAY });
    expect([NOW + 9, NOW + 10, unlock.lapsesAt, unlock.lapsesAt + 1].map((at) => changeState(unlock, at))).toEqual(['waiting', 'ready', 'ready', 'expired']);
    expect(pendingChanges(ON)).toEqual([]);
  });
});

describe('unlockWaitOf', () => {
  it('is the account’s delay, or without protected mode the withdrawal delay inside the vault’s bounds', () => {
    const off = (delay: number | null) => unlockWaitOf({ enabled: false, delaySeconds: 0 }, delay);
    expect(unlockWaitOf({ enabled: true, delaySeconds: 4 * DAY }, DAY)).toBe(4 * DAY);
    expect([off(DAY), off(60), off(9 * DAY), off(null)]).toEqual([DAY, 12 * 3600, 3 * DAY, 3 * DAY]);
  });
  it('uses the vault’s own bounds', () => {
    const source = readFileSync(join(__dirname, '../../../../../contracts/src/vault/VaultProtectionBase.sol'), 'utf8');
    expect(source).toContain(`MIN_WITHDRAWAL_DELAY = ${UNLOCK_WAIT_OFF.min / 3600} hours`);
    expect(source).toContain(`MAX_WITHDRAWAL_DELAY = ${UNLOCK_WAIT_OFF.max / 3600} hours`);
  });
});

describe('safetySteps', () => {
  it('writes each action to the wallet’s own vault with its direct authorization; the vault applies the platform side itself', () => {
    const auth = directAuth(ME);
    const protect = (fn: string, args: readonly unknown[]) => ({ to: 'vault', functionName: 'protect', args: [protectionCall(fn, args)] });
    expect(safetySteps('enable', ME, VAULT, { delaySeconds: 3 * DAY, protectNfts: true })).toMatchObject([
      protect('enable', [3 * DAY, auth]),
      { to: 'diamond', functionName: 'lockPositionNfts', args: [ME] },
    ]);
    // #3489 r16: the switch-on applies its own platform side.
    expect(safetySteps('enable', ME, null, { delaySeconds: 3 * DAY, protectNfts: false }).map((x) => x.functionName)).toEqual(['getOrCreateUserVault', 'protect']);
    // One transaction: the vault's lock applies its own platform side (#3489 r9).
    expect(safetySteps('lock', ME, VAULT, null)).toEqual([expect.objectContaining(protect('lock', [auth]))]);
    expect(safetySteps('unlock', ME, VAULT, null)).toMatchObject([protect('requestUnlock', [auth])]);
    // One change per call, by the owner; the co-sign switch-off is the Diamond's.
    expect(safetySteps('apply', ME, VAULT, null, 'cosignOff')).toMatchObject([{ to: 'diamond', functionName: 'finalizeSettingChanges', args: [ME] }]);
    expect(safetySteps('apply', ME, VAULT, null, 'lowerDelay')).toEqual([expect.objectContaining(protect('applyChange', [2, ZERO, auth]))]);
    expect(safetySteps('apply', ME, VAULT, null, 'disable')).toEqual([expect.objectContaining(protect('applyChange', [3, ZERO, auth]))]);
    expect(safetySteps('apply', ME, VAULT, null, 'unlock')).toEqual([expect.objectContaining(protect('applyChange', [4, ZERO, auth]))]);
    expect(safetySteps('apply', ME, VAULT, null)).toEqual([]);
  });
});

describe('safetyBlockers', () => {
  it('a Diamond without the feature, and a retired wallet, stop every action first', () => {
    expect(safetyBlockers(review('lock', { mode: 'absent' }), copy)).toEqual(['safety.unavailable']);
    expect(safetyBlockers(review('lock', { mode: { ...ON, retired: true }, paused: true }), copy)).toEqual(['safety.retired']);
  });
  it('turning on: the screen, already on, and a delay outside the bounds', () => {
    expect(safetyBlockers(review('enable'), copy)).toEqual([]);
    expect(safetyBlockers(review('enable', { frozen: 'flagged' }), copy)).toEqual(['safety.flagged']);
    expect(safetyBlockers(review('enable', { mode: ON }), copy)).toEqual(['safety.alreadyOn']);
    expect(safetyBlockers(review('enable', {}, { draft: { delaySeconds: DAY, protectNfts: false } }), copy)[0]).toMatch(/^safety.delayOutOfBounds/);
  });
  it('a pause closes only what loosens: every step that tightens stays open', () => {
    const open = (action: SafetyReview['action'], mode: SafetyMode) => safetyBlockers(review(action, { mode, paused: true }), copy);
    expect(open('enable', OFF)).toEqual([]);
    expect(open('lockNfts', ON)).toEqual([]);
    for (const mode of [ON, OFF]) expect(open('lock', mode)).toEqual([]);
    for (const mode of [LOCKED, OFF_LOCKED]) expect(open('unlock', mode)).toEqual([]);
    expect(safetyBlockers(review('apply', { mode: { ...ON, pendingDisableAt: CLOCK - DAY }, paused: true }, { change: 'disable' }), copy)).toEqual(['safety.paused']);
  });
  it('an account without protected mode is locked, asked to unlock and unlocked like any other', () => {
    expect(safetyBlockers(review('lock', { mode: OFF }), copy)).toEqual([]);
    expect(safetyBlockers(review('lock', { mode: OFF_LOCKED }), copy)).toEqual(['safety.alreadyLocked']);
    expect(safetyBlockers(review('unlock', { mode: OFF_LOCKED }), copy)).toEqual([]);
    expect(safetyBlockers(review('unlock', { mode: { ...OFF_LOCKED, ...unlockAsked(CLOCK + DAY, DAY) } }), copy)[0]).toMatch(/^safety.unlockPending/);
    const apply = (at: number, paused = false) => safetyBlockers(review('apply', { mode: { ...OFF_LOCKED, ...unlockAsked(at, DAY) }, paused }, { change: 'unlock' }), copy);
    expect(apply(CLOCK + DAY)[0]).toMatch(/^safety.notYet/);
    // Its last date is the vault's, though the account has no delay of its own.
    expect(apply(CLOCK - DAY / 2)).toEqual([]);
    expect(apply(CLOCK - DAY / 2, true)).toEqual([]);
    expect(apply(CLOCK - 2 * DAY)).toEqual(['safety.notWaiting']);
  });
  it('without a vault nothing can be locked, and the settings of protected mode stay closed without it', () => {
    expect(safetyBlockers(review('lock', { mode: OFF, vault: null }), copy)).toEqual(['safety.noVault']);
    expect(safetyBlockers(review('lockNfts', { mode: OFF }), copy)).toEqual(['safety.notOn']);
    expect(safetyBlockers(review('apply', { mode: OFF }, { change: 'lowerDelay' }), copy)).toEqual(['safety.notOn']);
  });
  it('a lock works during a pause, but not on an account already locked', () => {
    expect(safetyBlockers(review('lock', { mode: ON, paused: true }), copy)).toEqual([]);
    expect(safetyBlockers(review('lock', { mode: LOCKED }), copy)).toEqual(['safety.alreadyLocked']);
  });
  it('an unlock request: locked, not already asked, outside a cool-down; open during a pause', () => {
    expect(safetyBlockers(review('unlock', { mode: LOCKED }), copy)).toEqual([]);
    expect(safetyBlockers(review('unlock', { mode: ON }), copy)).toEqual(['safety.notLocked']);
    expect(safetyBlockers(review('unlock', { mode: { ...LOCKED, ...unlockAsked(CLOCK + DAY) } }), copy)[0]).toMatch(/^safety.unlockPending/);
    // One that lapsed can be asked again.
    expect(safetyBlockers(review('unlock', { mode: { ...LOCKED, ...unlockAsked(CLOCK - 3 * DAY) } }), copy)).toEqual([]);
    expect(safetyBlockers(review('unlock', { mode: { ...LOCKED, cooldownUntil: Math.floor(Date.now() / 1000) + DAY } }), copy)[0]).toMatch(/^safety.cooldown/);
    expect(safetyBlockers(review('unlock', { mode: LOCKED, paused: true }), copy)).toEqual([]);
  });
  it('applying a change: only once its wait is over, until its last date, and a switch-off only with an empty queue', () => {
    const apply = (change: SafetyReview['change'], mode: Partial<SafetyMode>, f: Partial<SafetyFacts> = {}) => safetyBlockers(review('apply', { mode: { ...ON, ...mode }, ...f }, { change }), copy);
    expect(apply('lowerDelay', {})).toEqual(['safety.notWaiting']);
    expect(apply('lowerDelay', { pendingDelayAt: CLOCK + DAY })[0]).toMatch(/^safety.notYet/);
    expect(apply('lowerDelay', { pendingDelayAt: CLOCK - DAY })).toEqual([]);
    expect(apply('lowerDelay', { pendingDelayAt: CLOCK - 3 * DAY })).toEqual(['safety.notWaiting']);
    // Another change being ready says nothing about this one.
    expect(apply('lowerDelay', { pendingDisableAt: CLOCK - DAY })).toEqual(['safety.notWaiting']);
    expect(apply('disable', { pendingDisableAt: CLOCK - DAY }, { openRows: 2 })).toEqual(['safety.rowsOpen']);
    expect(apply('disable', { pendingDisableAt: CLOCK - DAY })).toEqual([]);
  });
  it('an unlock is applied while locked and during a pause; the other changes wait for the protocol to resume', () => {
    const f = { mode: { ...LOCKED, ...unlockAsked(CLOCK - DAY), pendingDelayAt: CLOCK - DAY }, paused: true, openRows: 2 };
    expect(safetyBlockers(review('apply', f, { change: 'unlock' }), copy)).toEqual([]);
    expect(safetyBlockers(review('apply', f, { change: 'lowerDelay' }), copy)).toEqual(['safety.paused']);
  });
  it('the protocol’s dry-run refusal stops it; an unread dry run does not', () => {
    const refusal = { code: 'X', reason: 'no', reopensAt: null, remedy: null };
    expect(safetyBlockers(review('lock', { mode: ON }, { dryRun: refusal }), copy)).toEqual(['safety.dryRunRefused:{"reason":"no"}']);
    expect(safetyBlockers(review('lock', { mode: ON }, { dryRun: 'unread' }), copy)).toEqual([]);
  });
});

describe('safetyChanged', () => {
  it('the mode with its waiting changes, and the pause, are changes; nothing holds a lock back', () => {
    expect(safetyChanged(review('lock', { mode: ON }), review('lock', { mode: ON }), copy)).toBeNull();
    expect(safetyChanged(review('unlock', { mode: ON }), review('unlock', { mode: LOCKED }), copy)).toBe('safety.changedMode');
    expect(safetyChanged(review('apply', { mode: { ...ON, pendingDelayAt: NOW } }), review('apply', { mode: ON }), copy)).toBe('safety.changedMode');
    // Nothing someone else does to the account meanwhile holds a lock back.
    for (const action of ['lock', 'lockNfts'] as const)
      expect(safetyChanged(review(action, { mode: ON, openRows: 0 }), review(action, { mode: { ...ON, pendingDelayAt: 5 }, openRows: 3 }), copy)).toBeNull();
    expect(safetyChanged(review('enable'), review('enable', { paused: true }), copy)).toBe('repay.changedVerdict');
  });
});

describe('measureSafety', () => {
  const lowered = eventLog('ProtectionSettingApplied', { action: 2 }, { types: [{ type: 'uint256' }], values: [2n * BigInt(DAY)] }, VAULT);
  const cosignOff = eventLog('SettingChangeApplied', { account: ME, kind: 4 }, { types: [], values: [] });
  const posture = (account: Hex, enabled: boolean, locked: boolean, address: Hex = DIAMOND) =>
    eventLog('ProtectionApplied', { account }, { types: [{ type: 'bool' }, { type: 'bool' }, { type: 'bool' }, { type: 'uint32' }], values: [enabled, locked, false, 2 * DAY] }, address);
  it('reads the switch-on and its delay from the Diamond’s applied posture for this wallet', () => {
    expect(measureSafety(review('enable'), [posture(ME, true, false)], DIAMOND, copy)).toEqual([{ status: 'done', label: 'safety.legEnabled:{"delay":"2 days"}' }]);
    expect(measureSafety(review('enable'), [posture(OTHER, true, false)], DIAMOND, copy)[0]?.status).toBe('unknown');
    expect(measureSafety(review('enable'), [posture(ME, true, false, OTHER)], DIAMOND, copy)[0]?.status).toBe('unknown');
  });
  it('#3721: a switch-on that chose the token lock says whether the tokens were locked', () => {
    const withNfts = review('enable', {}, { draft: { delaySeconds: 2 * DAY, protectNfts: true } });
    const locked = eventLog('ProtectNftsSet', { account: ME }, { types: [{ type: 'bool' }], values: [true] });
    expect(measureSafety(withNfts, [posture(ME, true, false), locked], DIAMOND, copy)).toEqual([
      { status: 'done', label: 'safety.legEnabled:{"delay":"2 days"}' },
      { status: 'done', label: 'safety.legNftsLocked' },
    ]);
    // The second prompt declined: protected mode is on, the tokens are not locked.
    expect(measureSafety(withNfts, [posture(ME, true, false)], DIAMOND, copy)[1]).toEqual({ status: 'unknown', label: 'safety.legNftsLocked', reason: 'safety.nftsLockUnseen' });
    expect(measureSafety(review('lockNfts', { mode: ON }), [locked], DIAMOND, copy)).toEqual([{ status: 'done', label: 'safety.legNftsLocked' }]);
    expect(safetySteps('lockNfts', ME, VAULT, null)).toMatchObject([{ to: 'diamond', functionName: 'lockPositionNfts', args: [ME] }]);
  });
  it('applies the platform’s waiting side, also in a pause, and only while it waits', () => {
    expect(safetySteps('platform', ME, VAULT, null)).toMatchObject([{ to: 'diamond', functionName: 'applyProtection', args: [ME] }]);
    expect(safetyBlockers(review('platform', { mode: LOCKED, paused: true, platformWaits: true }), copy)).toEqual([]);
    expect(safetyBlockers(review('platform', { mode: LOCKED, platformWaits: false }), copy)).toEqual(['safety.platformNothing']);
    expect(measureSafety(review('platform', { mode: LOCKED }), [posture(ME, true, true)], DIAMOND, copy)).toEqual([{ status: 'done', label: 'safety.legPlatform' }]);
    expect(measureSafety(review('platform', { mode: LOCKED }), [], DIAMOND, copy)[0]).toMatchObject({ status: 'unknown', reason: 'safety.platformPending' });
  });
  it('reads a lock, an unlock request (from the vault) and the changes applied', () => {
    expect(measureSafety(review('lock', { mode: ON }), [posture(ME, true, true)], DIAMOND, copy)).toEqual([{ status: 'done', label: 'safety.legLocked' }]);
    const asked = eventLog('ProtectionSettingRequested', { action: 4 }, { types: [{ type: 'uint256' }, { type: 'uint64' }, { type: 'address' }], values: [0n, BigInt(NOW), ME] }, VAULT);
    expect(measureSafety(review('unlock', { mode: LOCKED }), [asked], DIAMOND, copy)[0]?.status).toBe('done');
    const status = (change: SafetyReview['change'], logs: Log[]) => measureSafety(review('apply', { mode: LOCKED }, { change }), logs, DIAMOND, copy).map((l) => l.status);
    expect(status('unlock', [posture(ME, true, false)])).toEqual(['done']);
    expect(status('unlock', [posture(ME, false, false)])).toEqual(['done']);
    expect(status('unlock', [posture(ME, false, true)])).toEqual(['unknown']);
    expect(status('disable', [posture(ME, true, false)])).toEqual(['unknown']);
    expect(status('lowerDelay', [lowered])).toEqual(['done']);
    expect(status('lowerDelay', [cosignOff])).toEqual(['unknown']);
    expect(status('cosignOff', [cosignOff])).toEqual(['done']);
  });
});

describe('safetyReceipt', () => {
  it('turning on states the delay, what waits, and that it never delays what is owed to others', () => {
    const r = safetyReceipt(review('enable'), copy);
    expect(r.rows.find((x) => x.label === 'safety.rowDelay')?.value).toEqual({ kind: 'text', text: '2 days' });
    expect(r.consequences).toEqual(
      expect.arrayContaining(['safety.enableNeverOthers', 'safety.enableInbound', 'safety.enableNftsOff', 'safety.enableVault', 'safety.enableVoidsPin']),
    );
    // #3489 r16: one prompt, the vault's write, which applies the platform side.
    expect(r.prompts).toBe(1);
  });
  it('a lock states what it cancels and drops; unread facts are said', () => {
    const r = safetyReceipt(review('lock', { mode: { ...ON, pendingDelayAt: NOW, pendingDelay: 3 * DAY }, openRows: 3 }), copy);
    expect(r.rows.find((x) => x.label === 'safety.rowCancels')?.value).toEqual({ kind: 'text', text: 'safety.payoutCount:{"count":"3"}' });
    expect(r.rows.find((x) => x.label === 'safety.rowDrops')?.value).toEqual({ kind: 'text', text: 'safety.changeCount:{"count":"1"}' });
    expect(r.consequences).toEqual(expect.arrayContaining(['safety.lockServicing', 'safety.lockDrops', 'safety.lockReplacement']));
    expect(safetyReceipt(review('lock', { mode: null, openRows: null }), copy).consequences).toEqual(expect.arrayContaining(['safety.modeUnread', 'safety.rowsUnread']));
  });
  it('a lock and an unlock state the vault’s own wait, also where the account has no delay', () => {
    const value = (action: 'lock' | 'unlock', mode: SafetyMode, label: string) => safetyReceipt(review(action, { mode }), copy).rows.find((x) => x.label === label)?.value;
    expect(value('lock', { ...OFF, unlockWait: DAY }, 'safety.rowUnlockWaits')).toEqual({ kind: 'text', text: '24 h' });
    expect(value('unlock', OFF_LOCKED, 'safety.rowUnlockFrom')).toEqual({ kind: 'text', text: 'safety.afterDelay:{"delay":"24 h"}' });
    expect(value('unlock', LOCKED, 'safety.rowUnlockFrom')).toEqual({ kind: 'text', text: 'safety.afterDelay:{"delay":"2 days"}' });
  });
  it('an unlock says whether the position tokens free with it or keep their own lock', () => {
    const of = (nftLock: boolean | null) => safetyReceipt(review('unlock', { mode: { ...LOCKED, nftLock } }), copy).consequences;
    expect(of(false)).toContain('safety.unlockNftsFree');
    expect(of(true)).toContain('safety.unlockNftsStay');
    expect(of(null)).toContain('safety.unlockNftsUnread');
  });
  it('applying a change names it, its last date, and that no other change is applied', () => {
    const r = safetyReceipt(review('apply', { mode: { ...ON, pendingDisableAt: NOW } }, { change: 'disable' }), copy);
    expect(r.rows.map((x) => x.value)).toEqual([
      { kind: 'text', text: 'safety.changeDisable' },
      { kind: 'text', text: formatUtc(NOW + 2 * DAY) },
    ]);
    expect(r.consequences).toEqual(expect.arrayContaining(['safety.applyDisable', 'safety.applyDisableClears', 'safety.applyOne']));
    expect(r.consequences).not.toContain('safety.applyUnlock');
    expect(r.prompts).toBe(1);
  });
  it('a shorter delay says what it does to the other waiting changes, when there are any', () => {
    const one = { ...ON, pendingDelay: DAY, pendingDelayAt: NOW };
    expect(safetyReceipt(review('apply', { mode: one }, { change: 'lowerDelay' }), copy).consequences).not.toContain('safety.applyDelayOthers');
    expect(safetyReceipt(review('apply', { mode: { ...one, pendingDisableAt: NOW } }, { change: 'lowerDelay' }), copy).consequences).toContain('safety.applyDelayOthers');
  });
  it('a shorter delay names the delay it sets, beside the current one', () => {
    const r = safetyReceipt(review('apply', { mode: { ...ON, delaySeconds: 5 * DAY, pendingDelay: 2 * DAY, pendingDelayAt: NOW - 1 } }, { change: 'lowerDelay' }), copy);
    expect(r.rows[0]?.value).toEqual({ kind: 'text', text: 'safety.changeLowerDelayTo:{"delay":"2 days"}' });
    expect(r.rows.find((x) => x.label === 'safety.rowDelayAfter')?.value).toEqual({ kind: 'text', text: 'safety.delayFromTo:{"to":"2 days","from":"5 days"}' });
  });
});

describe('unlocking the position tokens', () => {
  // A deployed Diamond, because the token contract is found from its record.
  const LIVE = Object.values(DEPLOYMENTS).find((d) => d.positionNFT)!.diamond as Hex;
  const NFT = positionNftForDiamond(LIVE).nft;
  const HELD: SafetyMode = { ...ON, nftLock: true, nftLockDelay: 3 * DAY };
  const OFF_HELD: SafetyMode = { ...HELD, enabled: false };
  const ask = (mode: SafetyMode, f: Partial<SafetyFacts> = {}) => review('unlockNfts', { mode, ...f });
  const applyIt = (mode: SafetyMode, f: Partial<SafetyFacts> = {}) => review('apply', { mode, ...f }, { change: 'nftUnlock' });
  const tokenLog = (eventName: 'HolderUnlockRequested' | 'HolderUnlocked', holder: Hex, at?: number, address: Hex = NFT) =>
    ({
      address,
      topics: encodeEventTopics({ abi: POSITION_HOLD_ABI as Abi, eventName, args: { holder } } as never),
      data: at === undefined ? '0x' : encodeAbiParameters([{ type: 'uint256' }], [BigInt(at)]),
    }) as unknown as Log;

  it('takes its dates from the contract that will apply it', () => {
    const hold = { ownLock: true, delay: 3 * DAY, unlockAt: 100, unlockLapsesAt: 200, vault: 'free' as const };
    const atVault = { at: 500, lapsesAt: 700 };
    const none = { withdrawalDelay: DAY, unlockLapsesAt: 0 };
    expect(toMode({ enabled: false, delaySeconds: 0 }, hold, atVault, { withdrawalDelay: DAY, unlockLapsesAt: 900 })).toMatchObject({ unlockWait: DAY, pendingUnlockLapsesAt: 900 });
    expect(toMode({ enabled: true }, hold, atVault, none)).toMatchObject({ nftUnlockAt: 500, nftUnlockLapsesAt: 700, nftLockDelay: 3 * DAY });
    expect(toMode({ enabled: false }, hold, atVault, none)).toMatchObject({ nftUnlockAt: 100, nftUnlockLapsesAt: 200 });
    // One asked at the token contract before the mode was turned on is not listed.
    expect(toMode({ enabled: true }, hold, { at: 0, lapsesAt: 0 }, none)).toMatchObject({ nftUnlockAt: 0, nftUnlockLapsesAt: 0 });
  });
  it('is listed with its own last date, and only while the tokens carry their lock', () => {
    const waiting = { ...HELD, nftUnlockAt: NOW, nftUnlockLapsesAt: NOW + 7 * DAY };
    expect(pendingChanges(waiting)).toEqual([{ change: 'nftUnlock', at: NOW, lapsesAt: NOW + 7 * DAY }]);
    expect(pendingChanges({ ...waiting, nftLock: false })).toEqual([]);
  });
  it('goes to the vault while protected mode is on, and to the token contract while it is off', () => {
    const auth = directAuth(ME);
    expect(reviewSteps(ask(HELD))).toMatchObject([{ to: 'vault', functionName: 'protect', args: [replacementCall('requestPositionUnlock', [auth])] }]);
    expect(reviewSteps(applyIt(HELD))).toMatchObject([{ to: 'vault', functionName: 'protect', args: [protectionCall('applyChange', [10, ZERO, auth])] }]);
    expect(reviewSteps(ask(OFF_HELD))).toMatchObject([{ to: 'positionNft', functionName: 'requestUnlock', args: [] }]);
    const [apply] = reviewSteps(applyIt(OFF_HELD));
    expect(stepCall(apply!, LIVE, VAULT)).toMatchObject({ address: NFT, functionName: 'executeUnlock', args: [ME] });
  });
  it('is refused without a lock, while the account’s state holds the tokens, while one waits, and in a cool-down', () => {
    expect(safetyBlockers(ask(HELD), copy)).toEqual([]);
    expect(safetyBlockers(ask(OFF_HELD), copy)).toEqual([]);
    expect(safetyBlockers(ask({ ...HELD, nftLock: false }), copy)).toEqual(['safety.nftsNoOwnLock']);
    expect(safetyBlockers(ask({ ...HELD, locked: true, nftVault: 'holds' }), copy)).toEqual(['safety.nftsHeldByAccount']);
    expect(safetyBlockers(ask({ ...HELD, nftUnlockAt: CLOCK + DAY, nftUnlockLapsesAt: CLOCK + 3 * DAY }), copy)[0]).toMatch(/^safety.nftsUnlockPending/);
    expect(safetyBlockers(ask({ ...HELD, nftUnlockAt: CLOCK - 3 * DAY, nftUnlockLapsesAt: CLOCK - DAY }), copy)).toEqual([]);
    expect(safetyBlockers(ask({ ...HELD, cooldownUntil: CLOCK + DAY }), copy)[0]).toMatch(/^safety.cooldown/);
  });
  it('a pause closes it at the vault, not at the token contract', () => {
    const due = { nftUnlockAt: CLOCK - DAY, nftUnlockLapsesAt: CLOCK + DAY };
    expect(safetyBlockers(ask(HELD, { paused: true }), copy)).toEqual(['safety.paused']);
    expect(safetyBlockers(applyIt({ ...HELD, ...due }, { paused: true }), copy)).toEqual(['safety.paused']);
    expect(safetyBlockers(ask(OFF_HELD, { paused: true }), copy)).toEqual([]);
    expect(safetyBlockers(applyIt({ ...OFF_HELD, ...due }, { paused: true }), copy)).toEqual([]);
  });
  it('the review states the wait and the time to apply it by the rule that holds', () => {
    const values = (mode: SafetyMode) => safetyReceipt(ask(mode), copy).rows.map((x) => (x.value.kind === 'text' ? x.value.text : x.value.kind));
    expect(values(HELD)).toEqual(['safety.afterDelay:{"delay":"2 days"}', 'safety.withinAfterWait:{"span":"2 days"}']);
    expect(values(OFF_HELD)).toEqual(['safety.afterDelay:{"delay":"3 days"}', 'safety.withinAfterWait:{"span":"7 days"}']);
    expect(values({ ...OFF_HELD, nftLockDelay: 0 })).toEqual(['safety.atOnce']);
    expect(safetyReceipt(ask(HELD), copy).consequences).toContain('safety.unlockLockAgain');
    expect(safetyReceipt(ask(OFF_HELD), copy).consequences).toEqual(expect.arrayContaining(['safety.unlockNftsWaits', 'safety.unlockNftsAnyone']));
    expect(safetyReceipt(review('apply', { mode: { ...HELD, pendingDisableAt: NOW } }, { change: 'disable' }), copy).consequences).toContain('safety.applyDisableNfts');
  });
  it('is measured from the contract that recorded it, for this wallet only', () => {
    const asked = eventLog('ProtectionSettingRequested', { action: 10 }, { types: [{ type: 'uint256' }, { type: 'uint64' }, { type: 'address' }], values: [0n, BigInt(NOW), ME] }, VAULT);
    const at = [{ status: 'done', label: `safety.legNftsUnlockRequested:{"at":"${formatUtc(NOW)}"}` }];
    expect(measureSafety(ask(HELD), [asked], LIVE, copy)).toEqual(at);
    expect(measureSafety(ask(OFF_HELD), [tokenLog('HolderUnlockRequested', ME, NOW)], LIVE, copy)).toEqual(at);
    expect(measureSafety(ask(OFF_HELD), [tokenLog('HolderUnlocked', ME)], LIVE, copy)).toEqual([{ status: 'done', label: 'safety.legNftsFree' }]);
    expect(measureSafety(ask(OFF_HELD), [tokenLog('HolderUnlockRequested', OTHER, NOW)], LIVE, copy)[0]?.status).toBe('unknown');
    for (const mode of [HELD, OFF_HELD]) {
      expect(measureSafety(applyIt(mode), [tokenLog('HolderUnlocked', ME)], LIVE, copy)).toEqual([{ status: 'done', label: 'safety.legNftsFree' }]);
      expect(measureSafety(applyIt(mode), [tokenLog('HolderUnlocked', ME, undefined, OTHER)], LIVE, copy)[0]?.status).toBe('unknown');
    }
  });
});

// Codex #3489 r1: an action of several transactions is measured over every
// step that landed, and a later step that could not be sent is a leg of the
// outcome, not a failure of the whole action.
describe('sendSafetySteps and safetyLogs', () => {
  const H1 = ('0x' + '1'.repeat(64)) as Hex;
  const H2 = ('0x' + '2'.repeat(64)) as Hex;
  const posture = eventLog('ProtectionApplied', { account: ME }, { types: [{ type: 'bool' }, { type: 'bool' }, { type: 'bool' }, { type: 'uint32' }], values: [true, false, false, 2 * DAY] });
  const nftsLocked = eventLog('ProtectNftsSet', { account: ME }, { types: [{ type: 'bool' }], values: [true] });
  const turnOn = review('enable', {}, { draft: { delaySeconds: 2 * DAY, protectNfts: true } });
  const label = (i: number) => `step ${i + 1}`;

  it('measures the vault step and the Diamond step together', async () => {
    const sent = await sendSafetySteps(2, async (i) => (i === 0 ? H1 : H2), async () => ({ ok: true, logs: [posture] }), label, 'reverted', 'unread');
    expect(sent).toMatchObject({ hash: H2, stopped: null });
    const legs = measureSafety(turnOn, safetyLogs(sent.landed, { transactionHash: H2, logs: [nftsLocked] }), DIAMOND, copy);
    expect(legs.map((l) => l.status)).toEqual(['done', 'done']);
    // The last receipt alone (the old measurement) misses the vault step.
    expect(measureSafety(turnOn, [nftsLocked], DIAMOND, copy).map((l) => l.status)).toEqual(['unknown']);
  });

  it('a later step that cannot be sent leaves the landed one measured, and says which step stopped', async () => {
    const sent = await sendSafetySteps(
      2,
      async (i) => {
        if (i === 1) throw new Error('user rejected');
        return H1;
      },
      async () => ({ ok: true, logs: [posture] }),
      label,
      'reverted',
      'unread',
    );
    expect(sent.hash).toBe(H1);
    expect(sent.stopped).toMatchObject({ status: 'not-done', label: 'step 2' });
    // The tracker follows H1: its logs are counted once.
    const logs = safetyLogs(sent.landed, { transactionHash: H1, logs: [posture] });
    expect(logs).toHaveLength(1);
    expect(measureSafety(turnOn, logs, DIAMOND, copy).map((l) => l.status)).toEqual(['done', 'unknown']);
  });

  it('a last step that reverts after an earlier one landed is a partial action, never one that changed nothing (Codex #3489 r17)', async () => {
    const sent = await sendSafetySteps(
      2,
      async (i) => (i === 0 ? H1 : H2),
      async (hash) => (hash === H1 ? { ok: true, logs: [posture] } : { ok: false, logs: [] }),
      label,
      'reverted',
      'unread',
    );
    expect(sent.hash).toBe(H1);
    expect(sent.stopped).toMatchObject({ status: 'not-done', label: 'step 2', reason: 'reverted' });
    const logs = safetyLogs(sent.landed, { transactionHash: H1, logs: [posture] });
    expect(measureSafety(turnOn, logs, DIAMOND, copy).map((l) => l.status)).toEqual(['done', 'unknown']);
  });

  it('a receipt that cannot be read is followed, not failed, and no later step is sent (Codex #3489 r18)', async () => {
    let sentCount = 0;
    const sent = await sendSafetySteps(
      3,
      async (i) => {
        sentCount++;
        return i === 0 ? H1 : H2;
      },
      async (hash) => {
        if (hash === H2) throw new Error('timed out');
        return { ok: true, logs: [posture] };
      },
      label,
      'reverted',
      'unread',
    );
    expect(sentCount).toBe(2);
    expect(sent.hash).toBe(H2);
    expect(sent.landed.map((l) => l.hash)).toEqual([H1]);
    expect(sent.stopped).toMatchObject({ status: 'not-done', label: 'step 3', reason: 'unread' });
  });

  it('a followed step that reverts still reports the steps that landed before it (Codex #3489 r19)', async () => {
    const sent = await sendSafetySteps(
      3,
      async (i) => (i === 0 ? H1 : H2),
      async (hash) => {
        if (hash === H2) throw new Error('timed out');
        return { ok: true, logs: [posture] };
      },
      label,
      'reverted',
      'unread',
    );
    // The tracker later reads H2 as reverted: the earlier step is measured.
    const legs = landedBeforeOutcome(turnOn, sent, DIAMOND, copy);
    expect(legs.map((l) => l.status)).toEqual(['done', 'unknown', 'not-done']);
    expect(legs[2]).toMatchObject({ label: 'step 3', reason: 'unread' });
    expect(landedBeforeOutcome(turnOn, null, DIAMOND, copy)).toEqual([]);
    expect(landedBeforeOutcome(turnOn, { hash: H1, landed: [], stopped: null }, DIAMOND, copy)).toEqual([]);
  });

  it('a failure before anything landed is still the action failing', async () => {
    await expect(sendSafetySteps(2, async () => H1, async () => ({ ok: false, logs: [] }), label, 'reverted', 'unread')).rejects.toThrow();
    await expect(
      sendSafetySteps(2, async () => {
        throw new Error('refused');
      }, async () => ({ ok: true, logs: [] }), label, 'reverted', 'unread'),
    ).rejects.toThrow('refused');
  });
});

// Codex #3489 r2: the vault's change and the platform's application are
// measured apart, so a landed vault step is never reported as undone.
describe('measureSafety: vault step landed, platform apply did not', () => {
  it('a lock in the vault is done, with the platform side stated as pending', () => {
    const locked = eventLog('VaultLocked', { by: ME }, { types: [], values: [] }, VAULT);
    const legs = measureSafety(review('lock', { mode: ON }), [locked], DIAMOND, copy);
    expect(legs.map((l) => [l.status, l.label])).toEqual([
      ['done', 'safety.legLocked'],
      ['unknown', 'safety.legPlatform'],
    ]);
  });
  it('a switch-on in the vault is done, with the platform side stated as pending', () => {
    const on = eventLog('ProtectionEnabled', {}, { types: [{ type: 'uint32' }, { type: 'address' }], values: [2 * DAY, ME] }, VAULT);
    const legs = measureSafety(review('enable'), [on], DIAMOND, copy);
    expect(legs.map((l) => l.status)).toEqual(['done', 'unknown']);
    expect(legs[1]).toMatchObject({ reason: 'safety.platformPending' });
  });
  it('a switch-on that also created the vault is measured from the vault the Diamond names (Codex #3489 r13)', () => {
    const NEW_VAULT = '0x00000000000000000000000000000000000000b7' as Hex;
    const factory = VaultFactoryFacetABI as Abi;
    const createdBy = (user: Hex): Log =>
      ({
        address: DIAMOND,
        topics: encodeEventTopics({ abi: factory, eventName: 'UserVaultCreated', args: { user } } as never),
        data: encodeAbiParameters([{ type: 'address' }], [NEW_VAULT]),
      }) as unknown as Log;
    const on = { ...eventLog('ProtectionEnabled', {}, { types: [{ type: 'uint32' }, { type: 'address' }], values: [2 * DAY, ME] }, VAULT), address: NEW_VAULT } as Log;
    const legs = measureSafety(review('enable', { vault: null }), [createdBy(ME), on], DIAMOND, copy);
    expect(legs.map((l) => l.status)).toEqual(['done', 'unknown']);
    expect(legs[1]).toMatchObject({ reason: 'safety.platformPending' });
    // Another account's creation names no vault of this account's.
    expect(measureSafety(review('enable', { vault: null }), [createdBy(OTHER), on], DIAMOND, copy)[0]?.status).toBe('unknown');
  });
});

describe('the recovery address (#3246 part 2)', () => {
  const NEW = '0x00000000000000000000000000000000000000a2' as Hex;
  const proof = (p: Partial<RecoveryProof> = {}): RecoveryProof => ({
    chainId: 31337,
    vault: VAULT,
    account: ME,
    diamond: DIAMOND,
    recovery: NEW,
    nonce: 0n,
    expiry: BigInt(Math.floor(Date.now() / 1000) + 7 * DAY),
    sig: '0x1234',
    ...p,
  });
  const none = { inForce: null, pending: null, pendingAt: 0, recovered: false };

  it('turning on needs a recovery address set or pending', () => {
    expect(safetyBlockers(review('enable', { recovery: none }), copy)).toEqual(['recovery.first']);
    expect(safetyBlockers(review('enable', { recovery: { ...none, pending: NEW, pendingAt: NOW } }), copy)).toEqual([]);
    // Unread is not none: the protocol's dry run decides.
    expect(safetyBlockers(review('enable', { recovery: null }), copy)).toEqual([]);
  });

  it('is one vault write: the owner asks directly, the recovery wallet’s signature proves it', () => {
    const p = proof();
    const [step] = safetySteps('recovery', ME, VAULT, null, null, p);
    expect(step?.to).toBe('vault');
    expect(step?.args).toEqual([recoveryCall(p, ME)]);
    expect(safetySteps('recovery', ME, VAULT, null, null, null)).toEqual([]);
  });

  it('refuses an answer for another account or vault, a lapsed one, and the address already in force', () => {
    expect(safetyBlockers(review('recovery', {}, { proof: proof() }), copy)).toEqual([]);
    expect(safetyBlockers(review('recovery', {}, { proof: proof({ account: OTHER }) }), copy)).toEqual(['recovery.proofOther']);
    expect(safetyBlockers(review('recovery', {}, { proof: proof({ vault: OTHER }) }), copy)).toEqual(['recovery.proofOther']);
    expect(safetyBlockers(review('recovery', {}, { proof: proof({ expiry: 1n }) }), copy)[0]).toMatch(/^recovery.proofLapsed/);
    expect(safetyBlockers(review('recovery', {}, { proof: proof({ recovery: RECOVERY }) }), copy)).toEqual(['recovery.alreadyInForce']);
    // A pause does not stop it.
    expect(safetyBlockers(review('recovery', { paused: true }, { proof: proof() }), copy)).toEqual([]);
  });

  it('a changed recovery address is a change', () => {
    const a = review('recovery', {}, { proof: proof() });
    expect(safetyChanged(a, review('recovery', { recovery: { ...none, pending: NEW, pendingAt: NOW } }, { proof: proof() }), copy)).toBe('recovery.changed');
  });

  it('measures the request from the vault’s own event, and states the address and when it comes into force', () => {
    const asked = eventLog('RecoveryAddressRequested', { recovery: NEW }, { types: [{ type: 'uint64' }, { type: 'address' }], values: [BigInt(NOW), ME] }, VAULT);
    const legs = measureSafety(review('recovery', {}, { proof: proof() }), [asked], DIAMOND, copy);
    expect(legs[0]?.status).toBe('done');
    expect(legs[0]?.label.toLowerCase()).toContain(NEW);
    expect(measureSafety(review('recovery', {}, { proof: proof() }), [], DIAMOND, copy)[0]?.status).toBe('unknown');
  });

  it('the receipt names the address, when it comes into force, what it replaces and what it is for', () => {
    const r = safetyReceipt(review('recovery', {}, { proof: proof() }), copy);
    expect(r.title).toBe('recovery.title');
    expect(r.rows.map((x) => x.label)).toEqual(['recovery.rowAddress', 'recovery.rowInForce', 'recovery.rowReplaces']);
    expect(r.rows[1]?.value).toEqual({ kind: 'text', text: 'recovery.afterWait:{"wait":"30 days"}' });
    const first = safetyReceipt(review('recovery', { recovery: none }, { proof: proof() }), copy);
    expect(first.rows[1]?.value).toEqual({ kind: 'text', text: 'recovery.afterWait:{"wait":"4 days"}' });
    expect(r.consequences).toContain('recovery.whatFor');
    expect(r.prompts).toBe(1);
  });

  it('cancels a waiting address in one vault write, and only when one is waiting', () => {
    const waiting = { recovery: { ...none, inForce: RECOVERY, pending: NEW, pendingAt: NOW } };
    expect(safetySteps('recoveryCancel', ME, VAULT, null)[0]?.args).toEqual([recoveryCancelCall(ME)]);
    expect(safetyBlockers(review('recoveryCancel', waiting), copy)).toEqual([]);
    // A pause, a lock or protected mode being off does not stop it.
    expect(safetyBlockers(review('recoveryCancel', { ...waiting, paused: true, mode: LOCKED }), copy)).toEqual([]);
    expect(safetyBlockers(review('recoveryCancel'), copy)).toEqual(['recovery.nothingPending']);
    expect(safetyBlockers(review('recoveryCancel', { recovery: null }), copy)).toEqual([]);
  });

  it('the cancel receipt names the waiting address and what stays; the vault’s event measures it', () => {
    const r = safetyReceipt(review('recoveryCancel', { recovery: { ...none, pending: NEW, pendingAt: NOW } }), copy);
    expect(r.title).toBe('recovery.cancelTitle');
    expect(r.rows.map((x) => x.value)).toEqual([
      { kind: 'text', text: NEW },
      { kind: 'text', text: 'recovery.noneAfterCancel' },
    ]);
    expect(r.consequences).toContain('recovery.cancelLeavesNone');
    const gone = eventLog('RecoveryAddressCancelled', { recovery: NEW }, { types: [{ type: 'address' }], values: [ME] }, VAULT);
    expect(measureSafety(review('recoveryCancel'), [gone], DIAMOND, copy)[0]?.status).toBe('done');
    expect(measureSafety(review('recoveryCancel'), [], DIAMOND, copy)[0]?.status).toBe('unknown');
  });
});
