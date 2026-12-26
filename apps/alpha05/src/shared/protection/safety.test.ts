import { describe, expect, it } from 'vitest';
import { encodeAbiParameters, encodeEventTopics, type Abi, type Log } from 'viem';
import { ProtectedAccountFacetABI, VaultFactoryFacetABI, VaultProtectionABI } from '@vaipakam/contracts/abis';
import { directAuth, protectionCall } from '@vaipakam/lib/protectedAccountView';
import { dueChanges, landedBeforeOutcome, measureSafety, pendingChanges, safetyBlockers, safetyChanged, safetyLogs, safetySteps, sendSafetySteps, type SafetyFacts, type SafetyMode, type SafetyReview } from './safety';
import { safetyReceipt } from './safetyReceipt';
import { recoveryCall, recoveryCancelCall, type RecoveryProof } from './recovery';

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
  nftUnlockAt: 0,
  requireCosign: false,
  retired: false,
  delaySeconds: 0,
  pendingDelay: 0,
  pendingDelayAt: 0,
  pendingDisableAt: 0,
  pendingUnlockAt: 0,
  pendingCosignOffAt: 0,
  cooldownUntil: 0,
  lockedAt: 0,
  lockedBy: ZERO,
  controller: ZERO,
};
const ON: SafetyMode = { ...OFF, enabled: true, delaySeconds: 2 * DAY };
const LOCKED: SafetyMode = { ...ON, locked: true, lockedAt: NOW - DAY, lockedBy: ME };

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
    readAt: Date.now(),
    ...p,
  };
}

function review(action: SafetyReview['action'], f: Partial<SafetyFacts> = {}, p: Partial<SafetyReview> = {}): SafetyReview {
  return { identity: 'i', action, draft: action === 'enable' ? { delaySeconds: 2 * DAY, protectNfts: false } : null, proof: null, facts: facts(f), due: [], dryRun: null, readAt: 0, ...p };
}

function eventLog(eventName: string, args: Record<string, unknown>, data: { types: { type: string }[]; values: unknown[] }, address: Hex = DIAMOND): Log {
  const abi = (address === VAULT ? VaultProtectionABI : ProtectedAccountFacetABI) as Abi;
  // Every vault event names the account it protects (indexed first).
  const topics = encodeEventTopics({ abi, eventName, args: address === VAULT ? { account: ME, ...args } : args } as never);
  return { address, topics, data: data.types.length === 0 ? '0x' : encodeAbiParameters(data.types, data.values as never) } as unknown as Log;
}

describe('pending and due changes', () => {
  it('lists every pending change, soonest first, and only those past their time as due', () => {
    const m = { ...LOCKED, pendingUnlockAt: NOW + 10, pendingDelayAt: NOW - 5, pendingDelay: 3 * DAY, pendingDisableAt: NOW + 99 };
    expect(pendingChanges(m).map((p) => p.change)).toEqual(['lowerDelay', 'unlock', 'disable']);
    expect(dueChanges(m, NOW)).toEqual(['lowerDelay']);
    expect(dueChanges(m, NOW + 10)).toEqual(['lowerDelay', 'unlock']);
    expect(pendingChanges(ON)).toEqual([]);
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
    expect(safetySteps('finalize', ME, VAULT, null, ['cosignOff'])).toMatchObject([{ to: 'diamond', functionName: 'finalizeSettingChanges', args: [ME] }]);
    // The vault's finalizer applies an unlock's and a switch-off's platform side (#3489 r12).
    expect(safetySteps('finalize', ME, VAULT, null, ['unlock']).map((x) => x.functionName)).toEqual(['protect']);
    expect(safetySteps('finalize', ME, VAULT, null, ['disable']).map((x) => x.functionName)).toEqual(['protect']);
  });
});

describe('safetyBlockers', () => {
  it('a Diamond without the feature, and a retired wallet, stop every action first', () => {
    expect(safetyBlockers(review('lock', { mode: 'absent' }), copy)).toEqual(['safety.unavailable']);
    expect(safetyBlockers(review('lock', { mode: { ...ON, retired: true }, paused: true }), copy)).toEqual(['safety.retired']);
  });
  it('turning on: the pause, the screen, already on, and a delay outside the bounds', () => {
    expect(safetyBlockers(review('enable'), copy)).toEqual([]);
    expect(safetyBlockers(review('enable', { paused: true, frozen: 'flagged' }), copy)).toEqual(['safety.paused']);
    expect(safetyBlockers(review('enable', { frozen: 'flagged' }), copy)).toEqual(['safety.flagged']);
    expect(safetyBlockers(review('enable', { mode: ON }), copy)).toEqual(['safety.alreadyOn']);
    expect(safetyBlockers(review('enable', {}, { draft: { delaySeconds: DAY, protectNfts: false } }), copy)[0]).toMatch(/^safety.delayOutOfBounds/);
  });
  it('a lock works during a pause, but not on an account without the mode or already locked', () => {
    expect(safetyBlockers(review('lock', { mode: ON, paused: true }), copy)).toEqual([]);
    expect(safetyBlockers(review('lock', { mode: OFF }), copy)).toEqual(['safety.notOn']);
    expect(safetyBlockers(review('lock', { mode: LOCKED }), copy)).toEqual(['safety.alreadyLocked']);
  });
  it('an unlock request: locked, not already asked, outside a cool-down, not during a pause', () => {
    expect(safetyBlockers(review('unlock', { mode: LOCKED }), copy)).toEqual([]);
    expect(safetyBlockers(review('unlock', { mode: ON }), copy)).toEqual(['safety.notLocked']);
    expect(safetyBlockers(review('unlock', { mode: { ...LOCKED, pendingUnlockAt: NOW } }), copy)[0]).toMatch(/^safety.unlockPending/);
    expect(safetyBlockers(review('unlock', { mode: { ...LOCKED, cooldownUntil: Math.floor(Date.now() / 1000) + DAY } }), copy)[0]).toMatch(/^safety.cooldown/);
    expect(safetyBlockers(review('unlock', { mode: LOCKED, paused: true }), copy)).toEqual(['safety.paused']);
  });
  it('applying due changes: something due, and a switch-off alone waits for an empty queue', () => {
    expect(safetyBlockers(review('finalize', { mode: ON }), copy)).toEqual(['safety.nothingDue']);
    expect(safetyBlockers(review('finalize', { mode: ON }, { due: ['unlock'] }), copy)).toEqual([]);
    expect(safetyBlockers(review('finalize', { mode: ON, openRows: 2 }, { due: ['disable'] }), copy)).toEqual(['safety.rowsOpen']);
    expect(safetyBlockers(review('finalize', { mode: ON, openRows: 2 }, { due: ['unlock', 'disable'] }), copy)).toEqual([]);
  });
  it('the protocol’s dry-run refusal stops it; an unread dry run does not', () => {
    const refusal = { code: 'X', reason: 'no', reopensAt: null, remedy: null };
    expect(safetyBlockers(review('lock', { mode: ON }, { dryRun: refusal }), copy)).toEqual(['safety.dryRunRefused:{"reason":"no"}']);
    expect(safetyBlockers(review('lock', { mode: ON }, { dryRun: 'unread' }), copy)).toEqual([]);
  });
});

describe('safetyChanged', () => {
  it('the mode, the due changes, the queue a lock cancels and the pause are changes', () => {
    expect(safetyChanged(review('lock', { mode: ON }), review('lock', { mode: ON }), copy)).toBeNull();
    expect(safetyChanged(review('unlock', { mode: ON }), review('unlock', { mode: LOCKED }), copy)).toBe('safety.changedMode');
    expect(safetyChanged(review('finalize', { mode: ON }), review('finalize', { mode: ON }, { due: ['unlock'] }), copy)).toBe('safety.changedDue');
    // Nothing someone else does to the account meanwhile holds a lock back.
    for (const action of ['lock', 'lockNfts'] as const)
      expect(safetyChanged(review(action, { mode: ON, openRows: 0 }), review(action, { mode: { ...ON, pendingDelayAt: 5 }, openRows: 3 }), copy)).toBeNull();
    expect(safetyChanged(review('enable'), review('enable', { paused: true }), copy)).toBe('repay.changedVerdict');
  });
});

describe('measureSafety', () => {
  const posture = (account: Hex, enabled: boolean, locked: boolean, address: Hex = DIAMOND) =>
    eventLog('ProtectionApplied', { account }, { types: [{ type: 'bool' }, { type: 'bool' }, { type: 'bool' }, { type: 'uint32' }], values: [enabled, locked, false, 2 * DAY] }, address);
  it('reads the switch-on and its delay from the Diamond’s applied posture for this wallet', () => {
    expect(measureSafety(review('enable'), [posture(ME, true, false)], DIAMOND, copy)).toEqual([{ status: 'done', label: 'safety.legEnabled:{"delay":"2 days"}' }]);
    expect(measureSafety(review('enable'), [posture(OTHER, true, false)], DIAMOND, copy)[0]?.status).toBe('not-done');
    expect(measureSafety(review('enable'), [posture(ME, true, false, OTHER)], DIAMOND, copy)[0]?.status).toBe('not-done');
  });
  it('#3721: a switch-on that chose the token lock says whether the tokens were locked', () => {
    const withNfts = review('enable', {}, { draft: { delaySeconds: 2 * DAY, protectNfts: true } });
    const locked = eventLog('ProtectNftsSet', { account: ME }, { types: [{ type: 'bool' }], values: [true] });
    expect(measureSafety(withNfts, [posture(ME, true, false), locked], DIAMOND, copy)).toEqual([
      { status: 'done', label: 'safety.legEnabled:{"delay":"2 days"}' },
      { status: 'done', label: 'safety.legNftsLocked' },
    ]);
    // The second prompt declined: protected mode is on, the tokens are not locked.
    expect(measureSafety(withNfts, [posture(ME, true, false)], DIAMOND, copy)[1]).toEqual({ status: 'not-done', label: 'safety.legNftsLocked', reason: 'safety.nftsNotLocked' });
    expect(measureSafety(review('lockNfts', { mode: ON }), [locked], DIAMOND, copy)).toEqual([{ status: 'done', label: 'safety.legNftsLocked' }]);
    expect(safetySteps('lockNfts', ME, VAULT, null)).toMatchObject([{ to: 'diamond', functionName: 'lockPositionNfts', args: [ME] }]);
  });
  it('reads a lock, an unlock request (from the vault) and the changes applied', () => {
    expect(measureSafety(review('lock', { mode: ON }), [posture(ME, true, true)], DIAMOND, copy)).toEqual([{ status: 'done', label: 'safety.legLocked' }]);
    const asked = eventLog('ProtectionSettingRequested', { action: 4 }, { types: [{ type: 'uint256' }, { type: 'uint64' }, { type: 'address' }], values: [0n, BigInt(NOW), ME] }, VAULT);
    expect(measureSafety(review('unlock', { mode: LOCKED }), [asked], DIAMOND, copy)[0]?.status).toBe('done');
    const legs = measureSafety(review('finalize', { mode: LOCKED }, { due: ['unlock', 'disable'] }), [posture(ME, true, false)], DIAMOND, copy);
    expect(legs.map((l) => l.status)).toEqual(['done', 'not-done']);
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
  it('applying due changes names each change and that all due ones apply together', () => {
    const r = safetyReceipt(review('finalize', { mode: ON }, { due: ['unlock', 'disable'] }), copy);
    expect(r.rows[0]?.value).toEqual({ kind: 'text', text: 'safety.changeUnlock · safety.changeDisable' });
    expect(r.consequences).toEqual(expect.arrayContaining(['safety.finalizeAll', 'safety.finalizeUnlock', 'safety.finalizeDisable', 'safety.finalizeDisableClears']));
  });
  it('a due shorter delay names the delay it sets, beside the current one', () => {
    const r = safetyReceipt(review('finalize', { mode: { ...ON, delaySeconds: 5 * DAY, pendingDelay: 2 * DAY, pendingDelayAt: NOW - 1 } }, { due: ['lowerDelay'] }), copy);
    expect(r.rows[0]?.value).toEqual({ kind: 'text', text: 'safety.changeLowerDelayTo:{"delay":"2 days"}' });
    expect(r.rows.find((x) => x.label === 'safety.rowDelayAfter')?.value).toEqual({ kind: 'text', text: 'safety.delayFromTo:{"to":"2 days","from":"5 days"}' });
  });
});

// Codex #3489 r1: an action of several transactions is measured over every
// step that landed, and a later step that could not be sent is a leg of the
// outcome, not a failure of the whole action.
describe('sendSafetySteps and safetyLogs', () => {
  const H1 = ('0x' + '1'.repeat(64)) as Hex;
  const H2 = ('0x' + '2'.repeat(64)) as Hex;
  const lowered = eventLog('ProtectionSettingApplied', { action: 2 }, { types: [{ type: 'uint256' }], values: [2n * BigInt(DAY)] }, VAULT);
  const cosignOff = eventLog('SettingChangeApplied', { account: ME, kind: 4 }, { types: [], values: [] });
  const finalize = review('finalize', { mode: { ...ON, delaySeconds: 5 * DAY, pendingDelay: 2 * DAY, pendingDelayAt: NOW - 1, requireCosign: true, pendingCosignOffAt: NOW - 1 } }, { due: ['lowerDelay', 'cosignOff'] });
  const label = (i: number) => `step ${i + 1}`;

  it('measures the vault step and the Diamond step together', async () => {
    const sent = await sendSafetySteps(2, async (i) => (i === 0 ? H1 : H2), async () => ({ ok: true, logs: [lowered] }), label, 'reverted', 'unread');
    expect(sent).toMatchObject({ hash: H2, stopped: null });
    const legs = measureSafety(finalize, safetyLogs(sent.landed, { transactionHash: H2, logs: [cosignOff] }), DIAMOND, copy);
    expect(legs.map((l) => l.status)).toEqual(['done', 'done']);
    // The last receipt alone (the old measurement) misses the vault step.
    expect(measureSafety(finalize, [cosignOff], DIAMOND, copy).map((l) => l.status)).toEqual(['not-done', 'done']);
  });

  it('a later step that cannot be sent leaves the landed one measured, and says which step stopped', async () => {
    const sent = await sendSafetySteps(
      2,
      async (i) => {
        if (i === 1) throw new Error('user rejected');
        return H1;
      },
      async () => ({ ok: true, logs: [lowered] }),
      label,
      'reverted',
      'unread',
    );
    expect(sent.hash).toBe(H1);
    expect(sent.stopped).toMatchObject({ status: 'not-done', label: 'step 2' });
    // The tracker follows H1: its logs are counted once.
    const logs = safetyLogs(sent.landed, { transactionHash: H1, logs: [lowered] });
    expect(logs).toHaveLength(1);
    expect(measureSafety(finalize, logs, DIAMOND, copy).map((l) => l.status)).toEqual(['done', 'not-done']);
  });

  it('a last step that reverts after an earlier one landed is a partial action, never one that changed nothing (Codex #3489 r17)', async () => {
    const sent = await sendSafetySteps(
      2,
      async (i) => (i === 0 ? H1 : H2),
      async (hash) => (hash === H1 ? { ok: true, logs: [lowered] } : { ok: false, logs: [] }),
      label,
      'reverted',
      'unread',
    );
    expect(sent.hash).toBe(H1);
    expect(sent.stopped).toMatchObject({ status: 'not-done', label: 'step 2', reason: 'reverted' });
    const logs = safetyLogs(sent.landed, { transactionHash: H1, logs: [lowered] });
    expect(measureSafety(finalize, logs, DIAMOND, copy).map((l) => l.status)).toEqual(['done', 'not-done']);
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
        return { ok: true, logs: [lowered] };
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
        return { ok: true, logs: [lowered] };
      },
      label,
      'reverted',
      'unread',
    );
    // The tracker later reads H2 as reverted: the earlier step is measured.
    const legs = landedBeforeOutcome(finalize, sent, DIAMOND, copy);
    expect(legs.map((l) => l.status)).toEqual(['done', 'not-done', 'not-done']);
    expect(legs[2]).toMatchObject({ label: 'step 3', reason: 'unread' });
    expect(landedBeforeOutcome(finalize, null, DIAMOND, copy)).toEqual([]);
    expect(landedBeforeOutcome(finalize, { hash: H1, landed: [], stopped: null }, DIAMOND, copy)).toEqual([]);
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
      ['not-done', 'safety.legPlatform'],
    ]);
  });
  it('a switch-on in the vault is done, with the platform side stated as pending', () => {
    const on = eventLog('ProtectionEnabled', {}, { types: [{ type: 'uint32' }, { type: 'address' }], values: [2 * DAY, ME] }, VAULT);
    const legs = measureSafety(review('enable'), [on], DIAMOND, copy);
    expect(legs.map((l) => l.status)).toEqual(['done', 'not-done']);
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
    expect(legs.map((l) => l.status)).toEqual(['done', 'not-done']);
    expect(legs[1]).toMatchObject({ reason: 'safety.platformPending' });
    // Another account's creation names no vault of this account's.
    expect(measureSafety(review('enable', { vault: null }), [createdBy(OTHER), on], DIAMOND, copy)[0]?.status).toBe('not-done');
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
    const [step] = safetySteps('recovery', ME, VAULT, null, [], p);
    expect(step?.to).toBe('vault');
    expect(step?.args).toEqual([recoveryCall(p, ME)]);
    expect(safetySteps('recovery', ME, VAULT, null, [], null)).toEqual([]);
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
    expect(measureSafety(review('recovery', {}, { proof: proof() }), [], DIAMOND, copy)[0]?.status).toBe('not-done');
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
    expect(measureSafety(review('recoveryCancel'), [], DIAMOND, copy)[0]?.status).toBe('not-done');
  });
});
